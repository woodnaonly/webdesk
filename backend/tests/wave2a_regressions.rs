mod common;

use std::{
    io::{self, Write},
    sync::{Arc, Barrier, Mutex},
    time::Duration,
};

use axum::http::{header, StatusCode};
use serde_json::{json, Value};
use webdesk_backend::{
    config::{AppConfig, DEFAULT_DEV_JWT_SECRET, DEFAULT_EXTENSION_ID},
    crypto, db,
    error::reason_codes,
    models::default_desktop_config,
    ops::{self, AsyncLogDispatcher},
    routes::{
        upload::{MAX_UPLOAD_FILES_PER_USER, RASTER_HEADER_INSPECT_BYTES},
        wallpaper::MAX_WALLPAPER_FAVORITE_DATA_IMAGE_BYTES,
    },
};

use common::{build_multipart_body, build_valid_png_bytes, register_user, TestServer};

fn build_png_in_ico(png_bytes: &[u8], extra_padding_before_png: usize) -> Vec<u8> {
    let dir_end = 6usize + 16usize;
    let image_offset = dir_end + extra_padding_before_png;
    let mut ico = Vec::with_capacity(image_offset + png_bytes.len());
    // ICONDIR: reserved(0), type(1=ICO), count(1)
    ico.extend_from_slice(&[0x00, 0x00, 0x01, 0x00, 0x01, 0x00]);
    // ICONDIRENTRY (16 bytes)
    ico.push(0); // width (0 = 256)
    ico.push(0); // height (0 = 256)
    ico.push(0); // color count
    ico.push(0); // reserved
    ico.extend_from_slice(&1u16.to_le_bytes()); // planes
    ico.extend_from_slice(&32u16.to_le_bytes()); // bpp
    ico.extend_from_slice(&(png_bytes.len() as u32).to_le_bytes());
    ico.extend_from_slice(&(image_offset as u32).to_le_bytes());
    // Optional padding before PNG frame
    ico.resize(image_offset, 0x00);
    ico.extend_from_slice(png_bytes);
    ico
}

// ============================================================================
// 1. Async log flush & dropped counter regression
// ============================================================================

struct SharedBufferSink {
    buf: Arc<Mutex<Vec<u8>>>,
    gate: Option<Arc<Barrier>>,
}

impl Write for SharedBufferSink {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        if let Some(gate) = self.gate.take() {
            gate.wait();
        }
        let mut guard = self.buf.lock().unwrap_or_else(|e| e.into_inner());
        guard.extend_from_slice(data);
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[tokio::test]
async fn test_async_log_dispatcher_flushes_all_messages_and_tracks_drops() {
    // 1. Flush barrier guarantees zero lost log messages on shutdown
    let captured = Arc::new(Mutex::new(Vec::<u8>::new()));
    let dispatcher = AsyncLogDispatcher::spawn(
        SharedBufferSink {
            buf: Arc::clone(&captured),
            gate: None,
        },
        1024,
        "test-log-flush",
    );

    const TOTAL_MSGS: usize = 300;
    for i in 0..TOTAL_MSGS {
        let line = format!("log-line-{i:04}\n");
        assert!(dispatcher.try_write(line.into_bytes()));
    }
    assert!(
        dispatcher.flush(Duration::from_secs(2)),
        "flush barrier must complete well within 2s"
    );
    assert_eq!(dispatcher.dropped_count(), 0);

    let output = String::from_utf8(captured.lock().unwrap().clone()).unwrap();
    let lines: Vec<&str> = output.lines().collect();
    assert_eq!(lines.len(), TOTAL_MSGS);
    assert_eq!(lines.first().copied(), Some("log-line-0000"));
    assert_eq!(lines.last().copied(), Some("log-line-0299"));

    // 2. Saturated channel drops without blocking and increments dropped counter
    let gate = Arc::new(Barrier::new(2));
    let blocked_buf = Arc::new(Mutex::new(Vec::<u8>::new()));
    let tiny = AsyncLogDispatcher::spawn(
        SharedBufferSink {
            buf: Arc::clone(&blocked_buf),
            gate: Some(Arc::clone(&gate)),
        },
        1,
        "test-log-drop",
    );

    // First message enters the writer thread and blocks on `gate`; second fills capacity=1;
    // subsequent bursts must drop immediately and increment `dropped_count`.
    assert!(tiny.try_write(b"first\n".to_vec()));
    let mut dropped_any = false;
    for i in 0..32 {
        if !tiny.try_write(format!("burst-{i}\n").into_bytes()) {
            dropped_any = true;
        }
    }
    assert!(dropped_any, "saturated log channel must drop excess writes");
    assert!(tiny.dropped_count() > 0);

    // Release gate so background writer drains cleanly and flushes
    gate.wait();
    assert!(tiny.flush(Duration::from_secs(2)));

    // 3. `/metrics` exposes `webdesk_logs_dropped_total`
    let token = "metrics-secret-token-for-wave2a-32bytes!";
    let srv = TestServer::spawn_with("webdesk-metrics-logs", |cfg, _| {
        cfg.metrics_token = Some(zeroize::Zeroizing::new(token.to_string()));
    })
    .await;
    let client = reqwest::Client::new();
    let res = client
        .get(format!("{}/metrics", srv.base_url))
        .bearer_auth(token)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = res.text().await.unwrap();
    assert!(
        body.contains("webdesk_logs_dropped_total "),
        "Prometheus /metrics must expose webdesk_logs_dropped_total"
    );
    srv.shutdown().await;
}

// ============================================================================
// 2. Config security: JWT_SECRET_PREVIOUS, ALLOWED_EXTENSION_IDS="", CORS, HOST, LOG_FORMAT, METRICS_TOKEN_FILE, DIRECTORY_PROXY_REQUIRE_AUTH
// ============================================================================

#[tokio::test]
async fn test_config_security_previous_secret_empty_ext_ids_host_cors_and_metrics_file() {
    let strong_jwt = "primary-jwt-secret-key-at-least-32-bytes-ok!";

    // 1. Default dev secret in JWT_SECRET_PREVIOUS is ALWAYS rejected
    let default_prev_res = AppConfig::try_from_lookup(|k| match k {
        "JWT_SECRET" => Some(strong_jwt.to_string()),
        "JWT_SECRET_PREVIOUS" => Some(DEFAULT_DEV_JWT_SECRET.to_string()),
        _ => None,
    });
    assert!(
        default_prev_res.is_err(),
        "DEFAULT_DEV_JWT_SECRET in JWT_SECRET_PREVIOUS must be rejected"
    );

    // 2. Short JWT_SECRET_PREVIOUS (< 32 bytes) is rejected in strict mode
    let short_prev_res = AppConfig::try_from_lookup(|k| match k {
        "WEBDESK_ENV" => Some("production".to_string()),
        "JWT_SECRET" => Some(strong_jwt.to_string()),
        "JWT_SECRET_PREVIOUS" => Some("too-short-prev".to_string()),
        _ => None,
    });
    assert!(
        short_prev_res.is_err(),
        "JWT_SECRET_PREVIOUS < 32 bytes must be rejected in strict mode"
    );

    // 3. Explicit ALLOWED_EXTENSION_IDS="" disables ALL browser extensions (unlike unset -> default ID)
    let unset_cfg = AppConfig::try_from_lookup(|_| None).unwrap();
    assert_eq!(unset_cfg.allowed_extension_ids, vec![DEFAULT_EXTENSION_ID]);
    assert!(unset_cfg.is_allowed_origin(&format!("chrome-extension://{DEFAULT_EXTENSION_ID}")));

    let disabled_ext_cfg = AppConfig::try_from_lookup(|k| match k {
        "ALLOWED_EXTENSION_IDS" => Some("".to_string()),
        "CORS_ORIGINS" => Some("".to_string()),
        _ => None,
    })
    .unwrap();
    assert!(disabled_ext_cfg.allowed_extension_ids.is_empty());
    assert!(disabled_ext_cfg.cors_origins.is_empty());
    assert!(
        !disabled_ext_cfg.is_allowed_origin(&format!("chrome-extension://{DEFAULT_EXTENSION_ID}")),
        "explicit empty ALLOWED_EXTENSION_IDS must disable even the default official extension"
    );

    // 4. Invalid extension ID in strict mode is rejected
    let bad_ext_strict = AppConfig::try_from_lookup(|k| match k {
        "WEBDESK_ENV" => Some("production".to_string()),
        "JWT_SECRET" => Some(strong_jwt.to_string()),
        "ALLOWED_EXTENSION_IDS" => Some("evil.domain.com".to_string()),
        _ => None,
    });
    assert!(bad_ext_strict.is_err());

    // 5. HOST=localhost normalizes to 127.0.0.1 & CORS default ports (:80 / :443) are normalized away
    let dir = std::env::temp_dir().join(format!("webdesk-cfg-file-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let metrics_file = dir.join("metrics_token");
    std::fs::write(
        &metrics_file,
        "metrics-token-from-file-at-least-32-bytes!!\n",
    )
    .unwrap();

    let norm_cfg = AppConfig::try_from_lookup(|k| match k {
        "HOST" => Some("localhost".to_string()),
        "CORS_ORIGINS" => Some("https://desk.example.com:443/,http://local.test:80".to_string()),
        "METRICS_TOKEN_FILE" => Some(metrics_file.to_string_lossy().to_string()),
        "DIRECTORY_PROXY_REQUIRE_AUTH" => Some("true".to_string()),
        _ => None,
    })
    .unwrap();
    assert_eq!(norm_cfg.host, "127.0.0.1");
    assert_eq!(
        norm_cfg.cors_origins,
        vec![
            "https://desk.example.com".to_string(),
            "http://local.test".to_string(),
        ]
    );
    assert_eq!(
        norm_cfg.metrics_token.as_deref().map(String::as_str),
        Some("metrics-token-from-file-at-least-32-bytes!!")
    );
    assert!(norm_cfg.directory_proxy_require_auth);

    // 6. Strict mode fails fast on invalid LOG_FORMAT
    let bad_log_fmt = AppConfig::try_from_lookup(|k| match k {
        "WEBDESK_ENV" => Some("production".to_string()),
        "JWT_SECRET" => Some(strong_jwt.to_string()),
        "LOG_FORMAT" => Some("yaml".to_string()),
        _ => None,
    });
    assert!(bad_log_fmt.is_err());

    // 7. DIRECTORY_PROXY_REQUIRE_AUTH=true rejects anonymous fetch-icon / check-embed with 401
    let srv = TestServer::spawn_with("webdesk-dir-auth", |cfg, _| {
        cfg.directory_proxy_require_auth = true;
    })
    .await;
    let client = reqwest::Client::new();
    let anon_icon = client
        .get(format!(
            "{}/api/v1/directory/fetch-icon?url=https://example.com",
            srv.base_url
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(anon_icon.status(), StatusCode::UNAUTHORIZED);
    let anon_embed = client
        .get(format!(
            "{}/api/v1/directory/check-embed?url=https://example.com",
            srv.base_url
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(anon_embed.status(), StatusCode::UNAUTHORIZED);

    srv.shutdown().await;
    let _ = std::fs::remove_dir_all(&dir);
}

// ============================================================================
// 3. wallpaper_favorites bounds, 4MB total byte watermark & pagination
// ============================================================================

#[tokio::test]
async fn test_wallpaper_favorites_validation_byte_watermark_and_pagination() {
    let srv = TestServer::spawn_default().await;
    let client = reqwest::Client::new();
    let (token, _, user_id) = register_user(
        &client,
        &srv.base_url,
        "wp_hardening_u",
        "wphard@example.com",
    )
    .await;

    // 1. Overlong URL (> 2048 bytes) -> 400
    let long_url = format!("https://cdn.example.com/{}.jpg", "a".repeat(2040));
    let long_url_res = client
        .post(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "type": "image",
            "url": long_url,
            "title": "Overlong URL"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(long_url_res.status(), StatusCode::BAD_REQUEST);

    // 2. Overlong wallpaperId (> 128 chars) or control characters -> 400
    let bad_wid_res = client
        .post(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "wallpaperId": "w".repeat(129),
            "type": "solid",
            "url": "#112233",
            "title": "Bad WID"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_wid_res.status(), StatusCode::BAD_REQUEST);

    let ctrl_wid_res = client
        .post(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "wallpaperId": "wp\u{0007}bad",
            "type": "solid",
            "url": "#112233",
            "title": "Ctrl WID"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(ctrl_wid_res.status(), StatusCode::BAD_REQUEST);

    // 3. data:image/* > 64KB in url or thumbnail -> 413
    let big_data_img = format!(
        "data:image/png;base64,{}",
        "A".repeat(MAX_WALLPAPER_FAVORITE_DATA_IMAGE_BYTES + 128)
    );
    let big_data_res = client
        .post(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "type": "image",
            "url": big_data_img,
            "title": "Huge inline"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(big_data_res.status(), StatusCode::PAYLOAD_TOO_LARGE);

    let big_thumb_res = client
        .post(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "type": "image",
            "url": "https://cdn.example.com/ok.jpg",
            "thumbnail": big_data_img,
            "title": "Huge thumb"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(big_thumb_res.status(), StatusCode::PAYLOAD_TOO_LARGE);

    // 4. Add 5 valid favorites and verify paginated list (`limit`, `offset`, `total`, `hasMore`)
    for i in 0..5 {
        let r = client
            .post(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
            .bearer_auth(&token)
            .json(&json!({
                "wallpaperId": format!("wp-{i}"),
                "type": "image",
                "url": format!("https://cdn.example.com/p/{i}.jpg"),
                "title": format!("WP {i}")
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::OK);
    }

    let page1: Value = client
        .get(format!(
            "{}/api/v1/wallpapers/favorites?limit=2&offset=0",
            srv.base_url
        ))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(page1["code"], 0);
    assert_eq!(page1["data"]["items"].as_array().unwrap().len(), 2);
    assert_eq!(page1["data"]["total"], 5);
    assert_eq!(page1["data"]["limit"], 2);
    assert_eq!(page1["data"]["offset"], 0);
    assert_eq!(page1["data"]["hasMore"], true);

    let page3: Value = client
        .get(format!(
            "{}/api/v1/wallpapers/favorites?limit=2&offset=4",
            srv.base_url
        ))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(page3["data"]["items"].as_array().unwrap().len(), 1);
    assert_eq!(page3["data"]["total"], 5);
    assert_eq!(page3["data"]["hasMore"], false);

    // 5. Total byte watermark (> 4MB) rejects additional inserts with 413 + QUOTA_EXCEEDED
    {
        let chunk_50kb = format!("data:image/png;base64,{}", "A".repeat(50 * 1024));
        let mut tx = srv.state.db.begin().await.unwrap();
        // 84 * ~50KB ~= 4.2MB > 4MB watermark
        for idx in 0..84 {
            sqlx::query(
                r#"
                INSERT INTO wallpaper_favorites (id, user_id, wallpaper_id, type, url, thumbnail, title, created_at)
                VALUES (?1, ?2, NULL, 'image', ?3, ?4, 'Heavy', '2026-12-08T00:00:00Z')
                "#,
            )
            .bind(format!("heavy-{idx}"))
            .bind(&user_id)
            .bind(format!("https://cdn.example.com/heavy/{idx}.jpg"))
            .bind(&chunk_50kb)
            .execute(&mut *tx)
            .await
            .unwrap();
        }
        tx.commit().await.unwrap();
    }

    let over_4mb_res = client
        .post(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "type": "image",
            "url": "https://cdn.example.com/heavy/overflow.jpg",
            "title": "Overflow"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(over_4mb_res.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let over_body: Value = over_4mb_res.json().await.unwrap();
    assert_eq!(over_body["errorCode"], reason_codes::QUOTA_EXCEEDED);

    srv.shutdown().await;
}

// ============================================================================
// 4. POST /api/v1/share per-IP isolation, invalid-body non-burn, global rollback & size_bytes watermark
// ============================================================================

#[tokio::test]
async fn test_share_per_ip_isolation_invalid_body_no_global_burn_and_size_bytes_watermark() {
    let srv = TestServer::spawn_with("webdesk-share-rl", |cfg, _| {
        cfg.trust_proxy_headers = true;
    })
    .await;
    let client = reqwest::Client::new();
    let cfg_payload = default_desktop_config("__nonexistent__");

    // 1. Abusive IP A fills its 10/h quota, then fires 35 more requests (all rejected by per-IP 429).
    for _ in 0..10 {
        let res = client
            .post(format!("{}/api/v1/share", srv.base_url))
            .header("x-forwarded-for", "198.51.100.10")
            .json(&json!({ "config": &cfg_payload, "ttl": "24h" }))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }
    for _ in 0..35 {
        let res = client
            .post(format!("{}/api/v1/share", srv.base_url))
            .header("x-forwarded-for", "198.51.100.10")
            .json(&json!({ "config": &cfg_payload, "ttl": "24h" }))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::TOO_MANY_REQUESTS);
    }

    // 2. Invalid payloads from IP C fail validation BEFORE global anonymous bucket (never burning global slots)
    for _ in 0..5 {
        let bad_res = client
            .post(format!("{}/api/v1/share", srv.base_url))
            .header("x-forwarded-for", "198.51.100.30")
            .json(&json!({ "config": &cfg_payload, "ttl": "invalid-ttl" }))
            .send()
            .await
            .unwrap();
        assert_eq!(bad_res.status(), StatusCode::BAD_REQUEST);
    }

    // 3. Innocent IP B must STILL succeed (only 10/30 global anonymous slots used so far)
    let ip_b_res = client
        .post(format!("{}/api/v1/share", srv.base_url))
        .header("x-forwarded-for", "198.51.100.20")
        .json(&json!({ "config": &cfg_payload, "ttl": "15m" }))
        .send()
        .await
        .unwrap();
    assert_eq!(ip_b_res.status(), StatusCode::OK);
    let ip_b_body: Value = ip_b_res.json().await.unwrap();
    let share_code = ip_b_body["data"]["code"].as_str().unwrap().to_string();

    // 4. Verify `size_bytes` was accurately written to `shares` and byte watermark uses it
    let (stored_json, stored_size): (String, i64) =
        sqlx::query_as("SELECT value_json, size_bytes FROM shares WHERE code = ?1")
            .bind(&share_code)
            .fetch_one(&srv.state.read_db)
            .await
            .unwrap();
    assert_eq!(stored_size, stored_json.len() as i64);
    assert!(stored_size > 0);

    let total_before: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(size_bytes), 0) FROM shares")
        .fetch_one(&srv.state.read_db)
        .await
        .unwrap();
    assert!(total_before >= stored_size * 11);

    // Evict down to a watermark that only retains the newest ~2 shares
    let evicted = db::enforce_shares_byte_watermark(&srv.state.db, stored_size * 2)
        .await
        .unwrap();
    assert!(
        evicted >= 9,
        "expected >= 9 oldest shares evicted, got {evicted}"
    );

    // 5. Verify global anonymous 30/min rejection rolls back caller's per-IP slot
    // Drain the remaining 19 global slots directly via 2 other IPs (10 + 9 = 19 -> total 30/30)
    for _ in 0..10 {
        let r = client
            .post(format!("{}/api/v1/share", srv.base_url))
            .header("x-forwarded-for", "198.51.100.40")
            .json(&json!({ "config": &cfg_payload, "ttl": "15m" }))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::OK);
    }
    for _ in 0..9 {
        let r = client
            .post(format!("{}/api/v1/share", srv.base_url))
            .header("x-forwarded-for", "198.51.100.41")
            .json(&json!({ "config": &cfg_payload, "ttl": "15m" }))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::OK);
    }
    // Now global anon bucket is at 30/30 -> fresh IP D hits global 429 and its per-IP slot MUST be rolled back!
    let global_429 = client
        .post(format!("{}/api/v1/share", srv.base_url))
        .header("x-forwarded-for", "198.51.100.50")
        .json(&json!({ "config": &cfg_payload, "ttl": "15m" }))
        .send()
        .await
        .unwrap();
    assert_eq!(global_429.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(
        !srv.state
            .share_rate_limiter
            .contains_key("share:198.51.100.50"),
        "per-IP slot must be rolled back when rejected by share:anon:global"
    );

    srv.shutdown().await;
}

// ============================================================================
// 5. PNG-in-ICO pixel bomb rejection & upload count cap + pagination
// ============================================================================

#[tokio::test]
async fn test_png_in_ico_pixel_bomb_blocked_and_upload_count_pagination() {
    let srv = TestServer::spawn_default().await;
    let client = reqwest::Client::new();
    let (token, _, user_id) = register_user(
        &client,
        &srv.base_url,
        "ico_bomb_user",
        "icobomb@example.com",
    )
    .await;

    let boundary = "webdesk-ico-boundary";

    // 1. PNG-in-ICO pixel bomb (20000x20000 inside ICONDIRENTRY) -> 422
    let bomb_png = build_valid_png_bytes(20_000, 20_000);
    let bomb_ico = build_png_in_ico(&bomb_png, 0);
    let bomb_body = build_multipart_body(
        boundary,
        Some("icon"),
        "bomb.ico",
        "image/x-icon",
        &bomb_ico,
    );
    let bomb_res = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(bomb_body)
        .send()
        .await
        .unwrap();
    assert_eq!(
        bomb_res.status(),
        StatusCode::UNPROCESSABLE_ENTITY,
        "PNG-in-ICO pixel bomb must be rejected with 422"
    );

    // 2. PNG-in-ICO pixel bomb hidden PAST the 64KB initial inspect buffer -> 422 via file seek
    let deep_bomb_ico = build_png_in_ico(&bomb_png, RASTER_HEADER_INSPECT_BYTES + 1024);
    let deep_body = build_multipart_body(
        boundary,
        Some("icon"),
        "deep_bomb.ico",
        "image/x-icon",
        &deep_bomb_ico,
    );
    let deep_res = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(deep_body)
        .send()
        .await
        .unwrap();
    assert_eq!(
        deep_res.status(),
        StatusCode::UNPROCESSABLE_ENTITY,
        "PNG-in-ICO pixel bomb hidden beyond 64KB must be rejected with 422"
    );

    // 3. Valid 64x64 PNG-in-ICO -> 200 OK
    let valid_png = build_valid_png_bytes(64, 64);
    let valid_ico = build_png_in_ico(&valid_png, 0);
    let ok_body = build_multipart_body(
        boundary,
        Some("icon"),
        "good.ico",
        "image/x-icon",
        &valid_ico,
    );
    let ok_res = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(ok_body)
        .send()
        .await
        .unwrap();
    assert_eq!(ok_res.status(), StatusCode::OK);

    // 4. Upload a second valid PNG and verify list_uploads pagination (`total`, `limit`, `offset`, `maxFiles`)
    let png_body = build_multipart_body(boundary, Some("icon"), "ok.png", "image/png", &valid_png);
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
    assert_eq!(png_res.status(), StatusCode::OK);

    let list_page: Value = client
        .get(format!("{}/api/v1/uploads?limit=1&offset=0", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(list_page["code"], 0);
    assert_eq!(list_page["data"]["items"].as_array().unwrap().len(), 1);
    assert_eq!(list_page["data"]["total"], 2);
    assert_eq!(list_page["data"]["limit"], 1);
    assert_eq!(list_page["data"]["offset"], 0);
    assert_eq!(list_page["data"]["maxFiles"], MAX_UPLOAD_FILES_PER_USER);

    // 5. Reaching MAX_UPLOAD_FILES_PER_USER (1000) rejects new upload with 413 + QUOTA_EXCEEDED
    {
        let mut tx = srv.state.db.begin().await.unwrap();
        for idx in 0..(MAX_UPLOAD_FILES_PER_USER - 2) {
            sqlx::query(
                "INSERT INTO uploads (id, user_id, purpose, filename, original_name, mime_type, size_bytes, created_at) VALUES (?1, ?2, 'icon', ?3, 'x.png', 'image/png', 16, '2026-12-08T00:00:00Z')",
            )
            .bind(format!("bulk-up-{idx}"))
            .bind(&user_id)
            .bind(format!("bulk-up-{idx}.png"))
            .execute(&mut *tx)
            .await
            .unwrap();
        }
        tx.commit().await.unwrap();
    }

    let over_count_body =
        build_multipart_body(boundary, Some("icon"), "over.png", "image/png", &valid_png);
    let over_count_res = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(over_count_body)
        .send()
        .await
        .unwrap();
    assert_eq!(over_count_res.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let over_count_json: Value = over_count_res.json().await.unwrap();
    assert_eq!(over_count_json["errorCode"], reason_codes::QUOTA_EXCEEDED);

    srv.shutdown().await;
}

// ============================================================================
// 6. Multi-device user_sessions lifecycle, IDOR, password change, legacy JWT, errorCode, CLI & preflight
// ============================================================================

#[tokio::test]
async fn test_multi_device_sessions_lifecycle_idor_password_reset_and_legacy_token() {
    let srv = TestServer::spawn_with("webdesk-sessions", |cfg, _| {
        cfg.trust_proxy_headers = true;
    })
    .await;
    let client = reqwest::Client::new();

    // Register User A (Session 1 - Chrome on Windows)
    let reg_res = client
        .post(format!("{}/api/v1/auth/register", srv.base_url))
        .header(
            header::USER_AGENT,
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
        )
        .header("x-forwarded-for", "203.0.113.45")
        .json(&json!({
            "username": "multi_alice",
            "email": "multi_alice@example.com",
            "password": "Password123!"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(reg_res.status(), StatusCode::OK);
    let reg_json: Value = reg_res.json().await.unwrap();
    let token1 = reg_json["data"]["token"].as_str().unwrap().to_string();
    let alice_id = reg_json["data"]["user"]["id"].as_str().unwrap().to_string();

    // Duplicate registration (username OR email) returns unified message + USER_ALREADY_EXISTS
    let dup_user_res = client
        .post(format!("{}/api/v1/auth/register", srv.base_url))
        .json(&json!({
            "username": "multi_alice",
            "email": "other@example.com",
            "password": "Password123!"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(dup_user_res.status(), StatusCode::CONFLICT);
    let dup_user_body: Value = dup_user_res.json().await.unwrap();
    assert_eq!(
        dup_user_body["errorCode"],
        reason_codes::USER_ALREADY_EXISTS
    );
    assert_eq!(dup_user_body["message"], "用户名或邮箱已被注册");

    let dup_email_res = client
        .post(format!("{}/api/v1/auth/register", srv.base_url))
        .json(&json!({
            "username": "brand_new_name",
            "email": "multi_alice@example.com",
            "password": "Password123!"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(dup_email_res.status(), StatusCode::CONFLICT);
    let dup_email_body: Value = dup_email_res.json().await.unwrap();
    assert_eq!(
        dup_email_body["errorCode"],
        reason_codes::USER_ALREADY_EXISTS
    );
    assert_eq!(dup_email_body["message"], "用户名或邮箱已被注册");

    // Wrong login returns INVALID_CREDENTIALS
    let bad_login = client
        .post(format!("{}/api/v1/auth/login", srv.base_url))
        .json(&json!({
            "account": "multi_alice",
            "password": "WrongPassword!"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_login.status(), StatusCode::UNAUTHORIZED);
    let bad_login_body: Value = bad_login.json().await.unwrap();
    assert_eq!(
        bad_login_body["errorCode"],
        reason_codes::INVALID_CREDENTIALS
    );

    // Login Device 2 (Firefox on macOS) and Device 3 (Safari on iPhone)
    let login2: Value = client
        .post(format!("{}/api/v1/auth/login", srv.base_url))
        .header(
            header::USER_AGENT,
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Gecko/20100101 Firefox/132.0",
        )
        .json(&json!({ "account": "multi_alice", "password": "Password123!" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let token2 = login2["data"]["token"].as_str().unwrap().to_string();

    let login3: Value = client
        .post(format!("{}/api/v1/auth/login", srv.base_url))
        .header(
            header::USER_AGENT,
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
        )
        .json(&json!({ "account": "multi_alice@example.com", "password": "Password123!" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let token3 = login3["data"]["token"].as_str().unwrap().to_string();

    // List sessions from Device 1 -> 3 active sessions, desensitized IP prefix, exactly 1 `isCurrent`
    let list_json: Value = client
        .get(format!("{}/api/v1/auth/sessions", srv.base_url))
        .bearer_auth(&token1)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(list_json["code"], 0);
    let items = list_json["data"]["items"].as_array().unwrap();
    assert_eq!(items.len(), 3);
    assert_eq!(items.iter().filter(|i| i["isCurrent"] == true).count(), 1);
    let session1 = items.iter().find(|i| i["isCurrent"] == true).unwrap();
    assert_eq!(session1["deviceLabel"], "Chrome · Windows");
    assert_eq!(session1["ipPrefix"], "203.0.113.0/24");
    let session1_id = session1["id"].as_str().unwrap().to_string();

    let claims2 = crypto::verify_jwt(&token2, srv.state.config.jwt_secret.as_str()).unwrap();
    let session2_id = claims2.sid.expect("token2 must contain sid");

    // Single-device logout on Device 3 MUST NOT kick Device 1 or Device 2
    let logout3 = client
        .post(format!("{}/api/v1/auth/logout", srv.base_url))
        .bearer_auth(&token3)
        .send()
        .await
        .unwrap();
    assert_eq!(logout3.status(), StatusCode::OK);

    let me3 = client
        .get(format!("{}/api/v1/user/me", srv.base_url))
        .bearer_auth(&token3)
        .send()
        .await
        .unwrap();
    assert_eq!(me3.status(), StatusCode::UNAUTHORIZED);
    let me3_body: Value = me3.json().await.unwrap();
    assert_eq!(me3_body["errorCode"], reason_codes::SESSION_REVOKED);

    // Device 1 & Device 2 are still authenticated!
    assert_eq!(
        client
            .get(format!("{}/api/v1/user/me", srv.base_url))
            .bearer_auth(&token1)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        client
            .get(format!("{}/api/v1/user/me", srv.base_url))
            .bearer_auth(&token2)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );

    // IDOR protection: User B CANNOT revoke User A's session
    let (bob_token, _, _) =
        register_user(&client, &srv.base_url, "multi_bob", "multi_bob@example.com").await;
    let idor_res = client
        .delete(format!(
            "{}/api/v1/auth/sessions/{session1_id}",
            srv.base_url
        ))
        .bearer_auth(&bob_token)
        .send()
        .await
        .unwrap();
    assert_eq!(idor_res.status(), StatusCode::NOT_FOUND);
    // User A Device 1 still alive!
    assert_eq!(
        client
            .get(format!("{}/api/v1/user/me", srv.base_url))
            .bearer_auth(&token1)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );

    // Remote kick Device 2 from Device 1
    let kick2 = client
        .delete(format!(
            "{}/api/v1/auth/sessions/{session2_id}",
            srv.base_url
        ))
        .bearer_auth(&token1)
        .send()
        .await
        .unwrap();
    assert_eq!(kick2.status(), StatusCode::OK);
    assert_eq!(
        client
            .get(format!("{}/api/v1/user/me", srv.base_url))
            .bearer_auth(&token2)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );

    // Login 2 fresh devices then call POST /api/v1/auth/sessions/revoke-others from Device 1
    let mut extra_tokens = Vec::new();
    for _ in 0..2 {
        let j: Value = client
            .post(format!("{}/api/v1/auth/login", srv.base_url))
            .json(&json!({ "account": "multi_alice", "password": "Password123!" }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        extra_tokens.push(j["data"]["token"].as_str().unwrap().to_string());
    }
    let revoke_others: Value = client
        .post(format!(
            "{}/api/v1/auth/sessions/revoke-others",
            srv.base_url
        ))
        .bearer_auth(&token1)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(revoke_others["code"], 0);
    assert_eq!(revoke_others["data"]["revokedCount"], 2);
    for t in &extra_tokens {
        assert_eq!(
            client
                .get(format!("{}/api/v1/user/me", srv.base_url))
                .bearer_auth(t)
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
    }
    assert_eq!(
        client
            .get(format!("{}/api/v1/user/me", srv.base_url))
            .bearer_auth(&token1)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );

    // Legacy JWT without `sid` claim remains 100% compatible
    let legacy_token = crypto::sign_jwt_with_version(
        &alice_id,
        "multi_alice",
        0,
        srv.state.config.jwt_secret.as_str(),
        7,
    )
    .unwrap();
    assert_eq!(
        client
            .get(format!("{}/api/v1/user/me", srv.base_url))
            .bearer_auth(&legacy_token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );

    // Config version conflict returns CONFIG_VERSION_CONFLICT
    let cfg_conflict = client
        .put(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token1)
        .json(&json!({
            "config": default_desktop_config("__nonexistent__"),
            "expectedVersion": 99
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(cfg_conflict.status(), StatusCode::CONFLICT);
    let cfg_conflict_body: Value = cfg_conflict.json().await.unwrap();
    assert_eq!(
        cfg_conflict_body["errorCode"],
        reason_codes::CONFIG_VERSION_CONFLICT
    );

    // Password change revokes ALL sessions (both sid-bound and legacy token)
    let pw_res = client
        .put(format!("{}/api/v1/user/password", srv.base_url))
        .bearer_auth(&token1)
        .json(&json!({
            "currentPassword": "Password123!",
            "newPassword": "NewPassword999!"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(pw_res.status(), StatusCode::OK);

    for revoked_tok in [&token1, &legacy_token] {
        let r = client
            .get(format!("{}/api/v1/user/me", srv.base_url))
            .bearer_auth(revoked_tok)
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
        let b: Value = r.json().await.unwrap();
        assert_eq!(b["errorCode"], reason_codes::SESSION_REVOKED);
    }

    let remaining_active: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM user_sessions WHERE user_id = ?1 AND revoked_at IS NULL",
    )
    .bind(&alice_id)
    .fetch_one(&srv.state.read_db)
    .await
    .unwrap();
    assert_eq!(remaining_active, 0);

    // Cross-IP login rate limit deduplicates username + email via canonical user.id (30 total across both!):
    // 1 earlier failed attempt above (`bad_login`) + 15 via username + 14 via email = 30 total.
    for idx in 0..15 {
        let r = client
            .post(format!("{}/api/v1/auth/login", srv.base_url))
            .header("x-forwarded-for", format!("203.0.113.{}", idx + 100))
            .json(&json!({ "account": "multi_alice", "password": "wrong-password" }))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    }
    for idx in 0..14 {
        let r = client
            .post(format!("{}/api/v1/auth/login", srv.base_url))
            .header("x-forwarded-for", format!("203.0.113.{}", idx + 150))
            .json(&json!({ "account": "multi_alice@example.com", "password": "wrong-password" }))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    }
    // 31st attempt from yet another fresh IP using email MUST hit 429 (NOT allowed to reach 60!)
    let blocked_31st = client
        .post(format!("{}/api/v1/auth/login", srv.base_url))
        .header("x-forwarded-for", "203.0.113.250")
        .json(&json!({ "account": "multi_alice@example.com", "password": "wrong-password" }))
        .send()
        .await
        .unwrap();
    assert_eq!(blocked_31st.status(), StatusCode::TOO_MANY_REQUESTS);

    srv.shutdown().await;
}

#[test]
fn test_init_env_flags_notices_and_storage_preflight() {
    let dir = std::env::temp_dir().join(format!("webdesk-cli-wave2a-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();

    // 1. Default `--init-env` produces COOKIE_SECURE notice aligned with init-env.mjs
    let env_default = dir.join("default.env");
    let opts_default = ops::parse_init_env_args(&[env_default.to_string_lossy().to_string()])
        .expect("parse default init-env");
    let out_default =
        ops::run_init_env_cli_with_options(&opts_default).expect("run default init-env");
    assert!(
        out_default
            .notices
            .iter()
            .any(|n| n.contains("COOKIE_SECURE=true")),
        "default init-env must emit COOKIE_SECURE notice"
    );

    // 2. `--http-local --bind-loopback --port 8080 --force` updates keys cleanly and suppresses COOKIE_SECURE warning
    let opts_local = ops::parse_init_env_args(&[
        env_default.to_string_lossy().to_string(),
        "--http-local".to_string(),
        "--bind-loopback".to_string(),
        "--port".to_string(),
        "8080".to_string(),
        "--force".to_string(),
    ])
    .expect("parse http-local args");
    let out_local = ops::run_init_env_cli_with_options(&opts_local).expect("run http-local");
    assert!(!out_local
        .notices
        .iter()
        .any(|n| n.contains("COOKIE_SECURE=true")));
    let rendered = std::fs::read_to_string(&env_default).unwrap();
    assert!(rendered.contains("COOKIE_SECURE=false"));
    assert!(rendered.contains("BIND_HOST=127.0.0.1"));
    assert!(rendered.contains("PORT=8080"));
    assert!(rendered.contains("CORS_ORIGINS=http://localhost:8080,http://127.0.0.1:8080"));

    // 3. `--fill-missing` fills blank JWT_SECRET without clobbering existing keys
    let partial_env = dir.join("partial.env");
    std::fs::write(&partial_env, "JWT_SECRET=\nPORT=4321\n").unwrap();
    let opts_fill = ops::parse_init_env_args(&[
        partial_env.to_string_lossy().to_string(),
        "--fill-missing".to_string(),
    ])
    .unwrap();
    ops::run_init_env_cli_with_options(&opts_fill).unwrap();
    let filled = std::fs::read_to_string(&partial_env).unwrap();
    assert!(filled.contains("PORT=4321"));
    let jwt_line = filled
        .lines()
        .find(|l| l.starts_with("JWT_SECRET="))
        .unwrap();
    assert_eq!(jwt_line.strip_prefix("JWT_SECRET=").unwrap().len(), 64);

    // 4. Storage permission preflight passes on writable temp storage and fails cleanly on invalid DB path (dir where file expected)
    let db_file = dir.join("data").join("webdesk.db");
    let upload_dir = dir.join("data").join("uploads");
    let ok_cfg = AppConfig {
        database_url: format!("sqlite:{}?mode=rwc", db_file.display()),
        upload_dir: upload_dir.to_string_lossy().to_string(),
        ..AppConfig::default()
    };
    ops::preflight_storage_permissions(&ok_cfg).expect("preflight should pass on writable dirs");

    let bad_db_is_dir = dir.join("db_is_a_directory.db");
    std::fs::create_dir_all(&bad_db_is_dir).unwrap();
    let bad_cfg = AppConfig {
        database_url: format!("sqlite:{}?mode=rwc", bad_db_is_dir.display()),
        upload_dir: upload_dir.to_string_lossy().to_string(),
        ..AppConfig::default()
    };
    let err = ops::preflight_storage_permissions(&bad_cfg)
        .expect_err("preflight must fail when DB path is a directory");
    assert!(err.contains("1000:1000"));
    assert!(err.contains("Storage preflight failed"));

    let _ = std::fs::remove_dir_all(&dir);
}
