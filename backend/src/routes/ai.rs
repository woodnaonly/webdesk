use std::{
    sync::{atomic::Ordering, Arc},
    time::Duration,
};

use axum::{
    body::Body,
    extract::State,
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use zeroize::Zeroizing;

use crate::{
    crypto, db,
    error::{AppError, AppJson, AppResult},
    middleware::{
        auth::{AuthUser, OptionalAuthUser},
        ClientIp,
    },
    models::{
        AiCloudSettings, AiStreamLease, AiUserSettingsRow, ApiResponse, AppState,
        UpdateAiSettingsRequest,
    },
    net_guard::classify_ssrf_or_dns_error,
};

mod helpers;
use helpers::{
    extract_upstream_error_message, is_allowed_local_host, read_response_bytes_capped,
    same_url_origin, validate_ai_base_url, validate_ai_chat_messages, AiMessage,
    MAX_AI_API_KEY_BYTES,
};
pub use helpers::{normalize_chat_completions_url, redact_ai_secrets, redact_ai_secrets_with_key};

const DEFAULT_AI_BASE_URL: &str = "https://api.openai.com/v1";
const DEFAULT_AI_MODEL: &str = "gpt-4o-mini";
const AI_SETTINGS_WRITE_RATE_LIMIT_PER_MIN: usize = 60;
const AI_FIRST_RESPONSE_TIMEOUT_SECS: u64 = 60;
const AI_NON_STREAM_TIMEOUT_SECS: u64 = 120;
const AI_ERROR_BODY_TIMEOUT_SECS: u64 = 15;
const AI_ERROR_BODY_MAX_BYTES: usize = 64 * 1024;
const AI_STREAM_CHUNK_IDLE_TIMEOUT_SECS: u64 = 60;
const AI_STREAM_MAX_DURATION_SECS: u64 = 600;
const MAX_AI_RESPONSE_BYTES: usize = 2 * 1024 * 1024; // 2 MB cap for non-streaming payloads
const MAX_AI_STREAM_BYTES: usize = 8 * 1024 * 1024; // 8 MB cumulative cap for SSE streaming responses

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
    .fetch_optional(&state.read_db)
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
    if !state.write_rate_limiter.check_and_record(
        &format!("ai_settings_write:user:{}", auth.user_id),
        Duration::from_secs(60),
        AI_SETTINGS_WRITE_RATE_LIMIT_PER_MIN,
    ) {
        tracing::warn!(
            event = "ai.settings.rate_limited",
            user_id = %auth.user_id,
            "AI settings write rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "AI 配置修改过于频繁，请稍后再试".to_string(),
        ));
    }

    let base_url = req.base_url.trim().to_string();
    let base_url = if base_url.is_empty() {
        DEFAULT_AI_BASE_URL.to_string()
    } else {
        base_url
    };
    validate_ai_base_url(
        &base_url,
        state.config.ai_allow_local_base_url,
        &state.config.ai_allowed_local_ports,
        &state.config.ai_allowed_local_hosts,
    )?;

    let model = req.model.trim().to_string();
    if model.is_empty() {
        return Err(AppError::BadRequest("模型名称不能为空".to_string()));
    }
    if model.chars().count() > 256 {
        return Err(AppError::BadRequest(
            "模型名称长度不能超过 256 字符".to_string(),
        ));
    }

    let submitted_key = req
        .api_key
        .map(|raw| Zeroizing::new(raw.trim().to_string()))
        .filter(|s| !s.is_empty());
    if let Some(ref key) = submitted_key {
        if key.len() > MAX_AI_API_KEY_BYTES {
            return Err(AppError::BadRequest(format!(
                "API Key 长度不能超过 {MAX_AI_API_KEY_BYTES} 字节"
            )));
        }
    }

    let provided_key_encrypted = if req.sync_enabled {
        submitted_key
            .as_ref()
            .map(|raw_key| {
                let (ciphertext, nonce) = crypto::encrypt_secret_with_aad(
                    raw_key.as_str(),
                    &state.config.encryption_key,
                    auth.user_id.as_bytes(),
                )?;
                let masked = crypto::mask_api_key(raw_key.as_str());
                Ok::<_, AppError>((ciphertext, nonce, masked))
            })
            .transpose()?
    } else {
        None
    };

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let existing: Option<AiUserSettingsRow> = sqlx::query_as(
        r#"
        SELECT user_id, sync_enabled, base_url, model,
               api_key_encrypted, api_key_nonce, api_key_masked, updated_at
        FROM ai_user_settings
        WHERE user_id = ?1
        "#,
    )
    .bind(&auth.user_id)
    .fetch_optional(&mut *tx)
    .await?;

    let had_existing_key = existing
        .as_ref()
        .and_then(|r| r.api_key_encrypted.as_deref())
        .is_some_and(|s| !s.is_empty());
    let mut key_action = "unchanged";

    let (api_key_encrypted, api_key_nonce, api_key_masked) = if req.sync_enabled {
        if let Some((ciphertext, nonce, masked)) = provided_key_encrypted {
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

    let updated_at = db::utc_now_rfc3339();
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
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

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
    if !state.write_rate_limiter.check_and_record(
        &format!("ai_settings_write:user:{}", auth.user_id),
        Duration::from_secs(60),
        AI_SETTINGS_WRITE_RATE_LIMIT_PER_MIN,
    ) {
        tracing::warn!(
            event = "ai.settings.delete.rate_limited",
            user_id = %auth.user_id,
            "AI settings delete rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "AI 配置操作过于频繁，请稍后再试".to_string(),
        ));
    }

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

async fn resolve_ai_chat_credentials(
    state: &AppState,
    maybe_user: Option<&AuthUser>,
    req: &AiChatRequest,
) -> AppResult<(String, Zeroizing<String>, String)> {
    if req.use_cloud_key.unwrap_or(false) {
        let user = maybe_user
            .ok_or_else(|| AppError::Unauthorized("使用云端加密 API Key 需要先登录".to_string()))?;

        let row: Option<AiUserSettingsRow> = sqlx::query_as(
            r#"
            SELECT user_id, sync_enabled, base_url, model,
                   api_key_encrypted, api_key_nonce, api_key_masked, updated_at
            FROM ai_user_settings
            WHERE user_id = ?1
            "#,
        )
        .bind(&user.user_id)
        .fetch_optional(&state.read_db)
        .await?;

        let row = row.ok_or_else(|| {
            AppError::BadRequest("尚未保存云端 AI 配置，请先在设置中配置".to_string())
        })?;

        if row.sync_enabled == 0 {
            return Err(AppError::BadRequest("云端 AI 密钥同步未开启".to_string()));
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
        if let Some(req_base) = req
            .base_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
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

        let (decrypted_key, needs_reencrypt) = crypto::decrypt_secret_with_aad_fallback_zeroizing(
            &enc,
            &nonce,
            &state.config.encryption_key,
            state.config.encryption_key_previous.as_deref(),
            user.user_id.as_bytes(),
        )?;

        // Transparently upgrade legacy v1 or previous-key ciphertext to current v2 AAD encryption
        if needs_reencrypt {
            if let Ok((new_ct, new_nonce)) = crypto::encrypt_secret_with_aad(
                decrypted_key.as_str(),
                &state.config.encryption_key,
                user.user_id.as_bytes(),
            ) {
                let upgraded_at = db::utc_now_rfc3339();
                let _ = sqlx::query(
                    "UPDATE ai_user_settings SET api_key_encrypted = ?1, api_key_nonce = ?2, updated_at = ?3 WHERE user_id = ?4 AND api_key_encrypted = ?5",
                )
                .bind(&new_ct)
                .bind(&new_nonce)
                .bind(&upgraded_at)
                .bind(&user.user_id)
                .bind(&enc)
                .execute(&state.db)
                .await;
            }
        }

        let resolved_model = req
            .model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or(row.model);

        // Always enforce stored `row.base_url` when `use_cloud_key == true`
        Ok((row.base_url, decrypted_key, resolved_model))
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

        let resolved_key = Zeroizing::new(
            req.api_key
                .as_deref()
                .map(str::trim)
                .unwrap_or("")
                .to_string(),
        );
        if resolved_key.len() > MAX_AI_API_KEY_BYTES {
            return Err(AppError::BadRequest(format!(
                "API Key 长度不能超过 {MAX_AI_API_KEY_BYTES} 字节"
            )));
        }

        Ok((resolved_base_url, resolved_key, resolved_model))
    }
}

fn acquire_ai_concurrency_lease(
    state: &AppState,
    maybe_user: Option<&AuthUser>,
    client_ip: &ClientIp,
    rate_subject: &str,
    stream_enabled: bool,
) -> AppResult<AiStreamLease> {
    if maybe_user.is_some() {
        state.try_acquire_authed_ai_stream().ok_or_else(|| {
            tracing::warn!(
                event = "ai.chat.stream_semaphore_exhausted",
                subject = %rate_subject,
                stream = stream_enabled,
                max_concurrent = state.config.max_concurrent_ai_streams,
                "Authenticated concurrent AI request limit reached"
            );
            AppError::too_many_requests_with_retry_after("当前并发 AI 对话请求过多，请稍后再试", 5)
        })
    } else {
        state
            .try_acquire_anon_ai_stream(&client_ip.rate_key)
            .ok_or_else(|| {
                tracing::warn!(
                    event = "ai.chat.anon_stream_semaphore_exhausted",
                    subject = %rate_subject,
                    stream = stream_enabled,
                    "Anonymous concurrent AI request limit reached (per-IP or global anon quota)"
                );
                AppError::too_many_requests_with_retry_after(
                    "当前匿名并发 AI 对话请求过多，请登录账号或稍后再试",
                    5,
                )
            })
    }
}

fn build_ai_stream_response(
    state: &AppState,
    upstream: reqwest::Response,
    concurrency_lease: AiStreamLease,
    endpoint: &str,
    api_key: Zeroizing<String>,
) -> AppResult<Response> {
    let upstream_ct = upstream
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let upstream_is_json = upstream_ct.contains("application/json");
    if !upstream_ct.contains("text/event-stream") && !upstream_is_json {
        return Err(AppError::BadGateway(format!(
            "AI upstream unexpected stream Content-Type '{upstream_ct}' ({endpoint})"
        )));
    }

    if let Some(len) = upstream.content_length() {
        if len > MAX_AI_STREAM_BYTES as u64 {
            return Err(AppError::BadGateway(format!(
                "AI upstream stream Content-Length {len} exceeds {MAX_AI_STREAM_BYTES} limit"
            )));
        }
    }

    state
        .metrics
        .ai_streams_started
        .fetch_add(1, Ordering::Relaxed);
    let metrics = Arc::clone(&state.metrics);
    let endpoint_for_log = endpoint.to_string();
    let stream_deadline =
        tokio::time::Instant::now() + Duration::from_secs(AI_STREAM_MAX_DURATION_SECS);
    let idle_timeout = Duration::from_secs(AI_STREAM_CHUNK_IDLE_TIMEOUT_SECS);
    let raw_stream = upstream.bytes_stream();

    let stream = futures_util::stream::unfold(
        (
            raw_stream,
            Some(concurrency_lease),
            0usize,
            stream_deadline,
            false,
            metrics,
            endpoint_for_log,
            api_key,
        ),
        move |(
            mut inner,
            mut permit,
            mut cumulative_bytes,
            deadline,
            terminated,
            metrics,
            endpoint_log,
            key_secret,
        )| async move {
            if terminated {
                drop(permit.take());
                return None;
            }

            let now = tokio::time::Instant::now();
            if now >= deadline {
                drop(permit.take());
                metrics.ai_stream_errors.fetch_add(1, Ordering::Relaxed);
                tracing::warn!(
                    event = "ai.chat.stream_terminated",
                    reason = "max_duration_exceeded",
                    endpoint = %endpoint_log,
                    cumulative_bytes,
                    "AI stream exceeded max total duration (600s)"
                );
                return Some((
                    Err(std::io::Error::new(
                        std::io::ErrorKind::TimedOut,
                        "AI stream exceeded max total duration (600s)",
                    )),
                    (
                        inner,
                        permit,
                        cumulative_bytes,
                        deadline,
                        true,
                        metrics,
                        endpoint_log,
                        key_secret,
                    ),
                ));
            }

            let wait_dur = (deadline - now).min(idle_timeout);
            match tokio::time::timeout(wait_dur, inner.next()).await {
                Ok(Some(Ok(bytes))) => {
                    cumulative_bytes = cumulative_bytes.saturating_add(bytes.len());
                    if cumulative_bytes > MAX_AI_STREAM_BYTES {
                        drop(permit.take());
                        metrics.ai_stream_errors.fetch_add(1, Ordering::Relaxed);
                        tracing::warn!(
                            event = "ai.chat.stream_terminated",
                            reason = "max_bytes_exceeded",
                            endpoint = %endpoint_log,
                            cumulative_bytes,
                            limit_bytes = MAX_AI_STREAM_BYTES,
                            "AI stream exceeded maximum cumulative byte limit (8MB)"
                        );
                        return Some((
                            Err(std::io::Error::new(
                                std::io::ErrorKind::InvalidData,
                                "AI stream exceeded maximum cumulative byte limit (8MB)",
                            )),
                            (
                                inner,
                                permit,
                                cumulative_bytes,
                                deadline,
                                true,
                                metrics,
                                endpoint_log,
                                key_secret,
                            ),
                        ));
                    }
                    Some((
                        Ok(bytes),
                        (
                            inner,
                            permit,
                            cumulative_bytes,
                            deadline,
                            false,
                            metrics,
                            endpoint_log,
                            key_secret,
                        ),
                    ))
                }
                Ok(Some(Err(err))) => {
                    drop(permit.take());
                    metrics.ai_stream_errors.fetch_add(1, Ordering::Relaxed);
                    let safe_err =
                        redact_ai_secrets_with_key(&err.to_string(), key_secret.as_str());
                    tracing::warn!(
                        event = "ai.chat.stream_terminated",
                        reason = "upstream_chunk_error",
                        endpoint = %endpoint_log,
                        error = %safe_err,
                        "AI upstream stream aborted with error"
                    );
                    Some((
                        Err(std::io::Error::other(safe_err)),
                        (
                            inner,
                            permit,
                            cumulative_bytes,
                            deadline,
                            true,
                            metrics,
                            endpoint_log,
                            key_secret,
                        ),
                    ))
                }
                Ok(None) => {
                    drop(permit.take());
                    None
                }
                Err(_elapsed) => {
                    drop(permit.take());
                    metrics.ai_stream_errors.fetch_add(1, Ordering::Relaxed);
                    let (reason, msg) = if tokio::time::Instant::now() >= deadline {
                        (
                            "max_duration_exceeded",
                            "AI stream exceeded max total duration (600s)",
                        )
                    } else {
                        ("chunk_idle_timeout", "AI stream chunk idle timeout (60s)")
                    };
                    tracing::warn!(
                        event = "ai.chat.stream_terminated",
                        reason,
                        endpoint = %endpoint_log,
                        cumulative_bytes,
                        "{msg}"
                    );
                    Some((
                        Err(std::io::Error::new(std::io::ErrorKind::TimedOut, msg)),
                        (
                            inner,
                            permit,
                            cumulative_bytes,
                            deadline,
                            true,
                            metrics,
                            endpoint_log,
                            key_secret,
                        ),
                    ))
                }
            }
        },
    );

    let mut response = Response::new(Body::from_stream(stream));
    *response.status_mut() = StatusCode::OK;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        if upstream_is_json {
            HeaderValue::from_static("application/json; charset=utf-8")
        } else {
            HeaderValue::from_static("text/event-stream; charset=utf-8")
        },
    );
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    response.headers_mut().insert(
        header::HeaderName::from_static("x-accel-buffering"),
        HeaderValue::from_static("no"),
    );
    Ok(response)
}

async fn parse_ai_non_stream_response(
    upstream: reqwest::Response,
    concurrency_lease: AiStreamLease,
    endpoint: &str,
    default_model: &str,
    api_key: &str,
) -> AppResult<Response> {
    let raw_bytes = read_response_bytes_capped(upstream, MAX_AI_RESPONSE_BYTES, false).await?;
    drop(concurrency_lease);

    let body: Value = serde_json::from_slice(&raw_bytes).map_err(|err| {
        let safe_err = redact_ai_secrets_with_key(&err.to_string(), api_key);
        AppError::BadGateway(format!("AI upstream invalid JSON ({endpoint}): {safe_err}"))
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
        .unwrap_or(default_model)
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

async fn ai_chat_proxy(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    OptionalAuthUser(maybe_user): OptionalAuthUser,
    AppJson(req): AppJson<AiChatRequest>,
) -> AppResult<Response> {
    if state.config.ai_require_auth_for_proxy && maybe_user.is_none() {
        tracing::warn!(
            event = "ai.chat.auth_required_rejected",
            "Rejected unauthenticated AI chat proxy request (AI_REQUIRE_AUTH_FOR_PROXY=true)"
        );
        return Err(AppError::Unauthorized(
            "当前服务器已开启 AI 代理鉴权保护，请先登录账号".to_string(),
        ));
    }

    let rate_subject = match maybe_user.as_ref() {
        Some(u) => format!("user:{}", u.user_id),
        None => format!("ip:{}", client_ip.rate_key),
    };
    if !state.ai_rate_limiter.check_and_record(
        &format!("ai_chat:{rate_subject}"),
        Duration::from_secs(60),
        state.config.ai_chat_rate_limit_per_min,
    ) {
        tracing::warn!(
            event = "ai.chat.rate_limited",
            subject = %rate_subject,
            "AI chat proxy rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "AI 请求过于频繁，请稍后再试".to_string(),
        ));
    }

    validate_ai_chat_messages(&req.messages)?;

    let stream_enabled = req.stream.unwrap_or(true);
    let (base_url, api_key, model) =
        resolve_ai_chat_credentials(&state, maybe_user.as_ref(), &req).await?;

    let parsed_base = validate_ai_base_url(
        &base_url,
        state.config.ai_allow_local_base_url,
        &state.config.ai_allowed_local_ports,
        &state.config.ai_allowed_local_hosts,
    )?;
    let endpoint = normalize_chat_completions_url(&parsed_base)?;
    let is_local = is_allowed_local_host(&parsed_base, &state.config.ai_allowed_local_hosts);

    if model.chars().count() > 256 {
        return Err(AppError::BadRequest(
            "模型名称长度不能超过 256 字符".to_string(),
        ));
    }

    // P0: Prevent unauthenticated guests from probing host loopback services even when AI_ALLOW_LOCAL_BASE_URL=true
    if is_local && state.config.ai_allow_local_base_url && maybe_user.is_none() {
        tracing::warn!(
            event = "ai.chat.local_guest_rejected",
            subject = %rate_subject,
            base_url = %parsed_base,
            "Rejected unauthenticated guest AI chat request targeting local loopback endpoint"
        );
        return Err(AppError::Unauthorized(
            "访问本机 AI 接口需要先登录账号".to_string(),
        ));
    }

    if api_key.is_empty() && !(is_local && state.config.ai_allow_local_base_url) {
        return Err(AppError::BadRequest(
            "请提供有效的 API Key 或开启云端密钥".to_string(),
        ));
    }

    // Enforce concurrency semaphore for BOTH streaming (`stream: true`) and non-streaming (`stream: false`) requests
    let concurrency_lease = acquire_ai_concurrency_lease(
        &state,
        maybe_user.as_ref(),
        &client_ip,
        &rate_subject,
        stream_enabled,
    )?;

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

    let client = if is_local && state.config.ai_allow_local_base_url && maybe_user.is_some() {
        &state.ai_local_http_client
    } else {
        &state.ai_http_client
    };

    let mut request_builder = client
        .post(&endpoint)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .json(&payload);

    if !stream_enabled {
        request_builder = request_builder.timeout(Duration::from_secs(AI_NON_STREAM_TIMEOUT_SECS));
    }

    if !api_key.is_empty() {
        request_builder = request_builder.bearer_auth(api_key.as_str());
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
            let safe_err = redact_ai_secrets_with_key(&err.to_string(), api_key.as_str());
            return Err(AppError::BadGateway(format!(
                "AI upstream connection failed ({endpoint}): {safe_err}"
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
        let err_bytes = match tokio::time::timeout(
            Duration::from_secs(AI_ERROR_BODY_TIMEOUT_SECS),
            read_response_bytes_capped(upstream, AI_ERROR_BODY_MAX_BYTES, true),
        )
        .await
        {
            Ok(Ok(bytes)) => bytes,
            Ok(Err(err)) => {
                let safe_err = redact_ai_secrets_with_key(&err.to_string(), api_key.as_str());
                return Err(AppError::BadGateway(format!(
                    "AI upstream non-2xx status {} read failed ({endpoint}): {safe_err}",
                    status.as_u16()
                )));
            }
            Err(_) => {
                return Err(AppError::BadGateway(format!(
                    "AI upstream non-2xx status {} error body timed out ({endpoint})",
                    status.as_u16()
                )));
            }
        };
        let body_text = String::from_utf8_lossy(&err_bytes);
        let snippet = extract_upstream_error_message(&body_text, api_key.as_str());
        return Err(AppError::BadGateway(format!(
            "AI upstream non-2xx status {} ({endpoint}): {snippet}",
            status.as_u16()
        )));
    }

    if stream_enabled {
        return build_ai_stream_response(&state, upstream, concurrency_lease, &endpoint, api_key);
    }

    parse_ai_non_stream_response(
        upstream,
        concurrency_lease,
        &endpoint,
        &model,
        api_key.as_str(),
    )
    .await
}
