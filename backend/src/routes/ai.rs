use std::{sync::Arc, time::Duration};

use axum::{
    body::Body,
    extract::State,
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use chrono::Utc;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio_stream::StreamExt as TokioStreamExt;
use url::Url;

use crate::{
    crypto,
    error::{AppError, AppJson, AppResult},
    middleware::auth::{AuthUser, OptionalAuthUser},
    models::{
        AiCloudSettings, AiUserSettingsRow, ApiResponse, AppState, UpdateAiSettingsRequest,
    },
    net_guard::{classify_ssrf_or_dns_error, validate_http_url_with_policy},
};

const DEFAULT_AI_BASE_URL: &str = "https://api.openai.com/v1";
const DEFAULT_AI_MODEL: &str = "gpt-4o-mini";
const AI_FIRST_RESPONSE_TIMEOUT_SECS: u64 = 60;
const AI_NON_STREAM_TIMEOUT_SECS: u64 = 120;
const AI_STREAM_CHUNK_IDLE_TIMEOUT_SECS: u64 = 60;
const MAX_AI_RESPONSE_BYTES: usize = 2 * 1024 * 1024; // 2 MB cap for non-streaming & error payloads

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/ai/settings",
            get(get_ai_settings)
                .put(update_ai_settings)
                .delete(delete_ai_settings),
        )
        .route("/ai/chat", post(ai_chat_proxy))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DeletedResponse {
    deleted: bool,
}

fn normalized_url_origin(url: &Url) -> (String, String, Option<u16>) {
    (
        url.scheme().to_ascii_lowercase(),
        url.host_str()
            .unwrap_or_default()
            .trim_matches(['[', ']'])
            .to_ascii_lowercase(),
        url.port_or_known_default(),
    )
}

fn same_url_origin(a: &str, b: &str) -> bool {
    match (Url::parse(a), Url::parse(b)) {
        (Ok(ua), Ok(ub)) => normalized_url_origin(&ua) == normalized_url_origin(&ub),
        _ => false,
    }
}

async fn get_ai_settings(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> AppResult<Json<ApiResponse<AiCloudSettings>>> {
    let row: Option<AiUserSettingsRow> = sqlx::query_as(
        r#"
        SELECT user_id, sync_enabled, base_url, model,
               api_key_encrypted, api_key_nonce, api_key_masked, updated_at
        FROM ai_user_settings
        WHERE user_id = ?1
        "#,
    )
    .bind(&auth.user_id)
    .fetch_optional(&state.db)
    .await?;

    let resp = match row {
        Some(r) => AiCloudSettings {
            sync_enabled: r.sync_enabled != 0,
            base_url: r.base_url,
            model: r.model,
            has_cloud_key: r
                .api_key_encrypted
                .as_deref()
                .is_some_and(|s| !s.is_empty()),
            masked_api_key: r.api_key_masked,
            updated_at: Some(r.updated_at),
        },
        None => AiCloudSettings {
            sync_enabled: false,
            base_url: DEFAULT_AI_BASE_URL.to_string(),
            model: DEFAULT_AI_MODEL.to_string(),
            has_cloud_key: false,
            masked_api_key: None,
            updated_at: None,
        },
    };

    Ok(ApiResponse::ok(resp))
}

async fn update_ai_settings(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    AppJson(req): AppJson<UpdateAiSettingsRequest>,
) -> AppResult<Json<ApiResponse<AiCloudSettings>>> {
    let base_url = req.base_url.trim().to_string();
    let base_url = if base_url.is_empty() {
        DEFAULT_AI_BASE_URL.to_string()
    } else {
        base_url
    };
    validate_ai_base_url(&base_url, state.config.ai_allow_local_base_url)?;

    let model = req.model.trim().to_string();
    if model.is_empty() {
        return Err(AppError::BadRequest("模型名称不能为空".to_string()));
    }

    let existing: Option<AiUserSettingsRow> = sqlx::query_as(
        r#"
        SELECT user_id, sync_enabled, base_url, model,
               api_key_encrypted, api_key_nonce, api_key_masked, updated_at
        FROM ai_user_settings
        WHERE user_id = ?1
        "#,
    )
    .bind(&auth.user_id)
    .fetch_optional(&state.db)
    .await?;

    let had_existing_key = existing
        .as_ref()
        .and_then(|r| r.api_key_encrypted.as_deref())
        .is_some_and(|s| !s.is_empty());
    let mut key_action = "unchanged";

    let (api_key_encrypted, api_key_nonce, api_key_masked) = if req.sync_enabled {
        let provided_key = req
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        if let Some(raw_key) = provided_key {
            let (ciphertext, nonce) =
                crypto::encrypt_secret(raw_key, &state.config.encryption_key)?;
            let masked = crypto::mask_api_key(raw_key);
            key_action = "updated";
            (Some(ciphertext), Some(nonce), Some(masked))
        } else if let Some(prev) = existing {
            let prev_has_key = prev
                .api_key_encrypted
                .as_deref()
                .is_some_and(|s| !s.is_empty());
            if prev_has_key && !same_url_origin(&base_url, &prev.base_url) {
                tracing::warn!(
                    event = "ai.cloud_key.baseurl_change_rejected",
                    user_id = %auth.user_id,
                    username = %auth.username,
                    stored_base_url = %prev.base_url,
                    requested_base_url = %base_url,
                    "Rejected AI baseUrl origin change without re-submitting API key"
                );
                return Err(AppError::BadRequest(
                    "更改 AI 接口地址需重新提交 API Key".to_string(),
                ));
            }
            (
                prev.api_key_encrypted,
                prev.api_key_nonce,
                prev.api_key_masked,
            )
        } else {
            (None, None, None)
        }
    } else {
        // When sync is disabled, wipe stored encrypted key material
        if had_existing_key {
            key_action = "cleared";
        }
        (None, None, None)
    };

    let updated_at = Utc::now().to_rfc3339();
    let sync_flag: i64 = if req.sync_enabled { 1 } else { 0 };

    sqlx::query(
        r#"
        INSERT INTO ai_user_settings
            (user_id, sync_enabled, base_url, model, api_key_encrypted, api_key_nonce, api_key_masked, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
        ON CONFLICT(user_id) DO UPDATE SET
            sync_enabled = excluded.sync_enabled,
            base_url = excluded.base_url,
            model = excluded.model,
            api_key_encrypted = excluded.api_key_encrypted,
            api_key_nonce = excluded.api_key_nonce,
            api_key_masked = excluded.api_key_masked,
            updated_at = excluded.updated_at
        "#,
    )
    .bind(&auth.user_id)
    .bind(sync_flag)
    .bind(&base_url)
    .bind(&model)
    .bind(&api_key_encrypted)
    .bind(&api_key_nonce)
    .bind(&api_key_masked)
    .bind(&updated_at)
    .execute(&state.db)
    .await?;

    let has_cloud_key = api_key_encrypted.as_deref().is_some_and(|s| !s.is_empty());
    match key_action {
        "updated" => {
            tracing::info!(
                event = "ai.cloud_key.updated",
                user_id = %auth.user_id,
                username = %auth.username,
                base_url = %base_url,
                model = %model,
                "User updated encrypted cloud AI API key"
            );
        }
        "cleared" => {
            tracing::info!(
                event = "ai.cloud_key.cleared",
                user_id = %auth.user_id,
                username = %auth.username,
                reason = "sync_disabled",
                "User cleared stored encrypted cloud AI API key"
            );
        }
        _ => {
            tracing::info!(
                event = "ai.settings.updated",
                user_id = %auth.user_id,
                username = %auth.username,
                sync_enabled = req.sync_enabled,
                has_cloud_key = has_cloud_key,
                base_url = %base_url,
                model = %model,
                "User updated cloud AI settings"
            );
        }
    }

    Ok(ApiResponse::ok(AiCloudSettings {
        sync_enabled: req.sync_enabled,
        base_url,
        model,
        has_cloud_key,
        masked_api_key: api_key_masked,
        updated_at: Some(updated_at),
    }))
}

async fn delete_ai_settings(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> AppResult<Json<ApiResponse<DeletedResponse>>> {
    let result = sqlx::query("DELETE FROM ai_user_settings WHERE user_id = ?1")
        .bind(&auth.user_id)
        .execute(&state.db)
        .await?;

    tracing::info!(
        event = "ai.cloud_key.deleted",
        user_id = %auth.user_id,
        username = %auth.username,
        rows_removed = result.rows_affected(),
        "User deleted cloud AI settings and encrypted API key"
    );

    Ok(ApiResponse::ok(DeletedResponse { deleted: true }))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiMessage {
    role: String,
    content: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiChatRequest {
    #[serde(default)]
    base_url: Option<String>,
    #[serde(default)]
    api_key: Option<String>,
    #[serde(default)]
    model: Option<String>,
    messages: Vec<AiMessage>,
    #[serde(default)]
    temperature: Option<f64>,
    #[serde(default)]
    stream: Option<bool>,
    #[serde(default)]
    use_cloud_key: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AiChatUsage {
    #[serde(skip_serializing_if = "Option::is_none")]
    prompt_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    completion_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    total_tokens: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AiChatResponse {
    content: String,
    model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    usage: Option<AiChatUsage>,
}

async fn ai_chat_proxy(
    State(state): State<Arc<AppState>>,
    OptionalAuthUser(maybe_user): OptionalAuthUser,
    AppJson(req): AppJson<AiChatRequest>,
) -> AppResult<Response> {
    if req.messages.is_empty() {
        return Err(AppError::BadRequest("messages 不能为空".to_string()));
    }

    let use_cloud_key = req.use_cloud_key.unwrap_or(false);
    let stream_enabled = req.stream.unwrap_or(true);

    let (base_url, api_key, model) = if use_cloud_key {
        let user = maybe_user.ok_or_else(|| {
            AppError::Unauthorized("使用云端加密 API Key 需要先登录".to_string())
        })?;

        let row: Option<AiUserSettingsRow> = sqlx::query_as(
            r#"
            SELECT user_id, sync_enabled, base_url, model,
                   api_key_encrypted, api_key_nonce, api_key_masked, updated_at
            FROM ai_user_settings
            WHERE user_id = ?1
            "#,
        )
        .bind(&user.user_id)
        .fetch_optional(&state.db)
        .await?;

        let row = row.ok_or_else(|| {
            AppError::BadRequest("尚未保存云端 AI 配置，请先在设置中配置".to_string())
        })?;

        if row.sync_enabled == 0 {
            return Err(AppError::BadRequest(
                "云端 AI 密钥同步未开启".to_string(),
            ));
        }

        let (enc, nonce) = match (row.api_key_encrypted, row.api_key_nonce) {
            (Some(c), Some(n)) if !c.is_empty() && !n.is_empty() => (c, n),
            _ => {
                return Err(AppError::BadRequest(
                    "云端未存储加密 API Key，请重新配置".to_string(),
                ))
            }
        };

        // P0-1: Prevent credential exfiltration — NEVER allow req.base_url to override row.base_url!
        if let Some(req_base) = req.base_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if !same_url_origin(req_base, &row.base_url) {
                tracing::warn!(
                    event = "ai.cloud_key.baseurl_override_blocked",
                    user_id = %user.user_id,
                    username = %user.username,
                    stored_base_url = %row.base_url,
                    requested_base_url = %req_base,
                    "Blocked cross-origin baseUrl override attempt while using cloud AI key"
                );
                return Err(AppError::BadRequest(
                    "更改 AI 接口地址需重新提交 API Key".to_string(),
                ));
            }
        }

        let decrypted_key =
            crypto::decrypt_secret(&enc, &nonce, &state.config.encryption_key)?;

        let resolved_model = req
            .model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or(row.model);

        // Always enforce stored `row.base_url` when `use_cloud_key == true`
        (row.base_url, decrypted_key, resolved_model)
    } else {
        let resolved_base_url = req
            .base_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_AI_BASE_URL)
            .to_string();

        let resolved_model = req
            .model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_AI_MODEL)
            .to_string();

        let resolved_key = req
            .api_key
            .as_deref()
            .map(str::trim)
            .unwrap_or("")
            .to_string();

        (resolved_base_url, resolved_key, resolved_model)
    };

    let parsed_base = validate_ai_base_url(&base_url, state.config.ai_allow_local_base_url)?;
    let is_local = is_local_host(&parsed_base);

    if api_key.is_empty() && !(is_local && state.config.ai_allow_local_base_url) {
        return Err(AppError::BadRequest(
            "请提供有效的 API Key 或开启云端密钥".to_string(),
        ));
    }

    let endpoint = normalize_chat_completions_url(&parsed_base);

    let mut payload = json!({
        "model": model,
        "messages": req.messages,
        "stream": stream_enabled,
    });
    if let Some(temp) = req.temperature {
        if temp.is_finite() {
            payload["temperature"] = json!(temp.clamp(0.0, 2.0));
        }
    }

    let mut request_builder = state
        .ai_http_client
        .post(&endpoint)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .json(&payload);

    if !stream_enabled {
        request_builder =
            request_builder.timeout(Duration::from_secs(AI_NON_STREAM_TIMEOUT_SECS));
    }

    if !api_key.is_empty() {
        request_builder = request_builder.bearer_auth(&api_key);
    }

    let send_future = request_builder.send();
    let upstream = match tokio::time::timeout(
        Duration::from_secs(if stream_enabled {
            AI_FIRST_RESPONSE_TIMEOUT_SECS
        } else {
            AI_NON_STREAM_TIMEOUT_SECS
        }),
        send_future,
    )
    .await
    {
        Ok(Ok(resp)) => resp,
        Ok(Err(err)) => {
            if let Some(ssrf_err) = classify_ssrf_or_dns_error(&err) {
                return Err(ssrf_err);
            }
            return Err(AppError::BadGateway(format!(
                "AI upstream connection failed ({endpoint}): {err}"
            )));
        }
        Err(_) => {
            return Err(AppError::BadGateway(format!(
                "AI upstream response timed out ({endpoint})"
            )));
        }
    };

    let status = upstream.status();
    if !status.is_success() {
        let err_bytes =
            read_response_bytes_capped(upstream, MAX_AI_RESPONSE_BYTES, true).await?;
        let body_text = String::from_utf8_lossy(&err_bytes);
        let snippet = extract_upstream_error_message(&body_text);
        return Err(AppError::BadGateway(format!(
            "AI upstream non-2xx status {} ({endpoint}): {snippet}",
            status.as_u16()
        )));
    }

    if stream_enabled {
        // Connect timeout (15s on client) + per-chunk idle timeout (60s) so long reasoning isn't hard-cut at 120s
        let timed_stream = TokioStreamExt::timeout(
            upstream.bytes_stream(),
            Duration::from_secs(AI_STREAM_CHUNK_IDLE_TIMEOUT_SECS),
        );
        let stream = StreamExt::map(timed_stream, |item| match item {
            Ok(Ok(bytes)) => Ok(bytes),
            Ok(Err(err)) => Err(std::io::Error::other(err.to_string())),
            Err(_elapsed) => Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "AI stream chunk idle timeout (60s)",
            )),
        });

        let mut response = Response::new(Body::from_stream(stream));
        *response.status_mut() = StatusCode::OK;
        response.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/event-stream; charset=utf-8"),
        );
        response.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-cache"),
        );
        response.headers_mut().insert(
            header::HeaderName::from_static("x-accel-buffering"),
            HeaderValue::from_static("no"),
        );
        return Ok(response);
    }

    let raw_bytes =
        read_response_bytes_capped(upstream, MAX_AI_RESPONSE_BYTES, false).await?;
    let body: Value = serde_json::from_slice(&raw_bytes).map_err(|err| {
        AppError::BadGateway(format!("AI upstream invalid JSON ({endpoint}): {err}"))
    })?;

    let content = body
        .get("choices")
        .and_then(|c| c.as_array())
        .and_then(|arr| arr.first())
        .and_then(|choice| choice.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let resp_model = body
        .get("model")
        .and_then(|v| v.as_str())
        .unwrap_or(&model)
        .to_string();

    let usage = body.get("usage").map(|u| AiChatUsage {
        prompt_tokens: u.get("prompt_tokens").and_then(|v| v.as_u64()),
        completion_tokens: u.get("completion_tokens").and_then(|v| v.as_u64()),
        total_tokens: u.get("total_tokens").and_then(|v| v.as_u64()),
    });

    Ok(ApiResponse::ok(AiChatResponse {
        content,
        model: resp_model,
        usage,
    })
    .into_response())
}

async fn read_response_bytes_capped(
    mut resp: reqwest::Response,
    max_bytes: usize,
    truncate_on_overflow: bool,
) -> AppResult<Vec<u8>> {
    if !truncate_on_overflow {
        if let Some(len) = resp.content_length() {
            if len > max_bytes as u64 {
                return Err(AppError::BadGateway(format!(
                    "AI upstream Content-Length {len} exceeds {max_bytes} limit"
                )));
            }
        }
    }

    let mut buf = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| AppError::BadGateway(format!("AI upstream read chunk error: {e}")))?
    {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            if truncate_on_overflow {
                let remaining = max_bytes.saturating_sub(buf.len());
                buf.extend_from_slice(&chunk[..remaining]);
                break;
            }
            return Err(AppError::BadGateway(format!(
                "AI upstream response exceeded {max_bytes} byte limit"
            )));
        }
        buf.extend_from_slice(&chunk);
    }

    Ok(buf)
}

fn validate_ai_base_url(raw: &str, allow_local: bool) -> AppResult<Url> {
    let parsed = Url::parse(raw)
        .map_err(|_| AppError::BadRequest("无效的 AI Base URL".to_string()))?;

    match parsed.scheme() {
        "http" | "https" => {}
        _ => {
            return Err(AppError::BadRequest(
                "AI Base URL 仅支持 http:// 或 https://".to_string(),
            ))
        }
    }

    if is_local_host(&parsed) && !allow_local {
        return Err(AppError::BadRequest(
            "当前服务器禁止访问本机 AI 接口".to_string(),
        ));
    }

    validate_http_url_with_policy(&parsed, allow_local)?;
    Ok(parsed)
}

fn is_local_host(url: &Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    let h = host.trim_matches(['[', ']']).to_ascii_lowercase();
    h == "localhost"
        || h == "127.0.0.1"
        || h == "::1"
        || h.ends_with(".localhost")
        || h.parse::<std::net::IpAddr>()
            .map(|ip| ip.is_loopback())
            .unwrap_or(false)
}

fn normalize_chat_completions_url(base: &Url) -> String {
    let trimmed = base.as_str().trim_end_matches('/');
    if trimmed.ends_with("/chat/completions") {
        return trimmed.to_string();
    }
    let path = base.path().trim_matches('/');
    if path.is_empty() {
        format!("{trimmed}/v1/chat/completions")
    } else {
        format!("{trimmed}/chat/completions")
    }
}

fn extract_upstream_error_message(raw: &str) -> String {
    if let Ok(val) = serde_json::from_str::<Value>(raw) {
        if let Some(msg) = val
            .get("error")
            .and_then(|e| e.get("message"))
            .and_then(|m| m.as_str())
        {
            return msg.chars().take(300).collect();
        }
        if let Some(msg) = val.get("message").and_then(|m| m.as_str()) {
            return msg.chars().take(300).collect();
        }
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        "上游服务未返回详细错误信息".to_string()
    } else {
        trimmed.chars().take(300).collect()
    }
}
