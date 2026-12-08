use std::{
    net::SocketAddr,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

use axum::{
    body::Body,
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use reqwest::dns::Resolve;
use serde_json::{json, Value};
use url::Url;
use webdesk_backend::{
    build_router,
    config::AppConfig,
    db, init_app_state,
    models::{
        validators::{
            is_safe_relative_asset_path, validate_safe_icon_value, validate_safe_link_or_font_url,
            validate_safe_wallpaper_value,
        },
        AppState,
    },
    net_guard::{
        build_ai_http_client, build_general_http_client, build_icon_http_client,
        validate_http_url_with_policy, validate_public_http_url, SafeDnsResolver,
    },
    routes::{ai::redact_ai_secrets, upload::validate_safe_svg},
};

struct HardeningServer {
    base_url: String,
    state: Arc<AppState>,
    upload_dir: PathBuf,
}

impl Drop for HardeningServer {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.upload_dir);
        let _ = std::fs::remove_dir_all(db::upload_temp_dir(&self.upload_dir));
    }
}

async fn spawn_server_with(configure: impl FnOnce(&mut AppConfig)) -> HardeningServer {
    let upload_dir =
        std::env::temp_dir().join(format!("webdesk-hardening-{}", uuid::Uuid::new_v4()));
    let mut cfg = AppConfig {
        database_url: "sqlite::memory:".to_string(),
        upload_dir: upload_dir.to_string_lossy().to_string(),
        frontend_dist_dir: "__nonexistent_dist__".to_string(),
        ..AppConfig::default()
    };
    configure(&mut cfg);

    let state = init_app_state(cfg).await.expect("init hardening state");
    let app = build_router(state.clone());

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind random port");
    let addr = listener.local_addr().expect("local addr");

    tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .expect("serve hardening test app");
    });

    HardeningServer {
        base_url: format!("http://{addr}"),
        state,
        upload_dir,
    }
}

async fn register_user(
    client: &reqwest::Client,
    base: &str,
    username: &str,
    email: &str,
    password: &str,
) -> (String, String) {
    let res: Value = client
        .post(format!("{base}/api/v1/auth/register"))
        .json(&json!({
            "username": username,
            "email": email,
            "password": password,
            "nickname": username
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(res["code"], 0, "register failed: {res}");
    (
        res["data"]["token"].as_str().unwrap().to_string(),
        res["data"]["user"]["id"].as_str().unwrap().to_string(),
    )
}

#[tokio::test]
async fn test_file_sqlite_dual_pool_wal_rw_graceful_shutdown_and_startup_upload_failfast() {
    let root = std::env::temp_dir().join(format!("webdesk-wal-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();

    // 1. Fail-fast when upload_dir is blocked by a regular file path
    let blocked_upload_path = root.join("not_a_dir");
    std::fs::write(&blocked_upload_path, b"occupied").unwrap();
    let bad_cfg = AppConfig {
        database_url: "sqlite::memory:".to_string(),
        upload_dir: blocked_upload_path.to_string_lossy().to_string(),
        frontend_dist_dir: "__nonexistent_dist__".to_string(),
        ..AppConfig::default()
    };
    assert!(
        init_app_state(bad_cfg).await.is_err(),
        "init_app_state must fail fast when upload_dir cannot be created or written"
    );

    // 2. Real file-backed SQLite dual-pool WAL concurrent read/write + read-only enforcement + graceful shutdown
    let db_path = root.join("webdesk.db");
    let upload_dir = root.join("uploads");
    let db_url = format!("sqlite:{}?mode=rwc", db_path.to_string_lossy());
    let cfg = AppConfig {
        database_url: db_url,
        upload_dir: upload_dir.to_string_lossy().to_string(),
        frontend_dist_dir: "__nonexistent_dist__".to_string(),
        ..AppConfig::default()
    };

    let state = init_app_state(cfg)
        .await
        .expect("init file-backed SQLite state");

    // Verify WAL mode is active
    let journal_mode: String = sqlx::query_scalar("PRAGMA journal_mode")
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert_eq!(journal_mode.to_ascii_lowercase(), "wal");

    // Verify `read_db` strictly enforces read-only mode
    let ro_write = sqlx::query(
        "INSERT INTO cache_entries (cache_key, value_json, expires_at, updated_at) VALUES ('ro_fail', '{}', '2099-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
    )
    .execute(&state.read_db)
    .await;
    assert!(
        ro_write.is_err(),
        "read_db pool must reject writes (read-only)"
    );

    // Concurrent writes on `state.db` + reads on `state.read_db` under WAL
    let write_pool = state.db.clone();
    let writer = tokio::spawn(async move {
        for i in 0..20 {
            db::cache_set(&write_pool, &format!("wal:k:{i}"), r#"{"ok":true}"#, 300)
                .await
                .unwrap();
        }
    });
    let mut readers = Vec::new();
    for _ in 0..4 {
        let rp = state.read_db.clone();
        readers.push(tokio::spawn(async move {
            for i in 0..20 {
                let _ = db::cache_get(&rp, &format!("wal:k:{i}")).await;
            }
        }));
    }
    writer.await.unwrap();
    for r in readers {
        r.await.unwrap();
    }
    assert_eq!(
        db::cache_get(&state.read_db, "wal:k:19").await.as_deref(),
        Some(r#"{"ok":true}"#)
    );

    // Verify `/api/v1/health` exposes writability fields while staying 200 OK
    let app = build_router(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server_task = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });

    let health: Value = reqwest::Client::new()
        .get(format!("http://{addr}/api/v1/health"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(health["code"], 0);
    assert_eq!(health["data"]["status"], "ok");
    assert_eq!(health["data"]["dbWritable"], true);
    assert_eq!(health["data"]["uploadDirWritable"], true);

    server_task.abort();

    // Graceful shutdown: stops cleanup task, closes read_db, then closes write db
    state.shutdown().await;
    assert!(state.read_db.is_closed());
    assert!(state.db.is_closed());

    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_http_proxy_no_bypass_fqdn_trailing_dot_and_url_credentials_blocked() {
    // 1. Trailing-dot FQDN loopback/local/internal & embedded URL credentials rejected statically
    for blocked in [
        "http://localhost./",
        "http://sub.localhost./",
        "http://metadata.google.internal./",
        "http://printer.local./",
        "http://service.internal./",
        "https://user:pass@example.com/v1",
        "https://user@example.com/v1",
        "http://:secret@example.com/v1",
    ] {
        let parsed = Url::parse(blocked).unwrap();
        assert!(
            validate_public_http_url(&parsed).is_err(),
            "expected validate_public_http_url to reject {blocked}"
        );
        assert!(
            validate_http_url_with_policy(&parsed, false).is_err(),
            "expected validate_http_url_with_policy(false) to reject {blocked}"
        );
    }

    // Credentials must still be blocked even when allow_loopback=true
    let cred_loopback = Url::parse("http://admin:pass@127.0.0.1:11434/v1").unwrap();
    assert!(validate_http_url_with_policy(&cred_loopback, true).is_err());

    // 2. SafeDnsResolver rejects trailing-dot FQDN hosts directly
    let resolver = SafeDnsResolver {
        allow_loopback: false,
    };
    for host in [
        "localhost.",
        "sub.localhost.",
        "metadata.google.internal.",
        "printer.local.",
        "db.internal.",
    ] {
        let name: reqwest::dns::Name = host.parse().unwrap();
        assert!(
            resolver.resolve(name).await.is_err(),
            "SafeDnsResolver must reject trailing-dot host {host}"
        );
    }

    // 3. Verify HTTP_PROXY env var CANNOT bypass `.no_proxy()` + `SafeDnsResolver`
    let proxy_hit = Arc::new(AtomicBool::new(false));
    let proxy_hit_clone = Arc::clone(&proxy_hit);
    let proxy_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy_addr = proxy_listener.local_addr().unwrap();
    let proxy_task = tokio::spawn(async move {
        if let Ok((_stream, _)) = proxy_listener.accept().await {
            proxy_hit_clone.store(true, Ordering::SeqCst);
        }
    });

    struct EnvRestore {
        prev_upper: Option<String>,
        prev_lower: Option<String>,
    }
    impl Drop for EnvRestore {
        fn drop(&mut self) {
            match &self.prev_upper {
                Some(v) => std::env::set_var("HTTP_PROXY", v),
                None => std::env::remove_var("HTTP_PROXY"),
            }
            match &self.prev_lower {
                Some(v) => std::env::set_var("http_proxy", v),
                None => std::env::remove_var("http_proxy"),
            }
        }
    }
    let _guard = EnvRestore {
        prev_upper: std::env::var("HTTP_PROXY").ok(),
        prev_lower: std::env::var("http_proxy").ok(),
    };
    let proxy_url = format!("http://{proxy_addr}");
    std::env::set_var("HTTP_PROXY", &proxy_url);
    std::env::set_var("http_proxy", &proxy_url);

    let general = build_general_http_client();
    let icon = build_icon_http_client(3);
    let ai = build_ai_http_client(false);

    for client in [&general, &icon, &ai] {
        let res = client.get("http://metadata.google.internal./").send().await;
        assert!(
            res.is_err(),
            "SSRF client must fail-closed on metadata.google.internal. even with HTTP_PROXY set"
        );
    }

    assert!(
        !proxy_hit.load(Ordering::SeqCst),
        "HTTP_PROXY listener must NEVER be contacted by .no_proxy() clients"
    );
    proxy_task.abort();
}

#[test]
fn test_production_env_rejects_dev_mode_on_loopback_and_trust_proxy_requires_strict_secrets() {
    // WEBDESK_ENV=production + HOST=127.0.0.1 + DEV_MODE=true MUST fail even with strong secrets
    let prod_dev = AppConfig::try_from_lookup(|k| match k {
        "WEBDESK_ENV" => Some("production".to_string()),
        "HOST" => Some("127.0.0.1".to_string()),
        "DEV_MODE" => Some("true".to_string()),
        "JWT_SECRET" => Some("distinct-jwt-secret-key-at-least-32-bytes!!".to_string()),
        "AI_ENCRYPTION_KEY" => Some("distinct-aes-encryption-key-at-least-32b!!".to_string()),
        _ => None,
    });
    assert!(
        prod_dev.is_err(),
        "WEBDESK_ENV=production + HOST=127.0.0.1 + DEV_MODE=true must refuse startup"
    );

    // TRUST_PROXY_HEADERS=true on loopback requires strict non-default secrets
    let proxy_default_secrets = AppConfig::try_from_lookup(|k| match k {
        "HOST" => Some("127.0.0.1".to_string()),
        "TRUST_PROXY_HEADERS" => Some("true".to_string()),
        _ => None,
    });
    assert!(
        proxy_default_secrets.is_err(),
        "TRUST_PROXY_HEADERS=true must enforce strict secrets even on loopback"
    );

    let proxy_strong_secrets = AppConfig::try_from_lookup(|k| match k {
        "HOST" => Some("127.0.0.1".to_string()),
        "TRUST_PROXY_HEADERS" => Some("true".to_string()),
        "JWT_SECRET" => Some("distinct-jwt-secret-key-at-least-32-bytes!!".to_string()),
        "AI_ENCRYPTION_KEY" => Some("distinct-aes-encryption-key-at-least-32b!!".to_string()),
        _ => None,
    });
    assert!(proxy_strong_secrets.is_ok());
}

#[tokio::test]
async fn test_ai_non_stream_concurrency_local_port_whitelist_secret_redaction_and_slow_error_timeout(
) {
    // 1. Secret redaction helper
    let redacted = redact_ai_secrets(
        "Upstream rejected Authorization: Bearer eyJhbGciOi.secret.tok with key sk-proj-abc123456789",
    );
    assert!(!redacted.contains("eyJhbGciOi"));
    assert!(!redacted.contains("sk-proj-abc123456789"));
    assert!(redacted.contains("Bearer [REDACTED]"));
    assert!(redacted.contains("sk-[REDACTED]"));

    // 2. Mock AI server with:
    //    - `/slow-ok/v1/chat/completions`: sleeps 350ms then returns non-streaming JSON 200
    //    - `/slow-err/v1/chat/completions`: returns HTTP 502 header immediately then hangs body stream
    let mock_ai = Router::new()
        .route(
            "/slow-ok/v1/chat/completions",
            post(|| async {
                tokio::time::sleep(Duration::from_millis(350)).await;
                (
                    StatusCode::OK,
                    Json(json!({
                        "id": "chatcmpl-nonstream",
                        "model": "gpt-4o-mini",
                        "choices": [{ "index": 0, "message": { "role": "assistant", "content": "ok" } }]
                    })),
                )
                    .into_response()
            }),
        )
        .route(
            "/slow-err/v1/chat/completions",
            post(|| async {
                let hanging_stream =
                    futures_util::stream::pending::<Result<axum::body::Bytes, std::io::Error>>();
                Response::builder()
                    .status(StatusCode::BAD_GATEWAY)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from_stream(hanging_stream))
                    .unwrap()
            }),
        );

    let mock_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mock_addr = mock_listener.local_addr().unwrap();
    let blocked_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let blocked_port = blocked_listener.local_addr().unwrap().port();
    drop(blocked_listener);
    tokio::spawn(async move {
        axum::serve(mock_listener, mock_ai).await.unwrap();
    });

    let srv = spawn_server_with(|cfg| {
        cfg.ai_allow_local_base_url = true;
        cfg.ai_allowed_local_ports = vec![11434, 1234, mock_addr.port()];
        cfg.max_concurrent_ai_streams = 1;
        cfg.ai_chat_rate_limit_per_min = 60;
    })
    .await;

    let client = reqwest::Client::new();
    let (token, _) = register_user(
        &client,
        &srv.base_url,
        "ai_sem_user",
        "aisem@example.com",
        "Password123!",
    )
    .await;

    // 2a. Local port NOT in AI_ALLOWED_LOCAL_PORTS is rejected with 400
    let blocked_port_res = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "baseUrl": format!("http://127.0.0.1:{blocked_port}/v1"),
            "stream": false,
            "messages": [{ "role": "user", "content": "hi" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(blocked_port_res.status(), 400);

    // 2b. Concurrent `stream: false` requests enforce `max_concurrent_ai_streams = 1`
    let ok_url = format!("http://{mock_addr}/slow-ok/v1");
    let req1 = {
        let c = client.clone();
        let base = srv.base_url.clone();
        let tok = token.clone();
        let u = ok_url.clone();
        tokio::spawn(async move {
            c.post(format!("{base}/api/v1/ai/chat"))
                .bearer_auth(&tok)
                .json(&json!({
                    "baseUrl": u,
                    "stream": false,
                    "messages": [{ "role": "user", "content": "one" }]
                }))
                .send()
                .await
                .unwrap()
                .status()
                .as_u16()
        })
    };
    tokio::time::sleep(Duration::from_millis(60)).await;
    let status2 = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "baseUrl": ok_url,
            "stream": false,
            "messages": [{ "role": "user", "content": "two" }]
        }))
        .send()
        .await
        .unwrap()
        .status()
        .as_u16();
    let status1 = req1.await.unwrap();
    assert_eq!(status1, 200);
    assert_eq!(
        status2, 429,
        "second concurrent stream:false request must be rejected with 429"
    );
    assert_eq!(srv.state.ai_stream_semaphore.available_permits(), 1);

    // 2c. Slow/hanging non-2xx upstream error body times out (~15s) and releases semaphore cleanly
    let err_url = format!("http://{mock_addr}/slow-err/v1");
    let slow_err_res = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "baseUrl": err_url,
            "stream": true,
            "messages": [{ "role": "user", "content": "slow-error" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(slow_err_res.status(), 502);
    assert_eq!(
        srv.state.ai_stream_semaphore.available_permits(),
        1,
        "semaphore permit must be released after non-2xx error body timeout"
    );
}

#[test]
fn test_svg_css_comment_and_hex_escape_bypass_blocked_and_url_validator_blocks_api() {
    // 1. Safe SVG with internal #id and CSS comment passes
    let safe_svg = br##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
        <defs><linearGradient id="g1"><stop offset="0%" stop-color="#fff"/></linearGradient></defs>
        <style>/* safe */ .box { fill: url(#g1); stroke: #111; }</style>
        <rect class="box" style="opacity: 0.9; fill: url(#g1);" width="24" height="24"/>
    </svg>"##;
    assert!(validate_safe_svg(safe_svg).is_ok());

    // 2. Malicious SVG CSS comment / hex escape / XML-comment split / @import / image-set bypasses
    for bypass in [
        r#"<svg xmlns="http://www.w3.org/2000/svg"><style>.x { background: u/**/rl("https://evil.example.com/a.png"); }</style></svg>"#,
        r#"<svg xmlns="http://www.w3.org/2000/svg"><style>.x { background: \75\72\6c("https://evil.example.com/a.png"); }</style></svg>"#,
        r#"<svg xmlns="http://www.w3.org/2000/svg"><style>@/**/import "https://evil.example.com/a.css";</style></svg>"#,
        r#"<svg xmlns="http://www.w3.org/2000/svg"><style>@\69mport url("https://evil.example.com/a.css");</style></svg>"#,
        r#"<svg xmlns="http://www.w3.org/2000/svg"><style>.x { background: -webkit-im/**/age-set("https://evil.example.com/1x.png" 1x); }</style></svg>"#,
        r#"<svg xmlns="http://www.w3.org/2000/svg"><style>.x { background: u<!--split-->rl("https://evil.example.com/a.png"); }</style></svg>"#,
        r#"<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill: \75\72\6c(https://evil.example.com/a.png)" width="10" height="10"/></svg>"#,
        r#"<svg xmlns="http://www.w3.org/2000/svg"><rect style="background: im\61ge-set('https://evil.example.com/1x.png' 1x)" width="10" height="10"/></svg>"#,
    ] {
        assert!(
            validate_safe_svg(bypass.as_bytes()).is_err(),
            "expected SVG validator to reject CSS bypass: {bypass}"
        );
    }

    // 3. url.rs strictly allows `/uploads/` and rejects `/api/`
    assert!(is_safe_relative_asset_path("/uploads/icon-123.png"));
    assert!(!is_safe_relative_asset_path("/api/v1/user/me"));
    assert!(!is_safe_relative_asset_path(
        "/api/v1/directory/fetch-icon?url=https://evil.com"
    ));
    assert!(validate_safe_link_or_font_url("/api/v1/user/me", "link").is_err());
    assert!(validate_safe_icon_value("/api/v1/user/me", "icon").is_err());
    assert!(validate_safe_wallpaper_value("/api/v1/user/me", Some("image"), "wallpaper").is_err());
    assert!(validate_safe_link_or_font_url("/uploads/font.woff2", "font").is_ok());
}

#[tokio::test]
async fn test_allow_registration_max_users_and_self_service_delete_account() {
    let client = reqwest::Client::new();

    // 1. ALLOW_REGISTRATION=false -> 403 Forbidden
    let closed_srv = spawn_server_with(|cfg| {
        cfg.allow_registration = false;
    })
    .await;
    let reg_closed = client
        .post(format!("{}/api/v1/auth/register", closed_srv.base_url))
        .json(&json!({
            "username": "blocked_user",
            "password": "Password123!"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(reg_closed.status(), 403);

    // 2. MAX_USERS=1 -> first user succeeds, second user rejected with 403
    let capped_srv = spawn_server_with(|cfg| {
        cfg.max_users = Some(1);
    })
    .await;
    let (token, user_id) = register_user(
        &client,
        &capped_srv.base_url,
        "first_user",
        "first@example.com",
        "Password123!",
    )
    .await;
    let reg_second = client
        .post(format!("{}/api/v1/auth/register", capped_srv.base_url))
        .json(&json!({
            "username": "second_user",
            "password": "Password123!"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(reg_second.status(), 403);

    // Upload a file owned by first_user so we can verify cleanup on account deletion
    let boundary = "hardening-del-boundary";
    let mut png_body = Vec::new();
    png_body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"purpose\"\r\n\r\nicon\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.png\"\r\nContent-Type: image/png\r\n\r\n"
        )
        .as_bytes(),
    );
    png_body.extend_from_slice(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);
    png_body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    let up: Value = client
        .post(format!("{}/api/v1/upload", capped_srv.base_url))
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
    assert_eq!(up["code"], 0);
    let uploaded_filename = up["data"]["filename"].as_str().unwrap().to_string();
    let uploaded_path = capped_srv.upload_dir.join(&uploaded_filename);
    assert!(uploaded_path.exists());

    // Warm auth cache via GET /user/me
    let me_ok = client
        .get(format!("{}/api/v1/user/me", capped_srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(me_ok.status(), 200);

    // 3. DELETE /api/v1/user/me with wrong password -> 400 BadRequest
    let del_wrong = client
        .delete(format!("{}/api/v1/user/me", capped_srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "currentPassword": "WrongPassword!" }))
        .send()
        .await
        .unwrap();
    assert_eq!(del_wrong.status(), 400);

    // 4. DELETE /api/v1/user/me with valid password -> 200 OK, revokes session, cleans upload
    let del_ok = client
        .delete(format!("{}/api/v1/user/me", capped_srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "currentPassword": "Password123!" }))
        .send()
        .await
        .unwrap();
    assert_eq!(del_ok.status(), 200);
    let set_cookie = del_ok
        .headers()
        .get(header::SET_COOKIE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(set_cookie.contains("Max-Age=0"));
    let del_json: Value = del_ok.json().await.unwrap();
    assert_eq!(del_json["code"], 0);
    assert_eq!(del_json["data"]["deleted"], true);

    // Previous JWT is immediately rejected (even though auth cache was warm)
    let me_after = client
        .get(format!("{}/api/v1/user/me", capped_srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(me_after.status(), 401);

    // Physical upload file & DB record are cleaned up
    assert!(!uploaded_path.exists());
    let remaining_users: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE id = ?1")
        .bind(&user_id)
        .fetch_one(&capped_srv.state.read_db)
        .await
        .unwrap();
    assert_eq!(remaining_users, 0);

    // Now MAX_USERS=1 slot is free again so a new user can register
    let reg_after_del = client
        .post(format!("{}/api/v1/auth/register", capped_srv.base_url))
        .json(&json!({
            "username": "replacement_user",
            "password": "Password123!"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(reg_after_del.status(), 200);
}

#[tokio::test]
async fn test_shares_watermark_eviction_query_caps_and_uniform_json_error_bodies() {
    let srv = spawn_server_with(|_| {}).await;
    let client = reqwest::Client::new();
    let (token, _) = register_user(
        &client,
        &srv.base_url,
        "err_body_user",
        "errbody@example.com",
        "Password123!",
    )
    .await;

    // 1. `shares` global watermark eviction (`created_at ASC`)
    for i in 0..10 {
        let code = format!("SH{i:04}");
        let created = format!("2026-01-{:02}T00:00:00Z", i + 1);
        sqlx::query(
            "INSERT INTO shares (code, value_json, expires_at, created_at, updated_at) VALUES (?1, '{}', '2099-01-01T00:00:00Z', ?2, ?2)",
        )
        .bind(&code)
        .bind(&created)
        .execute(&srv.state.db)
        .await
        .unwrap();
    }
    let evicted = db::enforce_shares_watermark(&srv.state.db, 4)
        .await
        .unwrap();
    assert_eq!(evicted, 6);
    let remaining_codes: Vec<String> =
        sqlx::query_scalar("SELECT code FROM shares ORDER BY created_at ASC")
            .fetch_all(&srv.state.read_db)
            .await
            .unwrap();
    assert_eq!(
        remaining_codes,
        vec!["SH0006", "SH0007", "SH0008", "SH0009"]
    );

    // 2. `create_backup` exceeding 1MB body limit returns uniform JSON `ApiErrorBody` (413)
    let oversized_backup = format!(r#"{{"note":"{}"}}"#, "a".repeat(1024 * 1024 + 256));
    let backup_413 = client
        .post(format!("{}/api/v1/backups", srv.base_url))
        .bearer_auth(&token)
        .header(header::CONTENT_TYPE, "application/json")
        .body(oversized_backup)
        .send()
        .await
        .unwrap();
    assert_eq!(backup_413.status(), 413);
    assert!(backup_413
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .contains("application/json"));
    let backup_413_json: Value = backup_413.json().await.unwrap();
    assert_eq!(backup_413_json["code"], 413);
    assert!(backup_413_json["message"].is_string());

    // 3. `upload` with invalid Content-Type returns uniform JSON `ApiErrorBody` (400)
    let upload_bad_ct = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token)
        .header(header::CONTENT_TYPE, "text/plain")
        .body("not multipart")
        .send()
        .await
        .unwrap();
    assert_eq!(upload_bad_ct.status(), 400);
    assert!(upload_bad_ct
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .contains("application/json"));
    let upload_bad_ct_json: Value = upload_bad_ct.json().await.unwrap();
    assert_eq!(upload_bad_ct_json["code"], 400);
    assert!(upload_bad_ct_json["message"].is_string());

    // 4. Overlong `q` (> 128 chars) rejected with 400 across directory/links, search/suggest, weather/cities
    let overlong_q = "a".repeat(129);
    for path in [
        format!("/api/v1/directory/links?q={overlong_q}"),
        format!("/api/v1/search/suggest?q={overlong_q}"),
        format!("/api/v1/widgets/weather/cities?q={overlong_q}"),
    ] {
        let res = client
            .get(format!("{}{path}", srv.base_url))
            .send()
            .await
            .unwrap();
        assert_eq!(
            res.status(),
            400,
            "expected 400 for overlong query param on {path}"
        );
        let body: Value = res.json().await.unwrap();
        assert_eq!(body["code"], 400);
    }
}
