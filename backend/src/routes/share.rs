use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use axum::{
    extract::{Path, State},
    routing::{get, post},
    Json, Router,
};
use chrono::{Duration as ChronoDuration, Utc};
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::{
    db,
    error::{AppError, AppJson, AppResult},
    middleware::{
        auth::{AuthUser, OptionalAuthUser},
        ClientIp,
    },
    models::{
        is_safe_relative_asset_path, ApiResponse, AppState, DesktopConfig, ShardedRateLimiter,
        MAX_SHARES_PER_WINDOW, SHARE_WINDOW,
    },
};

/// 32 unambiguous uppercase alphanumeric characters (excludes I, O, 0, 1).
pub const SHARE_CODE_CHARSET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
pub const SHARE_CODE_LEN: usize = 6;
pub const MAX_SHARE_CONFIG_BYTES: usize = 256 * 1024; // 256 KB limit for serialized shared DesktopConfig
pub const MAX_SHARE_TITLE_CHARS: usize = 60;
const MAX_USER_SHARES_LIST: i64 = 30;
const MAX_CODE_COLLISION_RETRIES: usize = 10;
const SHARE_GET_RATE_LIMIT_PER_MIN: usize = 30;
const SHARE_DELETE_RATE_LIMIT_PER_MIN: usize = 30;
const SHARE_ANON_GLOBAL_RATE_LIMIT_PER_MIN: usize = 30;

const SAFE_SHARED_EXTRA_KEYS: &[&str] =
    &["schemaRev", "schemaVersion", "themePreset", "sharedTheme"];

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/share", post(create_share))
        .route("/share/mine", get(list_my_shares))
        .route("/share/{code}", get(get_share).delete(delete_share))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateShareRequest {
    pub config: DesktopConfig,
    #[serde(default)]
    pub ttl: Option<String>,
    #[serde(default)]
    pub include_notes_todos: Option<bool>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub scope: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateShareResponse {
    pub code: String,
    pub expires_at: String,
    pub ttl: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub scope: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetShareResponse {
    pub code: String,
    pub config: DesktopConfig,
    pub expires_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub scope: String,
    pub is_owner: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct UserShareSummary {
    pub code: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub scope: String,
    pub expires_at: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserSharesListResponse {
    pub items: Vec<UserShareSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteShareResponse {
    pub deleted: bool,
    pub code: String,
}

pub fn parse_share_scope(raw: Option<&str>) -> AppResult<&'static str> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("full") => Ok("full"),
        Some("page") => Ok("page"),
        Some("theme") => Ok("theme"),
        Some(_) => Err(AppError::BadRequest(
            "scope 参数仅支持 full、page 或 theme".to_string(),
        )),
    }
}

pub fn normalize_share_title(raw: Option<&str>) -> AppResult<Option<String>> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let cleaned = raw
        .replace(['\r', '\n', '\t'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::BadRequest("分享标题包含非法控制字符".to_string()));
    }
    if trimmed.chars().count() > MAX_SHARE_TITLE_CHARS {
        return Err(AppError::BadRequest(format!(
            "分享标题不能超过 {MAX_SHARE_TITLE_CHARS} 个字符"
        )));
    }
    Ok(Some(trimmed.to_string()))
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

fn sanitize_shared_extra(extra: Option<Value>) -> Option<Value> {
    let Value::Object(map) = extra? else {
        return None;
    };
    let mut safe = Map::new();
    for (k, v) in map {
        if SAFE_SHARED_EXTRA_KEYS.contains(&k.as_str())
            && matches!(v, Value::Number(_) | Value::String(_) | Value::Bool(_))
        {
            safe.insert(k, v);
        }
    }
    if safe.is_empty() {
        None
    } else {
        Some(Value::Object(safe))
    }
}

/// Server-side mandatory privacy & safety stripping before persisting any shared `DesktopConfig`.
pub fn sanitize_shared_config(config: &mut DesktopConfig, include_notes_todos: bool) {
    config.search_history.clear();
    config.widget_data.weather_coords = None;
    config.extra = sanitize_shared_extra(config.extra.take());
    if let Some(ref font_url) = config.settings.layout.custom_font_url {
        if !is_safe_relative_asset_path(font_url) {
            config.settings.layout.custom_font_url = None;
        }
    }
    if !include_notes_todos {
        config.widget_data.notes.clear();
        config.widget_data.todos.clear();
    }
}

const SHARE_ANON_GLOBAL_KEY: &str = "share:anon:global";

/// RAII guard for pre-reserved `POST /api/v1/share` rate-limit slots (`subject_slot` + optional
/// `anon_global_slot`). Automatically rolls back all reserved slots on `Drop` unless `commit()`
/// is called after `INSERT INTO shares` succeeds, preventing validation errors, DB errors, code
/// collisions, or client disconnects from leaking the caller's 1-hour share quota.
pub struct ShareSlotGuard<'a> {
    limiter: &'a ShardedRateLimiter,
    subject_key: String,
    subject_token: Instant,
    anon_global_token: Option<Instant>,
    committed: bool,
}

impl<'a> ShareSlotGuard<'a> {
    pub fn new(
        limiter: &'a ShardedRateLimiter,
        subject_key: String,
        subject_token: Instant,
    ) -> Self {
        Self {
            limiter,
            subject_key,
            subject_token,
            anon_global_token: None,
            committed: false,
        }
    }

    pub fn attach_anon_global(&mut self, token: Instant) {
        self.anon_global_token = Some(token);
    }

    pub fn commit(mut self) {
        self.committed = true;
    }
}

impl Drop for ShareSlotGuard<'_> {
    fn drop(&mut self) {
        if !self.committed {
            self.limiter
                .rollback_slot(&self.subject_key, self.subject_token);
            if let Some(tok) = self.anon_global_token {
                self.limiter.rollback_slot(SHARE_ANON_GLOBAL_KEY, tok);
            }
        }
    }
}

async fn create_share(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    OptionalAuthUser(maybe_user): OptionalAuthUser,
    AppJson(mut req): AppJson<CreateShareRequest>,
) -> AppResult<Json<ApiResponse<CreateShareResponse>>> {
    let share_require_auth = state.runtime_settings.read().await.share_require_auth;
    if share_require_auth && maybe_user.is_none() {
        return Err(AppError::Unauthorized(
            "当前服务器仅允许已登录用户创建分享".to_string(),
        ));
    }

    // 1. Check per-IP / per-user quota (10/h) FIRST so a single abusive IP cannot drain the global anonymous bucket.
    let subject_key = match maybe_user.as_ref() {
        Some(u) => format!("share:user:{}", u.user_id),
        None => format!("share:{}", client_ip.rate_key),
    };
    let Some(subject_slot) = state.share_rate_limiter.try_reserve_slot(
        &subject_key,
        SHARE_WINDOW,
        MAX_SHARES_PER_WINDOW,
    ) else {
        tracing::warn!(
            event = "share.create.rate_limited",
            client_ip = %client_ip.raw,
            "Share creation rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "分享创建过于频繁（每小时最多 10 次），请稍后再试".to_string(),
        ));
    };
    let mut slot_guard = ShareSlotGuard::new(&state.share_rate_limiter, subject_key, subject_slot);

    // 2. Validate request body BEFORE checking global anonymous quota so invalid payloads never waste global slots.
    let (ttl_label, ttl_secs) = parse_share_ttl(req.ttl.as_deref())?;
    let title = normalize_share_title(req.title.as_deref())?;
    let scope = parse_share_scope(req.scope.as_deref())?;
    req.config
        .validate_with_origins(&state.config.cors_origins)
        .map_err(AppError::BadRequest)?;

    let raw_size = serde_json::to_vec(&req.config)
        .map_err(|e| AppError::BadRequest(format!("配置序列化失败: {e}")))?
        .len();
    if raw_size > MAX_SHARE_CONFIG_BYTES {
        return Err(AppError::PayloadTooLarge(
            "分享配置序列化后不能超过 256KB，请精简数据后重试".to_string(),
        ));
    }

    let include_notes_todos = req.include_notes_todos == Some(true);
    sanitize_shared_config(&mut req.config, include_notes_todos);

    let value_json = serde_json::to_string(&req.config)
        .map_err(|e| AppError::BadRequest(format!("配置序列化失败: {e}")))?;

    if value_json.len() > MAX_SHARE_CONFIG_BYTES {
        return Err(AppError::PayloadTooLarge(
            "分享配置序列化后不能超过 256KB，请精简数据后重试".to_string(),
        ));
    }

    // 3. Enforce global anonymous rate limit (30/min); dropping `slot_guard` rolls back `subject_slot` on rejection.
    if maybe_user.is_none() {
        let Some(anon_slot) = state.share_rate_limiter.try_reserve_slot(
            SHARE_ANON_GLOBAL_KEY,
            Duration::from_secs(60),
            SHARE_ANON_GLOBAL_RATE_LIMIT_PER_MIN,
        ) else {
            tracing::warn!(
                event = "share.create.anon_global_rate_limited",
                client_ip = %client_ip.raw,
                "Global anonymous share creation rate limit exceeded (429)"
            );
            return Err(AppError::TooManyRequests(
                "当前匿名分享创建较为繁忙，请登录后重试或稍后再试".to_string(),
            ));
        };
        slot_guard.attach_anon_global(anon_slot);
    }

    let owner_user_id: Option<String> = maybe_user.map(|u| u.user_id);
    let size_bytes = value_json.len() as i64;
    let now = Utc::now();
    let now_str = db::format_utc_rfc3339(now);
    let expires_at = db::format_utc_rfc3339(now + ChronoDuration::seconds(ttl_secs));

    for _ in 0..MAX_CODE_COLLISION_RETRIES {
        let code = generate_share_code();

        // Atomic insert or overwrite ONLY if existing row is already expired (`expires_at <= now_str`)
        let res = sqlx::query(
            r#"
            INSERT INTO shares (code, value_json, size_bytes, owner_user_id, title, scope, expires_at, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
            ON CONFLICT(code) DO UPDATE SET
                value_json = excluded.value_json,
                size_bytes = excluded.size_bytes,
                owner_user_id = excluded.owner_user_id,
                title = excluded.title,
                scope = excluded.scope,
                expires_at = excluded.expires_at,
                created_at = excluded.created_at,
                updated_at = excluded.updated_at
            WHERE shares.expires_at <= ?8
            "#,
        )
        .bind(&code)
        .bind(&value_json)
        .bind(size_bytes)
        .bind(&owner_user_id)
        .bind(&title)
        .bind(scope)
        .bind(&expires_at)
        .bind(&now_str)
        .execute(&state.db)
        .await?;

        if res.rows_affected() == 1 {
            slot_guard.commit();
            if let Err(err) = db::enforce_shares_watermarks(
                &state.db,
                db::MAX_SHARES_ROWS,
                db::MAX_SHARES_TOTAL_BYTES,
            )
            .await
            {
                tracing::warn!(error = %err, "Failed to enforce shares global watermarks");
            }
            return Ok(ApiResponse::ok(CreateShareResponse {
                code,
                expires_at,
                ttl: ttl_label.to_string(),
                title,
                scope: scope.to_string(),
            }));
        }
    }

    Err(AppError::Internal(
        "Failed to allocate unique 6-char share code after retries".to_string(),
    ))
}

async fn list_my_shares(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> AppResult<Json<ApiResponse<UserSharesListResponse>>> {
    let now_str = db::utc_now_rfc3339();
    let items: Vec<UserShareSummary> = sqlx::query_as(
        r#"
        SELECT code, title, scope, expires_at, created_at
        FROM shares
        WHERE owner_user_id = ?1 AND expires_at > ?2
        ORDER BY created_at DESC, rowid DESC
        LIMIT ?3
        "#,
    )
    .bind(&auth.user_id)
    .bind(&now_str)
    .bind(MAX_USER_SHARES_LIST)
    .fetch_all(&state.read_db)
    .await?;

    Ok(ApiResponse::ok(UserSharesListResponse { items }))
}

#[derive(Debug, sqlx::FromRow)]
struct ShareDetailRow {
    value_json: String,
    expires_at: String,
    owner_user_id: Option<String>,
    title: Option<String>,
    scope: String,
}

async fn get_share(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    OptionalAuthUser(maybe_user): OptionalAuthUser,
    Path(raw_code): Path<String>,
) -> AppResult<Json<ApiResponse<GetShareResponse>>> {
    if !state.share_rate_limiter.check_and_record(
        &format!("share_get:{}", client_ip.rate_key),
        Duration::from_secs(60),
        SHARE_GET_RATE_LIMIT_PER_MIN,
    ) {
        tracing::warn!(
            event = "share.get.rate_limited",
            client_ip = %client_ip.raw,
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

    let now_str = db::utc_now_rfc3339();

    let row: Option<ShareDetailRow> = sqlx::query_as(
        "SELECT value_json, expires_at, owner_user_id, title, scope FROM shares WHERE code = ?1 AND expires_at > ?2",
    )
    .bind(&code)
    .bind(&now_str)
    .fetch_optional(&state.read_db)
    .await?;

    let Some(ShareDetailRow {
        value_json,
        expires_at,
        owner_user_id,
        title,
        scope,
    }) = row
    else {
        return Err(AppError::NotFound("分享码不存在或已过期".to_string()));
    };

    let config: DesktopConfig = serde_json::from_str(&value_json)
        .map_err(|e| AppError::Internal(format!("stored share config JSON corrupted: {e}")))?;

    let is_owner = match (maybe_user.as_ref(), owner_user_id.as_deref()) {
        (Some(user), Some(owner)) => user.user_id == owner,
        _ => false,
    };
    let normalized_scope = if scope.trim().is_empty() {
        "full".to_string()
    } else {
        scope
    };

    Ok(ApiResponse::ok(GetShareResponse {
        code,
        config,
        expires_at,
        title,
        scope: normalized_scope,
        is_owner,
    }))
}

async fn delete_share(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(raw_code): Path<String>,
) -> AppResult<Json<ApiResponse<DeleteShareResponse>>> {
    if !state.share_rate_limiter.check_and_record(
        &format!("share_delete:user:{}", auth.user_id),
        Duration::from_secs(60),
        SHARE_DELETE_RATE_LIMIT_PER_MIN,
    ) {
        tracing::warn!(
            event = "share.delete.rate_limited",
            user_id = %auth.user_id,
            "Share deletion rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "分享撤销过于频繁，请稍后再试".to_string(),
        ));
    }

    let code = raw_code.trim().to_ascii_uppercase();
    if !is_valid_share_code(&code) {
        return Err(AppError::NotFound("分享码不存在或已过期".to_string()));
    }

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    let existing: Option<(Option<String>, String)> =
        sqlx::query_as("SELECT owner_user_id, expires_at FROM shares WHERE code = ?1 LIMIT 1")
            .bind(&code)
            .fetch_optional(&mut *tx)
            .await?;

    let now_str = db::utc_now_rfc3339();
    let Some((owner_user_id, expires_at)) = existing else {
        let _ = tx.rollback().await;
        return Err(AppError::NotFound("分享码不存在或已过期".to_string()));
    };
    if expires_at <= now_str {
        let _ = tx.rollback().await;
        return Err(AppError::NotFound("分享码不存在或已过期".to_string()));
    }
    if owner_user_id.as_deref() != Some(auth.user_id.as_str()) {
        let _ = tx.rollback().await;
        return Err(AppError::Forbidden(
            "无权撤销他人或匿名创建的分享码".to_string(),
        ));
    }

    sqlx::query("DELETE FROM shares WHERE code = ?1 AND owner_user_id = ?2")
        .bind(&code)
        .bind(&auth.user_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    Ok(ApiResponse::ok(DeleteShareResponse {
        deleted: true,
        code,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{NoteItem, ShardedRateLimiter, TodoItem, WeatherCoords};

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
        cfg.widget_data.weather_coords = Some(WeatherCoords {
            lat: 39.9042,
            lon: 116.4074,
        });
        cfg.extra = Some(serde_json::json!({
            "schemaRev": 2,
            "privateToken": "secret-123",
            "nestedState": { "apiKey": "sk-1234" }
        }));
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
            due_date: None,
            created_at: "2026-12-08T00:00:00Z".to_string(),
        }];

        let mut keep_notes = cfg.clone();
        sanitize_shared_config(&mut keep_notes, true);
        assert!(
            keep_notes.search_history.is_empty(),
            "searchHistory must always be stripped"
        );
        assert!(
            keep_notes.widget_data.weather_coords.is_none(),
            "weatherCoords must always be stripped"
        );
        assert_eq!(
            keep_notes.extra,
            Some(serde_json::json!({ "schemaRev": 2 }))
        );
        assert_eq!(keep_notes.widget_data.notes.len(), 1);
        assert_eq!(keep_notes.widget_data.todos.len(), 1);

        sanitize_shared_config(&mut cfg, false);
        assert!(cfg.search_history.is_empty());
        assert!(cfg.widget_data.weather_coords.is_none());
        assert_eq!(cfg.extra, Some(serde_json::json!({ "schemaRev": 2 })));
        assert!(cfg.widget_data.notes.is_empty());
        assert!(cfg.widget_data.todos.is_empty());
    }

    #[test]
    fn share_rate_limiter_enforces_10_per_window() {
        let limiter = ShardedRateLimiter::default();
        for _ in 0..10 {
            assert!(limiter.check_and_record("share:1.2.3.4", Duration::from_secs(3600), 10));
        }
        assert!(!limiter.check_and_record("share:1.2.3.4", Duration::from_secs(3600), 10));
        // Another IP is independent
        assert!(limiter.check_and_record("share:5.6.7.8", Duration::from_secs(3600), 10));
    }
}
