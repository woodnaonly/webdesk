mod common;

use std::{path::PathBuf, sync::Arc, time::Duration};

use axum::http::{header, StatusCode};
use chrono::{Duration as ChronoDuration, Utc};
use serde_json::{json, Value};
use webdesk_backend::{
    config::{is_weak_placeholder_secret, AppConfig},
    crypto, db,
    error::reason_codes,
    models::{
        is_safe_blob_asset_url_for_origins, is_safe_https_url, is_safe_raster_data_image_url,
        validate_safe_custom_css, validate_safe_wallpaper_value, SessionCacheLookup,
        ShardedRateLimiter, AUTH_LOGIN_SUCCESS_RATE_LIMIT_PER_MIN, MAX_CONCURRENT_UPLOADS_PER_USER,
        MAX_SHARES_PER_WINDOW, SHARE_WINDOW,
    },
    ops,
    routes::{
        auth::{MAX_ACTIVE_SESSIONS_PER_USER, MAX_SESSIONS_LIST_LIMIT},
        share::ShareSlotGuard,
        upload::validate_ico_file_dimensions,
        wallpaper::MAX_WALLPAPER_FAVORITE_DATA_IMAGE_BYTES,
        widgets::hotlist::{
            parse_bilibili_hot, parse_github_hot, parse_hackernews_hot, parse_juejin_hot,
            parse_sspai_hot, parse_v2ex_hot, parse_zhihu_hot,
        },
    },
};
use zeroize::Zeroizing;

use common::{build_multipart_body, register_user, TestServer};

fn build_bmp_in_ico(width: i32, bi_height: i32, extra_padding: usize) -> Vec<u8> {
    let dir_end = 6usize + 16usize;
    let image_offset = dir_end + extra_padding;
    let dib_len = 40usize + 16usize; // 40-byte BITMAPINFOHEADER + tiny pixel data
    let mut ico = Vec::with_capacity(image_offset + dib_len);
    // ICONDIR: reserved(0), type(1=ICO), count(1)
    ico.extend_from_slice(&[0x00, 0x00, 0x01, 0x00, 0x01, 0x00]);
    // ICONDIRENTRY (16 bytes)
    ico.push(0); // width (0 = 256)
    ico.push(0); // height (0 = 256)
    ico.push(0); // color count
    ico.push(0); // reserved
    ico.extend_from_slice(&1u16.to_le_bytes()); // planes
    ico.extend_from_slice(&32u16.to_le_bytes()); // bpp
    ico.extend_from_slice(&(dib_len as u32).to_le_bytes());
    ico.extend_from_slice(&(image_offset as u32).to_le_bytes());
    ico.resize(image_offset, 0x00);
    // BITMAPINFOHEADER (40 bytes)
    ico.extend_from_slice(&40u32.to_le_bytes()); // biSize = 40
    ico.extend_from_slice(&width.to_le_bytes()); // biWidth
    ico.extend_from_slice(&bi_height.to_le_bytes()); // biHeight (2 * icon_height)
    ico.extend_from_slice(&1u16.to_le_bytes()); // biPlanes
    ico.extend_from_slice(&32u16.to_le_bytes()); // biBitCount
    ico.resize(image_offset + dib_len, 0x00);
    ico
}

// ============================================================================
// 1. P0-1: Multi-byte UTF-8 / Emoji inputs must NEVER panic across all validators
// ============================================================================

#[tokio::test]
async fn test_multibyte_utf8_emoji_inputs_never_panic_across_all_validators_and_routes() {
    let adversarial_inputs = [
        "中文壁纸链接测试",
        "🔥🔥🔥火焰壁纸",
        "中a文b测c试d",
        "😀😃😄😁😆😅😂🤣",
        "数据:图像/png;base64,AAAA",
        "ht😀ps://example.com",
        "bl🔥b:https://example.com",
        "da😀a:image/png;base64,AAAA",
        "中type(\"image/png\")",
        "🔥url(\"/uploads/a.png\")",
        "a😀b",
        "一二三四五六七八九十",
    ];

    for input in adversarial_inputs {
        assert!(!is_safe_https_url(input));
        assert!(!is_safe_blob_asset_url_for_origins(
            input,
            &["https://example.com".to_string()]
        ));
        assert!(!is_safe_raster_data_image_url(input));
        let _ = validate_safe_wallpaper_value(input, Some("image"), "壁纸");
        let _ = validate_safe_wallpaper_value(input, None, "壁纸");

        // Exercise `validate_image_set_body` with multi-byte tokens right before/at offsets 3 & 4
        let css_cases = [
            format!("body {{ background-image: image-set({input} 1x); }}"),
            format!("body {{ background-image: image-set(\"{input}\" 1x); }}"),
            format!("body {{ background-image: image-set(url(\"/uploads/a.png\") {input}); }}"),
        ];
        for css in css_cases {
            let _ = validate_safe_custom_css(&css);
        }
    }

    // End-to-end HTTP checks on wallpaper favorites & avatar URL with multi-byte UTF-8/Emoji
    let srv = TestServer::spawn_default().await;
    let client = reqwest::Client::new();
    let (token, _, _) =
        register_user(&client, &srv.base_url, "utf8_user", "utf8@example.com").await;

    for bad_input in [
        "中文壁纸测试地址1234",
        "🔥🔥🔥壁纸链接",
        "数据:图片/png;base64,AAAA",
    ] {
        let wp_res = client
            .post(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
            .bearer_auth(&token)
            .json(&json!({
                "type": "image",
                "url": bad_input,
                "title": "UTF8"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(wp_res.status(), StatusCode::BAD_REQUEST);

        let avatar_res = client
            .put(format!("{}/api/v1/user/profile", srv.base_url))
            .bearer_auth(&token)
            .json(&json!({
                "avatar": bad_input
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(avatar_res.status(), StatusCode::BAD_REQUEST);
    }

    srv.shutdown().await;
}

// ============================================================================
// 2. P1-4: wallpaper_favorites `"data: image/png;base64,"` whitespace bypass blocked
// ============================================================================

#[tokio::test]
async fn test_wallpaper_favorites_blocks_data_uri_header_whitespace_bypass() {
    assert!(!is_safe_raster_data_image_url(
        "data: image/png;base64,AAAA"
    ));
    assert!(!is_safe_raster_data_image_url(
        "data:image/ png;base64,AAAA"
    ));
    assert!(!is_safe_raster_data_image_url(
        "data:image/png; base64,AAAA"
    ));
    assert!(!is_safe_raster_data_image_url(
        "data:\timage/png;base64,AAAA"
    ));
    // Control characters (including CR/LF) are rejected, while ASCII space inside base64 payload is permitted
    assert!(!is_safe_raster_data_image_url(
        "data:image/png;base64,iVBORw0KGgo=\nAAAA\r\n"
    ));
    assert!(is_safe_raster_data_image_url(
        "data:image/png;base64,iVBORw0KGgo= AAAA"
    ));

    let srv = TestServer::spawn_default().await;
    let client = reqwest::Client::new();
    let (token, _, _) = register_user(&client, &srv.base_url, "wp_ws_u", "wpws@example.com").await;

    let bypass_payload = format!(
        "data: image/png;base64,{}",
        "A".repeat(MAX_WALLPAPER_FAVORITE_DATA_IMAGE_BYTES + 2048)
    );
    let url_res = client
        .post(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "type": "image",
            "url": bypass_payload,
            "title": "Bypass attempt"
        }))
        .send()
        .await
        .unwrap();
    assert!(
        url_res.status() == StatusCode::BAD_REQUEST
            || url_res.status() == StatusCode::PAYLOAD_TOO_LARGE,
        "header-whitespace data:image bypass must be rejected (got {})",
        url_res.status()
    );

    let thumb_res = client
        .post(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "type": "image",
            "url": "https://cdn.example.com/ok.jpg",
            "thumbnail": bypass_payload,
            "title": "Thumb bypass"
        }))
        .send()
        .await
        .unwrap();
    assert!(
        thumb_res.status() == StatusCode::BAD_REQUEST
            || thumb_res.status() == StatusCode::PAYLOAD_TOO_LARGE
    );

    srv.shutdown().await;
}

// ============================================================================
// 3. P0-2 / P1-5 / P1-6 / P1-7: Session cap (50), login success rate limit (20/min),
//    async batched last_seen, negative cache, natural expiry UNAUTHORIZED,
//    revoked sid rejection on delete_me/update_password, legacy logout, Bearer+Cookie logout
// ============================================================================

#[tokio::test]
async fn test_sessions_cap_eviction_batch_last_seen_negative_cache_and_security_boundaries() {
    let srv = TestServer::spawn_default().await;
    let client = reqwest::Client::new();
    let (token1, cookie1, user_id) = register_user(
        &client,
        &srv.base_url,
        "sess_alice",
        "sess_alice@example.com",
    )
    .await;

    let claims1 = crypto::verify_jwt(&token1, srv.state.config.jwt_secret.as_str()).unwrap();
    let sid1 = claims1.sid.clone().unwrap();

    // 1. Seed 49 active sessions directly (total 50 with sid1), making `oldest-sid` the oldest `last_seen_at`
    let now = Utc::now();
    let future_exp = db::format_utc_rfc3339(now + ChronoDuration::days(7));
    {
        let mut tx = srv.state.db.begin_with("BEGIN IMMEDIATE").await.unwrap();
        for idx in 0..49 {
            let sid = if idx == 0 {
                "oldest-sid".to_string()
            } else {
                format!("seed-sid-{idx:02}")
            };
            let ts = db::format_utc_rfc3339(now - ChronoDuration::minutes(100 - idx));
            sqlx::query(
                r#"
                INSERT INTO user_sessions (id, user_id, device_label, user_agent, ip_prefix, created_at, last_seen_at, expires_at, revoked_at)
                VALUES (?1, ?2, 'Seed', 'UA', 'local', ?3, ?3, ?4, NULL)
                "#,
            )
            .bind(&sid)
            .bind(&user_id)
            .bind(&ts)
            .bind(&future_exp)
            .execute(&mut *tx)
            .await
            .unwrap();
        }
        tx.commit().await.unwrap();
    }

    // Warm `oldest-sid` into session_cache to verify eviction invalidates cache immediately
    let oldest_token = crypto::sign_jwt_with_session(
        &user_id,
        "sess_alice",
        0,
        Some("oldest-sid"),
        srv.state.config.jwt_secret.as_str(),
        7,
    )
    .unwrap();
    assert_eq!(
        client
            .get(format!("{}/api/v1/user/me", srv.base_url))
            .bearer_auth(&oldest_token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );

    // Move `oldest-sid`'s DB `last_seen_at` back to the earliest slot (and flush any pending touch)
    let _ = srv.state.flush_pending_session_touches().await;
    let ancient_ts = db::format_utc_rfc3339(now - ChronoDuration::hours(5));
    sqlx::query(
        "UPDATE user_sessions SET last_seen_at = ?1, created_at = ?1 WHERE id = 'oldest-sid'",
    )
    .bind(&ancient_ts)
    .execute(&srv.state.db)
    .await
    .unwrap();

    // 51st login MUST automatically evict `oldest-sid` and keep total active sessions == 50
    let login_res: Value = client
        .post(format!("{}/api/v1/auth/login", srv.base_url))
        .json(&json!({ "account": "sess_alice", "password": "Password123!" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let token_new = login_res["data"]["token"].as_str().unwrap().to_string();
    let claims_new = crypto::verify_jwt(&token_new, srv.state.config.jwt_secret.as_str()).unwrap();
    let sid_new = claims_new.sid.clone().unwrap();

    let active_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM user_sessions WHERE user_id = ?1 AND revoked_at IS NULL AND expires_at > ?2",
    )
    .bind(&user_id)
    .bind(db::utc_now_rfc3339())
    .fetch_one(&srv.state.read_db)
    .await
    .unwrap();
    assert_eq!(active_count, MAX_ACTIVE_SESSIONS_PER_USER);

    // Evicted `oldest-sid` is IMMEDIATELY rejected (even though it was previously warm in cache)
    let evicted_check = client
        .get(format!("{}/api/v1/user/me", srv.base_url))
        .bearer_auth(&oldest_token)
        .send()
        .await
        .unwrap();
    assert_eq!(evicted_check.status(), StatusCode::UNAUTHORIZED);
    let evicted_body: Value = evicted_check.json().await.unwrap();
    assert_eq!(evicted_body["errorCode"], reason_codes::SESSION_REVOKED);

    // 2. Async batched `last_seen_at` touch + AtomicU64 compare_exchange deduplication
    let stale_last_seen = db::format_utc_rfc3339(now - ChronoDuration::minutes(10));
    sqlx::query("UPDATE user_sessions SET last_seen_at = ?1 WHERE id = ?2")
        .bind(&stale_last_seen)
        .bind(&sid_new)
        .execute(&srv.state.db)
        .await
        .unwrap();
    // Seed cache entry with `touched_now = false` (last_seen_touched_ms = 0) and trigger 16 concurrent lookups
    srv.state
        .set_cached_session(
            sid_new.clone(),
            user_id.clone(),
            now + ChronoDuration::days(7),
            false,
        )
        .await;
    let mut winners = 0usize;
    let state_arc = Arc::clone(&srv.state);
    let mut handles = Vec::new();
    for _ in 0..16 {
        let st = Arc::clone(&state_arc);
        let sid_c = sid_new.clone();
        handles.push(tokio::spawn(async move {
            matches!(
                st.lookup_cached_session(&sid_c).await,
                SessionCacheLookup::Active {
                    needs_last_seen_touch: true,
                    ..
                }
            )
        }));
    }
    for h in handles {
        if h.await.unwrap() {
            winners += 1;
        }
    }
    assert_eq!(
        winners, 1,
        "AtomicU64 compare_exchange must elect exactly ONE touch winner per 60s window"
    );

    // Enqueue touch and verify DB is NOT updated until batch flush runs
    let touched_ts = db::utc_now_rfc3339();
    srv.state
        .queue_session_last_seen_touch(&sid_new, touched_ts.clone());
    assert!(srv.state.pending_session_touches_len() >= 1);
    let before_flush: String =
        sqlx::query_scalar("SELECT last_seen_at FROM user_sessions WHERE id = ?1")
            .bind(&sid_new)
            .fetch_one(&srv.state.read_db)
            .await
            .unwrap();
    assert_eq!(before_flush, stale_last_seen);

    let flushed = srv.state.flush_pending_session_touches().await.unwrap();
    assert!(flushed >= 1);
    let after_flush: String =
        sqlx::query_scalar("SELECT last_seen_at FROM user_sessions WHERE id = ?1")
            .bind(&sid_new)
            .fetch_one(&srv.state.read_db)
            .await
            .unwrap();
    assert_eq!(after_flush, touched_ts);

    // 3. Missing `sid` populates separate `missing_session_cache` without polluting `session_cache`
    let missing_token = crypto::sign_jwt_with_session(
        &user_id,
        "sess_alice",
        0,
        Some("purged-missing-sid-999"),
        srv.state.config.jwt_secret.as_str(),
        7,
    )
    .unwrap();
    let miss_res = client
        .get(format!("{}/api/v1/user/me", srv.base_url))
        .bearer_auth(&missing_token)
        .send()
        .await
        .unwrap();
    assert_eq!(miss_res.status(), StatusCode::UNAUTHORIZED);
    assert!(
        srv.state
            .is_cached_missing_session("purged-missing-sid-999")
            .await
    );
    assert!(
        !srv.state
            .session_cache
            .read()
            .await
            .contains_key("purged-missing-sid-999"),
        "missing sid must live in separate negative cache, never polluting session_cache"
    );

    // 4. Naturally expired session (`expires_at <= now`) returns `UNAUTHORIZED` (NOT `SESSION_REVOKED`)
    let exp_sid = "naturally-expired-sid";
    let past_exp = db::format_utc_rfc3339(now - ChronoDuration::seconds(30));
    sqlx::query(
        r#"
        INSERT INTO user_sessions (id, user_id, device_label, user_agent, ip_prefix, created_at, last_seen_at, expires_at, revoked_at)
        VALUES (?1, ?2, 'Old', 'UA', 'local', ?3, ?3, ?3, NULL)
        "#,
    )
    .bind(exp_sid)
    .bind(&user_id)
    .bind(&past_exp)
    .execute(&srv.state.db)
    .await
    .unwrap();
    let exp_token = crypto::sign_jwt_with_session(
        &user_id,
        "sess_alice",
        0,
        Some(exp_sid),
        srv.state.config.jwt_secret.as_str(),
        7,
    )
    .unwrap();
    for _ in 0..2 {
        // Both first request (DB path) and second request (cached path) must report UNAUTHORIZED
        let exp_res = client
            .get(format!("{}/api/v1/user/me", srv.base_url))
            .bearer_auth(&exp_token)
            .send()
            .await
            .unwrap();
        assert_eq!(exp_res.status(), StatusCode::UNAUTHORIZED);
        let exp_body: Value = exp_res.json().await.unwrap();
        assert_eq!(exp_body["errorCode"], reason_codes::UNAUTHORIZED);
    }

    // `DELETE /api/v1/auth/sessions/{expired_id}` must return 404 (not revoke already-expired row)
    let del_exp = client
        .delete(format!("{}/api/v1/auth/sessions/{exp_sid}", srv.base_url))
        .bearer_auth(&token_new)
        .send()
        .await
        .unwrap();
    assert_eq!(del_exp.status(), StatusCode::NOT_FOUND);

    // 5. `purge_expired_user_sessions` deletes expired + >7-day revoked rows, keeps active & recent revoked
    let old_revoked_ts = db::format_utc_rfc3339(now - ChronoDuration::days(8));
    sqlx::query(
        r#"
        INSERT INTO user_sessions (id, user_id, device_label, user_agent, ip_prefix, created_at, last_seen_at, expires_at, revoked_at)
        VALUES ('old-revoked-sid', ?1, 'Rev', 'UA', 'local', ?2, ?2, ?3, ?2)
        "#,
    )
    .bind(&user_id)
    .bind(&old_revoked_ts)
    .bind(&future_exp)
    .execute(&srv.state.db)
    .await
    .unwrap();
    let purged = db::purge_expired_user_sessions(&srv.state.db)
        .await
        .unwrap();
    assert!(
        purged >= 2,
        "expected expired + old revoked sessions purged"
    );

    // 6. Wrong current password on update_password / delete_me returns 400 + INVALID_CREDENTIALS
    let wrong_pw_res = client
        .put(format!("{}/api/v1/user/password", srv.base_url))
        .bearer_auth(&token_new)
        .json(&json!({
            "currentPassword": "WrongPassword!",
            "newPassword": "AnotherPassword123!"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(wrong_pw_res.status(), StatusCode::BAD_REQUEST);
    let wrong_pw_body: Value = wrong_pw_res.json().await.unwrap();
    assert_eq!(
        wrong_pw_body["errorCode"],
        reason_codes::INVALID_CREDENTIALS
    );

    let wrong_del_res = client
        .delete(format!("{}/api/v1/user/me", srv.base_url))
        .bearer_auth(&token_new)
        .json(&json!({ "currentPassword": "WrongPassword!" }))
        .send()
        .await
        .unwrap();
    assert_eq!(wrong_del_res.status(), StatusCode::BAD_REQUEST);
    let wrong_del_body: Value = wrong_del_res.json().await.unwrap();
    assert_eq!(
        wrong_del_body["errorCode"],
        reason_codes::INVALID_CREDENTIALS
    );

    // 7. Cookie/Bearer coexistence on `/auth/logout`: invalid Bearer falls back to valid Cookie and revokes Cookie session!
    let logout_fallback = client
        .post(format!("{}/api/v1/auth/logout", srv.base_url))
        .bearer_auth("invalid.jwt.token")
        .header(header::COOKIE, &cookie1)
        .header(header::ORIGIN, "http://localhost:5173")
        .send()
        .await
        .unwrap();
    assert_eq!(logout_fallback.status(), StatusCode::OK);
    let sid1_after_fallback = client
        .get(format!("{}/api/v1/user/me", srv.base_url))
        .bearer_auth(&token1)
        .send()
        .await
        .unwrap();
    assert_eq!(sid1_after_fallback.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        sid1_after_fallback.json::<Value>().await.unwrap()["errorCode"],
        reason_codes::SESSION_REVOKED
    );

    // 8. Revoking current session via `DELETE /api/v1/auth/sessions/{self_sid}` clears auth cookie via `Set-Cookie`
    let del_self = client
        .delete(format!("{}/api/v1/auth/sessions/{sid_new}", srv.base_url))
        .bearer_auth(&token_new)
        .send()
        .await
        .unwrap();
    assert_eq!(del_self.status(), StatusCode::OK);
    let set_cookie = del_self
        .headers()
        .get(header::SET_COOKIE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(
        set_cookie.contains("webdesk_token=") && set_cookie.contains("Max-Age=0"),
        "revoking current sid must emit logout Set-Cookie, got: {set_cookie:?}"
    );
    assert!(sid1 != sid_new);

    // 9. `GET /api/v1/auth/sessions` enforces `LIMIT 100` even if legacy DB has >100 active rows
    let (token_limit, _, uid_limit) = register_user(
        &client,
        &srv.base_url,
        "sess_limit_u",
        "sess_limit@example.com",
    )
    .await;
    {
        let mut tx = srv.state.db.begin_with("BEGIN IMMEDIATE").await.unwrap();
        for idx in 0..115 {
            sqlx::query(
                r#"
                INSERT INTO user_sessions (id, user_id, device_label, user_agent, ip_prefix, created_at, last_seen_at, expires_at, revoked_at)
                VALUES (?1, ?2, 'Bulk', 'UA', 'local', ?3, ?3, ?4, NULL)
                "#,
            )
            .bind(format!("bulk-limit-{idx:03}"))
            .bind(&uid_limit)
            .bind(db::format_utc_rfc3339(now))
            .bind(&future_exp)
            .execute(&mut *tx)
            .await
            .unwrap();
        }
        tx.commit().await.unwrap();
    }
    let list_limited: Value = client
        .get(format!("{}/api/v1/auth/sessions", srv.base_url))
        .bearer_auth(&token_limit)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        list_limited["data"]["items"].as_array().unwrap().len() as i64,
        MAX_SESSIONS_LIST_LIMIT
    );

    // 10. Legacy JWT (no `sid`) calling `POST /api/v1/auth/logout` revokes ALL `user_sessions` atomically
    let legacy_tok = crypto::sign_jwt_with_version(
        &uid_limit,
        "sess_limit_u",
        0,
        srv.state.config.jwt_secret.as_str(),
        7,
    )
    .unwrap();
    let legacy_logout = client
        .post(format!("{}/api/v1/auth/logout", srv.base_url))
        .bearer_auth(&legacy_tok)
        .send()
        .await
        .unwrap();
    assert_eq!(legacy_logout.status(), StatusCode::OK);
    let remaining_after_legacy: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM user_sessions WHERE user_id = ?1 AND revoked_at IS NULL",
    )
    .bind(&uid_limit)
    .fetch_one(&srv.state.read_db)
    .await
    .unwrap();
    assert_eq!(
        remaining_after_legacy, 0,
        "legacy logout without sid must revoke all active user_sessions"
    );

    srv.shutdown().await;
}

#[tokio::test]
async fn test_password_change_and_delete_me_reject_sid_revoked_in_tx_and_login_success_rate_limit()
{
    let srv = TestServer::spawn_default().await;
    let client = reqwest::Client::new();
    let (token_u1, _, uid1) =
        register_user(&client, &srv.base_url, "tx_guard_u", "tx_guard@example.com").await;

    // 1. Simulate a session that is still warm in `session_cache` when handler begins,
    //    OR revoked in DB before the `BEGIN IMMEDIATE` transaction executes!
    let claims1 = crypto::verify_jwt(&token_u1, srv.state.config.jwt_secret.as_str()).unwrap();
    let sid1 = claims1.sid.unwrap();
    // Warm cache with valid active session
    assert_eq!(
        client
            .get(format!("{}/api/v1/user/me", srv.base_url))
            .bearer_auth(&token_u1)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    // Revoke `sid1` directly in DB WITHOUT invalidating `session_cache` (simulates race window during Argon2id)
    sqlx::query("UPDATE user_sessions SET revoked_at = ?1 WHERE id = ?2")
        .bind(db::utc_now_rfc3339())
        .bind(&sid1)
        .execute(&srv.state.db)
        .await
        .unwrap();

    // `PUT /api/v1/user/password` MUST re-verify `sid1` inside `BEGIN IMMEDIATE` and reject with SESSION_REVOKED!
    let pw_race = client
        .put(format!("{}/api/v1/user/password", srv.base_url))
        .bearer_auth(&token_u1)
        .json(&json!({
            "currentPassword": "Password123!",
            "newPassword": "HijackedPassword123!"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(pw_race.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        pw_race.json::<Value>().await.unwrap()["errorCode"],
        reason_codes::SESSION_REVOKED
    );

    // Same for `DELETE /api/v1/user/me`! Re-warm cache to simulate Argon2id race window on delete_me
    srv.state
        .set_cached_session(
            sid1.clone(),
            uid1.clone(),
            Utc::now() + ChronoDuration::days(7),
            true,
        )
        .await;
    let del_race = client
        .delete(format!("{}/api/v1/user/me", srv.base_url))
        .bearer_auth(&token_u1)
        .json(&json!({ "currentPassword": "Password123!" }))
        .send()
        .await
        .unwrap();
    assert_eq!(del_race.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        del_race.json::<Value>().await.unwrap()["errorCode"],
        reason_codes::SESSION_REVOKED
    );

    // User account must still exist untouched!
    let still_exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE id = ?1")
        .bind(&uid1)
        .fetch_one(&srv.state.read_db)
        .await
        .unwrap();
    assert_eq!(still_exists, 1);

    // 2. Successful login issuance rate limit: 20/min per user -> 21st returns 429
    for _ in 0..AUTH_LOGIN_SUCCESS_RATE_LIMIT_PER_MIN {
        let r = client
            .post(format!("{}/api/v1/auth/login", srv.base_url))
            .json(&json!({ "account": "tx_guard_u", "password": "Password123!" }))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::OK);
    }
    let login_21st = client
        .post(format!("{}/api/v1/auth/login", srv.base_url))
        .json(&json!({ "account": "tx_guard_u", "password": "Password123!" }))
        .send()
        .await
        .unwrap();
    assert_eq!(login_21st.status(), StatusCode::TOO_MANY_REQUESTS);

    srv.shutdown().await;
}

// ============================================================================
// 4. P1-8: ShareSlotGuard RAII rollback & P1-7: /api/v1/livez, /health 503 errorCode, metrics exclusion
// ============================================================================

#[tokio::test]
async fn test_share_slot_guard_rollback_livez_health_error_code_and_metrics_probe_exclusion() {
    // 1. Unit verification of ShareSlotGuard RAII rollback (both subject + anon global)
    let limiter = ShardedRateLimiter::default();
    {
        let subj_tok = limiter
            .try_reserve_slot("share:1.2.3.4", SHARE_WINDOW, MAX_SHARES_PER_WINDOW)
            .unwrap();
        let mut guard = ShareSlotGuard::new(&limiter, "share:1.2.3.4".to_string(), subj_tok);
        let anon_tok = limiter
            .try_reserve_slot("share:anon:global", Duration::from_secs(60), 30)
            .unwrap();
        guard.attach_anon_global(anon_tok);
        assert!(limiter.contains_key("share:1.2.3.4"));
        assert!(limiter.contains_key("share:anon:global"));
        // Drop without calling `commit()` -> MUST roll back both slots!
    }
    assert!(!limiter.contains_key("share:1.2.3.4"));
    assert!(!limiter.contains_key("share:anon:global"));

    // 2. Live HTTP check: `/api/v1/livez`, `/api/v1/health` 503 errorCode, and `/metrics` exclusion
    let metrics_tok = "prom-secret-token-post20-at-least-32-bytes!";
    let srv = TestServer::spawn_with("webdesk-livez", |cfg, _| {
        cfg.metrics_token = Some(Zeroizing::new(metrics_tok.to_string()));
    })
    .await;
    let client = reqwest::Client::new();

    let livez_res = client
        .get(format!("{}/api/v1/livez", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(livez_res.status(), StatusCode::OK);
    let livez_body: Value = livez_res.json().await.unwrap();
    assert_eq!(livez_body["code"], 0);
    assert_eq!(livez_body["data"]["status"], "ok");
    assert_eq!(livez_body["message"], "ok");

    // Also hit `/api/v1/health` and `/metrics` — none of them should increment `webdesk_http_requests_total`
    assert_eq!(
        client
            .get(format!("{}/api/v1/health", srv.base_url))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    let metrics_body = client
        .get(format!("{}/metrics", srv.base_url))
        .bearer_auth(metrics_tok)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(
        metrics_body.contains("webdesk_http_requests_total 0\n"),
        "health/livez/metrics probes must be excluded from webdesk_http_requests_total; got:\n{metrics_body}"
    );

    // Hit a regular API endpoint -> counter increments to 1
    assert_eq!(
        client
            .get(format!("{}/api/v1/wallpapers/categories", srv.base_url))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    let metrics_body_after = client
        .get(format!("{}/metrics", srv.base_url))
        .bearer_auth(metrics_tok)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(metrics_body_after.contains("webdesk_http_requests_total 1\n"));

    // Simulate degraded storage by removing upload_dir and invalidating health probe cache -> 503 with errorCode
    std::fs::remove_dir_all(&srv.upload_dir).unwrap();
    srv.state.invalidate_health_probe_cache().await;
    let degraded = client
        .get(format!("{}/api/v1/health", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(degraded.status(), StatusCode::SERVICE_UNAVAILABLE);
    let degraded_body: Value = degraded.json().await.unwrap();
    assert_eq!(degraded_body["code"], 503);
    assert_eq!(
        degraded_body["errorCode"],
        reason_codes::SERVICE_UNAVAILABLE
    );
    assert_eq!(degraded_body["data"]["status"], "degraded");

    srv.shutdown().await;
}

// ============================================================================
// 5. P0-10: Weak placeholder secrets rejected across JWT_SECRET, JWT_SECRET_PREVIOUS, METRICS_TOKEN
// ============================================================================

#[test]
fn test_weak_placeholder_secrets_rejected_in_config_validation() {
    let weak_samples = [
        "REPLACE_WITH_64_CHAR_HEX_SECRET_0000000000000000",
        "<replace-with-strong-random-jwt-secret-here>",
        "changeme-super-long-placeholder-secret-12345",
        "my-webdesk-change-in-production-secret-12345",
        "your-secret-key-goes-here-at-least-32-bytes",
        "jwt-secret-placeholder-value-32-bytes-long!!",
    ];

    for sample in weak_samples {
        assert!(
            is_weak_placeholder_secret(sample),
            "expected weak placeholder to be detected: {sample}"
        );

        let mut cfg_jwt = AppConfig {
            jwt_secret: Zeroizing::new(sample.to_string()),
            ..AppConfig::default()
        };
        assert!(cfg_jwt.validate_security(true).is_err());
        assert!(cfg_jwt.validate_security(false).is_err());

        cfg_jwt.jwt_secret =
            Zeroizing::new("a9f3c7e18b42d650f29a8c4e71b3d058a9f3c7e18b42d650".to_string());
        cfg_jwt.jwt_secret_previous = Some(Zeroizing::new(sample.to_string()));
        assert!(cfg_jwt.validate_security(true).is_err());
        assert!(cfg_jwt.validate_security(false).is_err());

        cfg_jwt.jwt_secret_previous = None;
        cfg_jwt.metrics_token = Some(Zeroizing::new(sample.to_string()));
        assert!(cfg_jwt.validate_security(true).is_err());
        assert!(cfg_jwt.validate_security(false).is_err());
    }

    // Strong random hex secret passes cleanly
    let strong_cfg = AppConfig {
        jwt_secret: Zeroizing::new(ops::generate_random_hex_secret(32).to_string()),
        metrics_token: Some(ops::generate_random_hex_secret(32)),
        ..AppConfig::default()
    };
    assert!(strong_cfg.validate_security(true).is_ok());
}

// ============================================================================
// 6. P1-10: ICO-BMP BITMAPINFOHEADER pixel bomb rejection & upload concurrency cap
// ============================================================================

#[tokio::test]
async fn test_ico_bmp_pixel_bomb_blocked_and_upload_concurrency_cap() {
    let dir = std::env::temp_dir().join(format!("webdesk-ico-bmp-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();

    // 1. Valid 64x64 ICO-BMP (`biHeight = 128`, positive bottom-up) -> OK
    let ok_ico = build_bmp_in_ico(64, 128, 0);
    let ok_path = dir.join("ok.ico");
    std::fs::write(&ok_path, &ok_ico).unwrap();
    assert!(validate_ico_file_dimensions(&ok_path).is_ok());

    // 2. Valid 32x32 top-down ICO-BMP (`biHeight = -64`) -> OK
    let ok_topdown = build_bmp_in_ico(32, -64, 0);
    let td_path = dir.join("ok_td.ico");
    std::fs::write(&td_path, &ok_topdown).unwrap();
    assert!(validate_ico_file_dimensions(&td_path).is_ok());

    // 3. ICO-BMP pixel bomb (20000 x 20000 => biHeight = 40000) -> 422
    let bomb_ico = build_bmp_in_ico(20_000, 40_000, 0);
    let bomb_path = dir.join("bomb.ico");
    std::fs::write(&bomb_path, &bomb_ico).unwrap();
    assert!(validate_ico_file_dimensions(&bomb_path).is_err());

    // 4. ICO-BMP pixel bomb hidden past 64KB with negative biHeight -> 422
    let deep_bomb = build_bmp_in_ico(10_000, -20_000, 70_000);
    let deep_path = dir.join("deep_bomb.ico");
    std::fs::write(&deep_path, &deep_bomb).unwrap();
    assert!(validate_ico_file_dimensions(&deep_path).is_err());

    // 5. End-to-end HTTP upload of ICO-BMP bomb -> 422, valid ICO-BMP -> 200
    let srv = TestServer::spawn_default().await;
    let client = reqwest::Client::new();
    let (token, _, user_id) =
        register_user(&client, &srv.base_url, "ico_bmp_u", "icobmp@example.com").await;

    let boundary = "webdesk-icobmp-boundary";
    let bomb_body = build_multipart_body(
        boundary,
        Some("icon"),
        "bomb.ico",
        "image/x-icon",
        &bomb_ico,
    );
    let res_bomb = client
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
    assert_eq!(res_bomb.status(), StatusCode::UNPROCESSABLE_ENTITY);

    let ok_body = build_multipart_body(boundary, Some("icon"), "ok.ico", "image/x-icon", &ok_ico);
    let res_ok = client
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
    assert_eq!(res_ok.status(), StatusCode::OK);

    // 6. Per-user concurrent upload cap (MAX_CONCURRENT_UPLOADS_PER_USER) rejects excess with 429
    let mut held_slots = Vec::new();
    for _ in 0..MAX_CONCURRENT_UPLOADS_PER_USER {
        held_slots.push(
            srv.state
                .try_acquire_user_upload_slot(&user_id)
                .expect("slot within concurrency cap"),
        );
    }
    assert!(srv.state.try_acquire_user_upload_slot(&user_id).is_none());

    let conc_body =
        build_multipart_body(boundary, Some("icon"), "ok2.ico", "image/x-icon", &ok_ico);
    let res_429 = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(conc_body)
        .send()
        .await
        .unwrap();
    assert_eq!(res_429.status(), StatusCode::TOO_MANY_REQUESTS);
    drop(held_slots);

    srv.shutdown().await;
    let _ = std::fs::remove_dir_all(&dir);
}

// ============================================================================
// 7. P1-9: SQLite URL resolution, preflight bare filename & mode=memory, --init-env hardening
// ============================================================================

#[test]
fn test_sqlite_path_resolution_preflight_and_init_env_edge_cases() {
    // 1. `resolve_sqlite_file_path` handles `:memory:`, `?mode=memory`, `&mode=memory`, `file://`, Windows `/C:/`
    assert_eq!(db::resolve_sqlite_file_path("sqlite::memory:"), None);
    assert_eq!(
        db::resolve_sqlite_file_path("sqlite:file:memdb1?mode=memory&cache=shared"),
        None
    );
    assert_eq!(
        db::resolve_sqlite_file_path("sqlite:file:memdb2?cache=shared&mode=memory"),
        None
    );
    assert_eq!(
        db::resolve_sqlite_file_path("sqlite:file:///C:/data/webdesk.db?mode=rwc"),
        Some(PathBuf::from("C:/data/webdesk.db"))
    );
    assert_eq!(
        db::resolve_sqlite_file_path("sqlite:webdesk.db"),
        Some(PathBuf::from("webdesk.db"))
    );

    // 2. `preflight_storage_permissions` works for both `?mode=memory` and bare filename (`parent() == ""` -> `.`)
    let dir = std::env::temp_dir().join(format!("webdesk-preflight-p20-{}", uuid::Uuid::new_v4()));
    let upload_dir = dir.join("uploads");
    let mem_cfg = AppConfig {
        database_url: "sqlite:file:test_mem?mode=memory&cache=shared".to_string(),
        upload_dir: upload_dir.to_string_lossy().to_string(),
        ..AppConfig::default()
    };
    ops::preflight_storage_permissions(&mem_cfg).expect("mode=memory preflight must succeed");

    let bare_cfg = AppConfig {
        database_url: "sqlite:nonexistent_bare_check.db?mode=rwc".to_string(),
        upload_dir: upload_dir.to_string_lossy().to_string(),
        ..AppConfig::default()
    };
    ops::preflight_storage_permissions(&bare_cfg)
        .expect("bare filename preflight falls back to checking '.'");

    // 3. `--init-env` edge cases: `--help`, `--out --force` rejected, `export KEY=""` + comments, notices on any localhost port
    let help_opts = ops::parse_init_env_args(&["--help".to_string()]).unwrap();
    assert!(help_opts.help);

    assert!(
        ops::parse_init_env_args(&["--out".to_string(), "--force".to_string()]).is_err(),
        "--out --force must reject flag as file path"
    );
    assert!(ops::parse_init_env_args(&["--out=--force".to_string()]).is_err());

    let env_file = dir.join("export_quoted.env");
    std::fs::write(
        &env_file,
        "export JWT_SECRET=\"\" # empty quoted secret\nCOOKIE_SECURE=true # default\nCORS_ORIGINS=http://localhost:8080\n",
    )
    .unwrap();
    let fill_opts = ops::parse_init_env_args(&[
        "--out".to_string(),
        env_file.to_string_lossy().to_string(),
        "--fill-missing".to_string(),
    ])
    .unwrap();
    let outcome = ops::run_init_env_cli_with_options(&fill_opts).unwrap();
    assert!(outcome.changed_keys.contains(&"JWT_SECRET".to_string()));
    // Notice must fire for non-3000 localhost HTTP port (`http://localhost:8080`) when COOKIE_SECURE=true
    assert!(
        outcome
            .notices
            .iter()
            .any(|n| n.contains("COOKIE_SECURE=true")),
        "expected COOKIE_SECURE notice for http://localhost:8080, got: {:?}",
        outcome.notices
    );
    let updated_env = std::fs::read_to_string(&env_file).unwrap();
    let jwt_line = updated_env
        .lines()
        .find(|l| l.starts_with("export JWT_SECRET="))
        .expect("export prefix preserved");
    assert_eq!(
        jwt_line.strip_prefix("export JWT_SECRET=").unwrap().len(),
        64
    );

    let _ = std::fs::remove_dir_all(&dir);
}

// ============================================================================
// 8. P2-11: Hotlist parsers filter invalid rows BEFORE taking HOT_MAX_ITEMS (30)
// ============================================================================

#[test]
fn test_hotlist_parsers_filter_before_truncating_to_30_items() {
    // 5 invalid entries followed by 30 valid entries -> MUST return all 30 valid entries!
    let mut gh_items = Vec::new();
    for _ in 0..5 {
        gh_items.push(json!({ "id": 0, "full_name": "", "html_url": "javascript:alert(1)" }));
    }
    for i in 1..=35 {
        gh_items.push(json!({
            "id": i,
            "full_name": format!("org/repo-{i}"),
            "html_url": format!("https://github.com/org/repo-{i}"),
            "stargazers_count": i
        }));
    }
    assert_eq!(parse_github_hot(&json!({ "items": gh_items })).len(), 30);

    let mut hn_hits = vec![json!({ "objectID": "", "title": "" }); 5];
    for i in 1..=35 {
        hn_hits.push(json!({ "objectID": i.to_string(), "title": format!("Story {i}") }));
    }
    assert_eq!(parse_hackernews_hot(&json!({ "hits": hn_hits })).len(), 30);

    let mut v2_arr = vec![json!({ "id": 1, "title": "   " }); 5];
    for i in 1..=35 {
        v2_arr.push(json!({ "id": i, "title": format!("Topic {i}") }));
    }
    assert_eq!(parse_v2ex_hot(&Value::Array(v2_arr)).len(), 30);

    let mut bili_list = vec![json!({ "bvid": "BV1", "title": "" }); 5];
    for i in 1..=35 {
        bili_list.push(json!({ "bvid": format!("BV{i}"), "title": format!("Video {i}") }));
    }
    assert_eq!(
        parse_bilibili_hot(&json!({ "data": { "list": bili_list } })).len(),
        30
    );

    let mut jj_arr = vec![json!({ "content": { "title": "missing id" } }); 5];
    for i in 1..=35 {
        jj_arr.push(
            json!({ "content": { "content_id": format!("{i}"), "title": format!("Art {i}") } }),
        );
    }
    assert_eq!(parse_juejin_hot(&json!({ "data": jj_arr })).len(), 30);

    let mut sspai_arr = vec![json!({ "id": 1, "title": "" }); 5];
    for i in 1..=35 {
        sspai_arr.push(json!({ "id": i, "title": format!("Post {i}") }));
    }
    assert_eq!(parse_sspai_hot(&json!({ "data": sspai_arr })).len(), 30);

    let mut zhihu_arr = vec![json!({ "target": { "id": 1, "title": "" } }); 5];
    for i in 1..=35 {
        zhihu_arr.push(json!({ "target": { "id": i, "title": format!("Question {i}") } }));
    }
    assert_eq!(parse_zhihu_hot(&json!({ "data": zhihu_arr })).len(), 30);
}
