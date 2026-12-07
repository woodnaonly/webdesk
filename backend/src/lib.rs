use std::{path::Path, sync::Arc};

use axum::{
    extract::DefaultBodyLimit,
    http::{header, header::HeaderName, HeaderValue, Method},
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
pub mod middleware;
pub mod models;
pub mod routes;
pub mod seed;

use crate::{config::AppConfig, error::AppError, models::AppState};

/// Initialize the SQLite database, run migrations, seed preset data idempotently,
/// and return a ready-to-serve `Arc<AppState>`.
pub async fn init_app_state(config: AppConfig) -> Result<Arc<AppState>, AppError> {
    let pool = db::init_db(&config.database_url).await?;
    seed::seed_if_needed(&pool, &config.presets_path).await?;
    Ok(Arc::new(AppState::new(pool, config)))
}

const REQUEST_BODY_LIMIT_BYTES: usize = 12 * 1024 * 1024; // 12 MB (allows 10MB file + multipart overhead)

fn is_allowed_origin(origin: &str, configured_origins: &[String]) -> bool {
    if configured_origins
        .iter()
        .any(|allowed| allowed == "*" || allowed.eq_ignore_ascii_case(origin))
    {
        return true;
    }

    // Allow Chrome / Edge / Firefox browser extension origins
    if let Some(ext_id) = origin.strip_prefix("chrome-extension://") {
        return !ext_id.is_empty() && !ext_id.contains('/') && !ext_id.contains(' ');
    }
    if let Some(ext_id) = origin.strip_prefix("moz-extension://") {
        return !ext_id.is_empty() && !ext_id.contains('/') && !ext_id.contains(' ');
    }

    // Allow local dev origins (`http://127.0.0.1[:port]` and `http://localhost[:port]`)
    if let Ok(parsed) = url::Url::parse(origin) {
        if parsed.scheme() == "http" {
            if let Some(host) = parsed.host_str() {
                if host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1" {
                    return true;
                }
            }
        }
    }

    false
}

fn build_cors_layer(origins: &[String]) -> CorsLayer {
    let configured_origins: Vec<String> = origins.to_vec();

    let allow_origin = AllowOrigin::predicate(move |origin: &HeaderValue, _parts| {
        origin
            .to_str()
            .map(|o| is_allowed_origin(o, &configured_origins))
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
        ])
        .allow_credentials(true)
}

/// Build the full Axum application router with API routes, `/uploads` static serving,
/// CORS, 12MB body limit, HTTP tracing, and SPA fallback when `frontend/dist` exists.
pub fn build_router(state: Arc<AppState>) -> Router {
    if let Err(err) = std::fs::create_dir_all(&state.config.upload_dir) {
        tracing::warn!(error = %err, dir = %state.config.upload_dir, "Failed to pre-create upload dir");
    }

    let cors = build_cors_layer(&state.config.cors_origins);
    let upload_service = ServeDir::new(&state.config.upload_dir);

    let mut router = Router::new()
        .nest("/api/v1", routes::api_router())
        .nest_service("/uploads", upload_service);

    let dist_dir = Path::new(&state.config.frontend_dist_dir);
    let index_html = dist_dir.join("index.html");
    if index_html.is_file() {
        let spa_service = ServeDir::new(dist_dir).not_found_service(ServeFile::new(index_html));
        router = router.fallback_service(spa_service);
    }

    router
        .layer(DefaultBodyLimit::max(REQUEST_BODY_LIMIT_BYTES))
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::AppConfig;
    use serde_json::{json, Value};

    async fn spawn_test_server() -> (String, std::path::PathBuf) {
        let upload_dir = std::env::temp_dir().join(format!(
            "webdesk-test-uploads-{}",
            uuid::Uuid::new_v4()
        ));
        let mut cfg = AppConfig::default();
        cfg.database_url = "sqlite::memory:".to_string();
        cfg.upload_dir = upload_dir.to_string_lossy().to_string();
        cfg.frontend_dist_dir = "__nonexistent_dist__".to_string();

        let pool = db::init_db(&cfg.database_url)
            .await
            .expect("init test db");
        let state = Arc::new(AppState::new(pool, cfg));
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
    async fn test_core_auth_config_backups_and_upload_flow() {
        let (base, upload_dir) = spawn_test_server().await;
        let client = reqwest::Client::new();

        // 1. Health check
        let health: Value = client
            .get(format!("{base}/api/v1/health"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(health["code"], 0);
        assert_eq!(health["data"]["status"], "ok");

        // 2. Register user & verify Set-Cookie + JSON token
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
        let set_cookie = reg_res
            .headers()
            .get(header::SET_COOKIE)
            .expect("Set-Cookie header present")
            .to_str()
            .unwrap()
            .to_string();
        assert!(set_cookie.contains("webdesk_token="));
        assert!(set_cookie.contains("HttpOnly"));
        assert!(set_cookie.contains("SameSite=Lax"));

        let cookie_pair = set_cookie.split(';').next().unwrap().to_string();
        let reg_body: Value = reg_res.json().await.unwrap();
        assert_eq!(reg_body["code"], 0);
        let token = reg_body["data"]["token"].as_str().unwrap().to_string();
        assert_eq!(reg_body["data"]["user"]["username"], "alice_01");

        // Duplicate username -> 409
        let dup_res = client
            .post(format!("{base}/api/v1/auth/register"))
            .json(&json!({
                "username": "ALICE_01",
                "password": "Password123!"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(dup_res.status(), 409);

        // 3. /user/me via Cookie and via Bearer, unauth -> 401
        let unauth_res = client.get(format!("{base}/api/v1/user/me")).send().await.unwrap();
        assert_eq!(unauth_res.status(), 401);

        let me_cookie: Value = client
            .get(format!("{base}/api/v1/user/me"))
            .header(header::COOKIE, &cookie_pair)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(me_cookie["data"]["username"], "alice_01");

        let me_bearer: Value = client
            .get(format!("{base}/api/v1/user/me"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(me_bearer["data"]["nickname"], "Alice");

        // 4. Update profile & password, then login with email + new password
        let prof_res: Value = client
            .put(format!("{base}/api/v1/user/profile"))
            .bearer_auth(&token)
            .json(&json!({
                "nickname": "Alice Updated",
                "avatar": "/uploads/test.png"
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(prof_res["data"]["nickname"], "Alice Updated");
        assert_eq!(prof_res["data"]["avatar"], "/uploads/test.png");

        let pw_res = client
            .put(format!("{base}/api/v1/user/password"))
            .bearer_auth(&token)
            .json(&json!({
                "currentPassword": "Password123!",
                "newPassword": "NewPassword456!"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(pw_res.status(), 200);

        let login_res = client
            .post(format!("{base}/api/v1/auth/login"))
            .json(&json!({
                "account": "alice@example.com",
                "password": "NewPassword456!"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(login_res.status(), 200);

        // 5. Logout clears cookie
        let logout_res = client
            .post(format!("{base}/api/v1/auth/logout"))
            .send()
            .await
            .unwrap();
        assert_eq!(logout_res.status(), 200);
        let clear_cookie = logout_res
            .headers()
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(clear_cookie.contains("Max-Age=0"));

        // 6. Config GET (default v0) -> PUT (v1) -> expectedVersion conflict (409) -> reset-settings -> reset-icons
        let cfg0: Value = client
            .get(format!("{base}/api/v1/config"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(cfg0["data"]["version"], 0);
        assert_eq!(cfg0["data"]["isDefault"], true);

        let default_clock_size = cfg0["data"]["config"]["settings"]["clock"]["fontSize"].clone();
        let mut custom_cfg = cfg0["data"]["config"].clone();
        custom_cfg["settings"]["clock"]["fontSize"] = json!(72);
        custom_cfg["pages"] = json!([{ "id": "p-custom", "name": "工作区", "items": [] }]);

        let save1: Value = client
            .put(format!("{base}/api/v1/config"))
            .bearer_auth(&token)
            .json(&json!({ "config": custom_cfg, "expectedVersion": 0 }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(save1["data"]["version"], 1);

        let conflict = client
            .put(format!("{base}/api/v1/config"))
            .bearer_auth(&token)
            .json(&json!({ "config": custom_cfg, "expectedVersion": 0 }))
            .send()
            .await
            .unwrap();
        assert_eq!(conflict.status(), 409);

        // 7. Backups create -> list -> latest-time -> reset-settings -> restore -> delete
        let bk_create: Value = client
            .post(format!("{base}/api/v1/backups"))
            .bearer_auth(&token)
            .json(&json!({ "note": "自定义工作区快照", "source": "manual" }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let backup_id = bk_create["data"]["id"].as_str().unwrap().to_string();
        assert_eq!(bk_create["data"]["note"], "自定义工作区快照");

        let reset_s: Value = client
            .post(format!("{base}/api/v1/config/reset-settings"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(
            reset_s["data"]["config"]["settings"]["clock"]["fontSize"],
            default_clock_size
        );
        assert_ne!(reset_s["data"]["config"]["settings"]["clock"]["fontSize"], 72);
        assert_eq!(reset_s["data"]["config"]["pages"][0]["id"], "p-custom");

        let reset_i: Value = client
            .post(format!("{base}/api/v1/config/reset-icons"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_ne!(reset_i["data"]["config"]["pages"][0]["id"], "p-custom");

        let restored: Value = client
            .post(format!("{base}/api/v1/backups/{backup_id}/restore"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(restored["data"]["config"]["pages"][0]["id"], "p-custom");
        assert_eq!(restored["data"]["config"]["settings"]["clock"]["fontSize"], 72);

        let latest: Value = client
            .get(format!("{base}/api/v1/backups/latest-time"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        // Should now have 2 backups: original manual + pre-restore safety backup
        assert_eq!(latest["data"]["totalBackups"], 2);

        let del_res: Value = client
            .delete(format!("{base}/api/v1/backups/{backup_id}"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(del_res["data"]["deleted"], true);

        // 8. Upload PNG + static serving + reject invalid extension & unsafe SVG
        fn build_multipart_body(
            boundary: &str,
            purpose: Option<&str>,
            filename: &str,
            mime: &str,
            bytes: &[u8],
        ) -> Vec<u8> {
            let mut body = Vec::new();
            if let Some(p) = purpose {
                body.extend_from_slice(
                    format!(
                        "--{boundary}\r\nContent-Disposition: form-data; name=\"purpose\"\r\n\r\n{p}\r\n"
                    )
                    .as_bytes(),
                );
            }
            body.extend_from_slice(
                format!(
                    "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\nContent-Type: {mime}\r\n\r\n"
                )
                .as_bytes(),
            );
            body.extend_from_slice(bytes);
            body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
            body
        }

        let boundary = "webdesk-test-boundary";
        let png_body = build_multipart_body(
            boundary,
            Some("wallpaper"),
            "wall.png",
            "image/png",
            &[0x89, b'P', b'N', b'G', 0x0D, 0x0A],
        );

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
        assert!(up_url.starts_with("/uploads/"));
        assert_eq!(up_res["data"]["sizeBytes"], 6);

        let static_res = client.get(format!("{base}{up_url}")).send().await.unwrap();
        assert_eq!(static_res.status(), 200);
        assert_eq!(static_res.bytes().await.unwrap().len(), 6);

        let bad_body = build_multipart_body(
            boundary,
            None,
            "evil.exe",
            "application/octet-stream",
            b"echo pwned",
        );
        let bad_res = client
            .post(format!("{base}/api/v1/upload"))
            .header(
                header::CONTENT_TYPE,
                format!("multipart/form-data; boundary={boundary}"),
            )
            .body(bad_body)
            .send()
            .await
            .unwrap();
        assert_eq!(bad_res.status(), 422);

        let bad_svg_body = build_multipart_body(
            boundary,
            Some("icon"),
            "bad.svg",
            "image/svg+xml",
            b"<svg><script>alert(1)</script></svg>",
        );
        let bad_svg_res = client
            .post(format!("{base}/api/v1/upload"))
            .header(
                header::CONTENT_TYPE,
                format!("multipart/form-data; boundary={boundary}"),
            )
            .body(bad_svg_body)
            .send()
            .await
            .unwrap();
        assert_eq!(bad_svg_res.status(), 422);

        let good_svg_body = build_multipart_body(
            boundary,
            Some("icon"),
            "good.svg",
            "image/svg+xml",
            b"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><circle cx=\"12\" cy=\"12\" r=\"10\"/></svg>",
        );
        let good_svg_res = client
            .post(format!("{base}/api/v1/upload"))
            .header(
                header::CONTENT_TYPE,
                format!("multipart/form-data; boundary={boundary}"),
            )
            .body(good_svg_body)
            .send()
            .await
            .unwrap();
        assert_eq!(good_svg_res.status(), 200);

        let _ = std::fs::remove_dir_all(&upload_dir);
    }

    #[tokio::test]
    async fn test_chrome_extension_cors_and_bearer_auth() {
        let (base, upload_dir) = spawn_test_server().await;
        let client = reqwest::Client::new();
        let ext_origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

        // 1. CORS preflight OPTIONS with chrome-extension:// origin
        let preflight = client
            .request(Method::OPTIONS, format!("{base}/api/v1/user/me"))
            .header(header::ORIGIN, ext_origin)
            .header(header::ACCESS_CONTROL_REQUEST_METHOD, "GET")
            .header(
                header::ACCESS_CONTROL_REQUEST_HEADERS,
                "authorization, content-type, x-requested-with",
            )
            .send()
            .await
            .unwrap();
        assert_eq!(preflight.status(), 200);
        assert_eq!(
            preflight
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some(ext_origin)
        );
        assert_eq!(
            preflight
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_CREDENTIALS)
                .and_then(|v| v.to_str().ok()),
            Some("true")
        );

        // 2. Local dev port origin (`http://127.0.0.1:5176`) and Firefox extension origin allowed
        for allowed in [
            "http://127.0.0.1:5176",
            "http://localhost:4173",
            "moz-extension://12345678-1234-1234-1234-1234567890ab",
        ] {
            let res = client
                .get(format!("{base}/api/v1/health"))
                .header(header::ORIGIN, allowed)
                .send()
                .await
                .unwrap();
            assert_eq!(res.status(), 200);
            assert_eq!(
                res.headers()
                    .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                    .and_then(|v| v.to_str().ok()),
                Some(allowed)
            );
            assert_eq!(
                res.headers()
                    .get(header::ACCESS_CONTROL_ALLOW_CREDENTIALS)
                    .and_then(|v| v.to_str().ok()),
                Some("true")
            );
        }

        // 3. Untrusted third-party origin must NOT receive Access-Control-Allow-Origin
        let untrusted = client
            .get(format!("{base}/api/v1/health"))
            .header(header::ORIGIN, "https://untrusted.example.com")
            .send()
            .await
            .unwrap();
        assert_eq!(untrusted.status(), 200);
        assert!(untrusted
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .is_none());

        // 4. Register user and call protected endpoints via Bearer token + chrome-extension:// origin
        let reg_body: Value = client
            .post(format!("{base}/api/v1/auth/register"))
            .header(header::ORIGIN, ext_origin)
            .json(&json!({
                "username": "ext_user",
                "email": "ext@example.com",
                "password": "Password123!"
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let token = reg_body["data"]["token"].as_str().unwrap().to_string();

        for path in [
            "/api/v1/user/me",
            "/api/v1/config",
            "/api/v1/backups",
            "/api/v1/wallpapers/favorites",
            "/api/v1/ai/settings",
        ] {
            let res = client
                .get(format!("{base}{path}"))
                .header(header::ORIGIN, ext_origin)
                .bearer_auth(&token)
                .send()
                .await
                .unwrap();
            assert_eq!(res.status(), 200, "Bearer auth failed on {path}");
            assert_eq!(
                res.headers()
                    .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                    .and_then(|v| v.to_str().ok()),
                Some(ext_origin),
                "Missing CORS ACAO on {path}"
            );
            assert_eq!(
                res.headers()
                    .get(header::ACCESS_CONTROL_ALLOW_CREDENTIALS)
                    .and_then(|v| v.to_str().ok()),
                Some("true"),
                "Missing CORS ACAC on {path}"
            );
            let body: Value = res.json().await.unwrap();
            assert_eq!(body["code"], 0, "Expected code 0 on {path}");
        }

        let _ = std::fs::remove_dir_all(&upload_dir);
    }
}
