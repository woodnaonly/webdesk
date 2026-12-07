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
use url::Url;

use crate::{
    crypto,
    error::{AppError, AppResult},
    middleware::auth::{AuthUser, OptionalAuthUser},
    models::{
        AiCloudSettings, AiUserSettingsRow, ApiResponse, AppState, UpdateAiSettingsRequest,
    },
    routes::directory::validate_public_http_url,
};

const DEFAULT_AI_BASE_URL: &str = "https://api.openai.com/v1";
const DEFAULT_AI_MODEL: &str = "gpt-4o-mini";
const AI_REQUEST_TIMEOUT_SECS: u64 = 120;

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
    Json(req): Json<UpdateAiSettingsRequest>,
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
            (Some(ciphertext), Some(nonce), Some(masked))
        } else if let Some(prev) = existing {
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

    Ok(ApiResponse::ok(AiCloudSettings {
        sync_enabled: req.sync_enabled,
        base_url,
        model,
        has_cloud_key: api_key_encrypted.as_deref().is_some_and(|s| !s.is_empty()),
        masked_api_key: api_key_masked,
        updated_at: Some(updated_at),
    }))
}

async fn delete_ai_settings(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> AppResult<Json<ApiResponse<DeletedResponse>>> {
    sqlx::query("DELETE FROM ai_user_settings WHERE user_id = ?1")
        .bind(&auth.user_id)
        .execute(&state.db)
        .await?;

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
    Json(req): Json<AiChatRequest>,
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

        let decrypted_key =
            crypto::decrypt_secret(&enc, &nonce, &state.config.encryption_key)?;

        let resolved_base_url = req
            .base_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or(row.base_url);

        let resolved_model = req
            .model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or(row.model);

        (resolved_base_url, decrypted_key, resolved_model)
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

    if api_key.is_empty() && !is_local {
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
        .http_client
        .post(&endpoint)
        .timeout(Duration::from_secs(AI_REQUEST_TIMEOUT_SECS))
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .json(&payload);

    if !api_key.is_empty() {
        request_builder = request_builder.bearer_auth(&api_key);
    }

    let upstream = request_builder.send().await.map_err(|err| {
        tracing::warn!(endpoint = %endpoint, error = %err, "AI upstream request failed");
        AppError::BadGateway(format!("无法连接 AI 上游服务: {err}"))
    })?;

    let status = upstream.status();
    if !status.is_success() {
        let body_text = upstream.text().await.unwrap_or_default();
        let snippet = extract_upstream_error_message(&body_text);
        tracing::warn!(
            endpoint = %endpoint,
            upstream_status = status.as_u16(),
            "AI upstream returned non-2xx status"
        );
        return Err(AppError::BadGateway(format!(
            "AI 上游服务返回错误 ({}): {}",
            status.as_u16(),
            snippet
        )));
    }

    if stream_enabled {
        let stream = upstream
            .bytes_stream()
            .map(|chunk| chunk.map_err(|e| std::io::Error::other(e.to_string())));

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

    let body: Value = upstream.json().await.map_err(|err| {
        AppError::BadGateway(format!("AI 上游响应 JSON 解析失败: {err}"))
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

    if is_local_host(&parsed) {
        if allow_local {
            return Ok(parsed);
        }
        return Err(AppError::BadRequest(
            "当前服务器禁止访问本机 AI 接口".to_string(),
        ));
    }

    validate_public_http_url(&parsed)?;
    Ok(parsed)
}

fn is_local_host(url: &Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    let h = host.trim_matches(['[', ']']).to_ascii_lowercase();
    h == "localhost" || h == "127.0.0.1" || h == "::1" || h.ends_with(".localhost")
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
