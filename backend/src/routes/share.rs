use std::{net::SocketAddr, sync::Arc, time::Duration};

use axum::{
    extract::{ConnectInfo, Path, State},
    http::HeaderMap,
    routing::{get, post},
    Extension, Json, Router,
};
use chrono::{Duration as ChronoDuration, Utc};
use rand::Rng;
use serde::{Deserialize, Serialize};

use crate::{
    error::{AppError, AppJson, AppResult},
    models::{ApiResponse, AppState, DesktopConfig},
    utils::{extract_client_ip, normalize_rate_limit_ip},
};

/// 32 unambiguous uppercase alphanumeric characters (excludes I, O, 0, 1).
pub const SHARE_CODE_CHARSET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
pub const SHARE_CODE_LEN: usize = 6;
pub const MAX_SHARE_CONFIG_BYTES: usize = 256 * 1024; // 256 KB limit for serialized shared DesktopConfig
const MAX_CODE_COLLISION_RETRIES: usize = 10;
const SHARE_GET_RATE_LIMIT_PER_MIN: usize = 30;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/share", post(create_share))
        .route("/share/{code}", get(get_share))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateShareRequest {
    pub config: DesktopConfig,
    #[serde(default)]
    pub ttl: Option<String>,
    #[serde(default)]
    pub include_notes_todos: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateShareResponse {
    pub code: String,
    pub expires_at: String,
    pub ttl: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetShareResponse {
    pub code: String,
    pub config: DesktopConfig,
    pub expires_at: String,
}

fn socket_addr(conn: Option<Extension<ConnectInfo<SocketAddr>>>) -> Option<SocketAddr> {
    conn.map(|Extension(ConnectInfo(addr))| addr)
}

pub fn parse_share_ttl(raw: Option<&str>) -> AppResult<(&'static str, i64)> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("24h") => Ok(("24h", 86_400)),
        Some("15m") => Ok(("15m", 900)),
        Some("7d") => Ok(("7d", 604_800)),
        Some(_) => Err(AppError::BadRequest(
            "ttl 参数仅支持 15m、24h 或 7d".to_string(),
        )),
    }
}

pub fn generate_share_code() -> String {
    let mut rng = rand::thread_rng();
    (0..SHARE_CODE_LEN)
        .map(|_| {
            let idx = rng.gen_range(0..SHARE_CODE_CHARSET.len());
            SHARE_CODE_CHARSET[idx] as char
        })
        .collect()
}

pub fn is_valid_share_code(code: &str) -> bool {
    code.len() == SHARE_CODE_LEN && code.bytes().all(|b| SHARE_CODE_CHARSET.contains(&b))
}

/// Server-side mandatory privacy stripping before persisting any shared `DesktopConfig`.
pub fn sanitize_shared_config(config: &mut DesktopConfig, include_notes_todos: bool) {
    config.search_history.clear();
    if !include_notes_todos {
        config.widget_data.notes.clear();
        config.widget_data.todos.clear();
    }
}

async fn create_share(
    State(state): State<Arc<AppState>>,
    conn: Option<Extension<ConnectInfo<SocketAddr>>>,
    req_headers: HeaderMap,
    AppJson(mut req): AppJson<CreateShareRequest>,
) -> AppResult<Json<ApiResponse<CreateShareResponse>>> {
    let client_ip = extract_client_ip(&req_headers, socket_addr(conn), &state.config);
    let rate_ip = normalize_rate_limit_ip(&client_ip);
    {
        let mut limiter = state.share_rate_limiter.lock().await;
        if !limiter.check_and_record(format!("share:{rate_ip}")) {
            tracing::warn!(
                event = "share.create.rate_limited",
                client_ip = %client_ip,
                "Share creation rate limit exceeded (429)"
            );
            return Err(AppError::TooManyRequests(
                "分享创建过于频繁（每小时最多 10 次），请稍后再试".to_string(),
            ));
        }
    }

    let (ttl_label, ttl_secs) = parse_share_ttl(req.ttl.as_deref())?;
    req.config.validate().map_err(AppError::BadRequest)?;

    let include_notes_todos = req.include_notes_todos == Some(true);
    sanitize_shared_config(&mut req.config, include_notes_todos);

    let value_json = serde_json::to_string(&req.config)
        .map_err(|e| AppError::BadRequest(format!("配置序列化失败: {e}")))?;

    if value_json.len() > MAX_SHARE_CONFIG_BYTES {
        return Err(AppError::PayloadTooLarge(
            "分享配置序列化后不能超过 256KB，请精简数据后重试".to_string(),
        ));
    }

    let now = Utc::now();
    let now_str = now.to_rfc3339();
    let expires_at = (now + ChronoDuration::seconds(ttl_secs)).to_rfc3339();

    for _ in 0..MAX_CODE_COLLISION_RETRIES {
        let code = generate_share_code();
        let cache_key = format!("share:v1:{code}");

        // Atomic insert or overwrite ONLY if existing row is already expired (`expires_at <= now_str`)
        let res = sqlx::query(
            r#"
            INSERT INTO cache_entries (cache_key, value_json, expires_at, updated_at)
            VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT(cache_key) DO UPDATE SET
                value_json = excluded.value_json,
                expires_at = excluded.expires_at,
                updated_at = excluded.updated_at
            WHERE cache_entries.expires_at <= ?4
            "#,
        )
        .bind(&cache_key)
        .bind(&value_json)
        .bind(&expires_at)
        .bind(&now_str)
        .execute(&state.db)
        .await?;

        if res.rows_affected() == 1 {
            return Ok(ApiResponse::ok(CreateShareResponse {
                code,
                expires_at,
                ttl: ttl_label.to_string(),
            }));
        }
    }

    Err(AppError::Internal(
        "Failed to allocate unique 6-char share code after retries".to_string(),
    ))
}

async fn get_share(
    State(state): State<Arc<AppState>>,
    conn: Option<Extension<ConnectInfo<SocketAddr>>>,
    req_headers: HeaderMap,
    Path(raw_code): Path<String>,
) -> AppResult<Json<ApiResponse<GetShareResponse>>> {
    let client_ip = extract_client_ip(&req_headers, socket_addr(conn), &state.config);
    let rate_ip = normalize_rate_limit_ip(&client_ip);
    if !state
        .check_rate_limit(
            format!("share_get:{rate_ip}"),
            Duration::from_secs(60),
            SHARE_GET_RATE_LIMIT_PER_MIN,
        )
        .await
    {
        tracing::warn!(
            event = "share.get.rate_limited",
            client_ip = %client_ip,
            "Share code lookup rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "分享查询过于频繁，请稍后再试".to_string(),
        ));
    }

    let code = raw_code.trim().to_ascii_uppercase();
    if !is_valid_share_code(&code) {
        return Err(AppError::NotFound("分享码不存在或已过期".to_string()));
    }

    let cache_key = format!("share:v1:{code}");
    let now_str = Utc::now().to_rfc3339();

    let row: Option<(String, String)> = sqlx::query_as(
        "SELECT value_json, expires_at FROM cache_entries WHERE cache_key = ?1 AND expires_at > ?2",
    )
    .bind(&cache_key)
    .bind(&now_str)
    .fetch_optional(&state.db)
    .await?;

    let Some((value_json, expires_at)) = row else {
        return Err(AppError::NotFound("分享码不存在或已过期".to_string()));
    };

    let config: DesktopConfig = serde_json::from_str(&value_json)
        .map_err(|e| AppError::Internal(format!("stored share config JSON corrupted: {e}")))?;

    Ok(ApiResponse::ok(GetShareResponse {
        code,
        config,
        expires_at,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{NoteItem, ShareRateLimiter, TodoItem};

    #[test]
    fn share_code_uses_unambiguous_6_char_uppercase_alphabet() {
        for _ in 0..100 {
            let code = generate_share_code();
            assert_eq!(code.len(), 6);
            assert!(is_valid_share_code(&code));
            assert!(!code.contains('0'));
            assert!(!code.contains('1'));
            assert!(!code.contains('I'));
            assert!(!code.contains('O'));
        }
        assert!(!is_valid_share_code("ABC12")); // wrong length
        assert!(!is_valid_share_code("ABCI01")); // forbidden ambiguous chars
    }

    #[test]
    fn share_ttl_and_privacy_sanitization_work_as_specified() {
        assert_eq!(parse_share_ttl(None).unwrap(), ("24h", 86_400));
        assert_eq!(parse_share_ttl(Some("15m")).unwrap(), ("15m", 900));
        assert_eq!(parse_share_ttl(Some("24h")).unwrap(), ("24h", 86_400));
        assert_eq!(parse_share_ttl(Some("7d")).unwrap(), ("7d", 604_800));
        assert!(parse_share_ttl(Some("30d")).is_err());

        let mut cfg = crate::models::default_desktop_config("__nonexistent__");
        cfg.search_history = vec!["private query".to_string()];
        cfg.widget_data.notes = vec![NoteItem {
            id: "n1".to_string(),
            title: "私密便签".to_string(),
            content: "密码备忘".to_string(),
            color: None,
            theme: Some("amber".to_string()),
            updated_at: "2026-12-08T00:00:00Z".to_string(),
        }];
        cfg.widget_data.todos = vec![TodoItem {
            id: "t1".to_string(),
            text: "私密待办".to_string(),
            done: false,
            priority: None,
            created_at: "2026-12-08T00:00:00Z".to_string(),
        }];

        let mut keep_notes = cfg.clone();
        sanitize_shared_config(&mut keep_notes, true);
        assert!(
            keep_notes.search_history.is_empty(),
            "searchHistory must always be stripped"
        );
        assert_eq!(keep_notes.widget_data.notes.len(), 1);
        assert_eq!(keep_notes.widget_data.todos.len(), 1);

        sanitize_shared_config(&mut cfg, false);
        assert!(cfg.search_history.is_empty());
        assert!(cfg.widget_data.notes.is_empty());
        assert!(cfg.widget_data.todos.is_empty());
    }

    #[test]
    fn share_rate_limiter_enforces_10_per_window() {
        let mut limiter = ShareRateLimiter::default();
        for _ in 0..10 {
            assert!(limiter.check_and_record_with_window(
                "share:1.2.3.4".to_string(),
                Duration::from_secs(3600),
                10
            ));
        }
        assert!(!limiter.check_and_record_with_window(
            "share:1.2.3.4".to_string(),
            Duration::from_secs(3600),
            10
        ));
        // Another IP is independent
        assert!(limiter.check_and_record_with_window(
            "share:5.6.7.8".to_string(),
            Duration::from_secs(3600),
            10
        ));
    }
}
