use std::{
    sync::{atomic::Ordering, Arc},
    time::Duration,
};

use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::{
    db,
    error::{reason_codes, AppError},
    middleware::ClientIp,
    models::{ApiResponse, AppState, HealthData},
};

pub mod admin;
pub mod auth;
pub mod config;
pub mod directory;
pub mod search;
pub mod share;
pub mod upload;
pub mod wallpaper;
pub mod widgets;

const METRICS_AUTH_FAILURE_WINDOW: Duration = Duration::from_secs(60);
const METRICS_AUTH_FAILURE_LIMIT_PER_MIN: usize = 10;

#[derive(Debug, Serialize)]
struct LivezData {
    status: &'static str,
}

#[derive(Debug, Serialize)]
struct DegradedHealthResponse {
    code: i32,
    #[serde(rename = "errorCode")]
    error_code: &'static str,
    data: HealthData,
    message: &'static str,
}

/// Zero-I/O process liveness probe (`GET /api/v1/livez`) for Kubernetes `livenessProbe`.
async fn livez() -> Json<ApiResponse<LivezData>> {
    ApiResponse::ok(LivezData { status: "ok" })
}

async fn health(State(state): State<Arc<AppState>>) -> Response {
    let read_ok = !state.read_db.is_closed()
        && sqlx::query_scalar::<_, i32>("SELECT 1")
            .fetch_one(&state.read_db)
            .await
            .is_ok();

    let db_writable = read_ok && state.cached_db_writable().await;

    let upload_dir_writable = state.cached_upload_dir_writable().await;
    let healthy = db_writable && upload_dir_writable;

    let data = HealthData {
        status: if healthy { "ok" } else { "degraded" },
        version: env!("CARGO_PKG_VERSION"),
        time: db::utc_now_rfc3339(),
        db_writable,
        upload_dir_writable,
    };

    if healthy {
        (StatusCode::OK, ApiResponse::ok(data)).into_response()
    } else {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(DegradedHealthResponse {
                code: StatusCode::SERVICE_UNAVAILABLE.as_u16() as i32,
                error_code: reason_codes::SERVICE_UNAVAILABLE,
                data,
                message: "degraded",
            }),
        )
            .into_response()
    }
}

/// Fixed-length SHA-256 constant-time comparison (eliminates length timing side channels).
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let hash_a = Sha256::digest(a);
    let hash_b = Sha256::digest(b);
    let mut diff = 0u8;
    for (&x, &y) in hash_a.iter().zip(hash_b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn extract_metrics_token(headers: &HeaderMap) -> Option<&str> {
    if let Some(auth) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        let trimmed = auth.trim();
        if trimmed.len() > 7
            && trimmed
                .as_bytes()
                .get(..7)
                .is_some_and(|b| b.eq_ignore_ascii_case(b"bearer "))
        {
            let tok = trimmed[7..].trim();
            if !tok.is_empty() {
                return Some(tok);
            }
        }
    }
    headers
        .get("x-metrics-token")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

/// Optional Prometheus text exposition endpoint (`/metrics` and `/api/v1/metrics`),
/// strictly disabled (404) when `METRICS_TOKEN` is unset, Bearer/header-token gated when enabled,
/// and protected by per-IP sliding-window authentication-failure rate limiting.
pub async fn metrics_handler(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    headers: HeaderMap,
) -> Response {
    let Some(expected_token) = state.config.metrics_token.as_deref().map(String::as_str) else {
        return AppError::NotFound("接口不存在".to_string()).into_response();
    };

    let rl_key = format!("metrics_auth_fail:{}", client_ip.rate_key);
    if !state.metrics_rate_limiter.check_allowed(
        &rl_key,
        METRICS_AUTH_FAILURE_WINDOW,
        METRICS_AUTH_FAILURE_LIMIT_PER_MIN,
    ) {
        tracing::warn!(
            event = "metrics.auth.rate_limited",
            client_ip = %client_ip.raw,
            "Metrics endpoint auth-failure rate limit exceeded (429)"
        );
        return AppError::TooManyRequests("监控指标鉴权失败次数过多，请稍后再试".to_string())
            .into_response();
    }

    let authorized = extract_metrics_token(&headers)
        .is_some_and(|provided| constant_time_eq(provided.as_bytes(), expected_token.as_bytes()));
    if !authorized {
        state
            .metrics_rate_limiter
            .record_event(&rl_key, METRICS_AUTH_FAILURE_WINDOW);
        tracing::warn!(
            event = "metrics.auth.failed",
            client_ip = %client_ip.raw,
            "Metrics endpoint authentication failed (401)"
        );
        return AppError::Unauthorized("缺少或无效的监控指标令牌".to_string()).into_response();
    }

    let m = &state.metrics;
    let (l1_entries, l1_bytes) = {
        let guard = state.memory_cache.read().await;
        (guard.len(), guard.total_bytes())
    };
    let rate_limit_keys = state.auth_rate_limiter.total_keys_len()
        + state.share_rate_limiter.len()
        + state.proxy_rate_limiter.len()
        + state.search_rate_limiter.len()
        + state.widget_rate_limiter.len()
        + state.upload_rate_limiter.len()
        + state.write_rate_limiter.len()
        + state.metrics_rate_limiter.len()
        + state.admin_rate_limiter.len();
    let uptime_secs = state.started_at.elapsed().as_secs();
    let logs_dropped = crate::ops::logs_dropped_total();

    let body = format!(
        concat!(
            "# HELP webdesk_uptime_seconds Backend process uptime in seconds.\n",
            "# TYPE webdesk_uptime_seconds gauge\n",
            "webdesk_uptime_seconds {uptime}\n",
            "# HELP webdesk_http_requests_total Total HTTP requests handled.\n",
            "# TYPE webdesk_http_requests_total counter\n",
            "webdesk_http_requests_total {http_total}\n",
            "# HELP webdesk_http_requests_by_status_total HTTP requests grouped by status class.\n",
            "# TYPE webdesk_http_requests_by_status_total counter\n",
            "webdesk_http_requests_by_status_total{{class=\"2xx\"}} {http_2xx}\n",
            "webdesk_http_requests_by_status_total{{class=\"3xx\"}} {http_3xx}\n",
            "webdesk_http_requests_by_status_total{{class=\"4xx\"}} {http_4xx}\n",
            "webdesk_http_requests_by_status_total{{class=\"5xx\"}} {http_5xx}\n",
            "# HELP webdesk_http_rate_limited_total Total HTTP 429 Too Many Requests responses.\n",
            "# TYPE webdesk_http_rate_limited_total counter\n",
            "webdesk_http_rate_limited_total {http_429}\n",
            "# HELP webdesk_cache_l1_hits_total L1 in-memory cache hits.\n",
            "# TYPE webdesk_cache_l1_hits_total counter\n",
            "webdesk_cache_l1_hits_total {l1_hits}\n",
            "# HELP webdesk_cache_l1_misses_total L1 in-memory cache misses.\n",
            "# TYPE webdesk_cache_l1_misses_total counter\n",
            "webdesk_cache_l1_misses_total {l1_misses}\n",
            "# HELP webdesk_cache_l2_hits_total L2 SQLite cache hits.\n",
            "# TYPE webdesk_cache_l2_hits_total counter\n",
            "webdesk_cache_l2_hits_total {l2_hits}\n",
            "# HELP webdesk_cache_l2_misses_total L2 SQLite cache misses.\n",
            "# TYPE webdesk_cache_l2_misses_total counter\n",
            "webdesk_cache_l2_misses_total {l2_misses}\n",
            "# HELP webdesk_cache_l1_entries Current number of L1 memory cache entries.\n",
            "# TYPE webdesk_cache_l1_entries gauge\n",
            "webdesk_cache_l1_entries {l1_entries}\n",
            "# HELP webdesk_cache_l1_bytes Current estimated byte footprint of L1 memory cache.\n",
            "# TYPE webdesk_cache_l1_bytes gauge\n",
            "webdesk_cache_l1_bytes {l1_bytes}\n",
            "# HELP webdesk_sqlite_pool_connections SQLite pool connection counts.\n",
            "# TYPE webdesk_sqlite_pool_connections gauge\n",
            "webdesk_sqlite_pool_connections{{pool=\"write\",state=\"size\"}} {db_w_size}\n",
            "webdesk_sqlite_pool_connections{{pool=\"write\",state=\"idle\"}} {db_w_idle}\n",
            "webdesk_sqlite_pool_connections{{pool=\"read\",state=\"size\"}} {db_r_size}\n",
            "webdesk_sqlite_pool_connections{{pool=\"read\",state=\"idle\"}} {db_r_idle}\n",
            "# HELP webdesk_rate_limit_tracked_keys Total active rate-limit keys tracked in memory.\n",
            "# TYPE webdesk_rate_limit_tracked_keys gauge\n",
            "webdesk_rate_limit_tracked_keys {rl_keys}\n",
            "# HELP webdesk_logs_dropped_total Total async log records dropped when the background writer channel was full.\n",
            "# TYPE webdesk_logs_dropped_total counter\n",
            "webdesk_logs_dropped_total {logs_dropped}\n"
        ),
        uptime = uptime_secs,
        http_total = m.http_requests_total.load(Ordering::Relaxed),
        http_2xx = m.http_requests_2xx.load(Ordering::Relaxed),
        http_3xx = m.http_requests_3xx.load(Ordering::Relaxed),
        http_4xx = m.http_requests_4xx.load(Ordering::Relaxed),
        http_5xx = m.http_requests_5xx.load(Ordering::Relaxed),
        http_429 = m.http_rate_limited_total.load(Ordering::Relaxed),
        l1_hits = m.cache_l1_hits.load(Ordering::Relaxed),
        l1_misses = m.cache_l1_misses.load(Ordering::Relaxed),
        l2_hits = m.cache_l2_hits.load(Ordering::Relaxed),
        l2_misses = m.cache_l2_misses.load(Ordering::Relaxed),
        l1_entries = l1_entries,
        l1_bytes = l1_bytes,
        db_w_size = state.db.size(),
        db_w_idle = state.db.num_idle(),
        db_r_size = state.read_db.size(),
        db_r_idle = state.read_db.num_idle(),
        rl_keys = rate_limit_keys,
        logs_dropped = logs_dropped,
    );

    let mut res = (StatusCode::OK, body).into_response();
    res.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/plain; version=0.0.4; charset=utf-8"),
    );
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

pub fn api_router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/livez", get(livez))
        .route("/health", get(health))
        .route("/metrics", get(metrics_handler))
        .merge(auth::router())
        .merge(admin::router())
        .merge(config::router())
        .merge(upload::router())
        .merge(directory::router())
        .merge(search::router())
        .merge(wallpaper::router())
        .merge(widgets::router())
        .merge(share::router())
        .fallback(|| async { AppError::NotFound("接口不存在".to_string()) })
}
