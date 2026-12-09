//! Comprehensive P0 / P1 / P2 backend audit regression tests.

use std::{
    sync::Arc,
    time::{Duration, SystemTime},
};

use axum::http::{header, StatusCode};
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
    std::fs::write(
        &jwt_file,
        "super-secret-jwt-file-value-at-least-32-bytes!\n",
    )
    .unwrap();

    let cfg = AppConfig::try_from_lookup(|k| match k {
        "WEBDESK_ENV" => Some("production".to_string()),
        "JWT_SECRET_FILE" => Some(jwt_file.to_string_lossy().to_string()),
        "JWT_SECRET_PREVIOUS" => {
            Some("previous-jwt-secret-key-for-smooth-rotation-32b!".to_string())
        }
        "DAILY_HOT_API_URL" => Some("http://dailyhot:6688".to_string()),
        "METRICS_TOKEN" => Some("super-secret-metrics-bearer-token-32b!".to_string()),
        "LOG_FORMAT" => Some("json".to_string()),
        _ => None,
    })
    .expect("docker secret files and rotation keys should load cleanly");

    assert_eq!(
        cfg.jwt_secret.as_str(),
        "super-secret-jwt-file-value-at-least-32-bytes!"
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
    assert!(!debug_str.contains("super-secret-metrics-bearer-token"));

    // Verify JWT rotation fallback works cleanly
    let old_token = crypto::sign_jwt_with_version(
        "user-1",
        "alice",
        0,
        cfg.jwt_secret_previous
            .as_deref()
            .map(String::as_str)
            .unwrap(),
        7,
    )
    .unwrap();
    let verified = crypto::verify_jwt_with_fallback(
        &old_token,
        cfg.jwt_secret.as_str(),
        cfg.jwt_secret_previous.as_deref().map(String::as_str),
    )
    .expect("JWT signed with previous secret must verify during rotation");
    assert_eq!(verified.sub, "user-1");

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
async fn p1_share_require_auth_gates_anonymous_share_creation() {
    let cfg = AppConfig {
        share_require_auth: true,
        ..AppConfig::default()
    };
    let srv = AuditTestServer::spawn(cfg).await;
    let client = reqwest::Client::new();
    let default_cfg = webdesk_backend::models::default_desktop_config("__nonexistent__");

    // Anonymous create share rejected with 401 when SHARE_REQUIRE_AUTH=true
    let anon_res = client
        .post(format!("{}/api/v1/share", srv.base_url))
        .json(&json!({ "config": default_cfg, "ttl": "24h" }))
        .send()
        .await
        .unwrap();
    assert_eq!(anon_res.status(), StatusCode::UNAUTHORIZED);

    // Authenticated user succeeds cleanly
    let (token, _) = register_user(&client, &srv.base_url, "share_auth_user").await;
    let authed_res = client
        .post(format!("{}/api/v1/share", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "config": default_cfg, "ttl": "24h" }))
        .send()
        .await
        .unwrap();
    assert_eq!(authed_res.status(), StatusCode::OK);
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

    // 2. Enabled with METRICS_TOKEN -> 401 without/wrong token, 200 Prometheus text with valid token,
    //    and 429 after repeated failed auth attempts from the same IP.
    let strong_token = "prom-secret-token-2026-at-least-32-bytes!";
    let cfg_enabled = AppConfig {
        metrics_token: Some(zeroize::Zeroizing::new(strong_token.to_string())),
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
        .bearer_auth(strong_token)
        .send()
        .await
        .unwrap();
    assert_eq!(res_ok.status(), StatusCode::OK);
    let body = res_ok.text().await.unwrap();
    assert!(body.contains("webdesk_http_requests_total"));
    assert!(body.contains("webdesk_cache_l1_entries"));
    assert!(body.contains("webdesk_sqlite_pool_connections"));
    assert!(!body.contains("webdesk_ai_"));

    // Repeated invalid tokens trigger 429 Too Many Requests on /metrics
    let mut hit_metrics_429 = false;
    for _ in 0..12 {
        let bad = client
            .get(format!("{}/metrics", srv_enabled.base_url))
            .bearer_auth("wrong-token")
            .send()
            .await
            .unwrap();
        if bad.status() == StatusCode::TOO_MANY_REQUESTS {
            hit_metrics_429 = true;
            break;
        }
        assert_eq!(bad.status(), StatusCode::UNAUTHORIZED);
    }
    assert!(
        hit_metrics_429,
        "repeated failed /metrics auth attempts must trigger 429 rate limiting"
    );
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
    let jwt_val = jwt_line.strip_prefix("JWT_SECRET=").unwrap();
    assert_eq!(jwt_val.len(), 64);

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

    // Verify AuthRateLimiter::total_keys_len counts all internal limiters (including cross-IP global account)
    let auth_rl = AuthRateLimiter::default();
    assert_eq!(auth_rl.total_keys_len(), 0);
    auth_rl.record_login_ip_and_account_failure("198.51.100.1", "alice");
    auth_rl.record_password_change_failure("u1", "198.51.100.1");
    assert!(auth_rl.check_and_record_register("reg:198.51.100.1".to_string()));
    assert_eq!(
        auth_rl.total_keys_len(),
        6,
        "total_keys_len must count ip + acct + global_acct + pw_ip + pw_user + register keys"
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

    let reclaimed = db::cleanup_orphan_uploads(&pool, &pool, &upload_dir)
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

    // 5. >64KB EXIF JPEG pixel bomb uploaded over HTTP MUST be rejected with 422 via staged file seek
    let mut big_exif_bomb = Vec::new();
    big_exif_bomb.extend_from_slice(&[0xFF, 0xD8]);
    for _ in 0..2 {
        big_exif_bomb.extend_from_slice(&[0xFF, 0xE1]);
        big_exif_bomb.extend_from_slice(&40_000u16.to_be_bytes());
        big_exif_bomb.resize(big_exif_bomb.len() + 39_998, 0x45);
    }
    big_exif_bomb.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x0B, 0x08]);
    big_exif_bomb.extend_from_slice(&20_000u16.to_be_bytes());
    big_exif_bomb.extend_from_slice(&20_000u16.to_be_bytes());
    big_exif_bomb.extend_from_slice(&[1, 1, 0x11, 0, 0xFF, 0xD9]);
    let jpeg_bomb_body = build_multipart_body(
        boundary,
        Some("wallpaper"),
        "exif-bomb.jpg",
        "image/jpeg",
        &big_exif_bomb,
    );
    let jpeg_bomb_res = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(jpeg_bomb_body)
        .send()
        .await
        .unwrap();
    assert_eq!(
        jpeg_bomb_res.status(),
        StatusCode::UNPROCESSABLE_ENTITY,
        ">64KB EXIF JPEG pixel bomb must be rejected with 422"
    );

    // 6. Truncated 8-byte PNG without IHDR MUST fail closed with 422
    let truncated_png_body = build_multipart_body(
        boundary,
        Some("wallpaper"),
        "truncated.png",
        "image/png",
        &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A],
    );
    let truncated_res = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(truncated_png_body)
        .send()
        .await
        .unwrap();
    assert_eq!(truncated_res.status(), StatusCode::UNPROCESSABLE_ENTITY);

    srv.shutdown().await;
}

#[tokio::test]
async fn p2_key_rotation_end_to_end_http_jwt_fallback() {
    let dir = std::env::temp_dir().join(format!("webdesk-key-rotation-{}", Uuid::new_v4()));
    let upload_dir = dir.join("uploads");
    std::fs::create_dir_all(&upload_dir).unwrap();
    let db_path = dir.join("rotation.db");
    let db_url = format!("sqlite:{}?mode=rwc", db_path.display());

    let old_jwt_secret = "old-jwt-secret-rotation-key-2026-aaaaaaaaaaaaaaaa";
    let new_jwt_secret = "new-jwt-secret-rotation-key-2026-bbbbbbbbbbbbbbbb";

    // Phase 1: Run server with OLD JWT secret and register user
    let cfg1 = AppConfig {
        database_url: db_url.clone(),
        upload_dir: upload_dir.to_string_lossy().to_string(),
        frontend_dist_dir: dir.join("__no_dist__").to_string_lossy().to_string(),
        jwt_secret: zeroize::Zeroizing::new(old_jwt_secret.to_string()),
        ..AppConfig::default()
    };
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
    let (old_token, _, _) = common::register_user(
        &client,
        &format!("http://{addr1}"),
        "rot_user",
        "rot@example.com",
    )
    .await;

    h1.abort();
    state1.shutdown().await;

    // Phase 2: Restart against the SAME SQLite DB with NEW primary JWT key + OLD previous key
    let cfg2 = AppConfig {
        database_url: db_url.clone(),
        upload_dir: upload_dir.to_string_lossy().to_string(),
        frontend_dist_dir: dir.join("__no_dist__").to_string_lossy().to_string(),
        jwt_secret: zeroize::Zeroizing::new(new_jwt_secret.to_string()),
        jwt_secret_previous: Some(zeroize::Zeroizing::new(old_jwt_secret.to_string())),
        ..AppConfig::default()
    };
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

    // Old JWT still passes HTTP authentication seamlessly via JWT_SECRET_PREVIOUS
    let me_res = client
        .get(format!("http://{addr2}/api/v1/user/me"))
        .bearer_auth(&old_token)
        .send()
        .await
        .unwrap();
    assert_eq!(me_res.status(), StatusCode::OK);

    h2.abort();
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
