//! Comprehensive P0 / P1 / P2 backend audit regression tests.

use std::{
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::{Duration, SystemTime},
};

use axum::{
    http::{header, HeaderMap, StatusCode},
    routing::post,
    Json, Router,
};
use serde_json::{json, Value};
use tokio::sync::Barrier;
use uuid::Uuid;
use webdesk_backend::{
    build_router,
    config::AppConfig,
    crypto, db, healthcheck_probe_url, init_app_state,
    models::{validate_safe_custom_css, AuthRateLimiter, DesktopConfig, ShardedRateLimiter},
    ops,
    routes::{
        ai::redact_ai_secrets_with_key,
        share::sanitize_shared_config,
        upload::{validate_raster_dimensions, validate_safe_svg},
    },
};

mod common;
use common::{build_multipart_body, TestServer};

type AuditTestServer = TestServer;

async fn register_user(
    client: &reqwest::Client,
    base_url: &str,
    username: &str,
) -> (String, String) {
    let (token, cookie, _) = common::register_user(
        client,
        base_url,
        username,
        &format!("{username}@example.com"),
    )
    .await;
    (token, cookie)
}

#[test]
fn p0_svg_blocks_nested_style_children_and_unescaped_lt_in_attributes() {
    let valid_style_svg = br#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
        <style>.a { fill: #3b82f6; }</style>
        <rect class="a" width="24" height="24"/>
    </svg>"#;
    assert!(validate_safe_svg(valid_style_svg).is_ok());

    for bypass in [
        // Nested <style> attempting single-bool reset bypass
        r#"<svg xmlns="http://www.w3.org/2000/svg"><style><style></style>@import url("https://evil.example.com/a.css");</style></svg>"#,
        // Any child element inside <style>
        r#"<svg xmlns="http://www.w3.org/2000/svg"><style><g/>.a{fill:red}</style></svg>"#,
        r#"<svg xmlns="http://www.w3.org/2000/svg"><style><rect width="1" height="1"/></style></svg>"#,
        // Unescaped `<` inside attribute value (XML syntax violation / parser differential)
        r#"<svg xmlns="http://www.w3.org/2000/svg"><rect id="a<script>" width="10" height="10"/></svg>"#,
        r#"<svg xmlns="http://www.w3.org/2000/svg"><rect data-x='foo<bar' width="10" height="10"/></svg>"#,
    ] {
        assert!(
            validate_safe_svg(bypass.as_bytes()).is_err(),
            "expected SVG validator to reject bypass payload: {bypass}"
        );
    }
}

#[tokio::test]
async fn p0_weather_coords_cache_cannot_be_poisoned_by_requested_city() {
    let srv = AuditTestServer::spawn(AppConfig::default()).await;
    let client = reqwest::Client::new();

    // Seed an authoritative cached entry under coords (39.90, 116.41) OR trigger cold load fallback
    // Even if caller passes `city=PoisonedCity`, the response for caller may display `PoisonedCity`,
    // while the shared cache and a subsequent caller WITHOUT `city` MUST NEVER see `PoisonedCity`!
    let first: Value = client
        .get(format!(
            "{}/api/v1/widgets/weather?lat=39.9042&lon=116.4074&city=EvilSpoofCity",
            srv.base_url
        ))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(first["code"], 0);
    assert_eq!(first["data"]["city"], "EvilSpoofCity");

    // Check L1 & L2 cache directly (if live weather populated cache) AND query again without `city`
    if let Some(cached) = srv
        .state
        .mem_cache_get("weather:v2:coords:39.90,116.41")
        .await
    {
        assert_ne!(
            cached["city"].as_str(),
            Some("EvilSpoofCity"),
            "shared L1 weather coords cache must NEVER store caller-provided city name"
        );
    }
    if let Some(raw_l2) = db::cache_get(&srv.state.read_db, "weather:v2:coords:39.90,116.41").await
    {
        assert!(
            !raw_l2.contains("EvilSpoofCity"),
            "shared L2 SQLite weather coords cache must NEVER store caller-provided city name"
        );
    }

    let second: Value = client
        .get(format!(
            "{}/api/v1/widgets/weather?lat=39.9042&lon=116.4074",
            srv.base_url
        ))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(second["code"], 0);
    assert_ne!(
        second["data"]["city"].as_str(),
        Some("EvilSpoofCity"),
        "second caller querying same coordinates without city must never see poisoned city"
    );
}

#[tokio::test]
async fn p0_auth_concurrent_login_burst_prevents_toctou_and_sets_retry_after_and_write_limits() {
    let srv = AuditTestServer::spawn(AppConfig::default()).await;
    let client = reqwest::Client::new();
    let (token, _cookie) = register_user(&client, &srv.base_url, "burst_user").await;

    // Launch 20 concurrent wrong-password logins simultaneously -> at most 10 may reach Argon2id (401),
    // the remaining >=10 MUST be rejected immediately with 429 + Retry-After header!
    let mut handles = Vec::new();
    for _ in 0..20 {
        let c = client.clone();
        let url = format!("{}/api/v1/auth/login", srv.base_url);
        handles.push(tokio::spawn(async move {
            let resp = c
                .post(url)
                .json(&json!({
                    "account": "burst_user",
                    "password": "WrongPassword999!"
                }))
                .send()
                .await
                .unwrap();
            let status = resp.status();
            let retry_after = resp
                .headers()
                .get(header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok())
                .map(ToString::to_string);
            (status, retry_after)
        }));
    }

    let mut count_401 = 0usize;
    let mut count_429 = 0usize;
    for h in handles {
        let (status, retry_after) = h.await.unwrap();
        match status {
            StatusCode::UNAUTHORIZED => count_401 += 1,
            StatusCode::TOO_MANY_REQUESTS => {
                count_429 += 1;
                assert_eq!(
                    retry_after.as_deref(),
                    Some("60"),
                    "429 responses must include Retry-After: 60 header"
                );
            }
            other => panic!("unexpected status in concurrent login burst: {other}"),
        }
    }
    assert!(
        count_401 <= 10,
        "TOCTOU guard failed: expected <= 10 attempts reaching Argon2id, got {count_401}"
    );
    assert!(
        count_429 >= 10,
        "expected >= 10 requests rejected with 429, got {count_429}"
    );

    // Verify write_rate_limiter is active on PUT /user/profile (60/min -> 61st returns 429)
    let mut hit_profile_429 = false;
    for i in 0..65 {
        let resp = client
            .put(format!("{}/api/v1/user/profile", srv.base_url))
            .bearer_auth(&token)
            .json(&json!({ "nickname": format!("nick_{i}") }))
            .send()
            .await
            .unwrap();
        if resp.status() == StatusCode::TOO_MANY_REQUESTS {
            assert_eq!(
                resp.headers()
                    .get(header::RETRY_AFTER)
                    .and_then(|v| v.to_str().ok()),
                Some("60")
            );
            hit_profile_429 = true;
            break;
        }
        assert_eq!(resp.status(), StatusCode::OK);
    }
    assert!(
        hit_profile_429,
        "PUT /user/profile must enforce write_rate_limiter"
    );

    // Verify write_rate_limiter on PUT /ai/settings
    let mut hit_ai_settings_429 = false;
    for _ in 0..65 {
        let resp = client
            .put(format!("{}/api/v1/ai/settings", srv.base_url))
            .bearer_auth(&token)
            .json(&json!({
                "syncEnabled": false,
                "baseUrl": "https://api.openai.com/v1",
                "model": "gpt-4o-mini"
            }))
            .send()
            .await
            .unwrap();
        if resp.status() == StatusCode::TOO_MANY_REQUESTS {
            hit_ai_settings_429 = true;
            break;
        }
        assert_eq!(resp.status(), StatusCode::OK);
    }
    assert!(
        hit_ai_settings_429,
        "PUT /ai/settings must enforce write_rate_limiter"
    );

    // Verify write_rate_limiter on POST /wallpapers/favorites
    let mut hit_wp_fav_429 = false;
    for _ in 0..65 {
        let resp = client
            .post(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
            .bearer_auth(&token)
            .json(&json!({
                "type": "solid",
                "url": "#1e293b",
                "title": "Slate"
            }))
            .send()
            .await
            .unwrap();
        if resp.status() == StatusCode::TOO_MANY_REQUESTS {
            hit_wp_fav_429 = true;
            break;
        }
        assert_eq!(resp.status(), StatusCode::OK);
    }
    assert!(
        hit_wp_fav_429,
        "POST /wallpapers/favorites must enforce write_rate_limiter"
    );
}

#[tokio::test]
async fn p0_health_returns_503_degraded_and_probe_url_targets_bound_ip() {
    assert_eq!(
        healthcheck_probe_url("0.0.0.0", 3000),
        "http://127.0.0.1:3000/api/v1/health"
    );
    assert_eq!(
        healthcheck_probe_url("::", 3000),
        "http://[::1]:3000/api/v1/health"
    );
    assert_eq!(
        healthcheck_probe_url("::1", 3000),
        "http://[::1]:3000/api/v1/health"
    );
    assert_eq!(
        healthcheck_probe_url("10.0.0.5", 8080),
        "http://10.0.0.5:8080/api/v1/health"
    );
    assert_eq!(
        healthcheck_probe_url("fd00::42", 8080),
        "http://[fd00::42]:8080/api/v1/health"
    );

    let srv = AuditTestServer::spawn(AppConfig::default()).await;
    let client = reqwest::Client::new();

    // 1. Healthy -> HTTP 200 + status == "ok"
    let ok_resp = client
        .get(format!("{}/api/v1/health", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(ok_resp.status(), StatusCode::OK);
    let ok_body: Value = ok_resp.json().await.unwrap();
    assert_eq!(ok_body["code"], 0);
    assert_eq!(ok_body["data"]["status"], "ok");
    assert_eq!(ok_body["data"]["dbWritable"], true);
    assert_eq!(ok_body["data"]["uploadDirWritable"], true);

    // 2. Remove upload_dir + invalidate health probe cache -> HTTP 503 + status == "degraded"
    let _ = std::fs::remove_dir_all(&srv.state.config.upload_dir);
    srv.state.invalidate_health_probe_cache().await;

    let degraded_resp = client
        .get(format!("{}/api/v1/health", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(degraded_resp.status(), StatusCode::SERVICE_UNAVAILABLE);
    let degraded_body: Value = degraded_resp.json().await.unwrap();
    assert_eq!(degraded_body["code"], 503);
    assert_eq!(degraded_body["data"]["status"], "degraded");
    assert_eq!(degraded_body["data"]["uploadDirWritable"], false);

    // 3. Verify cleanup_stale_tmp_files cleans `.write-probe-*` files as well
    let tmp_dir = db::upload_temp_dir(std::path::Path::new(&srv.state.config.upload_dir));
    std::fs::create_dir_all(&tmp_dir).unwrap();
    let probe_file = tmp_dir.join(".write-probe-orphaned");
    std::fs::write(&probe_file, b"").unwrap();
    assert_eq!(
        db::cleanup_stale_tmp_files(&tmp_dir, std::time::Duration::ZERO).await,
        1
    );
    assert!(!probe_file.exists());
}

#[test]
fn p0_app_config_debug_redacts_secrets_and_supports_docker_secret_files_and_rotation() {
    let dir = std::env::temp_dir().join(format!("webdesk-secrets-test-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let jwt_file = dir.join("jwt_secret");
    let enc_file = dir.join("ai_enc_key");
    std::fs::write(
        &jwt_file,
        "super-secret-jwt-file-value-at-least-32-bytes!\n",
    )
    .unwrap();
    std::fs::write(
        &enc_file,
        "super-secret-aes-file-value-at-least-32-bytes!\n",
    )
    .unwrap();

    let cfg = AppConfig::try_from_lookup(|k| match k {
        "WEBDESK_ENV" => Some("production".to_string()),
        "JWT_SECRET_FILE" => Some(jwt_file.to_string_lossy().to_string()),
        "JWT_SECRET_PREVIOUS" => {
            Some("previous-jwt-secret-key-for-smooth-rotation-32b!".to_string())
        }
        "AI_ENCRYPTION_KEY_FILE" => Some(enc_file.to_string_lossy().to_string()),
        "AI_ENCRYPTION_KEY_PREVIOUS" => {
            Some("previous-aes-encryption-key-for-smooth-rotation!".to_string())
        }
        "AI_ALLOWED_LOCAL_HOSTS" => Some("host.docker.internal, 192.168.1.50".to_string()),
        "DAILY_HOT_API_URL" => Some("http://dailyhot:6688".to_string()),
        "METRICS_TOKEN" => Some("super-secret-metrics-bearer-token".to_string()),
        "LOG_FORMAT" => Some("json".to_string()),
        _ => None,
    })
    .expect("docker secret files and rotation keys should load cleanly");

    assert_eq!(
        cfg.jwt_secret,
        "super-secret-jwt-file-value-at-least-32-bytes!"
    );
    assert_eq!(
        cfg.encryption_key,
        "super-secret-aes-file-value-at-least-32-bytes!"
    );
    assert_eq!(
        cfg.ai_allowed_local_hosts,
        vec!["host.docker.internal", "192.168.1.50"]
    );
    assert_eq!(
        cfg.daily_hot_api_url.as_deref(),
        Some("http://dailyhot:6688")
    );
    assert_eq!(cfg.log_format, "json");

    // Debug output MUST NEVER contain raw secrets!
    let debug_str = format!("{cfg:?}");
    assert!(debug_str.contains("[REDACTED]"));
    assert!(!debug_str.contains("super-secret-jwt-file-value"));
    assert!(!debug_str.contains("previous-jwt-secret-key"));
    assert!(!debug_str.contains("super-secret-aes-file-value"));
    assert!(!debug_str.contains("previous-aes-encryption-key"));
    assert!(!debug_str.contains("super-secret-metrics-bearer-token"));

    // Verify JWT rotation fallback works cleanly
    let old_token = crypto::sign_jwt_with_version(
        "user-1",
        "alice",
        0,
        cfg.jwt_secret_previous.as_deref().unwrap(),
        7,
    )
    .unwrap();
    let verified = crypto::verify_jwt_with_fallback(
        &old_token,
        &cfg.jwt_secret,
        cfg.jwt_secret_previous.as_deref(),
    )
    .expect("JWT signed with previous secret must verify during rotation");
    assert_eq!(verified.sub, "user-1");

    // Verify AES-GCM rotation fallback flags `needs_reencrypt = true`
    let (old_ct, old_nonce) = crypto::encrypt_secret_with_aad(
        "sk-rotation-test-key",
        cfg.encryption_key_previous.as_deref().unwrap(),
        b"user-1",
    )
    .unwrap();
    let (plain, needs_reencrypt) = crypto::decrypt_secret_with_aad_fallback_zeroizing(
        &old_ct,
        &old_nonce,
        &cfg.encryption_key,
        cfg.encryption_key_previous.as_deref(),
        b"user-1",
    )
    .expect("ciphertext from previous key must decrypt");
    assert_eq!(plain.as_str(), "sk-rotation-test-key");
    assert!(needs_reencrypt);

    // Invalid DAILY_HOT_API_URL targeting cloud metadata MUST fail startup!
    let bad_hot = AppConfig::try_from_lookup(|k| match k {
        "DAILY_HOT_API_URL" => Some("http://169.254.169.254/latest/meta-data".to_string()),
        _ => None,
    });
    assert!(
        bad_hot.is_err(),
        "DAILY_HOT_API_URL pointing to 169.254.169.254 must fail startup validation"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn p0_spa_fallback_returns_json_404_for_unknown_api_and_sets_security_and_cache_headers() {
    let dist_root = std::env::temp_dir().join(format!("webdesk-spa-dist-{}", Uuid::new_v4()));
    let assets_dir = dist_root.join("assets");
    std::fs::create_dir_all(&assets_dir).unwrap();
    std::fs::write(
        dist_root.join("index.html"),
        "<!doctype html><html><body>WebDesk SPA</body></html>",
    )
    .unwrap();
    std::fs::write(assets_dir.join("app-abc123.js"), "console.log('ok');").unwrap();

    let cfg = AppConfig {
        frontend_dist_dir: dist_root.to_string_lossy().to_string(),
        ..AppConfig::default()
    };
    let srv = AuditTestServer::spawn(cfg).await;
    let client = reqwest::Client::new();

    // 1. Unknown `/api/v1/*` MUST return JSON 404 (NOT index.html!)
    let api_404 = client
        .get(format!("{}/api/v1/nonexistent-endpoint", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(api_404.status(), StatusCode::NOT_FOUND);
    let body_404: Value = api_404.json().await.unwrap();
    assert_eq!(body_404["code"], 404);

    // 2. SPA route returns index.html with Cache-Control: no-cache, CSP, and Permissions-Policy
    let spa_resp = client
        .get(format!("{}/some/client/route", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(spa_resp.status(), StatusCode::OK);
    assert_eq!(
        spa_resp
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("no-cache")
    );
    assert!(spa_resp
        .headers()
        .get(header::CONTENT_SECURITY_POLICY)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.contains("default-src 'self'")));
    assert!(spa_resp
        .headers()
        .get("permissions-policy")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.contains("camera=()")));

    // 3. `/assets/*` returns immutable long-lived Cache-Control
    let asset_resp = client
        .get(format!("{}/assets/app-abc123.js", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(asset_resp.status(), StatusCode::OK);
    assert_eq!(
        asset_resp
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("public, max-age=31536000, immutable")
    );

    // 4. Read-only directory/categories and preset wallpapers/list include Cache-Control: public, max-age=300
    let dir_cats = client
        .get(format!("{}/api/v1/directory/categories", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(dir_cats.status(), StatusCode::OK);
    assert_eq!(
        dir_cats
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("public, max-age=300")
    );

    let wp_list = client
        .get(format!(
            "{}/api/v1/wallpapers/list?category=curated",
            srv.base_url
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(wp_list.status(), StatusCode::OK);
    assert_eq!(
        wp_list
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("public, max-age=300")
    );

    let _ = std::fs::remove_dir_all(&dist_root);
}

#[tokio::test]
async fn p0_p1_ai_proxy_enforces_https_for_public_and_preserves_json_content_type_on_stream() {
    // Spawn a local mock OpenAI-compatible server that returns application/json even when stream=true
    let mock_hits = Arc::new(AtomicUsize::new(0));
    let mock_hits_ref = Arc::clone(&mock_hits);
    let mock_app = Router::new().route(
        "/v1/chat/completions",
        post(move || {
            let hits = Arc::clone(&mock_hits_ref);
            async move {
                hits.fetch_add(1, Ordering::SeqCst);
                Json(json!({
                    "id": "chatcmpl-json-fallback",
                    "model": "mock-model",
                    "choices": [{
                        "message": { "role": "assistant", "content": "hello from json" }
                    }]
                }))
            }
        }),
    );
    let mock_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mock_port = mock_listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        axum::serve(mock_listener, mock_app).await.unwrap();
    });

    let mut cfg = AppConfig {
        ai_allow_local_base_url: true,
        ai_allowed_local_hosts: vec!["host.docker.internal".to_string()],
        ..AppConfig::default()
    };
    cfg.ai_allowed_local_ports.push(mock_port);

    let srv = AuditTestServer::spawn(cfg).await;
    let client = reqwest::Client::new();
    let (token, _) = register_user(&client, &srv.base_url, "ai_https_user").await;

    // 1. Public plaintext HTTP AI baseUrl MUST be rejected (400) on BOTH /ai/settings and /ai/chat
    let settings_http = client
        .put(format!("{}/api/v1/ai/settings", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "syncEnabled": true,
            "baseUrl": "http://api.openai.com/v1",
            "model": "gpt-4o-mini",
            "apiKey": "sk-test-123456"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(settings_http.status(), StatusCode::BAD_REQUEST);

    let chat_http = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "baseUrl": "http://api.openai.com/v1",
            "apiKey": "sk-test-123456",
            "model": "gpt-4o-mini",
            "messages": [{"role": "user", "content": "hi"}],
            "stream": false
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(chat_http.status(), StatusCode::BAD_REQUEST);

    // 2. Oversized apiKey (> 1024 bytes) MUST be rejected (400)
    let oversized_key_res = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "baseUrl": format!("http://127.0.0.1:{mock_port}/v1"),
            "apiKey": "k".repeat(1025),
            "model": "mock-model",
            "messages": [{"role": "user", "content": "hi"}],
            "stream": false
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(oversized_key_res.status(), StatusCode::BAD_REQUEST);

    // 3. Deeply nested tool_calls (> 8 levels) MUST be rejected (400)
    let mut deep = json!("leaf");
    for _ in 0..10 {
        deep = json!({ "nested": deep });
    }
    let deep_tc_res = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "baseUrl": format!("http://127.0.0.1:{mock_port}/v1"),
            "model": "mock-model",
            "messages": [{"role": "assistant", "content": null, "tool_calls": [deep]}],
            "stream": false
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(deep_tc_res.status(), StatusCode::BAD_REQUEST);

    // 4. Local loopback HTTP allowed when AI_ALLOW_LOCAL_BASE_URL=true + allowlisted port,
    //    AND when upstream returns application/json on stream=true, Content-Type stays application/json!
    let stream_json_res = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "baseUrl": format!("http://127.0.0.1:{mock_port}/v1"),
            "model": "mock-model",
            "messages": [{"role": "user", "content": "hi"}],
            "stream": true
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(stream_json_res.status(), StatusCode::OK);
    let ct = stream_json_res
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(
        ct.contains("application/json"),
        "expected preserved application/json Content-Type, got {ct}"
    );
    assert_eq!(mock_hits.load(Ordering::SeqCst), 1);

    // 5. Allowlisted AI_ALLOWED_LOCAL_HOSTS (`host.docker.internal`) passes static settings validation
    let docker_host_settings = client
        .put(format!("{}/api/v1/ai/settings", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "syncEnabled": false,
            "baseUrl": format!("http://host.docker.internal:{mock_port}/v1"),
            "model": "llama3"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(docker_host_settings.status(), StatusCode::OK);
}

#[tokio::test]
async fn p0_strict_same_origin_cookie_csrf_allows_matching_host_and_blocks_mismatches() {
    // Configure CORS_ORIGINS to something unrelated so ONLY strict same-origin matching can pass!
    let cfg = AppConfig {
        cors_origins: vec!["https://other.example.com".to_string()],
        ..AppConfig::default()
    };
    let srv = AuditTestServer::spawn(cfg).await;
    let client = reqwest::Client::new();
    let (_token, cookie) = register_user(&client, &srv.base_url, "csrf_user").await;

    let origin = srv.base_url.clone(); // e.g. http://127.0.0.1:<port>
    let host_header = origin.strip_prefix("http://").unwrap().to_string();

    // 1. Strict same-origin (Origin host+port == Host, Sec-Fetch-Site: same-origin) -> 200 OK
    let ok_res = client
        .put(format!("{}/api/v1/user/profile", srv.base_url))
        .header(header::COOKIE, &cookie)
        .header(header::ORIGIN, &origin)
        .header(header::HOST, &host_header)
        .header("sec-fetch-site", "same-origin")
        .json(&json!({ "nickname": "SameOriginOK" }))
        .send()
        .await
        .unwrap();
    assert_eq!(ok_res.status(), StatusCode::OK);

    // 2. Same host+port BUT Sec-Fetch-Site: same-site -> 403 Forbidden
    let same_site_res = client
        .put(format!("{}/api/v1/user/profile", srv.base_url))
        .header(header::COOKIE, &cookie)
        .header(header::ORIGIN, &origin)
        .header(header::HOST, &host_header)
        .header("sec-fetch-site", "same-site")
        .json(&json!({ "nickname": "BlockedSameSite" }))
        .send()
        .await
        .unwrap();
    assert_eq!(same_site_res.status(), StatusCode::FORBIDDEN);

    // 3. Different port on same host -> 403 Forbidden
    let diff_port_res = client
        .put(format!("{}/api/v1/user/profile", srv.base_url))
        .header(header::COOKIE, &cookie)
        .header(header::ORIGIN, "http://127.0.0.1:65432")
        .header(header::HOST, &host_header)
        .header("sec-fetch-site", "same-origin")
        .json(&json!({ "nickname": "BlockedDiffPort" }))
        .send()
        .await
        .unwrap();
    assert_eq!(diff_port_res.status(), StatusCode::FORBIDDEN);
}

#[test]
fn p1_share_sanitizes_custom_font_url_and_css_rejects_unclosed_comment() {
    let mut cfg: DesktopConfig = webdesk_backend::models::default_desktop_config("__nonexistent__");
    cfg.settings.layout.custom_font_url =
        Some("https://fonts.googleapis.com/css2?family=Inter".to_string());
    sanitize_shared_config(&mut cfg, false);
    assert_eq!(
        cfg.settings.layout.custom_font_url, None,
        "external customFontUrl must be stripped from shared configs"
    );

    cfg.settings.layout.custom_font_url = Some("/uploads/../secret.woff2".to_string());
    sanitize_shared_config(&mut cfg, false);
    assert_eq!(cfg.settings.layout.custom_font_url, None);

    cfg.settings.layout.custom_font_url = Some("/uploads/font-123.woff2".to_string());
    sanitize_shared_config(&mut cfg, false);
    assert_eq!(
        cfg.settings.layout.custom_font_url.as_deref(),
        Some("/uploads/font-123.woff2")
    );

    // CSS unclosed `/*` comment MUST fail closed
    assert!(validate_safe_custom_css("body { color: red; } /* unclosed comment").is_err());
    assert!(validate_safe_custom_css("/* closed */ body { color: red; }").is_ok());
}

#[tokio::test]
async fn p0_upload_fail_fast_magic_bytes_and_purpose_cap() {
    let srv = AuditTestServer::spawn(AppConfig::default()).await;
    let client = reqwest::Client::new();
    let (token, _) = register_user(&client, &srv.base_url, "upload_ff_user").await;
    let boundary = "webdesk-ff-boundary";

    // 1. Oversized `purpose` field (> 64 bytes) -> 400 Bad Request
    let long_purpose = "a".repeat(80);
    let mut purpose_body = Vec::new();
    purpose_body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"purpose\"\r\n\r\n{long_purpose}\r\n--{boundary}--\r\n"
        )
        .as_bytes(),
    );
    let purpose_res = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(purpose_body)
        .send()
        .await
        .unwrap();
    assert_eq!(purpose_res.status(), StatusCode::BAD_REQUEST);

    // 2. Invalid raster magic bytes fails fast with 422 without leaving any temp file behind
    let mut bad_png = Vec::new();
    bad_png.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"purpose\"\r\n\r\nwallpaper\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"fake.png\"\r\nContent-Type: image/png\r\n\r\nNOT_A_PNG_HEADER_AT_ALL_0123456789\r\n--{boundary}--\r\n"
        )
        .as_bytes(),
    );
    let bad_res = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(bad_png)
        .send()
        .await
        .unwrap();
    assert_eq!(bad_res.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let tmp_dir = db::upload_temp_dir(std::path::Path::new(&srv.state.config.upload_dir));
    assert!(
        !tmp_dir.exists() || std::fs::read_dir(&tmp_dir).unwrap().count() == 0,
        "fail-fast raster magic check must not leave temp files behind"
    );
}

#[tokio::test]
async fn p2_metrics_endpoint_is_disabled_by_default_and_token_gated_when_configured() {
    // 1. Disabled by default -> 404
    let srv_disabled = AuditTestServer::spawn(AppConfig::default()).await;
    let client = reqwest::Client::new();
    let res_404 = client
        .get(format!("{}/metrics", srv_disabled.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(res_404.status(), StatusCode::NOT_FOUND);

    // 2. Enabled with METRICS_TOKEN -> 401 without/wrong token, 200 Prometheus text with valid token
    let cfg_enabled = AppConfig {
        metrics_token: Some("prom-secret-token-2026".to_string()),
        ..AppConfig::default()
    };
    let srv_enabled = AuditTestServer::spawn(cfg_enabled).await;

    let res_unauth = client
        .get(format!("{}/api/v1/metrics", srv_enabled.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(res_unauth.status(), StatusCode::UNAUTHORIZED);

    let res_ok = client
        .get(format!("{}/metrics", srv_enabled.base_url))
        .bearer_auth("prom-secret-token-2026")
        .send()
        .await
        .unwrap();
    assert_eq!(res_ok.status(), StatusCode::OK);
    let body = res_ok.text().await.unwrap();
    assert!(body.contains("webdesk_http_requests_total"));
    assert!(body.contains("webdesk_cache_l1_entries"));
    assert!(body.contains("webdesk_sqlite_pool_connections"));
    assert!(body.contains("webdesk_ai_streams_active"));
}

#[tokio::test]
async fn p2_ops_cli_helpers_init_env_backup_and_reset_password_work() {
    let dir = std::env::temp_dir().join(format!("webdesk-ops-cli-test-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();

    // 1. --init-env generates distinct strong secrets from root .env.example and refuses overwrite without --force
    let env_path = dir.join(".env.generated");
    ops::run_init_env_cli(&env_path, false).expect("init-env should succeed");
    assert!(ops::run_init_env_cli(&env_path, false).is_err());
    let env_content = std::fs::read_to_string(&env_path).unwrap();
    assert!(env_content.contains("CORS_ORIGINS=http://localhost:3000,http://127.0.0.1:3000"));
    assert!(
        !env_content.contains("localhost:5173"),
        "--init-env must stay aligned with root .env.example and not emit stale 5173 origins"
    );
    let jwt_line = env_content
        .lines()
        .find(|l| l.starts_with("JWT_SECRET="))
        .expect("JWT_SECRET line");
    let ai_line = env_content
        .lines()
        .find(|l| l.starts_with("AI_ENCRYPTION_KEY="))
        .expect("AI_ENCRYPTION_KEY line");
    let jwt_val = jwt_line.strip_prefix("JWT_SECRET=").unwrap();
    let ai_val = ai_line.strip_prefix("AI_ENCRYPTION_KEY=").unwrap();
    assert_eq!(jwt_val.len(), 64);
    assert_eq!(ai_val.len(), 64);
    assert_ne!(jwt_val, ai_val);

    // 2. --backup & --reset-password on a file-backed SQLite DB
    let db_path = dir.join("ops.db");
    let db_url = format!("sqlite:{}?mode=rwc", db_path.display());
    let pool = db::init_db(&db_url).await.unwrap();
    let old_hash = crypto::hash_password("OldPass123!").unwrap();
    let now = db::utc_now_rfc3339();
    sqlx::query(
        "INSERT INTO users (id, username, email, password_hash, nickname, avatar, token_version, created_at, updated_at) VALUES ('u1', 'ops_admin', 'ops@example.com', ?1, 'Ops', NULL, 0, ?2, ?2)",
    )
    .bind(&old_hash)
    .bind(&now)
    .execute(&pool)
    .await
    .unwrap();
    pool.close().await;

    // Reset password increments token_version and updates hash
    ops::run_reset_password_cli(
        &db_url,
        "ops_admin",
        zeroize::Zeroizing::new("NewStrongPass456!".to_string()),
    )
    .await
    .expect("reset-password should succeed");

    let verify_pool = db::init_db(&db_url).await.unwrap();
    let (new_hash, new_ver): (String, i64) = sqlx::query_as(
        "SELECT password_hash, token_version FROM users WHERE username = 'ops_admin'",
    )
    .fetch_one(&verify_pool)
    .await
    .unwrap();
    assert_eq!(new_ver, 1);
    assert!(crypto::verify_password("NewStrongPass456!", &new_hash).unwrap());
    assert!(!crypto::verify_password("OldPass123!", &new_hash).unwrap());
    verify_pool.close().await;

    // Online SQLite VACUUM INTO backup
    let backup_path = dir.join("backup.db");
    ops::run_backup_cli(&db_url, &backup_path)
        .await
        .expect("backup should succeed");
    assert!(backup_path.is_file());
    assert!(std::fs::metadata(&backup_path).unwrap().len() > 0);

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn p0_sharded_rate_limiter_repeated_rollbacks_do_not_evict_active_buckets() {
    // Single shard with capacity=4 makes eviction behavior 100% deterministic
    let limiter = ShardedRateLimiter::new(1, 4);

    // Insert 3 long-lived active buckets (300s window)
    for key in ["active:1", "active:2", "active:3"] {
        assert!(limiter.check_and_record(key, Duration::from_secs(300), 1));
        assert!(!limiter.check_and_record(key, Duration::from_secs(300), 1));
    }

    // Repeatedly reserve and roll back 300 distinct ephemeral keys (simulating successful logins)
    for i in 0..300 {
        let k = format!("ephemeral:{i}");
        let tok = limiter
            .try_reserve_slot(&k, Duration::from_secs(300), 5)
            .expect("ephemeral slot reserved");
        limiter.rollback_slot(&k, tok);
    }

    assert!(
        limiter.order_queue_len() <= 64,
        "order queue must stay compacted after repeated rollbacks (got {})",
        limiter.order_queue_len()
    );

    // Fill the 4th slot with a short-lived bucket (15ms), wait for it to expire, then insert a new key
    assert!(limiter.check_and_record("short:expiring", Duration::from_millis(15), 1));
    assert_eq!(limiter.len(), 4);
    tokio::time::sleep(Duration::from_millis(30)).await;

    assert!(limiter.check_and_record("fresh:entry", Duration::from_secs(300), 1));

    // All 3 long-lived active buckets MUST still be intact (not randomly evicted due to ghost keys!)
    for key in ["active:1", "active:2", "active:3"] {
        assert!(
            limiter.contains_key(key),
            "active bucket {key} must survive capacity eviction after rollbacks"
        );
        assert!(
            !limiter.check_and_record(key, Duration::from_secs(300), 1),
            "active bucket {key} must preserve its recorded timestamps"
        );
    }

    // Verify AuthRateLimiter::total_keys_len counts all 4 internal limiters
    let auth_rl = AuthRateLimiter::default();
    assert_eq!(auth_rl.total_keys_len(), 0);
    auth_rl.record_login_ip_and_account_failure("198.51.100.1", "alice");
    auth_rl.record_password_change_failure("u1", "198.51.100.1");
    assert!(auth_rl.check_and_record_register("reg:198.51.100.1".to_string()));
    assert_eq!(
        auth_rl.total_keys_len(),
        5,
        "total_keys_len must count ip + acct + pw_ip + pw_user + register keys"
    );
}

#[tokio::test]
async fn p0_upload_dir_physical_orphan_reconciliation_cleans_stale_unreferenced_files() {
    let dir = std::env::temp_dir().join(format!("webdesk-orphan-reconcile-{}", Uuid::new_v4()));
    let upload_dir = dir.join("uploads");
    std::fs::create_dir_all(&upload_dir).unwrap();

    let pool = db::init_db("sqlite::memory:").await.unwrap();
    let now = db::utc_now_rfc3339();
    let two_hours_ago = SystemTime::now() - Duration::from_secs(7200);

    // 1. Referenced file in DB (even if >1h old) -> MUST be kept
    let referenced_name = "referenced-old.png";
    let referenced_path = upload_dir.join(referenced_name);
    {
        let f = std::fs::File::create(&referenced_path).unwrap();
        f.set_modified(two_hours_ago).unwrap();
    }
    sqlx::query(
        "INSERT INTO uploads (id, user_id, purpose, filename, original_name, mime_type, size_bytes, created_at) VALUES ('up-ref', NULL, 'wallpaper', ?1, 'a.png', 'image/png', 16, ?2)",
    )
    .bind(referenced_name)
    .bind(&now)
    .execute(&pool)
    .await
    .unwrap();
    // Attach to a real user so the DB-orphan pass doesn't remove it
    sqlx::query(
        "INSERT INTO users (id, username, email, password_hash, nickname, avatar, token_version, created_at, updated_at) VALUES ('u-ref', 'ref_user', NULL, 'hash', 'Ref', NULL, 0, ?1, ?1)",
    )
    .bind(&now)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("UPDATE uploads SET user_id = 'u-ref' WHERE id = 'up-ref'")
        .execute(&pool)
        .await
        .unwrap();

    // 2. Unreferenced recent file (< 1h old) -> MUST be kept (protects in-flight uploads)
    let fresh_orphan_path = upload_dir.join("fresh-unreferenced.png");
    std::fs::write(&fresh_orphan_path, b"fresh").unwrap();

    // 3. Unreferenced stale file (> 1h old) -> MUST be deleted by reconciliation
    let stale_orphan_path = upload_dir.join("stale-physical-orphan.png");
    {
        let f = std::fs::File::create(&stale_orphan_path).unwrap();
        f.set_modified(two_hours_ago).unwrap();
    }

    let reclaimed = db::cleanup_orphan_uploads(&pool, &upload_dir)
        .await
        .expect("cleanup_orphan_uploads");
    assert_eq!(
        reclaimed, 1,
        "exactly 1 stale physical orphan should be removed"
    );
    assert!(referenced_path.exists(), "DB-referenced file must be kept");
    assert!(
        fresh_orphan_path.exists(),
        "unreferenced file newer than 1h must be kept"
    );
    assert!(
        !stale_orphan_path.exists(),
        "stale physical orphan older than 1h must be removed"
    );

    pool.close().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn p1_svg_use_billion_laughs_cycles_and_raster_dimension_bombs_rejected() {
    // 1. SVG <use> Billion Laughs exponential amplification bomb -> rejected
    let billion_laughs_svg = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
        <defs>
            <circle id="leaf" cx="12" cy="12" r="1"/>
            <g id="g1"><use href="#leaf"/><use href="#leaf"/><use href="#leaf"/><use href="#leaf"/><use href="#leaf"/><use href="#leaf"/></g>
            <g id="g2"><use href="#g1"/><use href="#g1"/><use href="#g1"/><use href="#g1"/><use href="#g1"/><use href="#g1"/></g>
            <g id="g3"><use href="#g2"/><use href="#g2"/><use href="#g2"/><use href="#g2"/><use href="#g2"/><use href="#g2"/></g>
            <g id="g4"><use href="#g3"/><use href="#g3"/><use href="#g3"/><use href="#g3"/><use href="#g3"/><use href="#g3"/></g>
        </defs>
        <use href="#g4"/>
    </svg>"##;
    assert!(
        validate_safe_svg(billion_laughs_svg.as_bytes()).is_err(),
        "SVG <use> exponential expansion bomb must be rejected"
    );

    // 2. Cyclic <use> reference -> rejected
    let cyclic_svg = r##"<svg xmlns="http://www.w3.org/2000/svg">
        <defs>
            <g id="a"><use href="#b"/></g>
            <g id="b"><use href="#a"/></g>
        </defs>
        <use href="#a"/>
    </svg>"##;
    assert!(
        validate_safe_svg(cyclic_svg.as_bytes()).is_err(),
        "cyclic SVG <use> must be rejected"
    );

    // 3. Raster PNG decompression bomb (20000x20000 IHDR) -> rejected
    let mut bomb_png = Vec::new();
    bomb_png.extend_from_slice(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);
    bomb_png.extend_from_slice(&13u32.to_be_bytes());
    bomb_png.extend_from_slice(b"IHDR");
    bomb_png.extend_from_slice(&20_000u32.to_be_bytes());
    bomb_png.extend_from_slice(&20_000u32.to_be_bytes());
    bomb_png.extend_from_slice(&[8, 6, 0, 0, 0]);
    assert!(
        validate_raster_dimensions("png", &bomb_png).is_err(),
        "20000x20000 PNG decompression bomb must be rejected"
    );

    // 4. Verify HTTP /api/v1/upload returns 422 for both bombs
    let srv = TestServer::spawn_default().await;
    let client = reqwest::Client::new();
    let (token, _) = register_user(&client, &srv.base_url, "bomb_tester").await;
    let boundary = "webdesk-bomb-boundary";

    let svg_body = build_multipart_body(
        boundary,
        Some("icon"),
        "bomb.svg",
        "image/svg+xml",
        billion_laughs_svg.as_bytes(),
    );
    let svg_res = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(svg_body)
        .send()
        .await
        .unwrap();
    assert_eq!(svg_res.status(), StatusCode::UNPROCESSABLE_ENTITY);

    let png_body = build_multipart_body(
        boundary,
        Some("wallpaper"),
        "bomb.png",
        "image/png",
        &bomb_png,
    );
    let png_res = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(png_body)
        .send()
        .await
        .unwrap();
    assert_eq!(png_res.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // 5. Verify exact active api_key redaction (non-sk- key format)
    let raw_err = "upstream rejected token AIzaSySecretKey99887766 in header";
    let redacted = redact_ai_secrets_with_key(raw_err, "AIzaSySecretKey99887766");
    assert!(!redacted.contains("AIzaSySecretKey99887766"));
    assert!(redacted.contains("[REDACTED]"));

    srv.shutdown().await;
}

#[tokio::test]
async fn p2_key_rotation_end_to_end_http_jwt_and_ai_secret_transparent_upgrade() {
    let dir = std::env::temp_dir().join(format!("webdesk-key-rotation-{}", Uuid::new_v4()));
    let upload_dir = dir.join("uploads");
    std::fs::create_dir_all(&upload_dir).unwrap();
    let db_path = dir.join("rotation.db");
    let db_url = format!("sqlite:{}?mode=rwc", db_path.display());

    // Local mock OpenAI server capturing the Authorization header sent by the backend
    let seen_auth = Arc::new(Mutex::new(Option::<String>::None));
    let seen_auth_ref = Arc::clone(&seen_auth);
    let mock_app = Router::new().route(
        "/v1/chat/completions",
        post(move |headers: HeaderMap| {
            let slot = Arc::clone(&seen_auth_ref);
            async move {
                let auth = headers
                    .get(header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    .map(ToString::to_string);
                *slot.lock().unwrap() = auth;
                Json(json!({
                    "model": "mock-rot",
                    "choices": [{ "message": { "role": "assistant", "content": "rotated-ok" } }]
                }))
            }
        }),
    );
    let mock_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mock_port = mock_listener.local_addr().unwrap().port();
    let mock_handle = tokio::spawn(async move {
        let _ = axum::serve(mock_listener, mock_app).await;
    });

    let old_jwt_secret = "old-jwt-secret-rotation-key-2026-aaaaaaaaaaaaaaaa";
    let new_jwt_secret = "new-jwt-secret-rotation-key-2026-bbbbbbbbbbbbbbbb";
    let old_enc_key = "old-enc-secret-rotation-key-2026-cccccccccccccccc";
    let new_enc_key = "new-enc-secret-rotation-key-2026-dddddddddddddddd";
    let user_api_key = "gsk_rotation_live_secret_key_99887766";

    // Phase 1: Run server with OLD keys, register user, and store encrypted cloud AI key
    let mut cfg1 = AppConfig {
        database_url: db_url.clone(),
        upload_dir: upload_dir.to_string_lossy().to_string(),
        frontend_dist_dir: dir.join("__no_dist__").to_string_lossy().to_string(),
        jwt_secret: old_jwt_secret.to_string(),
        encryption_key: old_enc_key.to_string(),
        ai_allow_local_base_url: true,
        ..AppConfig::default()
    };
    cfg1.ai_allowed_local_ports.push(mock_port);
    let state1 = init_app_state(cfg1).await.expect("init phase 1 state");
    let app1 = build_router(Arc::clone(&state1));
    let l1 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr1 = l1.local_addr().unwrap();
    let h1 = tokio::spawn(async move {
        let _ = axum::serve(
            l1,
            app1.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await;
    });

    let client = reqwest::Client::new();
    let (old_token, _, user_id) = common::register_user(
        &client,
        &format!("http://{addr1}"),
        "rot_user",
        "rot@example.com",
    )
    .await;

    let put_ai = client
        .put(format!("http://{addr1}/api/v1/ai/settings"))
        .bearer_auth(&old_token)
        .json(&json!({
            "syncEnabled": true,
            "baseUrl": format!("http://127.0.0.1:{mock_port}/v1"),
            "model": "mock-rot",
            "apiKey": user_api_key
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(put_ai.status(), StatusCode::OK);

    let (old_ct, old_nonce): (String, String) = sqlx::query_as(
        "SELECT api_key_encrypted, api_key_nonce FROM ai_user_settings WHERE user_id = ?1",
    )
    .bind(&user_id)
    .fetch_one(&state1.read_db)
    .await
    .unwrap();

    h1.abort();
    state1.shutdown().await;

    // Phase 2: Restart against the SAME SQLite DB with NEW primary keys + OLD previous keys
    let mut cfg2 = AppConfig {
        database_url: db_url.clone(),
        upload_dir: upload_dir.to_string_lossy().to_string(),
        frontend_dist_dir: dir.join("__no_dist__").to_string_lossy().to_string(),
        jwt_secret: new_jwt_secret.to_string(),
        jwt_secret_previous: Some(old_jwt_secret.to_string()),
        encryption_key: new_enc_key.to_string(),
        encryption_key_previous: Some(old_enc_key.to_string()),
        ai_allow_local_base_url: true,
        ..AppConfig::default()
    };
    cfg2.ai_allowed_local_ports.push(mock_port);
    let state2 = init_app_state(cfg2).await.expect("init phase 2 state");
    let app2 = build_router(Arc::clone(&state2));
    let l2 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr2 = l2.local_addr().unwrap();
    let h2 = tokio::spawn(async move {
        let _ = axum::serve(
            l2,
            app2.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await;
    });

    // 2a. Old JWT still passes HTTP authentication seamlessly via JWT_SECRET_PREVIOUS
    let me_res = client
        .get(format!("http://{addr2}/api/v1/user/me"))
        .bearer_auth(&old_token)
        .send()
        .await
        .unwrap();
    assert_eq!(me_res.status(), StatusCode::OK);

    // 2b. Cloud AI chat decrypts old ciphertext via AI_ENCRYPTION_KEY_PREVIOUS & transparently re-encrypts
    let chat_res = client
        .post(format!("http://{addr2}/api/v1/ai/chat"))
        .bearer_auth(&old_token)
        .json(&json!({
            "useCloudKey": true,
            "messages": [{"role": "user", "content": "ping"}],
            "stream": false
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(chat_res.status(), StatusCode::OK);
    let chat_body: Value = chat_res.json().await.unwrap();
    assert_eq!(chat_body["data"]["content"], "rotated-ok");
    assert_eq!(
        seen_auth.lock().unwrap().as_deref(),
        Some(format!("Bearer {user_api_key}").as_str())
    );

    // 2c. Stored ciphertext was transparently upgraded to new encryption_key (decryptable without previous key)
    let (new_ct, new_nonce): (String, String) = sqlx::query_as(
        "SELECT api_key_encrypted, api_key_nonce FROM ai_user_settings WHERE user_id = ?1",
    )
    .bind(&user_id)
    .fetch_one(&state2.read_db)
    .await
    .unwrap();
    assert_ne!(new_ct, old_ct, "ciphertext should be upgraded to new key");
    assert_ne!(
        new_nonce, old_nonce,
        "nonce should be regenerated on upgrade"
    );

    let (decrypted_new, needs_reencrypt) = crypto::decrypt_secret_with_aad_fallback_zeroizing(
        &new_ct,
        &new_nonce,
        new_enc_key,
        None,
        user_id.as_bytes(),
    )
    .expect("upgraded ciphertext must decrypt with new key alone");
    assert_eq!(decrypted_new.as_str(), user_api_key);
    assert!(!needs_reencrypt);

    h2.abort();
    mock_handle.abort();
    state2.shutdown().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn p2_concurrent_put_config_expected_version_race_allows_exactly_one_winner() {
    let srv = TestServer::spawn_default().await;
    let client = reqwest::Client::new();
    let (token, _) = register_user(&client, &srv.base_url, "cfg_race_user").await;

    let base_cfg = webdesk_backend::models::default_desktop_config("__nonexistent__");
    let init_res: Value = client
        .put(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "config": base_cfg, "expectedVersion": 0 }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(init_res["code"], 0);
    assert_eq!(init_res["data"]["version"], 1);

    let concurrency = 8usize;
    let barrier = Arc::new(Barrier::new(concurrency));
    let mut handles = Vec::with_capacity(concurrency);

    for idx in 0..concurrency {
        let cli = client.clone();
        let url = format!("{}/api/v1/config", srv.base_url);
        let tok = token.clone();
        let bar = Arc::clone(&barrier);
        let mut cfg_copy = base_cfg.clone();
        cfg_copy.pages[0].name = format!("RacePage-{idx}");

        handles.push(tokio::spawn(async move {
            bar.wait().await;
            let resp = cli
                .put(&url)
                .bearer_auth(&tok)
                .json(&json!({ "config": cfg_copy, "expectedVersion": 1 }))
                .send()
                .await
                .unwrap();
            let status = resp.status();
            let body: Value = resp.json().await.unwrap();
            (status, body)
        }));
    }

    let mut winners = 0usize;
    let mut conflicts = 0usize;
    for h in handles {
        let (status, body) = h.await.unwrap();
        match status {
            StatusCode::OK => {
                assert_eq!(body["data"]["version"], 2);
                winners += 1;
            }
            StatusCode::CONFLICT => {
                conflicts += 1;
            }
            other => panic!("unexpected status in concurrent PUT /config race: {other} ({body})"),
        }
    }

    assert_eq!(winners, 1, "exactly 1 concurrent PUT /config must win");
    assert_eq!(
        conflicts,
        concurrency - 1,
        "all other concurrent PUT /config requests must get 409 Conflict"
    );

    let final_cfg: Value = client
        .get(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(final_cfg["data"]["version"], 2);

    srv.shutdown().await;
}
