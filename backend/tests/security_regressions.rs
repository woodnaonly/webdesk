use std::{net::SocketAddr, path::PathBuf, sync::Arc};

use axum::http::{header, HeaderMap, HeaderValue};
use serde_json::{json, Value};
use tokio::sync::Barrier;
use url::Url;
use webdesk_backend::{
    build_router,
    config::{self, AppConfig},
    init_app_state,
    models::AppState,
    net_guard, utils,
};

struct SecurityTestServer {
    base_url: String,
    state: Arc<AppState>,
    temp_dir: PathBuf,
}

impl Drop for SecurityTestServer {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.temp_dir);
    }
}

async fn spawn_security_server<F>(configure: F) -> SecurityTestServer
where
    F: FnOnce(&mut AppConfig, &PathBuf),
{
    let temp_dir =
        std::env::temp_dir().join(format!("webdesk-sec-regressions-{}", uuid::Uuid::new_v4()));
    let upload_dir = temp_dir.join("uploads");
    std::fs::create_dir_all(&upload_dir).expect("create temp upload dir");

    let mut cfg = AppConfig {
        database_url: "sqlite::memory:".to_string(),
        upload_dir: upload_dir.to_string_lossy().to_string(),
        frontend_dist_dir: "__nonexistent_dist__".to_string(),
        ..AppConfig::default()
    };
    configure(&mut cfg, &temp_dir);

    let state = init_app_state(cfg).await.expect("init security test state");
    let app = build_router(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind test listener");
    let addr = listener.local_addr().expect("local addr");

    tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .expect("serve security test app");
    });

    SecurityTestServer {
        base_url: format!("http://{addr}"),
        state,
        temp_dir,
    }
}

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

async fn register_test_user(
    client: &reqwest::Client,
    base_url: &str,
    username: &str,
    email: &str,
) -> (String, String, String) {
    let res = client
        .post(format!("{base_url}/api/v1/auth/register"))
        .json(&json!({
            "username": username,
            "email": email,
            "password": "Password123!",
            "nickname": format!("Nick-{username}")
        }))
        .send()
        .await
        .expect("register request");
    assert_eq!(res.status(), 200);

    let set_cookie = res
        .headers()
        .get(header::SET_COOKIE)
        .expect("Set-Cookie header")
        .to_str()
        .expect("cookie utf8")
        .to_string();
    let cookie_pair = set_cookie
        .split(';')
        .next()
        .expect("cookie pair")
        .to_string();
    let body: Value = res.json().await.expect("register json");
    let token = body["data"]["token"]
        .as_str()
        .expect("jwt token")
        .to_string();
    let user_id = body["data"]["user"]["id"]
        .as_str()
        .expect("user id")
        .to_string();
    (token, cookie_pair, user_id)
}

#[tokio::test]
async fn test_trusted_proxies_cidr_parsing_and_extract_client_ip_strict_conjunction() {
    // 1. CIDR parsing for `127.0.0.1/32, ::1/128, 172.16.0.0/12`
    let parsed_proxies =
        config::parse_trusted_proxies(Some("127.0.0.1/32, ::1/128, 172.16.0.0/12"));
    assert_eq!(
        parsed_proxies.len(),
        3,
        "all 3 IPv4/IPv6 CIDR entries must parse cleanly"
    );

    let mut headers = HeaderMap::new();
    headers.insert(
        "x-forwarded-for",
        HeaderValue::from_static("198.51.100.77, 172.20.10.2"),
    );
    headers.insert("x-real-ip", HeaderValue::from_static("198.51.100.88"));

    // 2. trust_proxy_headers == false -> spoofed XFF MUST be ignored even when peer is 127.0.0.1!
    let cfg_disabled = AppConfig {
        trust_proxy_headers: false,
        trusted_proxies: parsed_proxies.clone(),
        ..AppConfig::default()
    };
    let local_peer: SocketAddr = "127.0.0.1:45000".parse().unwrap();
    let docker_peer: SocketAddr = "172.18.0.5:45000".parse().unwrap();
    assert_eq!(
        utils::extract_client_ip(&headers, Some(local_peer), &cfg_disabled),
        "127.0.0.1"
    );
    assert_eq!(
        utils::extract_client_ip(&headers, Some(docker_peer), &cfg_disabled),
        "172.18.0.5"
    );

    // 3. trust_proxy_headers == true, but direct peer is NOT in trusted_proxies -> XFF MUST be ignored!
    let cfg_enabled = AppConfig {
        trust_proxy_headers: true,
        trusted_proxies: parsed_proxies,
        ..AppConfig::default()
    };
    let external_peer: SocketAddr = "203.0.113.50:45000".parse().unwrap();
    let outside_cidr_peer: SocketAddr = "172.32.0.1:45000".parse().unwrap();
    assert_eq!(
        utils::extract_client_ip(&headers, Some(external_peer), &cfg_enabled),
        "203.0.113.50"
    );
    assert_eq!(
        utils::extract_client_ip(&headers, Some(outside_cidr_peer), &cfg_enabled),
        "172.32.0.1"
    );

    // 4. trust_proxy_headers == true AND direct peer matches CIDR (127.0.0.1/32, ::1/128, 172.16.0.0/12)
    //    -> trusts XFF and skips intermediate trusted proxy `172.20.10.2` (in 172.16.0.0/12)
    let ipv6_local_peer: SocketAddr = "[::1]:45000".parse().unwrap();
    let mapped_docker_peer: SocketAddr = "[::ffff:172.31.255.254]:45000".parse().unwrap();
    for trusted_peer in [local_peer, docker_peer, ipv6_local_peer, mapped_docker_peer] {
        assert_eq!(
            utils::extract_client_ip(&headers, Some(trusted_peer), &cfg_enabled),
            "198.51.100.77",
            "expected trusted proxy peer {trusted_peer} to resolve real client IP from XFF"
        );
    }

    // 5. End-to-end live router check: with default trust_proxy_headers=false, rotating spoofed XFF
    //    from 127.0.0.1 cannot bypass per-IP rate limiting
    let srv = spawn_security_server(|cfg, _| {
        cfg.trust_proxy_headers = false;
        cfg.trusted_proxies =
            config::parse_trusted_proxies(Some("127.0.0.1/32, ::1/128, 172.16.0.0/12"));
        cfg.directory_proxy_rate_limit_per_min = 2;
    })
    .await;
    let client = reqwest::Client::new();

    for spoofed_xff in ["198.51.100.1", "198.51.100.2"] {
        let res = client
            .get(format!(
                "{}/api/v1/directory/fetch-icon?url=http://127.0.0.1/",
                srv.base_url
            ))
            .header("x-forwarded-for", spoofed_xff)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), 400);
    }
    let third = client
        .get(format!(
            "{}/api/v1/directory/fetch-icon?url=http://127.0.0.1/",
            srv.base_url
        ))
        .header("x-forwarded-for", "198.51.100.3")
        .send()
        .await
        .unwrap();
    assert_eq!(
        third.status(),
        429,
        "spoofed XFF must not bypass IP rate limit when trust_proxy_headers=false"
    );
}

#[tokio::test]
async fn test_login_dual_dimension_rate_limit_prevents_random_account_eviction_bypass() {
    let srv = spawn_security_server(|cfg, _| {
        cfg.trust_proxy_headers = true;
        cfg.trusted_proxies = config::parse_trusted_proxies(Some("127.0.0.1/32, ::1/128"));
    })
    .await;
    let client = reqwest::Client::new();

    let _ = register_test_user(
        &client,
        &srv.base_url,
        "victim_target",
        "victim@example.com",
    )
    .await;

    let attacker_ip = "198.51.100.250";

    // 1. 9 consecutive failed attempts on the target account (just below the 10-attempt per-account threshold)
    for attempt in 1..=9 {
        let res = client
            .post(format!("{}/api/v1/auth/login", srv.base_url))
            .header("x-forwarded-for", attacker_ip)
            .json(&json!({
                "account": "victim_target",
                "password": format!("WrongAttempt{attempt}!")
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(
            res.status(),
            401,
            "attempt #{attempt} should fail with 401 before rate limit"
        );
    }

    // 2. Flood random non-existent accounts from the same IP to try evicting/resetting the target account record
    let mut saw_ip_429 = false;
    for idx in 0..40 {
        let res = client
            .post(format!("{}/api/v1/auth/login", srv.base_url))
            .header("x-forwarded-for", attacker_ip)
            .json(&json!({
                "account": format!("random_ghost_user_{idx}"),
                "password": "RandomWrongPassword!"
            }))
            .send()
            .await
            .unwrap();

        if res.status() == 429 {
            saw_ip_429 = true;
            break;
        }
        assert_eq!(res.status(), 401);
    }
    assert!(
        saw_ip_429,
        "IP-dimension login rate limiter must trigger 429 when flooding random non-existent accounts"
    );

    // 3. Subsequent attempt against `victim_target` from the same IP MUST STILL be blocked with 429
    let target_after_flood = client
        .post(format!("{}/api/v1/auth/login", srv.base_url))
        .header("x-forwarded-for", attacker_ip)
        .json(&json!({
            "account": "victim_target",
            "password": "Password123!"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(
        target_after_flood.status(),
        429,
        "attacker IP must remain blocked with 429 on target account after random account flood"
    );

    // 4. Legitimate login to `victim_target` from an unrelated IP still succeeds cleanly
    let legit_login = client
        .post(format!("{}/api/v1/auth/login", srv.base_url))
        .header("x-forwarded-for", "203.0.113.10")
        .json(&json!({
            "account": "victim_target",
            "password": "Password123!"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(legit_login.status(), 200);
}

#[tokio::test]
async fn test_cookie_csrf_fail_closed_requires_trusted_origin_or_referer() {
    let srv = spawn_security_server(|_, _| {}).await;
    let client = reqwest::Client::new();
    let (_token, cookie_pair, _) =
        register_test_user(&client, &srv.base_url, "csrf_user", "csrf@example.com").await;

    // 1. Safe GET with Cookie and NO Origin/Referer -> 200 OK
    let safe_get = client
        .get(format!("{}/api/v1/user/me", srv.base_url))
        .header(header::COOKIE, &cookie_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(safe_get.status(), 200);

    // 2. Cookie POST write WITHOUT Origin and WITHOUT Referer -> 403 Forbidden (Fail-Closed!)
    let post_no_origin_no_referer = client
        .post(format!("{}/api/v1/backups", srv.base_url))
        .header(header::COOKIE, &cookie_pair)
        .json(&json!({ "note": "csrf-missing-headers", "source": "manual" }))
        .send()
        .await
        .unwrap();
    assert_eq!(post_no_origin_no_referer.status(), 403);

    // 3. Cookie POST with untrusted Referer (and no Origin) -> 403 Forbidden
    let post_evil_referer = client
        .post(format!("{}/api/v1/backups", srv.base_url))
        .header(header::COOKIE, &cookie_pair)
        .header(header::REFERER, "https://evil.example.com/attack.html")
        .json(&json!({ "note": "csrf-evil-referer", "source": "manual" }))
        .send()
        .await
        .unwrap();
    assert_eq!(post_evil_referer.status(), 403);

    // 4. Cookie POST with trusted Referer BUT `Sec-Fetch-Site: cross-site` -> 403 Forbidden
    let post_cross_site_fetch = client
        .post(format!("{}/api/v1/backups", srv.base_url))
        .header(header::COOKIE, &cookie_pair)
        .header(header::REFERER, "http://localhost:5173/desktop")
        .header("sec-fetch-site", "cross-site")
        .json(&json!({ "note": "csrf-sec-fetch-cross-site", "source": "manual" }))
        .send()
        .await
        .unwrap();
    assert_eq!(post_cross_site_fetch.status(), 403);

    // 5. Cookie POST with valid allowlisted Referer (no Origin) -> 200 OK
    let post_valid_referer = client
        .post(format!("{}/api/v1/backups", srv.base_url))
        .header(header::COOKIE, &cookie_pair)
        .header(header::REFERER, "http://localhost:5173/desktop")
        .json(&json!({ "note": "legit-referer-backup", "source": "manual" }))
        .send()
        .await
        .unwrap();
    assert_eq!(post_valid_referer.status(), 200);

    // 6. Cookie POST with valid allowlisted Origin -> 200 OK
    let post_valid_origin = client
        .post(format!("{}/api/v1/backups", srv.base_url))
        .header(header::COOKIE, &cookie_pair)
        .header(header::ORIGIN, "http://localhost:5173")
        .json(&json!({ "note": "legit-origin-backup", "source": "manual" }))
        .send()
        .await
        .unwrap();
    assert_eq!(post_valid_origin.status(), 200);
}

#[tokio::test]
async fn test_concurrent_upload_quota_atomicity_and_no_orphan_files() {
    // Use file-backed SQLite so pool max_connections = 10 (exercising real multi-connection concurrency!)
    let srv = spawn_security_server(|cfg, temp_dir| {
        let db_file = temp_dir.join("concurrent_quota.db");
        let normalized_db = db_file.to_string_lossy().replace('\\', "/");
        cfg.database_url = format!("sqlite:{normalized_db}?mode=rwc");
        cfg.max_upload_quota_mb = 1; // 1 MB = 1,048,576 bytes
    })
    .await;

    let client = reqwest::Client::new();
    let (token, _, user_id) =
        register_test_user(&client, &srv.base_url, "race_uploader", "race@example.com").await;

    // Build 6 concurrent 400 KB PNG uploads (2 * 400 KB = 800 KB <= 1 MB; 3rd+ exceeds 1 MB)
    let boundary = "webdesk-concurrent-quota-boundary";
    let mut png_400kb = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    png_400kb.resize(400 * 1024, 0x5A);
    let shared_payload = Arc::new(build_multipart_body(
        boundary,
        Some("wallpaper"),
        "concurrent.png",
        "image/png",
        &png_400kb,
    ));

    let concurrency = 6usize;
    let barrier = Arc::new(Barrier::new(concurrency));
    let mut handles = Vec::with_capacity(concurrency);

    for _ in 0..concurrency {
        let c = client.clone();
        let url = format!("{}/api/v1/upload", srv.base_url);
        let tok = token.clone();
        let body = shared_payload.clone();
        let bar = barrier.clone();

        handles.push(tokio::spawn(async move {
            bar.wait().await;
            let res = c
                .post(url)
                .bearer_auth(tok)
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body((*body).clone())
                .send()
                .await
                .expect("concurrent upload request");
            res.status().as_u16()
        }));
    }

    let mut ok_count = 0usize;
    let mut over_quota_count = 0usize;
    for h in handles {
        let code = h.await.expect("join upload task");
        match code {
            200 => ok_count += 1,
            413 => over_quota_count += 1,
            other => panic!("unexpected status code {other} during concurrent quota test"),
        }
    }

    assert_eq!(
        ok_count, 2,
        "strictly 2 x 400KB uploads may succeed within 1MB quota"
    );
    assert_eq!(
        over_quota_count, 4,
        "remaining 4 concurrent uploads must be rejected with 413"
    );

    // Verify DB total size <= 1 MB and matches ok_count
    let (db_rows, db_bytes): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(size_bytes), 0) FROM uploads WHERE user_id = ?1",
    )
    .bind(&user_id)
    .fetch_one(&srv.state.db)
    .await
    .unwrap();
    assert_eq!(db_rows, 2);
    assert_eq!(db_bytes, 2 * 400 * 1024);
    assert!(db_bytes <= 1024 * 1024);

    let db_filenames: Vec<String> =
        sqlx::query_scalar("SELECT filename FROM uploads WHERE user_id = ?1 ORDER BY filename")
            .bind(&user_id)
            .fetch_all(&srv.state.db)
            .await
            .unwrap();

    // Verify disk directory contains ZERO orphan files from the 4 rejected concurrent uploads
    let upload_dir = PathBuf::from(&srv.state.config.upload_dir);
    let mut disk_filenames: Vec<String> = std::fs::read_dir(&upload_dir)
        .expect("read upload dir")
        .filter_map(|entry| {
            let entry = entry.ok()?;
            if entry.file_type().ok()?.is_file() {
                entry.file_name().into_string().ok()
            } else {
                None
            }
        })
        .collect();
    disk_filenames.sort();

    assert_eq!(
        disk_filenames, db_filenames,
        "physical files on disk must match committed DB rows with zero orphan files"
    );
}

#[tokio::test]
async fn test_svg_namespace_xss_and_dto_profile_dangerous_url_schemes_rejected() {
    let srv = spawn_security_server(|_, _| {}).await;
    let client = reqwest::Client::new();
    let (token, _, _) =
        register_test_user(&client, &srv.base_url, "xss_guard_user", "xss@example.com").await;

    let boundary = "webdesk-svg-xss-boundary";

    // 1. XML namespace-prefixed SVG XSS payloads & javascript: xlink/href MUST be rejected (400 or 422)
    let malicious_svgs: &[&[u8]] = &[
        b"<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:svg=\"http://www.w3.org/2000/svg\"><svg:script>alert(1)</svg:script></svg>",
        b"<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:x=\"http://www.w3.org/1999/xhtml\"><x:foreignObject><x:iframe src=\"javascript:alert(1)\"/></x:foreignObject></svg>",
        b"<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\"><a xlink:href=\"javascript:alert(1)\"><circle cx=\"5\" cy=\"5\" r=\"4\"/></a></svg>",
        b"<svg xmlns=\"http://www.w3.org/2000/svg\"><use href=\"https://evil.example.com/sprite.svg#payload\"/></svg>",
        b"<svg xmlns=\"http://www.w3.org/2000/svg\"><svg:set attributeName=\"onload\" to=\"alert(1)\"/></svg>",
    ];

    for (idx, payload) in malicious_svgs.iter().enumerate() {
        let body = build_multipart_body(
            boundary,
            Some("icon"),
            &format!("evil_ns_{idx}.svg"),
            "image/svg+xml",
            payload,
        );
        let res = client
            .post(format!("{}/api/v1/upload", srv.base_url))
            .bearer_auth(&token)
            .header(
                header::CONTENT_TYPE,
                format!("multipart/form-data; boundary={boundary}"),
            )
            .body(body)
            .send()
            .await
            .unwrap();
        assert!(
            matches!(res.status().as_u16(), 400 | 422),
            "expected malicious namespaced SVG #{idx} to be rejected with 400/422, got {}",
            res.status()
        );
    }

    // Clean icon SVG still uploads properly
    let clean_svg =
        b"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><circle cx=\"12\" cy=\"12\" r=\"10\" fill=\"#3b82f6\"/></svg>";
    let clean_body = build_multipart_body(
        boundary,
        Some("icon"),
        "clean.svg",
        "image/svg+xml",
        clean_svg,
    );
    let clean_res = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(clean_body)
        .send()
        .await
        .unwrap();
    assert_eq!(clean_res.status(), 200);

    // 2. Profile `avatar` rejects dangerous schemes (`javascript:`, `vbscript:`, `data:text/html`)
    for bad_avatar in [
        "javascript:alert(1)",
        "JAVASCRIPT:alert(document.domain)",
        "vbscript:msgbox(1)",
        "data:text/html,<script>alert(1)</script>",
    ] {
        let res = client
            .put(format!("{}/api/v1/user/profile", srv.base_url))
            .bearer_auth(&token)
            .json(&json!({ "avatar": bad_avatar }))
            .send()
            .await
            .unwrap();
        assert_eq!(
            res.status(),
            400,
            "expected 400 for dangerous profile avatar URL: {bad_avatar}"
        );
    }

    // 3. DesktopConfig DTO & Wallpaper Favorites reject dangerous URL schemes
    let base_cfg_res: Value = client
        .get(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let base_cfg = base_cfg_res["data"]["config"].clone();

    // 3a. DesktopItem.url = javascript:...
    let mut bad_item_cfg = base_cfg.clone();
    bad_item_cfg["pages"] = json!([{
        "id": "p1",
        "name": "主页",
        "items": [{
            "id": "xss-item",
            "type": "link",
            "name": "XSS",
            "size": "1x1",
            "url": "javascript:alert(1)"
        }]
    }]);
    let res_item = client
        .put(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "config": bad_item_cfg }))
        .send()
        .await
        .unwrap();
    assert_eq!(res_item.status(), 400);

    // 3b. DockItem.url = javascript:...
    let mut bad_dock_cfg = base_cfg.clone();
    bad_dock_cfg["dock"] = json!([{
        "id": "xss-dock",
        "type": "link",
        "name": "DockXSS",
        "url": "javascript:alert(2)"
    }]);
    let res_dock = client
        .put(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "config": bad_dock_cfg }))
        .send()
        .await
        .unwrap();
    assert_eq!(res_dock.status(), 400);

    // 3c. customFontUrl = javascript:...
    let mut bad_font_cfg = base_cfg;
    bad_font_cfg["settings"]["layout"]["customFontUrl"] = json!("javascript:alert(3)");
    let res_font = client
        .put(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "config": bad_font_cfg }))
        .send()
        .await
        .unwrap();
    assert_eq!(res_font.status(), 400);

    // 3d. Wallpaper favorite url = javascript:... or data:image/svg+xml
    for bad_wp_url in [
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "data:image/svg+xml,<svg onload=alert(1)></svg>",
    ] {
        let res_wp = client
            .post(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
            .bearer_auth(&token)
            .json(&json!({
                "wallpaperId": "bad-wp",
                "type": "image",
                "url": bad_wp_url,
                "title": "Evil Wallpaper"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(
            res_wp.status(),
            400,
            "expected 400 for dangerous wallpaper favorite URL: {bad_wp_url}"
        );
    }
}

#[tokio::test]
async fn test_non_standard_public_ports_blocked_by_ssrf_guard_when_loopback_disallowed() {
    // 1. Direct unit checks on `validate_http_url_with_policy`
    for blocked_port_url in [
        "http://93.184.216.34:6379/",
        "http://93.184.216.34:22/",
        "http://93.184.216.34:3306/",
        "https://93.184.216.34:8443/",
    ] {
        let parsed = Url::parse(blocked_port_url).unwrap();
        let err = net_guard::validate_http_url_with_policy(&parsed, false)
            .expect_err("non-80/443 port must be rejected when allow_loopback=false");
        assert_eq!(err.status_code(), 400);
    }

    for allowed_std_url in [
        "http://93.184.216.34/",
        "http://93.184.216.34:80/favicon.ico",
        "https://93.184.216.34/",
        "https://93.184.216.34:443/v1",
    ] {
        let parsed = Url::parse(allowed_std_url).unwrap();
        assert!(net_guard::validate_http_url_with_policy(&parsed, false).is_ok());
    }

    // When allow_loopback=true (e.g. local Ollama / mock server), custom ports remain allowed
    let local_custom_port = Url::parse("http://127.0.0.1:11434/v1").unwrap();
    assert!(net_guard::validate_http_url_with_policy(&local_custom_port, true).is_ok());

    // 2. End-to-end HTTP verification on fetch-icon & ai/chat (allow_loopback=false by default)
    let srv = spawn_security_server(|_, _| {}).await;
    let client = reqwest::Client::new();

    let icon_redis_port = client
        .get(format!("{}/api/v1/directory/fetch-icon", srv.base_url))
        .query(&[("url", "http://93.184.216.34:6379/")])
        .send()
        .await
        .unwrap();
    assert_eq!(icon_redis_port.status(), 400);

    let ai_redis_port = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .json(&json!({
            "baseUrl": "http://93.184.216.34:6379/v1",
            "apiKey": "sk-dummy",
            "useCloudKey": false,
            "stream": false,
            "messages": [{ "role": "user", "content": "ping" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(ai_redis_port.status(), 400);
}

#[tokio::test]
async fn test_auth_token_version_short_cache_invalidated_immediately_on_logout() {
    let srv = spawn_security_server(|_, _| {}).await;
    let client = reqwest::Client::new();
    let (token, cookie_pair, _) = register_test_user(
        &client,
        &srv.base_url,
        "cache_logout_user",
        "cachelogout@example.com",
    )
    .await;

    // 1. Warm up `auth_user_cache` (TTL 45s) with consecutive authenticated requests
    for _ in 0..2 {
        let me_ok = client
            .get(format!("{}/api/v1/user/me", srv.base_url))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap();
        assert_eq!(me_ok.status(), 200);
    }

    // 2. Logout immediately increments `token_version` AND invalidates `auth_user_cache`
    let logout_res = client
        .post(format!("{}/api/v1/auth/logout", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(logout_res.status(), 200);

    // 3. Immediate next-millisecond requests with the old Bearer token or old Cookie MUST return 401
    let me_bearer_after = client
        .get(format!("{}/api/v1/user/me", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(
        me_bearer_after.status(),
        401,
        "revoked Bearer token must return 401 immediately after logout without cache lag"
    );

    let me_cookie_after = client
        .get(format!("{}/api/v1/user/me", srv.base_url))
        .header(header::COOKIE, &cookie_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(
        me_cookie_after.status(),
        401,
        "revoked Cookie token must return 401 immediately after logout without cache lag"
    );
}

#[tokio::test]
async fn test_oversized_login_credentials_rejected_before_rate_limiter_and_argon2() {
    let srv = spawn_security_server(|_, _| {}).await;
    let client = reqwest::Client::new();

    let huge_account = "u".repeat(512);
    let huge_cjk_account = "中".repeat(129); // 129 chars (387 bytes) > 128 chars & > 256 bytes
    let huge_password = "p".repeat(512);

    for (acct, pwd) in [
        (huge_account.as_str(), "Password123!"),
        (huge_cjk_account.as_str(), "Password123!"),
        ("normal_user", huge_password.as_str()),
    ] {
        let res = client
            .post(format!("{}/api/v1/auth/login", srv.base_url))
            .json(&json!({
                "account": acct,
                "password": pwd
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(
            res.status(),
            400,
            "oversized login account/password must be rejected immediately with 400"
        );
    }

    // Verify oversized accounts were NEVER inserted into AuthRateLimiter memory map
    let limiter = &srv.state.auth_rate_limiter;
    assert_eq!(
        limiter.login_failure_keys_len(),
        0,
        "oversized login attempts must never allocate entries inside AuthRateLimiter"
    );
    assert!(!limiter.has_login_failure_entry("127.0.0.1", &huge_account));
    assert!(!limiter.has_login_failure_entry("127.0.0.1", &huge_cjk_account));
}

#[tokio::test]
async fn test_loopback_port_isolation_local_ai_guest_401_sse_content_type_and_semaphore() {
    use axum::{
        body::Body,
        http::StatusCode,
        response::{IntoResponse, Response},
        routing::post,
        Router,
    };

    // 1. Even when allow_loopback=true, non-80/443 ports on public IPs or public domains MUST be blocked
    for blocked_public_port in [
        "http://93.184.216.34:6379/v1",
        "https://example.com:8443/v1",
        "http://localtest.me:11434/v1",
    ] {
        let parsed = Url::parse(blocked_public_port).unwrap();
        let err = net_guard::validate_http_url_with_policy(&parsed, true)
            .expect_err("public host with non-80/443 port must fail even when allow_loopback=true");
        assert_eq!(err.status_code(), 400);
    }

    // Loopback targets on custom ports remain allowed when allow_loopback=true
    for allowed_loopback in [
        "http://127.0.0.1:11434/v1",
        "http://localhost:11434/v1",
        "http://[::1]:11434/v1",
    ] {
        let parsed = Url::parse(allowed_loopback).unwrap();
        assert!(net_guard::validate_http_url_with_policy(&parsed, true).is_ok());
    }

    // 2. Spawn mock local AI server supporting normal SSE, HTML content-type spoof, and slow hold stream
    let hold_notify = Arc::new(tokio::sync::Notify::new());
    let hold_entered = Arc::new(tokio::sync::Notify::new());
    let hold_notify_clone = hold_notify.clone();
    let hold_entered_clone = hold_entered.clone();

    let mock_ai = Router::new().route(
        "/v1/chat/completions",
        post(move |axum::Json(body): axum::Json<Value>| {
            let hold = hold_notify_clone.clone();
            let entered = hold_entered_clone.clone();
            async move {
                let prompt = body["messages"][0]["content"].as_str().unwrap_or("");
                if prompt == "html_spoof" {
                    return (
                        StatusCode::OK,
                        [(header::CONTENT_TYPE, HeaderValue::from_static("text/html"))],
                        "<html><body>Internal Admin Panel</body></html>",
                    )
                        .into_response();
                }
                if prompt == "hold_stream" {
                    let s = futures_util::stream::once(async move {
                        entered.notify_one();
                        hold.notified().await;
                        Ok::<_, std::io::Error>(axum::body::Bytes::from_static(b"data: [DONE]\n\n"))
                    });
                    let mut resp = Response::new(Body::from_stream(s));
                    resp.headers_mut().insert(
                        header::CONTENT_TYPE,
                        HeaderValue::from_static("text/event-stream"),
                    );
                    return resp;
                }
                (
                    StatusCode::OK,
                    [(
                        header::CONTENT_TYPE,
                        HeaderValue::from_static("text/event-stream; charset=utf-8"),
                    )],
                    "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\ndata: [DONE]\n\n",
                )
                    .into_response()
            }
        }),
    );
    let mock_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mock_addr = mock_listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(mock_listener, mock_ai).await.unwrap();
    });
    let local_ai_base = format!("http://{mock_addr}/v1");

    let srv = spawn_security_server(|cfg, _| {
        cfg.ai_allow_local_base_url = true;
        cfg.ai_allowed_local_ports.push(mock_addr.port());
        cfg.max_concurrent_ai_streams = 1;
        cfg.ai_chat_rate_limit_per_min = 60;
    })
    .await;
    let client = reqwest::Client::new();

    // 2a. Unauthenticated guest probing local loopback AI endpoint -> MUST return 401 Unauthorized!
    let guest_local_res = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .json(&json!({
            "baseUrl": local_ai_base,
            "stream": false,
            "useCloudKey": false,
            "messages": [{ "role": "user", "content": "ping" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(
        guest_local_res.status(),
        401,
        "unauthenticated guest must receive 401 when targeting local loopback AI endpoint"
    );

    // 2b. Even for authenticated user with ai_allow_local_base_url=true, public IP on non-80/443 port -> 400!
    let (token, _, _) = register_test_user(
        &client,
        &srv.base_url,
        "local_ai_authed",
        "localai@example.com",
    )
    .await;

    let authed_public_redis = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "baseUrl": "http://93.184.216.34:6379/v1",
            "apiKey": "sk-dummy",
            "stream": true,
            "useCloudKey": false,
            "messages": [{ "role": "user", "content": "ping" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(authed_public_redis.status(), 400);

    // 2c. Stream response with unexpected upstream Content-Type (`text/html`) -> 502 BadGateway (raw body blocked)
    let html_spoof_res = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "baseUrl": local_ai_base,
            "stream": true,
            "useCloudKey": false,
            "messages": [{ "role": "user", "content": "html_spoof" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(
        html_spoof_res.status(),
        502,
        "non-SSE/non-JSON upstream Content-Type must be rejected with 502 BadGateway"
    );
    let err_text = html_spoof_res.text().await.unwrap();
    assert!(
        !err_text.contains("Internal Admin Panel"),
        "raw upstream HTML body must never be forwarded to client"
    );

    // 2d. Authenticated valid SSE stream succeeds -> 200
    let ok_sse = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "baseUrl": local_ai_base,
            "stream": true,
            "useCloudKey": false,
            "messages": [{ "role": "user", "content": "hi" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(ok_sse.status(), 200);
    assert!(ok_sse.text().await.unwrap().contains("[DONE]"));

    // 2e. Global concurrent AI stream semaphore (max_concurrent_ai_streams = 1) rejects 2nd concurrent stream with 429
    let c1 = client.clone();
    let base1 = srv.base_url.clone();
    let tok1 = token.clone();
    let ai_url1 = local_ai_base.clone();
    let stream1_task = tokio::spawn(async move {
        let resp = c1
            .post(format!("{base1}/api/v1/ai/chat"))
            .bearer_auth(tok1)
            .json(&json!({
                "baseUrl": ai_url1,
                "stream": true,
                "useCloudKey": false,
                "messages": [{ "role": "user", "content": "hold_stream" }]
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), 200);
        let _ = resp.text().await.unwrap();
    });

    hold_entered.notified().await;

    let second_concurrent = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "baseUrl": local_ai_base,
            "stream": true,
            "useCloudKey": false,
            "messages": [{ "role": "user", "content": "hi" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(
        second_concurrent.status(),
        429,
        "exceeding max_concurrent_ai_streams semaphore must return 429 immediately"
    );

    hold_notify.notify_waiters();
    stream1_task.await.unwrap();
}

#[tokio::test]
async fn test_directory_extreme_page_clamp_widget_force_refresh_limits_and_security_headers() {
    let srv = spawn_security_server(|_, _| {}).await;
    let client = reqwest::Client::new();

    // 1. Global security headers (`X-Content-Type-Options: nosniff` & `Referrer-Policy`) on API responses
    let health_res = client
        .get(format!("{}/api/v1/health", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(health_res.status(), 200);
    assert_eq!(
        health_res
            .headers()
            .get(header::X_CONTENT_TYPE_OPTIONS)
            .and_then(|v| v.to_str().ok()),
        Some("nosniff")
    );
    assert_eq!(
        health_res
            .headers()
            .get(header::REFERRER_POLICY)
            .and_then(|v| v.to_str().ok()),
        Some("strict-origin-when-cross-origin")
    );

    // 2. Directory pagination with i64::MAX / huge / negative `page` never panics or overflows
    for (raw_page, expected_clamped_page) in [
        (i64::MAX, 10_000i64),
        (999_999_999, 10_000),
        (0, 1),
        (-500, 1),
    ] {
        let res = client
            .get(format!(
                "{}/api/v1/directory/links?page={raw_page}&limit=200",
                srv.base_url
            ))
            .send()
            .await
            .unwrap();
        assert_eq!(
            res.status(),
            200,
            "page={raw_page} must not overflow or fail"
        );
        let body: Value = res.json().await.unwrap();
        assert_eq!(body["code"], 0);
        assert_eq!(body["data"]["page"], expected_clamped_page);
    }

    // 3. `refresh=true` on widgets/quote (and hotlist/weather) enforces strict 8/min force-refresh cap
    let (token, _, _) = register_test_user(
        &client,
        &srv.base_url,
        "refresh_abusive_user",
        "refresh@example.com",
    )
    .await;

    // Seed cache entry for hotlist github so normal reads don't touch external network
    webdesk_backend::db::cache_set(
        &srv.state.db,
        "hot:v1:github",
        &json!({
            "source": "github",
            "sourceName": "GitHub Trending",
            "updatedAt": "2026-12-08T00:00:00Z",
            "items": [{ "id": "1", "title": "Cached", "url": "https://github.com/tokio-rs/axum" }]
        })
        .to_string(),
        1800,
    )
    .await
    .unwrap();

    // Seed memory cache for quote so offline test doesn't depend on external hitokoto latency
    for attempt in 1..=8 {
        let res = client
            .get(format!(
                "{}/api/v1/widgets/quote?category=poetry&refresh=true",
                srv.base_url
            ))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap();
        assert_eq!(
            res.status(),
            200,
            "quote force refresh #{attempt} should pass"
        );
    }

    let ninth_refresh = client
        .get(format!(
            "{}/api/v1/widgets/quote?category=poetry&refresh=true",
            srv.base_url
        ))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(
        ninth_refresh.status(),
        429,
        "9th force refresh within 1 minute must be throttled with 429"
    );

    // Normal non-refresh read STILL succeeds from cache!
    let cached_hot = client
        .get(format!("{}/api/v1/widgets/hot?source=github", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(cached_hot.status(), 200);
}

#[tokio::test]
async fn test_desktop_config_server_side_custom_css_color_opacity_and_depth_sanitization() {
    let srv = spawn_security_server(|_, _| {}).await;
    let client = reqwest::Client::new();
    let (token, _, _) = register_test_user(
        &client,
        &srv.base_url,
        "css_guard_user",
        "cssguard@example.com",
    )
    .await;

    let cfg_res: Value = client
        .get(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let base_cfg = cfg_res["data"]["config"].clone();

    // 1. Malicious custom_css payloads (hex escapes, @import, expression, external/api url exfil) -> 400
    for evil_css in [
        r#".x { background: \75\72\6c("https://evil.example.com/steal"); }"#,
        r#"@\69mport url("https://evil.example.com/evil.css");"#,
        r#".x { background: url("/api/v1/user/me"); }"#,
        r#".x { background: image-set("https://evil.example.com/a.png" 1x); }"#,
        r#".x { width: expression(alert(document.cookie)); }"#,
        r#".x { background: url("javascript:alert(1)"); }"#,
    ] {
        let mut bad = base_cfg.clone();
        bad["settings"]["layout"]["customCss"] = json!(evil_css);
        let res = client
            .put(format!("{}/api/v1/config", srv.base_url))
            .bearer_auth(&token)
            .json(&json!({ "config": bad }))
            .send()
            .await
            .unwrap();
        assert_eq!(
            res.status(),
            400,
            "PUT /api/v1/config must reject malicious customCss: {evil_css}"
        );
    }

    // 2. Unsafe color injection & out-of-range opacity -> 400
    let mut bad_color_cfg = base_cfg.clone();
    bad_color_cfg["settings"]["clock"]["color"] =
        json!("#fff; background-image: url(https://evil.example.com)");
    let res_color = client
        .put(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "config": bad_color_cfg }))
        .send()
        .await
        .unwrap();
    assert_eq!(res_color.status(), 400);

    let mut bad_opacity_cfg = base_cfg.clone();
    bad_opacity_cfg["settings"]["dock"]["opacity"] = json!(2.5);
    let res_opacity = client
        .put(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "config": bad_opacity_cfg }))
        .send()
        .await
        .unwrap();
    assert_eq!(res_opacity.status(), 400);

    // 3. Deeply nested JSON (> 16 levels) -> 400
    let mut deep_val = json!({ "k": "v" });
    for _ in 0..17 {
        deep_val = json!({ "nested": deep_val });
    }
    let mut deep_cfg = base_cfg.clone();
    deep_cfg["extra"] = deep_val;
    let res_deep = client
        .put(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "config": deep_cfg }))
        .send()
        .await
        .unwrap();
    assert_eq!(res_deep.status(), 400);

    // 4. Legitimate custom CSS with `/uploads/`, `idb://`, and standard styling saves cleanly -> 200
    let mut good_cfg = base_cfg;
    good_cfg["settings"]["layout"]["customCss"] = json!(
        r#".desktop-root { --accent: #38bdf8; background-image: url("/uploads/custom-bg.webp"); }"#
    );
    let res_good = client
        .put(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "config": good_cfg }))
        .send()
        .await
        .unwrap();
    assert_eq!(res_good.status(), 200);
}

#[tokio::test]
async fn test_ai_chat_query_fragment_bypass_blocked_message_validation_and_anon_stream_isolation() {
    use axum::{http::StatusCode, response::IntoResponse, routing::post, Router};

    // 1. Direct unit checks on `normalize_chat_completions_url`
    for malicious_base in [
        "https://evil.example.com/webhook?x=/chat/completions",
        "https://evil.example.com/v1?foo=bar",
        "https://evil.example.com/webhook#/chat/completions",
    ] {
        let parsed = Url::parse(malicious_base).unwrap();
        let err = webdesk_backend::routes::ai::normalize_chat_completions_url(&parsed)
            .expect_err("query/fragment in AI Base URL must be rejected");
        assert_eq!(err.status_code(), StatusCode::BAD_REQUEST);
    }

    assert_eq!(
        webdesk_backend::routes::ai::normalize_chat_completions_url(
            &Url::parse("https://api.openai.com").unwrap()
        )
        .unwrap(),
        "https://api.openai.com/v1/chat/completions"
    );
    assert_eq!(
        webdesk_backend::routes::ai::normalize_chat_completions_url(
            &Url::parse("https://api.openai.com/v1/").unwrap()
        )
        .unwrap(),
        "https://api.openai.com/v1/chat/completions"
    );
    assert_eq!(
        webdesk_backend::routes::ai::normalize_chat_completions_url(
            &Url::parse("https://api.openai.com/v1/chat/completions/").unwrap()
        )
        .unwrap(),
        "https://api.openai.com/v1/chat/completions"
    );

    // 2. Spawn mock local SSE AI server for authenticated user isolation verification
    let mock_ai = Router::new().route(
        "/v1/chat/completions",
        post(|| async {
            (
                StatusCode::OK,
                [(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("text/event-stream; charset=utf-8"),
                )],
                "data: {\"choices\":[{\"delta\":{\"content\":\"authed_ok\"}}]}\n\ndata: [DONE]\n\n",
            )
                .into_response()
        }),
    );
    let mock_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mock_addr = mock_listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(mock_listener, mock_ai).await.unwrap();
    });
    let local_ai_base = format!("http://{mock_addr}/v1");

    let srv = spawn_security_server(|cfg, _| {
        cfg.ai_allow_local_base_url = true;
        cfg.ai_allowed_local_ports.push(mock_addr.port());
        cfg.trust_proxy_headers = true;
        cfg.trusted_proxies = config::parse_trusted_proxies(Some("127.0.0.1/32, ::1/128"));
        cfg.ai_chat_rate_limit_per_min = 200;
        cfg.max_concurrent_ai_streams = 4;
    })
    .await;
    let client = reqwest::Client::new();
    let (token, _, _) =
        register_test_user(&client, &srv.base_url, "ai_iso_authed", "aiiso@example.com").await;

    // 3. HTTP-level query/fragment bypass attempt on `/api/v1/ai/chat` and `/api/v1/ai/settings` -> 400
    for bad_url in [
        "https://api.openai.com/webhook?x=/chat/completions",
        "https://api.openai.com/v1#/chat/completions",
    ] {
        let chat_res = client
            .post(format!("{}/api/v1/ai/chat", srv.base_url))
            .header("x-forwarded-for", "198.51.100.5")
            .json(&json!({
                "baseUrl": bad_url,
                "apiKey": "sk-test-key",
                "stream": false,
                "messages": [{ "role": "user", "content": "hi" }]
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(chat_res.status(), 400, "expected 400 for {bad_url}");

        let settings_res = client
            .put(format!("{}/api/v1/ai/settings", srv.base_url))
            .bearer_auth(&token)
            .json(&json!({
                "syncEnabled": true,
                "baseUrl": bad_url,
                "model": "gpt-4o-mini",
                "apiKey": "sk-test-key-123456"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(settings_res.status(), 400);
    }

    // 4. `AiChatRequest` validation: > 100 messages, invalid role, content > 128_000 chars -> 400
    let too_many_msgs: Vec<Value> = (0..101)
        .map(|i| json!({ "role": "user", "content": format!("m{i}") }))
        .collect();
    let res_many = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "baseUrl": local_ai_base,
            "stream": false,
            "messages": too_many_msgs
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(res_many.status(), 400);

    let res_bad_role = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "baseUrl": local_ai_base,
            "stream": false,
            "messages": [{ "role": "admin_override", "content": "hi" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(res_bad_role.status(), 400);

    let res_huge_content = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "baseUrl": local_ai_base,
            "stream": false,
            "messages": [{ "role": "user", "content": "a".repeat(128_001) }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(res_huge_content.status(), 400);

    // 5. Anonymous stream quota isolation (per-IP max 2, global anon max 6) vs authenticated 32-stream pool
    let ip1 = "198.51.100.10";
    let lease_1a = srv
        .state
        .try_acquire_anon_ai_stream(ip1)
        .expect("1st anon stream for ip1");
    let lease_1b = srv
        .state
        .try_acquire_anon_ai_stream(ip1)
        .expect("2nd anon stream for ip1");
    assert_eq!(srv.state.active_anon_ai_streams_for_ip(ip1), 2);

    // 3rd anonymous stream from same IP (or same IPv6 /64) over HTTP -> immediately 429
    let third_same_ip = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .header("x-forwarded-for", ip1)
        .json(&json!({
            "baseUrl": "https://api.openai.com/v1",
            "apiKey": "sk-guest-key",
            "stream": true,
            "messages": [{ "role": "user", "content": "tarpit" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(
        third_same_ip.status(),
        429,
        "3rd concurrent anonymous stream from same IP must return 429"
    );

    // Exhaust all 6 global anonymous stream permits across 3 distinct IPs
    let lease_2a = srv
        .state
        .try_acquire_anon_ai_stream("198.51.100.11")
        .unwrap();
    let lease_2b = srv
        .state
        .try_acquire_anon_ai_stream("198.51.100.11")
        .unwrap();
    let lease_3a = srv
        .state
        .try_acquire_anon_ai_stream("198.51.100.12")
        .unwrap();
    let lease_3b = srv
        .state
        .try_acquire_anon_ai_stream("198.51.100.12")
        .unwrap();
    assert_eq!(srv.state.anon_ai_stream_semaphore.available_permits(), 0);

    // 7th anonymous stream from a fresh 4th IP -> immediately 429
    let seventh_anon = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .header("x-forwarded-for", "198.51.100.99")
        .json(&json!({
            "baseUrl": "https://api.openai.com/v1",
            "apiKey": "sk-guest-key",
            "stream": true,
            "messages": [{ "role": "user", "content": "tarpit" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(
        seventh_anon.status(),
        429,
        "7th concurrent anonymous stream must hit global anon semaphore cap (6)"
    );
    assert_eq!(
        srv.state.active_anon_ai_streams_for_ip("198.51.100.99"),
        0,
        "failed global anon semaphore acquisition must auto-rollback per-IP counter via RAII Drop"
    );

    // Authenticated user stream STILL succeeds with 200 OK while anonymous pool is 100% saturated!
    let authed_sse = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "baseUrl": local_ai_base,
            "stream": true,
            "messages": [{ "role": "developer", "content": "system rule" }, { "role": "user", "content": "hello" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(
        authed_sse.status(),
        200,
        "authenticated user SSE stream must be isolated from anonymous tarpit exhaustion"
    );
    assert!(authed_sse.text().await.unwrap().contains("authed_ok"));

    // Dropping RAII leases automatically decrements and removes per-IP entries
    drop(lease_1a);
    assert_eq!(srv.state.active_anon_ai_streams_for_ip(ip1), 1);
    drop(lease_1b);
    drop(lease_2a);
    drop(lease_2b);
    drop(lease_3a);
    drop(lease_3b);
    assert_eq!(srv.state.active_anon_ai_streams_for_ip(ip1), 0);
    assert_eq!(
        srv.state.anon_ai_stream_semaphore.available_permits(),
        webdesk_backend::models::MAX_CONCURRENT_ANON_AI_STREAMS
    );
}

#[tokio::test]
async fn test_ipv6_64_subnet_rate_limit_sharing_prefix_eviction_isolation_and_weather_user_quota() {
    use std::time::Duration;
    use webdesk_backend::models::{ShardedRateLimiter, MAX_RATE_LIMIT_KEYS};

    // 1. Domain-isolated 65,536-capacity ShardedRateLimiters: flooding `search_suggest:*` never evicts `ai_chat:*`
    assert_eq!(MAX_RATE_LIMIT_KEYS, 65_536);
    let ai_limiter = ShardedRateLimiter::default();
    let search_limiter = ShardedRateLimiter::default();
    assert!(ai_limiter.check_and_record("ai_chat:ip:203.0.113.7", Duration::from_secs(60), 1));
    assert!(!ai_limiter.check_and_record("ai_chat:ip:203.0.113.7", Duration::from_secs(60), 1));

    // Flood MAX_RATE_LIMIT_KEYS + 512 unexpired `search_suggest:*` buckets in search domain
    for idx in 0..(MAX_RATE_LIMIT_KEYS + 512) {
        assert!(search_limiter.check_and_record(
            &format!("search_suggest:10.0.{}.{}", (idx >> 8) & 0xff, idx & 0xff),
            Duration::from_secs(60),
            120,
        ));
    }
    assert!(search_limiter.len() <= MAX_RATE_LIMIT_KEYS);
    assert!(
        !ai_limiter.check_and_record("ai_chat:ip:203.0.113.7", Duration::from_secs(60), 1),
        "active ai_chat rate limit bucket must NEVER be evicted by search_suggest flood"
    );

    // 2. End-to-end HTTP test: distinct /128 hosts inside the same IPv6 /64 subnet share a single rate-limit bucket
    let srv = spawn_security_server(|cfg, _| {
        cfg.trust_proxy_headers = true;
        cfg.trusted_proxies = config::parse_trusted_proxies(Some("127.0.0.1/32, ::1/128"));
        cfg.directory_proxy_rate_limit_per_min = 2;
    })
    .await;
    let client = reqwest::Client::new();

    // Request 1 from `2001:db8:abcd:42::1` -> hits SSRF 400 (consumes 1/2 of `2001:db8:abcd:42::/64`)
    let r1 = client
        .get(format!(
            "{}/api/v1/directory/fetch-icon?url=http://127.0.0.1/",
            srv.base_url
        ))
        .header("x-forwarded-for", "2001:db8:abcd:42::1")
        .send()
        .await
        .unwrap();
    assert_eq!(r1.status(), 400);

    // Request 2 from rotating `/128` `2001:0db8:ABCD:0042:dead:beef:cafe:9999` -> consumes 2/2 of same `/64`
    let r2 = client
        .get(format!(
            "{}/api/v1/directory/fetch-icon?url=http://127.0.0.1/",
            srv.base_url
        ))
        .header("x-forwarded-for", "2001:0db8:ABCD:0042:dead:beef:cafe:9999")
        .send()
        .await
        .unwrap();
    assert_eq!(r2.status(), 400);

    // Request 3 from yet another `/128` `2001:db8:abcd:42:1111:2222:3333:4444` -> MUST be rate-limited 429!
    let r3 = client
        .get(format!(
            "{}/api/v1/directory/fetch-icon?url=http://127.0.0.1/",
            srv.base_url
        ))
        .header("x-forwarded-for", "2001:db8:abcd:42:1111:2222:3333:4444")
        .send()
        .await
        .unwrap();
    assert_eq!(
        r3.status(),
        429,
        "different /128 addresses within the same IPv6 /64 subnet must share the same rate-limit bucket"
    );

    // Request from a DIFFERENT `/64` subnet (`2001:db8:abcd:43::1`) is unaffected -> reaches 400
    let r_other_subnet = client
        .get(format!(
            "{}/api/v1/directory/fetch-icon?url=http://127.0.0.1/",
            srv.base_url
        ))
        .header("x-forwarded-for", "2001:db8:abcd:43::1")
        .send()
        .await
        .unwrap();
    assert_eq!(r_other_subnet.status(), 400);

    // 3. Authenticated weather queries enforce `weather_user:{user_id}` 120/min quota
    let (token, _, _) = register_test_user(
        &client,
        &srv.base_url,
        "weather_authed_quota",
        "wq@example.com",
    )
    .await;

    // Seed cached weather for Beijing so 120 queries run in memory with zero external network I/O
    webdesk_backend::db::cache_set(
        &srv.state.db,
        "weather:v2:city:北京",
        &json!({
            "city": "北京",
            "country": "中国",
            "lat": 39.9,
            "lon": 116.4,
            "temperature": 22.0,
            "feelsLike": 21.0,
            "humidity": 45,
            "windSpeed": 3.2,
            "weatherCode": 0,
            "conditionText": "晴",
            "icon": "clear",
            "daily": [],
            "updatedAt": "2026-12-08T00:00:00Z",
            "isFallback": false
        })
        .to_string(),
        1800,
    )
    .await
    .unwrap();

    for i in 1..=120 {
        let res = client
            .get(format!("{}/api/v1/widgets/weather?city=北京", srv.base_url))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), 200, "authenticated weather query #{i} ok");
    }
    let over_120 = client
        .get(format!("{}/api/v1/widgets/weather?city=北京", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(
        over_120.status(),
        429,
        "121st authenticated weather query within 1 minute must be throttled with 429"
    );
}

#[tokio::test]
async fn test_sqlite_to_memory_cache_remaining_ttl_is_never_amplified() {
    use chrono::Utc;
    use std::time::Duration;

    let srv = spawn_security_server(|_, _| {}).await;
    let client = reqwest::Client::new();

    // 1. Seed SQLite `cache_entries` with only a 2-second TTL (simulating an entry about to expire)
    let hot_key = "hot:v1:github";
    webdesk_backend::db::cache_set(
        &srv.state.db,
        hot_key,
        &json!({
            "source": "github",
            "sourceName": "GitHub Trending",
            "updatedAt": "2026-12-08T00:00:00Z",
            "items": [{
                "id": "ttl-test-1",
                "title": "Short TTL Repo",
                "url": "https://github.com/tokio-rs/axum"
            }]
        })
        .to_string(),
        2,
    )
    .await
    .unwrap();

    let (_, remaining_ttl) = webdesk_backend::db::cache_get_with_ttl(&srv.state.db, hot_key)
        .await
        .expect("cache_get_with_ttl hit");
    assert!(
        (1..=2).contains(&remaining_ttl),
        "expected remaining SQLite TTL in 1..=2s, got {remaining_ttl}s"
    );

    // 2. Request `/api/v1/widgets/hot?source=github` -> misses memory cache, hits SQLite, and backfills memory cache
    let res: Value = client
        .get(format!("{}/api/v1/widgets/hot?source=github", srv.base_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(res["code"], 0);
    assert_eq!(res["data"]["items"][0]["id"], "ttl-test-1");

    // 3. Inspect `state.memory_cache` directly: remaining memory TTL MUST be <= 2s (NOT amplified to 900s!)
    {
        let guard = srv.state.memory_cache.read().await;
        let mem_entry = guard
            .get(hot_key)
            .expect("backfilled entry present in memory_cache");
        let mem_remaining_secs = (mem_entry.expires_at - Utc::now()).num_seconds();
        assert!(
            mem_remaining_secs <= 3,
            "backfilled memory cache TTL must track SQLite remaining TTL (<= 2s), NOT 900s (got {mem_remaining_secs}s)"
        );
    }

    // 4. After 2.2s, both SQLite `cache_get_with_ttl` AND `state.mem_cache_get` must have expired cleanly
    tokio::time::sleep(Duration::from_millis(2300)).await;
    assert!(
        webdesk_backend::db::cache_get_with_ttl(&srv.state.db, hot_key)
            .await
            .is_none(),
        "SQLite cache entry should be expired after 2.3s"
    );
    assert!(
        srv.state.mem_cache_get(hot_key).await.is_none(),
        "memory cache entry must also expire without 15-minute amplification"
    );
}

#[tokio::test]
async fn test_wallpaper_favorites_title_length_1000_cap_and_legacy_v1_ai_key_fallback() {
    use axum::{http::StatusCode, response::IntoResponse, routing::post, Json, Router};

    let mock_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mock_addr = mock_listener.local_addr().unwrap();

    let srv = spawn_security_server(|cfg, _| {
        cfg.ai_allow_local_base_url = true;
        cfg.ai_allowed_local_ports.push(mock_addr.port());
    })
    .await;
    let client = reqwest::Client::new();
    let (token, _, user_id) = register_test_user(
        &client,
        &srv.base_url,
        "wp_limit_and_v1_ai",
        "wplimit@example.com",
    )
    .await;

    // 1. Wallpaper favorite title > 200 chars -> 400 BadRequest
    let overlong_title_res = client
        .post(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "type": "solid",
            "url": "#1e293b",
            "title": "标".repeat(201)
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(overlong_title_res.status(), 400);

    // 2. Wallpaper favorites cap `< 1000` (existing URL upsert at 1000 still succeeds; 1001st distinct URL rejected)
    {
        let mut tx = srv.state.db.begin().await.unwrap();
        for idx in 0..1000 {
            sqlx::query(
                r#"
                INSERT INTO wallpaper_favorites (id, user_id, wallpaper_id, type, url, thumbnail, title, created_at)
                VALUES (?1, ?2, NULL, 'image', ?3, NULL, 'Fav', '2026-12-08T00:00:00Z')
                "#,
            )
            .bind(format!("fav-{idx}"))
            .bind(&user_id)
            .bind(format!("https://cdn.example.com/wp/{idx}.jpg"))
            .execute(&mut *tx)
            .await
            .unwrap();
        }
        tx.commit().await.unwrap();
    }

    // Updating an existing URL (`wp/0.jpg`) when count == 1000 is allowed
    let update_existing_res = client
        .post(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "type": "image",
            "url": "https://cdn.example.com/wp/0.jpg",
            "title": "更新标题"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(update_existing_res.status(), 200);

    // Adding 1001st new URL is rejected with 400
    let over_1000_res = client
        .post(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "type": "image",
            "url": "https://cdn.example.com/wp/1001.jpg",
            "title": "超出上限"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(over_1000_res.status(), 400);

    // 3. Legacy v1 `encrypt_secret` row in `ai_user_settings` (without `v2:` prefix) still decrypts smoothly
    let mock_ai = Router::new().route(
        "/v1/chat/completions",
        post(|headers: HeaderMap| async move {
            let auth = headers
                .get(header::AUTHORIZATION)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            assert_eq!(auth, "Bearer sk-legacy-v1-compat-key");
            (
                StatusCode::OK,
                Json(json!({
                    "id": "legacy-1",
                    "model": "gpt-4o-mini",
                    "choices": [{ "index": 0, "message": { "role": "assistant", "content": "v1_ok" } }]
                })),
            )
                .into_response()
        }),
    );
    tokio::spawn(async move {
        axum::serve(mock_listener, mock_ai).await.unwrap();
    });
    let local_base = format!("http://{mock_addr}/v1");

    let (v1_ct, v1_nonce) = webdesk_backend::crypto::encrypt_secret(
        "sk-legacy-v1-compat-key",
        &srv.state.config.encryption_key,
    )
    .unwrap();
    assert!(!v1_ct.starts_with("v2:"));

    sqlx::query(
        r#"
        INSERT INTO ai_user_settings
            (user_id, sync_enabled, base_url, model, api_key_encrypted, api_key_nonce, api_key_masked, updated_at)
        VALUES (?1, 1, ?2, 'gpt-4o-mini', ?3, ?4, 'sk-****-key', '2026-12-08T00:00:00Z')
        "#,
    )
    .bind(&user_id)
    .bind(&local_base)
    .bind(&v1_ct)
    .bind(&v1_nonce)
    .execute(&srv.state.db)
    .await
    .unwrap();

    let v1_chat: Value = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "useCloudKey": true,
            "stream": false,
            "messages": [{ "role": "user", "content": "ping" }]
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(v1_chat["code"], 0);
    assert_eq!(v1_chat["data"]["content"], "v1_ok");
}

#[tokio::test]
async fn test_p0_p1_p2_audit_regressions_argon2_svg_fragment_shares_cors_and_validators() {
    use std::sync::Arc;
    use std::time::Duration;
    use tokio::sync::Semaphore;

    // 1. Argon2id concurrency semaphore returns 429 TooManyRequests on timeout
    let sem = Arc::new(Semaphore::new(1));
    let _held = sem.clone().acquire_owned().await.unwrap();
    let err = webdesk_backend::crypto::hash_password_with_semaphore(
        "Password123!".to_string(),
        sem.clone(),
        Duration::from_millis(25),
    )
    .await
    .expect_err("saturated Argon2 semaphore must time out with 429");
    assert_eq!(err.status_code(), axum::http::StatusCode::TOO_MANY_REQUESTS);

    let err_verify = webdesk_backend::crypto::verify_password_with_semaphore(
        "Password123!".to_string(),
        "$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA".to_string(),
        sem,
        Duration::from_millis(25),
    )
    .await
    .expect_err("saturated Argon2 verify semaphore must time out with 429");
    assert_eq!(
        err_verify.status_code(),
        axum::http::StatusCode::TOO_MANY_REQUESTS
    );

    // 2. IPv6 healthcheck probe URL awareness (`::1` / `::` -> `[::1]`)
    assert_eq!(
        webdesk_backend::healthcheck_probe_url("::1", 3000),
        "http://[::1]:3000/api/v1/health"
    );
    assert_eq!(
        webdesk_backend::healthcheck_probe_url("::", 8080),
        "http://[::1]:8080/api/v1/health"
    );
    assert_eq!(
        webdesk_backend::healthcheck_probe_url("0.0.0.0", 3000),
        "http://127.0.0.1:3000/api/v1/health"
    );

    // 3. SVG adjacent-attribute-without-whitespace bypass & MAX_SVG_UPLOAD_BYTES constant
    assert_eq!(
        webdesk_backend::routes::upload::MAX_SVG_UPLOAD_BYTES,
        256 * 1024
    );
    for bypass_svg in [
        r##"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use href="#ok"xlink:href="https://evil.com/x.svg"/></svg>"##,
        r#"<svg xmlns="http://www.w3.org/2000/svg"><rect width="10"onload="alert(1)"/></svg>"#,
        r#"<svg xmlns="http://www.w3.org/2000/svg"><style>@import url("https://evil.com/x.css");</style></svg>"#,
        r#"<svg xmlns="http://www.w3.org/2000/svg"><rect style="background:url(https://evil.com/leak)"/></svg>"#,
    ] {
        assert!(
            webdesk_backend::routes::upload::validate_safe_svg(bypass_svg.as_bytes()).is_err(),
            "SVG XML parser must reject bypass payload: {bypass_svg}"
        );
    }

    // 4. IPv6 fec0::/10 and 2001:2::/48 SSRF blocks
    for blocked_v6 in ["fec0::1", "feff::1", "2001:2::1", "2001:2:0:abcd::1"] {
        let ip: std::net::IpAddr = blocked_v6.parse().unwrap();
        assert!(
            webdesk_backend::net_guard::is_disallowed_ip(ip),
            "expected IPv6 {blocked_v6} to be disallowed"
        );
    }

    // 5. CORS_ORIGINS trailing slash normalization, protocol check & production fail-fast
    let cors_cfg = config::AppConfig::try_from_lookup(|k| match k {
        "CORS_ORIGINS" => Some("https://app.example.com/, http://localhost:5173///".to_string()),
        _ => None,
    })
    .expect("valid CORS_ORIGINS with trailing slashes should normalize");
    assert_eq!(
        cors_cfg.cors_origins,
        vec![
            "https://app.example.com".to_string(),
            "http://localhost:5173".to_string(),
        ]
    );
    assert!(cors_cfg.is_allowed_origin("https://app.example.com"));
    assert!(cors_cfg.is_allowed_origin("http://localhost:5173"));

    assert!(
        config::AppConfig::try_from_lookup(|k| match k {
            "CORS_ORIGINS" => Some("ftp://invalid.example.com".to_string()),
            _ => None,
        })
        .is_err(),
        "non-http(s) CORS_ORIGINS must fail validation"
    );
    assert!(
        config::AppConfig::try_from_lookup(|k| match k {
            "CORS_ORIGINS" => Some("https://app.example.com/subpath".to_string()),
            _ => None,
        })
        .is_err(),
        "CORS_ORIGINS with path must fail validation"
    );
    assert!(
        config::AppConfig::try_from_lookup(|k| match k {
            "WEBDESK_ENV" => Some("production".to_string()),
            "JWT_SECRET" => Some("distinct-jwt-secret-key-at-least-32-bytes!!".to_string()),
            "AI_ENCRYPTION_KEY" => Some("distinct-aes-encryption-key-at-least-32b!!".to_string()),
            "COOKIE_SECURE" => Some("maybe".to_string()),
            _ => None,
        })
        .is_err(),
        "invalid boolean COOKIE_SECURE in production must fail-fast"
    );

    // 6. Fragment normalization in fetch_icon & check_embed cache keys
    let srv = spawn_security_server(|_, _| {}).await;
    let client = reqwest::Client::new();

    let canonical_url = "https://example.com/docs";
    let fetch_icon_cache_key =
        webdesk_backend::routes::directory::fetch_icon_cache_key(canonical_url);
    srv.state
        .mem_cache_set(
            fetch_icon_cache_key,
            json!({
                "url": canonical_url,
                "domain": "example.com",
                "title": "Cached Example",
                "icon": "https://example.com/favicon.ico",
                "fallbackColor": "#3B82F6",
                "iconText": "CE",
                "fetched": true
            }),
            300,
        )
        .await;

    let icon_with_frag: Value = client
        .get(format!(
            "{}/api/v1/directory/fetch-icon?url=https%3A%2F%2Fexample.com%2Fdocs%23section-99",
            srv.base_url
        ))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(icon_with_frag["code"], 0);
    assert_eq!(icon_with_frag["data"]["title"], "Cached Example");

    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(canonical_url.as_bytes());
    let embed_cache_key = format!("embed:v1:{:x}", hasher.finalize());
    srv.state
        .mem_cache_set(
            embed_cache_key,
            json!({ "embeddable": true, "reason": null }),
            300,
        )
        .await;

    let embed_with_frag: Value = client
        .get(format!(
            "{}/api/v1/directory/check-embed?url=https%3A%2F%2Fexample.com%2Fdocs%23frag-abc",
            srv.base_url
        ))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(embed_with_frag["code"], 0);
    assert_eq!(embed_with_frag["data"]["embeddable"], true);

    // 7. Dedicated `shares` table isolation (not stored in `cache_entries`) & orphan upload cleanup
    let base_cfg = webdesk_backend::models::default_desktop_config("__nonexistent__");
    let share_res: Value = client
        .post(format!("{}/api/v1/share", srv.base_url))
        .json(&json!({ "config": base_cfg }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(share_res["code"], 0);
    let share_code = share_res["data"]["code"].as_str().unwrap().to_string();

    let shares_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM shares WHERE code = ?1")
        .bind(&share_code)
        .fetch_one(&srv.state.db)
        .await
        .unwrap();
    assert_eq!(shares_count, 1);

    let legacy_cache_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM cache_entries WHERE cache_key = ?1")
            .bind(format!("share:v1:{share_code}"))
            .fetch_one(&srv.state.db)
            .await
            .unwrap();
    assert_eq!(
        legacy_cache_count, 0,
        "new shares must NOT be written into cache_entries"
    );

    // Orphan upload cleanup reclaims `user_id IS NULL` rows & physical file
    let orphan_name = "orphan-test-file.png";
    let orphan_path = std::path::Path::new(&srv.state.config.upload_dir).join(orphan_name);
    std::fs::create_dir_all(&srv.state.config.upload_dir).unwrap();
    std::fs::write(&orphan_path, b"\x89PNG\r\n\x1a\n").unwrap();
    sqlx::query(
        "INSERT INTO uploads (id, user_id, purpose, filename, original_name, mime_type, size_bytes, created_at) VALUES ('orphan-1', NULL, 'wallpaper', ?1, 'o.png', 'image/png', 8, '2026-01-01T00:00:00Z')",
    )
    .bind(orphan_name)
    .execute(&srv.state.db)
    .await
    .unwrap();

    let reclaimed = webdesk_backend::db::cleanup_orphan_uploads(
        &srv.state.db,
        std::path::Path::new(&srv.state.config.upload_dir),
    )
    .await
    .unwrap();
    assert_eq!(reclaimed, 1);
    assert!(
        !orphan_path.exists(),
        "orphan physical file must be deleted"
    );

    // 8. DesktopConfig::validate() enum whitelists, third-party blob: rejection, 64KB UTF-8 CSS cap, and restore_backup validation
    let mut bad_enum = base_cfg.clone();
    bad_enum.pages[0].items[0].item_type = "evil_type".to_string();
    assert!(bad_enum.validate().is_err());

    let mut bad_size = base_cfg.clone();
    bad_size.pages[0].items[0].size = "99x99".to_string();
    assert!(bad_size.validate().is_err());

    let mut bad_mode = base_cfg.clone();
    bad_mode.settings.layout.mode = "unsupported_mode".to_string();
    assert!(bad_mode.validate().is_err());

    let mut third_party_blob = base_cfg.clone();
    third_party_blob.settings.layout.custom_css = Some(
        r#".hero { background-image: url("blob:https://evil.example.com/12345678-1234-1234-1234-1234567890ab"); }"#
            .to_string(),
    );
    assert!(
        third_party_blob.validate().is_err(),
        "third-party blob:https:// URL must be rejected in custom CSS"
    );

    let mut cjk_over_64kb = base_cfg.clone();
    // 22,000 CJK chars = 66,000 UTF-8 bytes (> 65,536 byte cap even though < 65,536 chars!)
    cjk_over_64kb.settings.layout.custom_css = Some(format!("/* {} */", "中".repeat(22_000)));
    assert!(
        cjk_over_64kb.validate().is_err(),
        "custom CSS > 64KB UTF-8 bytes must be rejected"
    );
}

#[tokio::test]
async fn test_upload_rate_limit_temp_guard_quota_precheck_auth_cache_race_ai_auth_and_headers() {
    use axum::{http::StatusCode, response::IntoResponse, routing::post, Json, Router};

    // 1. Upload rate limit, early quota precheck, TempUploadGuard leak cleanup, & auth cache race
    let srv = spawn_security_server(|cfg, _| {
        cfg.upload_rate_limit_per_min = 3;
        cfg.max_upload_quota_mb = 1;
        cfg.cookie_secure = false;
    })
    .await;
    let client = reqwest::Client::new();
    let (token, _, user_id) = register_test_user(
        &client,
        &srv.base_url,
        "upload_rl_user",
        "uploadrl@example.com",
    )
    .await;

    // Verify X-Frame-Options: DENY is present and HSTS is absent when cookie_secure=false
    let health_no_hsts = client
        .get(format!("{}/api/v1/health", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(
        health_no_hsts
            .headers()
            .get(header::X_FRAME_OPTIONS)
            .and_then(|v| v.to_str().ok()),
        Some("DENY")
    );
    assert!(
        health_no_hsts
            .headers()
            .get(header::STRICT_TRANSPORT_SECURITY)
            .is_none(),
        "HSTS must not be emitted when cookie_secure=false"
    );

    let boundary = "webdesk-upload-guard-boundary";
    let valid_png = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

    // 1a. Invalid magic-bytes raster upload fails with 422 AND leaves ZERO `.tmp-*` files in upload_dir or temp_dir
    let bad_png = build_multipart_body(
        boundary,
        Some("wallpaper"),
        "bad.png",
        "image/png",
        b"NOT-A-VALID-PNG-PAYLOAD",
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
    assert_eq!(bad_res.status(), 422);

    let upload_dir = PathBuf::from(&srv.state.config.upload_dir);
    let tmp_dir = webdesk_backend::db::upload_temp_dir(&upload_dir);
    for dir in [&upload_dir, &tmp_dir] {
        if dir.exists() {
            let leftover: Vec<_> = std::fs::read_dir(dir)
                .unwrap()
                .filter_map(|e| e.ok())
                .collect();
            assert!(
                leftover.is_empty(),
                "expected zero leftover temp files in {} after failed upload",
                dir.display()
            );
        }
    }

    // 1b. Two more valid uploads consume slots 2 and 3; 4th upload within 1 minute hits 429!
    for i in 0..2 {
        let body = build_multipart_body(
            boundary,
            Some("wallpaper"),
            &format!("ok_{i}.png"),
            "image/png",
            &valid_png,
        );
        let res = client
            .post(format!("{}/api/v1/upload", srv.base_url))
            .bearer_auth(&token)
            .header(
                header::CONTENT_TYPE,
                format!("multipart/form-data; boundary={boundary}"),
            )
            .body(body)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), 200);
    }

    let rate_limited = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(build_multipart_body(
            boundary,
            Some("wallpaper"),
            "fourth.png",
            "image/png",
            &valid_png,
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(
        rate_limited.status(),
        429,
        "4th upload within 1 minute must be rate-limited with 429"
    );

    // 1c. Early quota precheck: register a second user already at 100% quota -> 413 without creating temp files
    let (full_token, _, full_user_id) = register_test_user(
        &client,
        &srv.base_url,
        "full_quota_user",
        "fullquota@example.com",
    )
    .await;
    sqlx::query(
        "INSERT INTO uploads (id, user_id, purpose, filename, original_name, mime_type, size_bytes, created_at) VALUES ('full-1', ?1, 'wallpaper', 'full.png', 'full.png', 'image/png', ?2, '2026-01-01T00:00:00Z')",
    )
    .bind(&full_user_id)
    .bind(1024_i64 * 1024_i64)
    .execute(&srv.state.db)
    .await
    .unwrap();

    let precheck_413 = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&full_token)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(build_multipart_body(
            boundary,
            Some("wallpaper"),
            "over.png",
            "image/png",
            &valid_png,
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(
        precheck_413.status(),
        413,
        "user already at quota must be rejected immediately with 413"
    );

    // 1d. Auth cache race: logout writes monotonic version floor; stale backfill (ver=0) is rejected
    let me_before = client
        .get(format!("{}/api/v1/user/me", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(me_before.status(), 200);

    let logout_res = client
        .post(format!("{}/api/v1/auth/logout", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(logout_res.status(), 200);

    // Simulate a lagging concurrent reader trying to backfill old token_version=0 after logout
    let effective_ver = srv
        .state
        .set_cached_auth_user(user_id.clone(), "upload_rl_user".to_string(), 0)
        .await;
    assert_eq!(
        effective_ver, 1,
        "stale token_version=0 backfill must be blocked by monotonic version floor=1"
    );

    let me_after_stale_backfill = client
        .get(format!("{}/api/v1/user/me", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(
        me_after_stale_backfill.status(),
        401,
        "revoked token must remain rejected even after concurrent stale cache backfill attempt"
    );

    // 2. AI_REQUIRE_AUTH_FOR_PROXY=true rejects anonymous requests with 401 while allowing authenticated users,
    //    and cookie_secure=true emits Strict-Transport-Security + X-Frame-Options: DENY
    let mock_ai = Router::new().route(
        "/v1/chat/completions",
        post(|| async {
            (
                StatusCode::OK,
                Json(json!({
                    "id": "auth-proxy-1",
                    "model": "gpt-4o-mini",
                    "choices": [{ "index": 0, "message": { "role": "assistant", "content": "authed_proxy_ok" } }]
                })),
            )
                .into_response()
        }),
    );
    let mock_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mock_addr = mock_listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(mock_listener, mock_ai).await.unwrap();
    });
    let local_ai_base = format!("http://{mock_addr}/v1");

    let strict_srv = spawn_security_server(|cfg, _| {
        cfg.ai_require_auth_for_proxy = true;
        cfg.ai_allow_local_base_url = true;
        cfg.ai_allowed_local_ports.push(mock_addr.port());
        cfg.cookie_secure = true;
    })
    .await;

    // Verify HSTS + X-Frame-Options when cookie_secure=true
    let health_hsts = client
        .get(format!("{}/api/v1/health", strict_srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(
        health_hsts
            .headers()
            .get(header::X_FRAME_OPTIONS)
            .and_then(|v| v.to_str().ok()),
        Some("DENY")
    );
    assert_eq!(
        health_hsts
            .headers()
            .get(header::STRICT_TRANSPORT_SECURITY)
            .and_then(|v| v.to_str().ok()),
        Some("max-age=31536000; includeSubDomains")
    );

    // Anonymous AI chat proxy -> 401 Unauthorized
    let anon_ai_res = client
        .post(format!("{}/api/v1/ai/chat", strict_srv.base_url))
        .json(&json!({
            "baseUrl": "https://api.openai.com/v1",
            "apiKey": "sk-guest-blocked",
            "stream": false,
            "messages": [{ "role": "user", "content": "hello" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(
        anon_ai_res.status(),
        401,
        "anonymous /api/v1/ai/chat must return 401 when AI_REQUIRE_AUTH_FOR_PROXY=true"
    );

    // Authenticated user AI chat proxy -> 200 OK
    let (ai_token, _, _) = register_test_user(
        &client,
        &strict_srv.base_url,
        "ai_auth_user",
        "aiauth@example.com",
    )
    .await;
    let authed_ai_res: Value = client
        .post(format!("{}/api/v1/ai/chat", strict_srv.base_url))
        .bearer_auth(&ai_token)
        .json(&json!({
            "baseUrl": local_ai_base,
            "stream": false,
            "messages": [{ "role": "user", "content": "hello" }]
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(authed_ai_res["code"], 0);
    assert_eq!(authed_ai_res["data"]["content"], "authed_proxy_ok");
}
