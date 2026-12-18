use std::{path::Path, sync::Arc};

use axum::{
    extract::{DefaultBodyLimit, Request, State},
    http::{header, header::HeaderName, HeaderValue, Method},
    middleware::{self as axum_middleware, Next},
    response::Response,
    routing::get,
    Router,
};
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    services::{ServeDir, ServeFile},
    trace::TraceLayer,
};

pub mod config;
pub mod crypto;
pub mod db;
pub mod error;
pub mod infra;
pub mod middleware;
pub mod models;
pub mod net_guard;
pub mod ops;
pub mod routes;
pub mod seed;
pub mod utils;

use crate::{
    config::AppConfig,
    error::AppError,
    middleware::request_id::{request_id_middleware, REQUEST_ID_HEADER},
    models::{spawn_cache_cleanup_task, spawn_session_touch_flush_task, AppState},
};

const JSON_API_BODY_LIMIT_BYTES: usize = 1024 * 1024; // 1 MB default for regular JSON APIs

/// Resolve the probe `(connect_host, http_host_header)` pair for `--healthcheck`.
fn healthcheck_probe_target(host: &str, port: u16) -> (String, String) {
    let cleaned = host.trim().trim_matches(['[', ']']);
    if cleaned.is_empty() || cleaned == "0.0.0.0" {
        ("127.0.0.1".to_string(), format!("127.0.0.1:{port}"))
    } else if cleaned == "::" {
        ("::1".to_string(), format!("[::1]:{port}"))
    } else if cleaned.parse::<std::net::Ipv6Addr>().is_ok() {
        (cleaned.to_string(), format!("[{cleaned}]:{port}"))
    } else {
        (cleaned.to_string(), format!("{cleaned}:{port}"))
    }
}

/// Build the local `--healthcheck` probe URL for the configured `HOST` and `PORT`.
/// Maps wildcard bind addresses `0.0.0.0` -> `127.0.0.1` and `::` -> `[::1]`,
/// and probes the actual bound IP/host directly otherwise.
pub fn healthcheck_probe_url(host: &str, port: u16) -> String {
    let (_, host_header) = healthcheck_probe_target(host, port);
    format!("http://{host_header}/api/v1/health")
}

/// Zero-runtime synchronous CLI `--healthcheck` HTTP/1.1 probe over `std::net::TcpStream` (4s timeout).
/// Runs before Tokio initialization so high-core hosts never hit container `pids_limit` during healthchecks.
pub fn run_healthcheck_probe_for_host_sync(host: &str, port: u16) -> bool {
    use std::{
        io::{Read, Write},
        net::{TcpStream, ToSocketAddrs},
        time::Duration,
    };

    let (connect_host, host_header) = healthcheck_probe_target(host, port);
    let timeout = Duration::from_secs(4);
    let Ok(addrs) = (connect_host.as_str(), port).to_socket_addrs() else {
        return false;
    };

    for addr in addrs {
        let Ok(mut stream) = TcpStream::connect_timeout(&addr, timeout) else {
            continue;
        };
        let _ = stream.set_read_timeout(Some(timeout));
        let _ = stream.set_write_timeout(Some(timeout));
        let req = format!(
            "GET /api/v1/health HTTP/1.1\r\nHost: {host_header}\r\nUser-Agent: webdesk-healthcheck\r\nConnection: close\r\n\r\n"
        );
        if stream.write_all(req.as_bytes()).is_err() {
            continue;
        }
        let mut buf = [0u8; 256];
        let Ok(n) = stream.read(&mut buf) else {
            continue;
        };
        if n == 0 {
            continue;
        }
        let head = String::from_utf8_lossy(&buf[..n]);
        if let Some(status_line) = head.lines().next() {
            let mut parts = status_line.split_whitespace();
            if let (Some(proto), Some(code)) = (parts.next(), parts.next()) {
                if proto.starts_with("HTTP/1.") && code == "200" {
                    return true;
                }
            }
        }
    }

    false
}

/// Zero-runtime synchronous CLI `--healthcheck` HTTP probe reading `HOST` env var (default `127.0.0.1`).
pub fn run_healthcheck_probe_sync(port: u16) -> bool {
    let host = std::env::var("HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
    run_healthcheck_probe_for_host_sync(&host, port)
}

/// Lightweight built-in CLI `--healthcheck` HTTP probe (4s timeout), IPv4/IPv6 loopback aware.
pub async fn run_healthcheck_probe_for_host(host: &str, port: u16) -> bool {
    let host_owned = host.to_string();
    tokio::task::spawn_blocking(move || run_healthcheck_probe_for_host_sync(&host_owned, port))
        .await
        .unwrap_or(false)
}

/// Lightweight built-in CLI `--healthcheck` HTTP probe reading `HOST` env var (default `127.0.0.1`).
pub async fn run_healthcheck_probe(port: u16) -> bool {
    let host = std::env::var("HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
    run_healthcheck_probe_for_host(&host, port).await
}

/// Verify that `dir` exists and is writable by atomically creating and removing a 0-byte probe file.
pub async fn probe_dir_writable(dir: &Path) -> Result<(), std::io::Error> {
    tokio::fs::create_dir_all(dir).await?;
    let probe_path = dir.join(format!(".write-probe-{}", uuid::Uuid::new_v4()));
    let file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe_path)
        .await?;
    drop(file);
    let _ = tokio::fs::remove_file(&probe_path).await;
    Ok(())
}

/// Initialize the SQLite database, verify upload directory writability (fail-fast), run migrations,
/// load & cache `PresetsFile`, seed preset data idempotently, spawn background cache cleanup,
/// and return `Arc<AppState>`.
pub async fn init_app_state(config: AppConfig) -> Result<Arc<AppState>, AppError> {
    let upload_dir = Path::new(&config.upload_dir);
    probe_dir_writable(upload_dir).await.map_err(|err| {
        AppError::Internal(format!(
            "上传目录不可创建或不可写（{}）: {err}",
            upload_dir.display()
        ))
    })?;
    let temp_upload_dir = db::upload_temp_dir(upload_dir);
    probe_dir_writable(&temp_upload_dir).await.map_err(|err| {
        AppError::Internal(format!(
            "上传暂存目录不可创建或不可写（{}）: {err}",
            temp_upload_dir.display()
        ))
    })?;

    let (write_pool, read_pool) = db::init_db_pools(&config.database_url).await?;
    let _ = db::purge_expired_cache(&write_pool).await;
    let _ = db::purge_expired_shares(&write_pool).await;
    let _ = db::purge_expired_user_sessions(&write_pool).await;

    let presets = Arc::new(seed::load_presets_with_fallback(&config.presets_path)?);
    seed::seed_if_needed_with_presets(&write_pool, &presets).await?;

    if !config.admin_users.is_empty() {
        match db::bootstrap_admin_users(&write_pool, &config.admin_users).await {
            Ok(promoted) => {
                for (uid, uname) in promoted {
                    tracing::info!(
                        event = "admin.bootstrap.promoted",
                        user_id = %uid,
                        username = %uname,
                        "Promoted existing account to admin role via ADMIN_USERS"
                    );
                }
            }
            Err(err) => {
                tracing::warn!(error = %err, "Failed to run ADMIN_USERS bootstrap promotion");
            }
        }
    }

    let loaded_runtime_settings = db::load_runtime_settings(&read_pool, &config)
        .await
        .unwrap_or_else(|err| {
            tracing::warn!(error = %err, "Failed to load dynamic system_settings; falling back to env defaults");
            db::RuntimeSettings::from_config(&config)
        });

    let state = Arc::new(AppState::try_new_with_pools(
        write_pool, read_pool, config, presets,
    )?);
    *state.runtime_settings.write().await = loaded_runtime_settings;
    let cleanup_handle =
        spawn_cache_cleanup_task(Arc::downgrade(&state), state.subscribe_shutdown());
    state.register_cleanup_task(cleanup_handle).await;

    let session_flush_handle =
        spawn_session_touch_flush_task(Arc::downgrade(&state), state.subscribe_shutdown());
    state
        .register_session_flush_task(session_flush_handle)
        .await;

    Ok(state)
}

pub fn is_valid_extension_id_token(ext_id: &str) -> bool {
    !ext_id.is_empty()
        && ext_id.len() <= 64
        && ext_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn is_allowed_origin(
    origin: &str,
    configured_origins: &[String],
    allowed_extension_ids: &[String],
    dev_mode: bool,
) -> bool {
    if configured_origins
        .iter()
        .any(|allowed| allowed != "*" && allowed.eq_ignore_ascii_case(origin))
    {
        return true;
    }

    // Browser extension origins: allow only allowlisted IDs in production, or any valid ID in DEV_MODE
    let ext_id = origin
        .strip_prefix("chrome-extension://")
        .or_else(|| origin.strip_prefix("moz-extension://"));
    if let Some(id) = ext_id {
        if !is_valid_extension_id_token(id) {
            return false;
        }
        if allowed_extension_ids
            .iter()
            .any(|allowed_id| allowed_id.eq_ignore_ascii_case(id))
        {
            return true;
        }
        return dev_mode;
    }

    // Local wildcard ports (`http://localhost:*` / `http://127.0.0.1:*`) ONLY when DEV_MODE=true
    if dev_mode {
        if let Ok(parsed) = url::Url::parse(origin) {
            if parsed.scheme() == "http" {
                if let Some(host) = parsed.host_str() {
                    if host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1" {
                        return true;
                    }
                }
            }
        }
    }

    false
}

fn build_cors_layer(config: &AppConfig) -> CorsLayer {
    let configured_origins = config.cors_origins.clone();
    let allowed_extension_ids = config.allowed_extension_ids.clone();
    let dev_mode = config.dev_mode;

    let allow_origin = AllowOrigin::predicate(move |origin: &HeaderValue, _parts| {
        origin
            .to_str()
            .map(|o| is_allowed_origin(o, &configured_origins, &allowed_extension_ids, dev_mode))
            .unwrap_or(false)
    });

    CorsLayer::new()
        .allow_origin(allow_origin)
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::DELETE,
            Method::PATCH,
            Method::OPTIONS,
        ])
        .allow_headers([
            header::CONTENT_TYPE,
            header::AUTHORIZATION,
            header::ACCEPT,
            header::ORIGIN,
            header::COOKIE,
            HeaderName::from_static("x-requested-with"),
            REQUEST_ID_HEADER.clone(),
        ])
        .expose_headers([
            REQUEST_ID_HEADER.clone(),
            middleware::auth::SESSION_EXPIRES_AT_HEADER,
            middleware::auth::SESSION_REFRESH_RECOMMENDED_HEADER,
        ])
        .allow_credentials(true)
}

const BASELINE_CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https: http:; font-src 'self' data: https:; connect-src 'self' https: http:; frame-src https: http:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
const ADMIN_CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
const BASELINE_PERMISSIONS_POLICY: &str =
    "camera=(), microphone=(), geolocation=(self), payment=(), usb=()";

fn should_exclude_from_http_metrics(path: &str) -> bool {
    matches!(
        path,
        "/metrics" | "/api/v1/metrics" | "/api/v1/health" | "/api/v1/livez"
    )
}

async fn global_security_headers(
    State(state): State<Arc<AppState>>,
    req: Request,
    next: Next,
) -> Response {
    let exclude_metrics = should_exclude_from_http_metrics(req.uri().path());
    let mut res = next.run(req).await;
    if !exclude_metrics {
        state.metrics.record_http_status(res.status().as_u16());
    }
    let headers = res.headers_mut();
    headers
        .entry(header::X_CONTENT_TYPE_OPTIONS)
        .or_insert_with(|| HeaderValue::from_static("nosniff"));
    headers
        .entry(header::REFERRER_POLICY)
        .or_insert_with(|| HeaderValue::from_static("strict-origin-when-cross-origin"));
    headers
        .entry(header::X_FRAME_OPTIONS)
        .or_insert_with(|| HeaderValue::from_static("DENY"));
    headers
        .entry(header::CONTENT_SECURITY_POLICY)
        .or_insert_with(|| HeaderValue::from_static(BASELINE_CSP));
    headers
        .entry(HeaderName::from_static("permissions-policy"))
        .or_insert_with(|| HeaderValue::from_static(BASELINE_PERMISSIONS_POLICY));
    if state.config.cookie_secure {
        headers
            .entry(header::STRICT_TRANSPORT_SECURITY)
            .or_insert_with(|| HeaderValue::from_static("max-age=31536000; includeSubDomains"));
    }
    res
}

async fn spa_cache_headers(req: Request, next: Next) -> Response {
    let is_hashed_asset = req.uri().path().starts_with("/assets/");
    let mut res = next.run(req).await;
    if res.status().is_success() {
        let is_html = res
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|ct| ct.to_ascii_lowercase().contains("text/html"));

        if is_hashed_asset && !is_html {
            res.headers_mut().insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=31536000, immutable"),
            );
        } else if is_html {
            res.headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        }
    }
    res
}

async fn admin_spa_headers(req: Request, next: Next) -> Response {
    let mut res = next.run(req).await;
    let headers = res.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        HeaderName::from_static("x-robots-tag"),
        HeaderValue::from_static("noindex, nofollow"),
    );
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(ADMIN_CSP),
    );
    res
}

async fn upload_static_security_headers(req: Request, next: Next) -> Response {
    let mut res = next.run(req).await;
    let is_success = res.status().is_success();
    let headers = res.headers_mut();
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(
            "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'",
        ),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    if is_success {
        headers.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, max-age=31536000, immutable"),
        );
    }
    res
}

/// Build the full Axum application router with API routes, hardened `/uploads` static serving,
/// strict CORS allowlist, 1MB default body limit (12MB on `/api/v1/upload`), HTTP tracing,
/// and SPA fallback when `frontend/dist` exists.
pub fn build_router(state: Arc<AppState>) -> Router {
    let cors = build_cors_layer(&state.config);
    let upload_router = Router::new()
        .fallback_service(ServeDir::new(&state.config.upload_dir))
        .layer(axum_middleware::from_fn(upload_static_security_headers));

    let mut router = Router::new()
        .route("/metrics", get(routes::metrics_handler))
        .nest("/api/v1", routes::api_router())
        .nest("/uploads", upload_router);

    let dist_dir = Path::new(&state.config.frontend_dist_dir);
    let admin_html = dist_dir.join("admin.html");
    if admin_html.is_file() {
        let admin_spa_router = Router::new()
            .route_service("/admin", ServeFile::new(&admin_html))
            .route_service("/admin/", ServeFile::new(&admin_html))
            .route_service("/admin.html", ServeFile::new(&admin_html))
            .route_service("/admin/{*path}", ServeFile::new(&admin_html))
            .layer(axum_middleware::from_fn(admin_spa_headers));
        router = router.merge(admin_spa_router);
    }

    let index_html = dist_dir.join("index.html");
    if index_html.is_file() {
        let spa_router = Router::new()
            .fallback_service(ServeDir::new(dist_dir).fallback(ServeFile::new(index_html)))
            .layer(axum_middleware::from_fn(spa_cache_headers));
        router = router.fallback_service(spa_router);
    }

    router
        .layer(DefaultBodyLimit::max(JSON_API_BODY_LIMIT_BYTES))
        .layer(cors)
        .layer(
            TraceLayer::new_for_http().make_span_with(|request: &Request<_>| {
                let request_id = request
                    .headers()
                    .get(&REQUEST_ID_HEADER)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("-");
                tracing::info_span!(
                    "http_request",
                    request_id = %request_id,
                    method = %request.method(),
                    path = %request.uri().path(),
                )
            }),
        )
        .layer(axum_middleware::from_fn(request_id_middleware))
        .layer(axum_middleware::from_fn_with_state(
            state.clone(),
            global_security_headers,
        ))
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{AppConfig, DEFAULT_EXTENSION_ID};
    use serde_json::{json, Value};

    async fn spawn_test_server_with_mode(dev_mode: bool) -> (String, std::path::PathBuf) {
        let upload_dir =
            std::env::temp_dir().join(format!("webdesk-test-uploads-{}", uuid::Uuid::new_v4()));
        let cfg = AppConfig {
            dev_mode,
            database_url: "sqlite::memory:".to_string(),
            upload_dir: upload_dir.to_string_lossy().to_string(),
            frontend_dist_dir: "__nonexistent_dist__".to_string(),
            ..AppConfig::default()
        };

        let state = init_app_state(cfg).await.expect("init test state");
        let app = build_router(state);

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind random port");
        let addr = listener.local_addr().expect("local addr");

        tokio::spawn(async move {
            axum::serve(listener, app).await.expect("serve test app");
        });

        (format!("http://{addr}"), upload_dir)
    }

    #[tokio::test]
    async fn test_production_strict_cors_vs_dev_mode_cors() {
        // 1. Production mode (`dev_mode = false`): only configured CORS_ORIGINS & official ALLOWED_EXTENSION_IDS pass
        let (prod_base, prod_dir) = spawn_test_server_with_mode(false).await;
        let client = reqwest::Client::new();
        let official_ext = format!("chrome-extension://{DEFAULT_EXTENSION_ID}");
        let random_ext = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

        // Official extension allowed in production
        let ok_ext = client
            .get(format!("{prod_base}/api/v1/health"))
            .header(header::ORIGIN, &official_ext)
            .send()
            .await
            .unwrap();
        assert_eq!(
            ok_ext
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some(official_ext.as_str())
        );

        // Configured origin `http://localhost:5173` allowed in production
        let ok_cfg = client
            .get(format!("{prod_base}/api/v1/health"))
            .header(header::ORIGIN, "http://localhost:5173")
            .send()
            .await
            .unwrap();
        assert_eq!(
            ok_cfg
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some("http://localhost:5173")
        );

        // Unlisted extension, arbitrary localhost port, and third-party origin MUST be rejected in production
        for blocked_origin in [
            random_ext,
            "moz-extension://12345678-1234-1234-1234-1234567890ab",
            "http://127.0.0.1:5176",
            "http://localhost:9999",
            "https://untrusted.example.com",
        ] {
            let res = client
                .get(format!("{prod_base}/api/v1/health"))
                .header(header::ORIGIN, blocked_origin)
                .send()
                .await
                .unwrap();
            assert!(
                res.headers()
                    .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                    .is_none(),
                "expected production CORS to reject {blocked_origin}"
            );
        }
        let _ = std::fs::remove_dir_all(&prod_dir);

        // 2. Dev mode (`dev_mode = true`): arbitrary localhost ports & dev extensions allowed, untrusted web blocked
        let (dev_base, dev_dir) = spawn_test_server_with_mode(true).await;
        for dev_allowed in [
            random_ext,
            "http://127.0.0.1:5176",
            "http://localhost:4173",
            "moz-extension://12345678-1234-1234-1234-1234567890ab",
        ] {
            let res = client
                .get(format!("{dev_base}/api/v1/health"))
                .header(header::ORIGIN, dev_allowed)
                .send()
                .await
                .unwrap();
            assert_eq!(
                res.headers()
                    .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                    .and_then(|v| v.to_str().ok()),
                Some(dev_allowed)
            );
        }

        let untrusted = client
            .get(format!("{dev_base}/api/v1/health"))
            .header(header::ORIGIN, "https://untrusted.example.com")
            .send()
            .await
            .unwrap();
        assert!(untrusted
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .is_none());
        assert_eq!(
            untrusted
                .headers()
                .get(header::X_CONTENT_TYPE_OPTIONS)
                .and_then(|v| v.to_str().ok()),
            Some("nosniff")
        );
        assert_eq!(
            untrusted
                .headers()
                .get(header::REFERRER_POLICY)
                .and_then(|v| v.to_str().ok()),
            Some("strict-origin-when-cross-origin")
        );

        // Malformed extension IDs with dots/queries/oversized length MUST be rejected even in dev_mode
        for bad_ext in [
            "chrome-extension://evil.example.com",
            "chrome-extension://abc?x=1",
            "moz-extension://abc@evil",
            &format!("chrome-extension://{}", "a".repeat(65)),
        ] {
            let res = client
                .get(format!("{dev_base}/api/v1/health"))
                .header(header::ORIGIN, bad_ext)
                .send()
                .await
                .unwrap();
            assert!(
                res.headers()
                    .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                    .is_none(),
                "expected malformed extension origin {bad_ext} to be rejected"
            );
        }

        let _ = std::fs::remove_dir_all(&dev_dir);
    }

    #[tokio::test]
    async fn test_core_auth_revocation_backups_and_upload_flow() {
        let (base, upload_dir) = spawn_test_server_with_mode(false).await;
        let client = reqwest::Client::new();

        // Register user
        let reg_res = client
            .post(format!("{base}/api/v1/auth/register"))
            .json(&json!({
                "username": "alice_01",
                "email": "alice@example.com",
                "password": "Password123!",
                "nickname": "Alice"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(reg_res.status(), 200);
        let reg_body: Value = reg_res.json().await.unwrap();
        let old_token = reg_body["data"]["token"].as_str().unwrap().to_string();

        // Change password -> revokes old_token via token_version increment
        let pw_res = client
            .put(format!("{base}/api/v1/user/password"))
            .bearer_auth(&old_token)
            .json(&json!({
                "currentPassword": "Password123!",
                "newPassword": "NewPassword456!"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(pw_res.status(), 200);

        // Old token is immediately rejected
        let revoked_check = client
            .get(format!("{base}/api/v1/user/me"))
            .bearer_auth(&old_token)
            .send()
            .await
            .unwrap();
        assert_eq!(revoked_check.status(), 401);

        // Re-login with new password obtains fresh token (ver = 1)
        let login_body: Value = client
            .post(format!("{base}/api/v1/auth/login"))
            .json(&json!({
                "account": "alice@example.com",
                "password": "NewPassword456!"
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let token = login_body["data"]["token"].as_str().unwrap().to_string();

        // Upload valid PNG with auth + verify CSP & nosniff headers on /uploads
        let boundary = "webdesk-test-boundary";
        let mut png_body = Vec::new();
        png_body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"purpose\"\r\n\r\nwallpaper\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"wall.png\"\r\nContent-Type: image/png\r\n\r\n"
            )
            .as_bytes(),
        );
        png_body.extend_from_slice(&[
            0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, b'I', b'H',
            b'D', b'R', 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        ]);
        png_body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

        let up_res: Value = client
            .post(format!("{base}/api/v1/upload"))
            .bearer_auth(&token)
            .header(
                header::CONTENT_TYPE,
                format!("multipart/form-data; boundary={boundary}"),
            )
            .body(png_body)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(up_res["code"], 0);
        let up_url = up_res["data"]["url"].as_str().unwrap();

        let static_res = client.get(format!("{base}{up_url}")).send().await.unwrap();
        assert_eq!(static_res.status(), 200);
        assert_eq!(
            static_res
                .headers()
                .get(header::CONTENT_SECURITY_POLICY)
                .and_then(|v| v.to_str().ok()),
            Some("default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'")
        );
        assert_eq!(
            static_res
                .headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("private, max-age=31536000, immutable")
        );
        assert_eq!(
            static_res
                .headers()
                .get(header::X_CONTENT_TYPE_OPTIONS)
                .and_then(|v| v.to_str().ok()),
            Some("nosniff")
        );

        let _ = std::fs::remove_dir_all(&upload_dir);
    }
}
