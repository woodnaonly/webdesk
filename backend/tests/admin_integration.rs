mod common;

use axum::http::header;
use chrono::{Duration as ChronoDuration, Utc};
use serde_json::{json, Value};

use common::{build_multipart_body, build_valid_png_bytes, register_user, TestServer};
use webdesk_backend::{db, ops, seed};

fn build_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .build()
        .expect("build reqwest client")
}

async fn login_user(
    client: &reqwest::Client,
    base_url: &str,
    account: &str,
    password: &str,
) -> reqwest::Response {
    client
        .post(format!("{base_url}/api/v1/auth/login"))
        .json(&json!({
            "account": account,
            "password": password,
        }))
        .send()
        .await
        .expect("login request")
}

#[tokio::test]
async fn test_admin_rbac_origin_guard_and_overview() {
    let srv = TestServer::spawn_with("webdesk-admin-rbac", |cfg, _| {
        cfg.admin_users = vec!["bossadmin".to_string()];
    })
    .await;
    let client = build_http_client();

    // 1. Unauthenticated access -> 401
    let res = client
        .get(format!("{}/api/v1/admin/me", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 401);

    // 2. Regular user -> 403 ADMIN_REQUIRED
    let (user_token, _, _) =
        register_user(&client, &srv.base_url, "normaluser", "normal@example.com").await;
    let me_res: Value = client
        .get(format!("{}/api/v1/user/me", srv.base_url))
        .bearer_auth(&user_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(me_res["data"]["role"], "user");

    let forbidden = client
        .get(format!("{}/api/v1/admin/me", srv.base_url))
        .bearer_auth(&user_token)
        .send()
        .await
        .unwrap();
    assert_eq!(forbidden.status(), 403);
    let forbidden_body: Value = forbidden.json().await.unwrap();
    assert_eq!(forbidden_body["errorCode"], "ADMIN_REQUIRED");

    // 3. Bootstrap admin via ADMIN_USERS -> role == "admin" on register and /admin/me
    let (admin_token, _, admin_id) =
        register_user(&client, &srv.base_url, "bossadmin", "boss@example.com").await;

    let admin_me_resp = client
        .get(format!("{}/api/v1/admin/me", srv.base_url))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap();
    assert_eq!(admin_me_resp.status(), 200);
    let admin_me: Value = admin_me_resp.json().await.unwrap();
    assert_eq!(admin_me["code"], 0);
    assert_eq!(admin_me["data"]["user"]["id"], admin_id);
    assert_eq!(admin_me["data"]["user"]["role"], "admin");
    assert!(admin_me["data"]["serverVersion"].is_string());

    // 4. Browser extension Origin / Referer explicitly rejected on /api/v1/admin/*
    for (hdr_name, hdr_val) in [
        (
            header::ORIGIN,
            "chrome-extension://gcjapfhfjkajhphodmbapdfgafoodajg",
        ),
        (
            header::ORIGIN,
            "moz-extension://12345678-1234-1234-1234-1234567890ab",
        ),
        (
            header::REFERER,
            "chrome-extension://gcjapfhfjkajhphodmbapdfgafoodajg/index.html",
        ),
    ] {
        let ext_res = client
            .get(format!("{}/api/v1/admin/me", srv.base_url))
            .bearer_auth(&admin_token)
            .header(hdr_name, hdr_val)
            .send()
            .await
            .unwrap();
        assert_eq!(
            ext_res.status(),
            403,
            "extension header {hdr_val} must be rejected on /api/v1/admin/*"
        );
    }

    // 5. Overview returns complete structure with all 14 tables
    let ov_res = client
        .get(format!("{}/api/v1/admin/overview", srv.base_url))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap();
    assert_eq!(ov_res.status(), 200);
    let ov: Value = ov_res.json().await.unwrap();
    assert_eq!(ov["data"]["health"]["overall"], "ok");
    assert_eq!(ov["data"]["health"]["dbOk"], true);
    assert_eq!(ov["data"]["counts"]["users"], 2);
    assert_eq!(ov["data"]["counts"]["admins"], 1);
    assert_eq!(ov["data"]["counts"]["disabledUsers"], 0);
    assert_eq!(ov["data"]["counts"]["invitesTotal"], 0);
    assert_eq!(ov["data"]["counts"]["invitesAvailable"], 0);
    assert_eq!(
        ov["data"]["database"]["tables"].as_array().unwrap().len(),
        14
    );
    assert!(
        ov["data"]["runtime"]["l1Cache"]["maxEntries"]
            .as_u64()
            .unwrap()
            > 0
    );

    srv.shutdown().await;
}

#[tokio::test]
async fn test_admin_users_sessions_disable_sudo_anti_lockout_and_cli() {
    let srv = TestServer::spawn_with("webdesk-admin-users", |cfg, _| {
        cfg.admin_users = vec!["admin1".to_string()];
    })
    .await;
    let client = build_http_client();

    let (admin1_token, _, admin1_id) =
        register_user(&client, &srv.base_url, "admin1", "admin1@example.com").await;
    let (alice_token, _, alice_id) =
        register_user(&client, &srv.base_url, "alice", "alice@example.com").await;
    let (bob_token, _, bob_id) =
        register_user(&client, &srv.base_url, "bob", "bob@example.com").await;

    // 1. List users & get detail (no passwordHash or configJson leak)
    let list_res: Value = client
        .get(format!(
            "{}/api/v1/admin/users?q=alice&role=user&status=active",
            srv.base_url
        ))
        .bearer_auth(&admin1_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(list_res["data"]["total"], 1);
    assert_eq!(list_res["data"]["items"][0]["username"], "alice");

    let detail_res: Value = client
        .get(format!("{}/api/v1/admin/users/{alice_id}", srv.base_url))
        .bearer_auth(&admin1_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(detail_res["data"]["user"]["id"], alice_id);
    assert!(detail_res["data"]["user"].get("passwordHash").is_none());
    assert!(detail_res["data"]["configMeta"].is_object());
    assert!(detail_res["data"]["configMeta"].get("configJson").is_none());

    // 2. Anti-self-lockout guards (400 ADMIN_SELF_ACTION_FORBIDDEN)
    let self_demote = client
        .patch(format!("{}/api/v1/admin/users/{admin1_id}", srv.base_url))
        .bearer_auth(&admin1_token)
        .json(&json!({ "role": "user", "adminPassword": "Password123!" }))
        .send()
        .await
        .unwrap();
    assert_eq!(self_demote.status(), 400);
    assert_eq!(
        self_demote.json::<Value>().await.unwrap()["errorCode"],
        "ADMIN_SELF_ACTION_FORBIDDEN"
    );

    let self_disable = client
        .patch(format!("{}/api/v1/admin/users/{admin1_id}", srv.base_url))
        .bearer_auth(&admin1_token)
        .json(&json!({ "disabled": true }))
        .send()
        .await
        .unwrap();
    assert_eq!(self_disable.status(), 400);
    assert_eq!(
        self_disable.json::<Value>().await.unwrap()["errorCode"],
        "ADMIN_SELF_ACTION_FORBIDDEN"
    );

    let self_delete = client
        .delete(format!("{}/api/v1/admin/users/{admin1_id}", srv.base_url))
        .bearer_auth(&admin1_token)
        .json(&json!({ "adminPassword": "Password123!" }))
        .send()
        .await
        .unwrap();
    assert_eq!(self_delete.status(), 400);
    assert_eq!(
        self_delete.json::<Value>().await.unwrap()["errorCode"],
        "ADMIN_SELF_ACTION_FORBIDDEN"
    );

    // 3. Role change requires sudo password: missing -> 400 VALIDATION_FAILED, wrong -> 400 INVALID_CREDENTIALS
    let role_no_pwd = client
        .patch(format!("{}/api/v1/admin/users/{alice_id}", srv.base_url))
        .bearer_auth(&admin1_token)
        .json(&json!({ "role": "admin" }))
        .send()
        .await
        .unwrap();
    assert_eq!(role_no_pwd.status(), 400);
    assert_eq!(
        role_no_pwd.json::<Value>().await.unwrap()["errorCode"],
        "VALIDATION_FAILED"
    );

    let role_wrong_pwd = client
        .patch(format!("{}/api/v1/admin/users/{alice_id}", srv.base_url))
        .bearer_auth(&admin1_token)
        .json(&json!({ "role": "admin", "adminPassword": "WrongPassword999!" }))
        .send()
        .await
        .unwrap();
    assert_eq!(role_wrong_pwd.status(), 400);
    assert_eq!(
        role_wrong_pwd.json::<Value>().await.unwrap()["errorCode"],
        "INVALID_CREDENTIALS"
    );

    // Promote alice to admin with correct sudo password
    let promote_ok = client
        .patch(format!("{}/api/v1/admin/users/{alice_id}", srv.base_url))
        .bearer_auth(&admin1_token)
        .json(&json!({ "role": "admin", "adminPassword": "Password123!" }))
        .send()
        .await
        .unwrap();
    assert_eq!(promote_ok.status(), 200);
    assert_eq!(
        promote_ok.json::<Value>().await.unwrap()["data"]["role"],
        "admin"
    );

    // Alice can now access /admin/me
    let alice_admin_me = client
        .get(format!("{}/api/v1/admin/me", srv.base_url))
        .bearer_auth(&alice_token)
        .send()
        .await
        .unwrap();
    assert_eq!(alice_admin_me.status(), 200);

    // Demote alice back to user -> alice's existing token is revoked immediately
    let demote_ok = client
        .patch(format!("{}/api/v1/admin/users/{alice_id}", srv.base_url))
        .bearer_auth(&admin1_token)
        .json(&json!({ "role": "user", "adminPassword": "Password123!" }))
        .send()
        .await
        .unwrap();
    assert_eq!(demote_ok.status(), 200);

    let alice_after_demote = client
        .get(format!("{}/api/v1/admin/me", srv.base_url))
        .bearer_auth(&alice_token)
        .send()
        .await
        .unwrap();
    assert_eq!(alice_after_demote.status(), 401);

    // 4. Disable bob -> existing token AND fresh login immediately receive 403 ACCOUNT_DISABLED
    let disable_bob = client
        .patch(format!("{}/api/v1/admin/users/{bob_id}", srv.base_url))
        .bearer_auth(&admin1_token)
        .json(&json!({ "disabled": true, "disabledReason": "涉嫌滥用" }))
        .send()
        .await
        .unwrap();
    assert_eq!(disable_bob.status(), 200);
    let disable_bob_json: Value = disable_bob.json().await.unwrap();
    assert!(disable_bob_json["data"]["disabledAt"].is_string());
    assert_eq!(disable_bob_json["data"]["disabledReason"], "涉嫌滥用");

    let bob_existing = client
        .get(format!("{}/api/v1/user/me", srv.base_url))
        .bearer_auth(&bob_token)
        .send()
        .await
        .unwrap();
    assert_eq!(bob_existing.status(), 403);
    assert_eq!(
        bob_existing.json::<Value>().await.unwrap()["errorCode"],
        "ACCOUNT_DISABLED"
    );

    let bob_login = login_user(&client, &srv.base_url, "bob", "Password123!").await;
    assert_eq!(bob_login.status(), 403);
    assert_eq!(
        bob_login.json::<Value>().await.unwrap()["errorCode"],
        "ACCOUNT_DISABLED"
    );

    // Re-enable bob: old revoked token gets 401 SESSION_REVOKED; fresh login succeeds
    let enable_bob = client
        .patch(format!("{}/api/v1/admin/users/{bob_id}", srv.base_url))
        .bearer_auth(&admin1_token)
        .json(&json!({ "disabled": false }))
        .send()
        .await
        .unwrap();
    assert_eq!(enable_bob.status(), 200);

    let bob_old_token = client
        .get(format!("{}/api/v1/user/me", srv.base_url))
        .bearer_auth(&bob_token)
        .send()
        .await
        .unwrap();
    assert_eq!(bob_old_token.status(), 401);
    assert_eq!(
        bob_old_token.json::<Value>().await.unwrap()["errorCode"],
        "SESSION_REVOKED"
    );

    let bob_fresh_login = login_user(&client, &srv.base_url, "bob", "Password123!").await;
    assert_eq!(bob_fresh_login.status(), 200);
    let bob_token2 = bob_fresh_login.json::<Value>().await.unwrap()["data"]["token"]
        .as_str()
        .unwrap()
        .to_string();

    // 5. Reset password for bob -> kicks all sessions & accepts new password
    let reset_bad = client
        .post(format!(
            "{}/api/v1/admin/users/{bob_id}/reset-password",
            srv.base_url
        ))
        .bearer_auth(&admin1_token)
        .json(&json!({ "newPassword": "NewPassword456!", "adminPassword": "WrongPassword!" }))
        .send()
        .await
        .unwrap();
    assert_eq!(reset_bad.status(), 400);
    assert_eq!(
        reset_bad.json::<Value>().await.unwrap()["errorCode"],
        "INVALID_CREDENTIALS"
    );

    let reset_ok = client
        .post(format!(
            "{}/api/v1/admin/users/{bob_id}/reset-password",
            srv.base_url
        ))
        .bearer_auth(&admin1_token)
        .json(&json!({ "newPassword": "NewPassword456!", "adminPassword": "Password123!" }))
        .send()
        .await
        .unwrap();
    assert_eq!(reset_ok.status(), 200);
    let reset_json: Value = reset_ok.json().await.unwrap();
    assert_eq!(reset_json["data"]["updated"], true);
    assert!(reset_json["data"]["revokedSessions"].as_u64().unwrap() >= 1);

    let bob_after_reset = client
        .get(format!("{}/api/v1/user/me", srv.base_url))
        .bearer_auth(&bob_token2)
        .send()
        .await
        .unwrap();
    assert_eq!(bob_after_reset.status(), 401);

    let bob_new_login = login_user(&client, &srv.base_url, "bob", "NewPassword456!").await;
    assert_eq!(bob_new_login.status(), 200);
    let bob_token3 = bob_new_login.json::<Value>().await.unwrap()["data"]["token"]
        .as_str()
        .unwrap()
        .to_string();

    // Create a second active session for bob
    let bob_login_extra = login_user(&client, &srv.base_url, "bob", "NewPassword456!").await;
    assert_eq!(bob_login_extra.status(), 200);
    let bob_token4 = bob_login_extra.json::<Value>().await.unwrap()["data"]["token"]
        .as_str()
        .unwrap()
        .to_string();

    // 6. Session list + revoke one + revoke all
    let sess_list: Value = client
        .get(format!(
            "{}/api/v1/admin/users/{bob_id}/sessions",
            srv.base_url
        ))
        .bearer_auth(&admin1_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(sess_list["data"]["total"], 2);
    let first_sid = sess_list["data"]["items"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();

    let del_sess = client
        .delete(format!(
            "{}/api/v1/admin/sessions/{first_sid}",
            srv.base_url
        ))
        .bearer_auth(&admin1_token)
        .send()
        .await
        .unwrap();
    assert_eq!(del_sess.status(), 200);

    let revoke_all: Value = client
        .post(format!(
            "{}/api/v1/admin/users/{bob_id}/sessions/revoke-all",
            srv.base_url
        ))
        .bearer_auth(&admin1_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(revoke_all["data"]["revokedCount"], 1);

    // Both tokens are now revoked
    for tok in [&bob_token3, &bob_token4] {
        let chk = client
            .get(format!("{}/api/v1/user/me", srv.base_url))
            .bearer_auth(tok)
            .send()
            .await
            .unwrap();
        assert_eq!(chk.status(), 401);
    }

    // 7. Admin user deletion cascades and reclaims physical uploaded files
    let bob_login_upload = login_user(&client, &srv.base_url, "bob", "NewPassword456!").await;
    let bob_tok_up = bob_login_upload.json::<Value>().await.unwrap()["data"]["token"]
        .as_str()
        .unwrap()
        .to_string();

    let png = build_valid_png_bytes(64, 64);
    let boundary = "----AdminDeleteUploadBoundary";
    let body = build_multipart_body(boundary, Some("avatar"), "bob.png", "image/png", &png);
    let up_res: Value = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&bob_tok_up)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(body)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let uploaded_filename = up_res["data"]["filename"].as_str().unwrap().to_string();
    assert!(srv.upload_dir.join(&uploaded_filename).exists());

    let del_bob = client
        .delete(format!("{}/api/v1/admin/users/{bob_id}", srv.base_url))
        .bearer_auth(&admin1_token)
        .json(&json!({ "adminPassword": "Password123!" }))
        .send()
        .await
        .unwrap();
    assert_eq!(del_bob.status(), 200);
    assert!(!srv.upload_dir.join(&uploaded_filename).exists());

    // 8. CLI --grant-admin & --revoke-admin + LAST_ADMIN_PROTECTED test on file-backed DB
    let cli_db = srv.temp_dir.join("cli-admin.db");
    let cli_db_url = format!("sqlite://{}", cli_db.display());
    {
        let pool = db::init_db(&cli_db_url).await.unwrap();
        let now = db::utc_now_rfc3339();
        sqlx::query(
            r#"
            INSERT INTO users (id, username, email, password_hash, nickname, role, created_at, updated_at)
            VALUES ('u-cli-1', 'cliadmin', 'cli@example.com', 'hash', 'CLI', 'user', ?1, ?1)
            "#,
        )
        .bind(&now)
        .execute(&pool)
        .await
        .unwrap();
        pool.close().await;
    }

    ops::run_grant_admin_cli(&cli_db_url, "cliadmin")
        .await
        .expect("grant admin via CLI");
    // Revoking the sole active admin must fail with anti-lockout error
    let revoke_sole = ops::run_revoke_admin_cli(&cli_db_url, "cliadmin").await;
    assert!(
        revoke_sole.is_err(),
        "revoking last active admin via CLI must be blocked"
    );

    srv.shutdown().await;
}

#[tokio::test]
async fn test_admin_cms_xss_rejection_and_seed_non_resurrection() {
    let srv = TestServer::spawn_with("webdesk-admin-cms", |cfg, _| {
        cfg.admin_users = vec!["cmsadmin".to_string()];
    })
    .await;
    let client = build_http_client();
    let (admin_token, _, _) =
        register_user(&client, &srv.base_url, "cmsadmin", "cms@example.com").await;

    // 1. Create / update / list directory category
    let create_cat = client
        .post(format!(
            "{}/api/v1/admin/directory/categories",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .json(&json!({
            "id": "custom-tools",
            "name": "自建工具",
            "icon": "wrench",
            "sortOrder": 99
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(create_cat.status(), 200);
    assert_eq!(
        create_cat.json::<Value>().await.unwrap()["data"]["id"],
        "custom-tools"
    );

    // Reject javascript: icon on category
    let bad_cat = client
        .post(format!(
            "{}/api/v1/admin/directory/categories",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .json(&json!({
            "name": "Bad",
            "icon": "javascript:alert(1)"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_cat.status(), 400);

    // 2. Directory link CRUD + strict URL validation
    for unsafe_url in [
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "vbscript:msgbox(1)",
    ] {
        let bad_link = client
            .post(format!("{}/api/v1/admin/directory/links", srv.base_url))
            .bearer_auth(&admin_token)
            .json(&json!({
                "name": "XSS",
                "url": unsafe_url,
                "categoryId": "custom-tools"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(
            bad_link.status(),
            400,
            "unsafe link URL {unsafe_url} must be rejected"
        );
    }

    let create_link: Value = client
        .post(format!("{}/api/v1/admin/directory/links", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({
            "name": "Rust Docs",
            "url": "https://doc.rust-lang.org/",
            "description": "Official docs",
            "categoryId": "custom-tools",
            "bgColor": "#1e293b",
            "sortOrder": 1
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let link_id = create_link["data"]["id"].as_str().unwrap().to_string();

    let update_link = client
        .put(format!(
            "{}/api/v1/admin/directory/links/{link_id}",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .json(&json!({
            "name": "Rust Reference",
            "url": "https://doc.rust-lang.org/reference/",
            "categoryId": "custom-tools"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(update_link.status(), 200);

    // 3. Wallpapers CRUD + XSS validation
    let bad_wp = client
        .post(format!("{}/api/v1/admin/wallpapers", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({
            "category": "curated",
            "type": "image",
            "title": "Bad SVG Data",
            "url": "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_wp.status(), 400);

    let create_wp: Value = client
        .post(format!("{}/api/v1/admin/wallpapers", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({
            "category": "solid",
            "type": "gradient",
            "title": "Deep Ocean",
            "url": "linear-gradient(135deg, #0f172a, #1d4ed8)",
            "sortOrder": 5
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let wp_id = create_wp["data"]["id"].as_str().unwrap().to_string();

    let del_wp = client
        .delete(format!("{}/api/v1/admin/wallpapers/{wp_id}", srv.base_url))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap();
    assert_eq!(del_wp.status(), 200);

    // 4. Deleting ALL wallpapers/categories/links must NOT resurrect on restart (`seed_if_empty`)
    sqlx::query("DELETE FROM wallpapers")
        .execute(&srv.state.db)
        .await
        .unwrap();
    sqlx::query("DELETE FROM directory_links")
        .execute(&srv.state.db)
        .await
        .unwrap();
    sqlx::query("DELETE FROM directory_categories")
        .execute(&srv.state.db)
        .await
        .unwrap();

    seed::seed_if_needed_with_presets(&srv.state.db, &srv.state.presets)
        .await
        .expect("re-run seed_if_needed_with_presets");

    let wp_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM wallpapers")
        .fetch_one(&srv.state.db)
        .await
        .unwrap();
    let cat_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM directory_categories")
        .fetch_one(&srv.state.db)
        .await
        .unwrap();
    let link_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM directory_links")
        .fetch_one(&srv.state.db)
        .await
        .unwrap();
    assert_eq!(wp_count, 0, "wallpapers must not resurrect after CMS wipe");
    assert_eq!(
        cat_count, 0,
        "directory_categories must not resurrect after CMS wipe"
    );
    assert_eq!(
        link_count, 0,
        "directory_links must not resurrect after CMS wipe"
    );

    srv.shutdown().await;
}

#[tokio::test]
async fn test_admin_storage_settings_maintenance_backup_and_audit() {
    let srv = TestServer::spawn_with("webdesk-admin-ops", |cfg, temp_dir| {
        let db_file = temp_dir.join("data").join("webdesk.db");
        cfg.database_url = format!("sqlite://{}", db_file.display());
        cfg.admin_users = vec!["opsadmin".to_string()];
    })
    .await;
    let client = build_http_client();
    let (admin_token, _, admin_id) =
        register_user(&client, &srv.base_url, "opsadmin", "ops@example.com").await;

    // 1. Uploads list, delete, and GC
    let png = build_valid_png_bytes(32, 32);
    let boundary = "----AdminStorageBoundary";
    let body = build_multipart_body(boundary, Some("icon"), "test-icon.png", "image/png", &png);
    let up_res: Value = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&admin_token)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(body)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let upload_id = up_res["data"]["id"].as_str().unwrap().to_string();
    let upload_filename = up_res["data"]["filename"].as_str().unwrap().to_string();

    let uploads_list: Value = client
        .get(format!(
            "{}/api/v1/admin/uploads?userId={admin_id}",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(uploads_list["data"]["total"], 1);
    assert_eq!(uploads_list["data"]["items"][0]["username"], "opsadmin");

    let del_up = client
        .delete(format!("{}/api/v1/admin/uploads/{upload_id}", srv.base_url))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap();
    assert_eq!(del_up.status(), 200);
    assert!(!srv.upload_dir.join(&upload_filename).exists());

    // Insert a detached upload row + physical file to test GC
    let orphan_name = "orphan-gc-test.png";
    std::fs::write(srv.upload_dir.join(orphan_name), &png).unwrap();
    sqlx::query(
        r#"
        INSERT INTO uploads (id, user_id, purpose, filename, original_name, mime_type, size_bytes, created_at)
        VALUES ('up-orphan-1', NULL, 'icon', ?1, 'orphan.png', 'image/png', ?2, ?3)
        "#,
    )
    .bind(orphan_name)
    .bind(png.len() as i64)
    .bind(db::utc_now_rfc3339())
    .execute(&srv.state.db)
    .await
    .unwrap();

    let gc_res: Value = client
        .post(format!(
            "{}/api/v1/admin/maintenance/uploads-gc",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(gc_res["data"]["removedOrphanFiles"].as_u64().unwrap() >= 1);
    assert!(!srv.upload_dir.join(orphan_name).exists());

    // 2. Shares governance (metadata-only, active/expired filter, delete, purge)
    let now = Utc::now();
    let future = db::format_utc_rfc3339(now + ChronoDuration::hours(12));
    let past = db::format_utc_rfc3339(now - ChronoDuration::hours(2));
    let now_str = db::format_utc_rfc3339(now);
    sqlx::query(
        "INSERT INTO shares (code, value_json, size_bytes, expires_at, created_at, updated_at) VALUES ('ACTV01', '{\"secret\":\"private\"}', 20, ?1, ?2, ?2)",
    )
    .bind(&future)
    .bind(&now_str)
    .execute(&srv.state.db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO shares (code, value_json, size_bytes, expires_at, created_at, updated_at) VALUES ('EXPR01', '{\"secret\":\"old\"}', 16, ?1, ?2, ?2)",
    )
    .bind(&past)
    .bind(&now_str)
    .execute(&srv.state.db)
    .await
    .unwrap();

    let shares_res: Value = client
        .get(format!("{}/api/v1/admin/shares", srv.base_url))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(shares_res["data"]["total"], 2);
    assert!(shares_res["data"]["items"][0].get("valueJson").is_none());

    let purge_shares: Value = client
        .post(format!(
            "{}/api/v1/admin/shares/purge-expired",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(purge_shares["data"]["purgedCount"], 1);

    let del_share = client
        .delete(format!("{}/api/v1/admin/shares/ACTV01", srv.base_url))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap();
    assert_eq!(del_share.status(), 200);

    // 3. Cache stats & clear
    srv.state
        .mem_cache_set("test:l1:key".to_string(), json!({ "v": 1 }), 300)
        .await;
    db::cache_set(&srv.state.db, "test:l2:active", "{\"v\":2}", 300)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO cache_entries (cache_key, value_json, expires_at, updated_at) VALUES ('test:l2:exp', '{\"v\":3}', ?1, ?2)",
    )
    .bind(&past)
    .bind(&now_str)
    .execute(&srv.state.db)
    .await
    .unwrap();

    let cache_stats: Value = client
        .get(format!("{}/api/v1/admin/cache/stats", srv.base_url))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(cache_stats["data"]["l1"]["entries"].as_u64().unwrap() >= 1);
    assert_eq!(cache_stats["data"]["l2"]["totalEntries"], 2);
    assert_eq!(cache_stats["data"]["l2"]["expiredEntries"], 1);

    let clear_exp: Value = client
        .post(format!("{}/api/v1/admin/cache/clear", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({ "scope": "expired_l2" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(clear_exp["data"]["clearedL2Entries"], 1);

    let clear_all: Value = client
        .post(format!("{}/api/v1/admin/cache/clear", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({ "scope": "all" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(clear_all["data"]["clearedL1Entries"].as_u64().unwrap() >= 1);
    assert_eq!(clear_all["data"]["clearedL2Entries"], 1);

    // 4. Config inspection (redacted) + hot-reloadable settings
    let cfg_res: Value = client
        .get(format!("{}/api/v1/admin/config", srv.base_url))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(cfg_res["data"]["runtime"]["jwtSecretConfigured"], true);
    assert!(cfg_res["data"]["runtime"].get("jwtSecret").is_none());
    assert_eq!(
        cfg_res["data"]["settingSources"]["allowRegistration"],
        "env"
    );
    assert_eq!(cfg_res["data"]["settingSources"]["registrationMode"], "env");
    assert_eq!(cfg_res["data"]["settings"]["registrationMode"], "open");

    let patch_settings: Value = client
        .patch(format!("{}/api/v1/admin/settings", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({
            "allowRegistration": false,
            "shareRequireAuth": true,
            "maxUploadQuotaMb": 50,
            "maxUsers": 10
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        patch_settings["data"]["settings"]["allowRegistration"],
        false
    );
    assert_eq!(
        patch_settings["data"]["settings"]["registrationMode"],
        "closed"
    );
    assert_eq!(patch_settings["data"]["settings"]["shareRequireAuth"], true);
    assert_eq!(patch_settings["data"]["settings"]["maxUploadQuotaMb"], 50);
    assert_eq!(patch_settings["data"]["settings"]["maxUsers"], 10);
    assert_eq!(
        patch_settings["data"]["settingSources"]["allowRegistration"],
        "db"
    );
    assert_eq!(
        patch_settings["data"]["settingSources"]["registrationMode"],
        "db"
    );

    // Verify hot-reloaded settings actually take effect immediately!
    let blocked_reg = client
        .post(format!("{}/api/v1/auth/register", srv.base_url))
        .json(&json!({
            "username": "blockednew",
            "password": "Password123!"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(blocked_reg.status(), 403);
    assert_eq!(
        blocked_reg.json::<Value>().await.unwrap()["errorCode"],
        "REGISTRATION_DISABLED"
    );

    let blocked_share = client
        .post(format!("{}/api/v1/share", srv.base_url))
        .json(&json!({ "config": {} }))
        .send()
        .await
        .unwrap();
    assert_eq!(blocked_share.status(), 401);

    // 5. DB optimize
    let opt_res: Value = client
        .post(format!(
            "{}/api/v1/admin/maintenance/db-optimize",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(opt_res["data"]["walCheckpointed"], true);
    assert_eq!(opt_res["data"]["optimized"], true);

    // 6. Database backup export (requires sudo password + valid SQLite header + temp file cleaned up)
    let bad_backup = client
        .post(format!("{}/api/v1/admin/maintenance/backup", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({ "adminPassword": "WrongPassword!" }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_backup.status(), 400);

    let backup_res = client
        .post(format!("{}/api/v1/admin/maintenance/backup", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({ "adminPassword": "Password123!" }))
        .send()
        .await
        .unwrap();
    assert_eq!(backup_res.status(), 200);
    assert_eq!(
        backup_res
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok()),
        Some("application/octet-stream")
    );
    assert_eq!(
        backup_res
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("no-store")
    );
    let cd = backup_res
        .headers()
        .get(header::CONTENT_DISPOSITION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(cd.starts_with("attachment; filename=\"webdesk-backup-"));

    let backup_bytes = backup_res.bytes().await.unwrap();
    assert!(
        backup_bytes.starts_with(b"SQLite format 3\0"),
        "exported backup must be a valid SQLite database file"
    );

    let admin_tmp_dir = srv.temp_dir.join("data").join(".admin_tmp");
    let remaining_tmp: usize = std::fs::read_dir(&admin_tmp_dir)
        .map(|it| it.count())
        .unwrap_or(0);
    assert_eq!(
        remaining_tmp, 0,
        "temporary backup snapshot must be removed immediately after export"
    );

    // 7. Audit logs record all write actions and support filtering
    let audit_all: Value = client
        .get(format!(
            "{}/api/v1/admin/audit-logs?actor=opsadmin",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(audit_all["data"]["total"].as_i64().unwrap() >= 7);

    let audit_filtered: Value = client
        .get(format!(
            "{}/api/v1/admin/audit-logs?action=settings.update&targetType=system_settings",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(audit_filtered["data"]["total"], 1);
    assert_eq!(
        audit_filtered["data"]["items"][0]["action"],
        "settings.update"
    );

    let audit_upload_gc: Value = client
        .get(format!(
            "{}/api/v1/admin/audit-logs?action=maintenance.uploads_gc&targetType=upload",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(audit_upload_gc["data"]["total"], 1);

    let audit_share_purge: Value = client
        .get(format!(
            "{}/api/v1/admin/audit-logs?action=share.purge_expired&targetType=share",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(audit_share_purge["data"]["total"], 1);

    srv.shutdown().await;
}

#[tokio::test]
async fn test_admin_spa_static_hosting_and_security_headers() {
    let srv = TestServer::spawn_with("webdesk-admin-spa", |cfg, temp_dir| {
        let dist = temp_dir.join("dist");
        std::fs::create_dir_all(&dist).expect("create fake dist dir");
        std::fs::write(
            dist.join("index.html"),
            "<!doctype html><title>WebDesk Main</title>",
        )
        .expect("write index.html");
        std::fs::write(
            dist.join("admin.html"),
            "<!doctype html><title>WebDesk Admin</title>",
        )
        .expect("write admin.html");
        cfg.frontend_dist_dir = dist.to_string_lossy().to_string();
    })
    .await;
    let client = build_http_client();

    // Main SPA still serves index.html
    let main_res = client
        .get(format!("{}/", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(main_res.status(), 200);
    assert!(main_res.text().await.unwrap().contains("WebDesk Main"));

    // /admin, /admin/, /admin/users, /admin/audit-logs all serve admin.html with strict headers
    for path in ["/admin", "/admin/", "/admin/users", "/admin/audit-logs"] {
        let res = client
            .get(format!("{}{path}", srv.base_url))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), 200, "route {path} should return 200");
        assert_eq!(
            res.headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("no-store"),
            "route {path} must have Cache-Control: no-store"
        );
        assert_eq!(
            res.headers()
                .get("x-robots-tag")
                .and_then(|v| v.to_str().ok()),
            Some("noindex, nofollow"),
            "route {path} must have X-Robots-Tag: noindex, nofollow"
        );
        let csp = res
            .headers()
            .get(header::CONTENT_SECURITY_POLICY)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        assert!(
            csp.contains("script-src 'self'") && csp.contains("frame-ancestors 'none'"),
            "route {path} must enforce tightened Admin CSP, got: {csp}"
        );
        let body = res.text().await.unwrap();
        assert!(
            body.contains("WebDesk Admin"),
            "route {path} must serve admin.html"
        );
    }

    srv.shutdown().await;
}

#[tokio::test]
async fn test_auth_policy_three_state_switching_and_legacy_settings_compat() {
    let srv = TestServer::spawn_with("webdesk-auth-policy", |cfg, _| {
        cfg.admin_users = vec!["policyadmin".to_string()];
    })
    .await;
    let client = build_http_client();

    // 1. Default open mode: public GET /api/v1/auth/policy returns Cache-Control: no-store
    //    and never leaks maxUsers or user count.
    let policy_open_res = client
        .get(format!("{}/api/v1/auth/policy", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(policy_open_res.status(), 200);
    assert_eq!(
        policy_open_res
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("no-store")
    );
    let policy_open: Value = policy_open_res.json().await.unwrap();
    assert_eq!(policy_open["code"], 0);
    assert_eq!(policy_open["data"]["registrationMode"], "open");
    assert_eq!(policy_open["data"]["allowRegistration"], true);
    assert_eq!(policy_open["data"]["inviteCodeRequired"], false);
    assert!(policy_open["data"].get("maxUsers").is_none());
    assert!(policy_open["data"].get("userCount").is_none());

    let (admin_token, _, _) =
        register_user(&client, &srv.base_url, "policyadmin", "policy@example.com").await;

    // Generate an invite code to verify open mode does NOT consume invite codes
    let created_open_code: Value = client
        .post(format!("{}/api/v1/admin/invites", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({ "count": 1, "note": "open-mode-unused" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let unused_code = created_open_code["data"]["items"][0]["code"]
        .as_str()
        .unwrap()
        .to_string();

    let open_reg = client
        .post(format!("{}/api/v1/auth/register", srv.base_url))
        .json(&json!({
            "username": "openuser",
            "password": "Password123!",
            "inviteCode": unused_code
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(open_reg.status(), 200);

    // Code must remain available in open mode
    let invites_check: Value = client
        .get(format!(
            "{}/api/v1/admin/invites?status=available",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(invites_check["data"]["total"], 1);
    assert_eq!(invites_check["data"]["items"][0]["code"], unused_code);

    // 2. Switch to invite_only via registrationMode
    let to_invite: Value = client
        .patch(format!("{}/api/v1/admin/settings", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({ "registrationMode": "invite_only" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        to_invite["data"]["settings"]["registrationMode"],
        "invite_only"
    );
    assert_eq!(to_invite["data"]["settings"]["allowRegistration"], true);
    assert_eq!(
        to_invite["data"]["settingSources"]["registrationMode"],
        "db"
    );
    assert_eq!(
        to_invite["data"]["settingSources"]["allowRegistration"],
        "db"
    );

    let policy_invite: Value = client
        .get(format!("{}/api/v1/auth/policy", srv.base_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(policy_invite["data"]["registrationMode"], "invite_only");
    assert_eq!(policy_invite["data"]["allowRegistration"], true);
    assert_eq!(policy_invite["data"]["inviteCodeRequired"], true);

    // 3. Legacy allowRegistration=true while in invite_only preserves invite_only
    let legacy_keep_invite: Value = client
        .patch(format!("{}/api/v1/admin/settings", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({ "allowRegistration": true }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        legacy_keep_invite["data"]["settings"]["registrationMode"],
        "invite_only"
    );

    // 4. Legacy allowRegistration=false switches to closed
    let legacy_close: Value = client
        .patch(format!("{}/api/v1/admin/settings", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({ "allowRegistration": false }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        legacy_close["data"]["settings"]["registrationMode"],
        "closed"
    );
    assert_eq!(legacy_close["data"]["settings"]["allowRegistration"], false);

    let policy_closed: Value = client
        .get(format!("{}/api/v1/auth/policy", srv.base_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(policy_closed["data"]["registrationMode"], "closed");
    assert_eq!(policy_closed["data"]["allowRegistration"], false);
    assert_eq!(policy_closed["data"]["inviteCodeRequired"], false);

    // 5. Legacy allowRegistration=true from closed switches to open
    let legacy_reopen: Value = client
        .patch(format!("{}/api/v1/admin/settings", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({ "allowRegistration": true }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        legacy_reopen["data"]["settings"]["registrationMode"],
        "open"
    );
    assert_eq!(legacy_reopen["data"]["settings"]["allowRegistration"], true);

    // 6. When both registrationMode and allowRegistration are submitted, registrationMode wins
    let both_fields: Value = client
        .patch(format!("{}/api/v1/admin/settings", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({
            "registrationMode": "invite_only",
            "allowRegistration": false
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        both_fields["data"]["settings"]["registrationMode"],
        "invite_only"
    );
    assert_eq!(both_fields["data"]["settings"]["allowRegistration"], true);

    // 7. Verify legacy DB-only `runtime.allow_registration` (without `runtime.registration_mode`) loads properly
    sqlx::query("DELETE FROM system_settings WHERE key = 'runtime.registration_mode'")
        .execute(&srv.state.db)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE system_settings SET value_json = 'false' WHERE key = 'runtime.allow_registration'",
    )
    .execute(&srv.state.db)
    .await
    .unwrap();
    let loaded_legacy = db::load_runtime_settings(&srv.state.db, &srv.state.config)
        .await
        .unwrap();
    assert_eq!(
        loaded_legacy.registration_mode,
        webdesk_backend::config::RegistrationMode::Closed
    );
    assert!(!loaded_legacy.allow_registration);
    assert_eq!(loaded_legacy.registration_mode_source.as_str(), "db");

    srv.shutdown().await;
}

#[tokio::test]
async fn test_invite_only_registration_closed_guard_and_concurrent_single_use() {
    let srv = TestServer::spawn_with("webdesk-invite-register", |cfg, _| {
        cfg.admin_users = vec!["invadmin".to_string()];
    })
    .await;
    let client = build_http_client();

    let (admin_token, _, _) =
        register_user(&client, &srv.base_url, "invadmin", "invadmin@example.com").await;

    // Create 5 invite codes
    let created: Value = client
        .post(format!("{}/api/v1/admin/invites", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({ "count": 5, "expiresInHours": 24, "note": "reg-test" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let items = created["data"]["items"].as_array().unwrap();
    assert_eq!(items.len(), 5);
    let code_valid = items[0]["code"].as_str().unwrap().to_string();
    let id_revoke = items[1]["id"].as_str().unwrap().to_string();
    let code_revoked = items[1]["code"].as_str().unwrap().to_string();
    let id_expire = items[2]["id"].as_str().unwrap().to_string();
    let code_expired = items[2]["code"].as_str().unwrap().to_string();
    let code_race = items[3]["code"].as_str().unwrap().to_string();
    let code_closed = items[4]["code"].as_str().unwrap().to_string();

    // Revoke one code & backdate another to expired
    let rev_res = client
        .post(format!(
            "{}/api/v1/admin/invites/{id_revoke}/revoke",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap();
    assert_eq!(rev_res.status(), 200);

    let past = db::format_utc_rfc3339(Utc::now() - ChronoDuration::hours(2));
    sqlx::query("UPDATE invite_codes SET expires_at = ?1 WHERE id = ?2")
        .bind(&past)
        .bind(&id_expire)
        .execute(&srv.state.db)
        .await
        .unwrap();

    // Switch site to invite_only
    let switch_res = client
        .patch(format!("{}/api/v1/admin/settings", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({ "registrationMode": "invite_only" }))
        .send()
        .await
        .unwrap();
    assert_eq!(switch_res.status(), 200);

    // 1. Missing or blank inviteCode -> 400 INVITE_CODE_REQUIRED
    for payload in [
        json!({ "username": "no_code_1", "password": "Password123!" }),
        json!({ "username": "no_code_2", "password": "Password123!", "inviteCode": "   " }),
    ] {
        let res = client
            .post(format!("{}/api/v1/auth/register", srv.base_url))
            .json(&payload)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), 400);
        assert_eq!(
            res.json::<Value>().await.unwrap()["errorCode"],
            "INVITE_CODE_REQUIRED"
        );
    }

    // 2. Non-existent, expired, and revoked codes -> 400 INVITE_CODE_INVALID
    for bad_code in ["WD-XXXX-YYYY-ZZZZ", &code_expired, &code_revoked] {
        let res = client
            .post(format!("{}/api/v1/auth/register", srv.base_url))
            .json(&json!({
                "username": "bad_code_user",
                "password": "Password123!",
                "inviteCode": bad_code
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), 400, "code {bad_code} should fail with 400");
        assert_eq!(
            res.json::<Value>().await.unwrap()["errorCode"],
            "INVITE_CODE_INVALID"
        );
    }

    // 3. Valid code with lowercase & extra whitespace tolerance -> 200 OK & binds user
    let noisy_valid_code = format!(
        "  {}  ",
        code_valid.to_ascii_lowercase().replace('-', " - ")
    );
    let ok_reg = client
        .post(format!("{}/api/v1/auth/register", srv.base_url))
        .json(&json!({
            "username": "invited_alice",
            "password": "Password123!",
            "inviteCode": noisy_valid_code
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(ok_reg.status(), 200);
    let ok_body: Value = ok_reg.json().await.unwrap();
    let alice_id = ok_body["data"]["user"]["id"].as_str().unwrap().to_string();

    // Verify invite code is bound to invited_alice
    let used_list: Value = client
        .get(format!(
            "{}/api/v1/admin/invites?status=used&q=invited_alice",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(used_list["data"]["total"], 1);
    assert_eq!(used_list["data"]["items"][0]["code"], code_valid);
    assert_eq!(used_list["data"]["items"][0]["status"], "used");
    assert_eq!(used_list["data"]["items"][0]["usedByUserId"], alice_id);
    assert_eq!(
        used_list["data"]["items"][0]["usedByUsername"],
        "invited_alice"
    );
    assert!(used_list["data"]["items"][0]["usedAt"].is_string());

    // 4. Reusing already-used code -> 400 INVITE_CODE_INVALID
    let reuse_res = client
        .post(format!("{}/api/v1/auth/register", srv.base_url))
        .json(&json!({
            "username": "invited_bob",
            "password": "Password123!",
            "inviteCode": code_valid
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(reuse_res.status(), 400);
    assert_eq!(
        reuse_res.json::<Value>().await.unwrap()["errorCode"],
        "INVITE_CODE_INVALID"
    );

    // 5. Concurrent double-spend race: 6 simultaneous registrations with the exact same valid code
    //    must let strictly 1 succeed and reject the other 5 with INVITE_CODE_INVALID.
    let mut race_tasks = Vec::new();
    for idx in 0..6 {
        let c = client.clone();
        let url = format!("{}/api/v1/auth/register", srv.base_url);
        let code_clone = code_race.clone();
        race_tasks.push(tokio::spawn(async move {
            let res = c
                .post(url)
                .json(&json!({
                    "username": format!("race_user_{idx}"),
                    "password": "Password123!",
                    "inviteCode": code_clone
                }))
                .send()
                .await
                .unwrap();
            let status = res.status().as_u16();
            let body: Value = res.json().await.unwrap();
            (status, body)
        }));
    }

    let mut successes = 0usize;
    let mut invalid_rejects = 0usize;
    for handle in race_tasks {
        let (status, body) = handle.await.unwrap();
        if status == 200 {
            successes += 1;
        } else {
            assert_eq!(status, 400);
            assert_eq!(body["errorCode"], "INVITE_CODE_INVALID");
            invalid_rejects += 1;
        }
    }
    assert_eq!(
        successes, 1,
        "exactly one concurrent registration may win the invite code"
    );
    assert_eq!(invalid_rejects, 5);

    let race_user_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE username LIKE 'race_user_%'")
            .fetch_one(&srv.state.db)
            .await
            .unwrap();
    assert_eq!(race_user_count, 1);

    // 6. Closed mode rejects even a valid unused invite code with 403 REGISTRATION_DISABLED
    //    and MUST NOT consume that invite code!
    let close_res = client
        .patch(format!("{}/api/v1/admin/settings", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({ "registrationMode": "closed" }))
        .send()
        .await
        .unwrap();
    assert_eq!(close_res.status(), 200);

    let closed_attempt = client
        .post(format!("{}/api/v1/auth/register", srv.base_url))
        .json(&json!({
            "username": "closed_user",
            "password": "Password123!",
            "inviteCode": code_closed
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(closed_attempt.status(), 403);
    assert_eq!(
        closed_attempt.json::<Value>().await.unwrap()["errorCode"],
        "REGISTRATION_DISABLED"
    );

    let still_avail: Value = client
        .get(format!(
            "{}/api/v1/admin/invites?status=available&q={code_closed}",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(still_avail["data"]["total"], 1);
    assert_eq!(still_avail["data"]["items"][0]["status"], "available");
    assert!(still_avail["data"]["items"][0]["usedAt"].is_null());

    srv.shutdown().await;
}

#[tokio::test]
async fn test_admin_invite_codes_management_validation_purge_overview_and_audit() {
    let srv = TestServer::spawn_with("webdesk-admin-invites", |cfg, _| {
        cfg.admin_users = vec!["codeadmin".to_string()];
    })
    .await;
    let client = build_http_client();

    let (admin_token, _, admin_id) =
        register_user(&client, &srv.base_url, "codeadmin", "codeadmin@example.com").await;

    // 1. Input validation boundaries (count 1..=50, expiresInHours 1..=87600, note <= 120 chars)
    for bad_payload in [
        json!({ "count": 0 }),
        json!({ "count": 51 }),
        json!({ "count": 1, "expiresInHours": 0 }),
        json!({ "count": 1, "expiresInHours": 87_601 }),
        json!({ "count": 1, "note": "x".repeat(121) }),
    ] {
        let res = client
            .post(format!("{}/api/v1/admin/invites", srv.base_url))
            .bearer_auth(&admin_token)
            .json(&bad_payload)
            .send()
            .await
            .unwrap();
        assert_eq!(
            res.status(),
            400,
            "payload {bad_payload} must fail validation"
        );
        assert_eq!(
            res.json::<Value>().await.unwrap()["errorCode"],
            "VALIDATION_FAILED"
        );
    }

    // 2. Batch create 4 timed codes + 1 permanent code
    let batch_res: Value = client
        .post(format!("{}/api/v1/admin/invites", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({
            "count": 4,
            "expiresInHours": 48,
            "note": "Beta Wave"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let batch_items = batch_res["data"]["items"].as_array().unwrap();
    assert_eq!(batch_items.len(), 4);
    for item in batch_items {
        let code = item["code"].as_str().unwrap();
        assert_eq!(code.len(), 17);
        assert!(code.starts_with("WD-"));
        assert_eq!(item["status"], "available");
        assert_eq!(item["note"], "Beta Wave");
        assert_eq!(item["createdByUserId"], admin_id);
        assert_eq!(item["createdByUsername"], "codeadmin");
        assert!(item["expiresAt"].is_string());
    }

    let perm_res: Value = client
        .post(format!("{}/api/v1/admin/invites", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({ "note": "VIP Permanent" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let perm_item = &perm_res["data"]["items"][0];
    assert!(perm_item["expiresAt"].is_null());
    let perm_id = perm_item["id"].as_str().unwrap().to_string();

    let id_to_use = batch_items[0]["id"].as_str().unwrap().to_string();
    let code_to_use = batch_items[0]["code"].as_str().unwrap().to_string();
    let id_to_revoke = batch_items[1]["id"].as_str().unwrap().to_string();
    let id_to_expire = batch_items[2]["id"].as_str().unwrap().to_string();
    let id_to_delete = batch_items[3]["id"].as_str().unwrap().to_string();

    // Use one code via invite_only registration
    client
        .patch(format!("{}/api/v1/admin/settings", srv.base_url))
        .bearer_auth(&admin_token)
        .json(&json!({ "registrationMode": "invite_only" }))
        .send()
        .await
        .unwrap();
    let use_reg = client
        .post(format!("{}/api/v1/auth/register", srv.base_url))
        .json(&json!({
            "username": "wave_member",
            "password": "Password123!",
            "inviteCode": code_to_use
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(use_reg.status(), 200);

    // Revoke one available code; verify revoking used/revoked/expired fails with 409
    let revoke_ok = client
        .post(format!(
            "{}/api/v1/admin/invites/{id_to_revoke}/revoke",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap();
    assert_eq!(revoke_ok.status(), 200);
    let revoke_body: Value = revoke_ok.json().await.unwrap();
    assert_eq!(revoke_body["data"]["item"]["status"], "revoked");
    assert_eq!(
        revoke_body["data"]["item"]["revokedByUsername"],
        "codeadmin"
    );
    assert!(revoke_body["data"]["item"]["revokedAt"].is_string());

    let past = db::format_utc_rfc3339(Utc::now() - ChronoDuration::hours(1));
    sqlx::query("UPDATE invite_codes SET expires_at = ?1 WHERE id = ?2")
        .bind(&past)
        .bind(&id_to_expire)
        .execute(&srv.state.db)
        .await
        .unwrap();

    for non_revocable in [&id_to_use, &id_to_revoke, &id_to_expire] {
        let conflict_res = client
            .post(format!(
                "{}/api/v1/admin/invites/{non_revocable}/revoke",
                srv.base_url
            ))
            .bearer_auth(&admin_token)
            .send()
            .await
            .unwrap();
        assert_eq!(conflict_res.status(), 409);
    }

    // 3. Summary, status filters, search, and overview counts
    let list_all: Value = client
        .get(format!("{}/api/v1/admin/invites?status=all", srv.base_url))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(list_all["data"]["total"], 5);
    assert_eq!(list_all["data"]["summary"]["total"], 5);
    assert_eq!(list_all["data"]["summary"]["available"], 2);
    assert_eq!(list_all["data"]["summary"]["used"], 1);
    assert_eq!(list_all["data"]["summary"]["expired"], 1);
    assert_eq!(list_all["data"]["summary"]["revoked"], 1);

    for (st, expected) in [
        ("available", 2),
        ("used", 1),
        ("expired", 1),
        ("revoked", 1),
    ] {
        let filtered: Value = client
            .get(format!("{}/api/v1/admin/invites?status={st}", srv.base_url))
            .bearer_auth(&admin_token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(filtered["data"]["total"], expected);
    }

    let bad_status = client
        .get(format!("{}/api/v1/admin/invites?status=nope", srv.base_url))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap();
    assert_eq!(bad_status.status(), 400);

    let search_note: Value = client
        .get(format!("{}/api/v1/admin/invites?q=VIP", srv.base_url))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(search_note["data"]["total"], 1);
    assert_eq!(search_note["data"]["items"][0]["id"], perm_id);

    let ov: Value = client
        .get(format!("{}/api/v1/admin/overview", srv.base_url))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(ov["data"]["counts"]["invitesTotal"], 5);
    assert_eq!(ov["data"]["counts"]["invitesAvailable"], 2);

    // 4. Purge inactive removes expired + revoked unused invites, keeps available & used
    let purge_res: Value = client
        .post(format!(
            "{}/api/v1/admin/invites/purge-inactive",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(purge_res["data"]["purgedCount"], 2);

    let after_purge: Value = client
        .get(format!("{}/api/v1/admin/invites", srv.base_url))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(after_purge["data"]["summary"]["total"], 3);
    assert_eq!(after_purge["data"]["summary"]["available"], 2);
    assert_eq!(after_purge["data"]["summary"]["used"], 1);
    assert_eq!(after_purge["data"]["summary"]["expired"], 0);
    assert_eq!(after_purge["data"]["summary"]["revoked"], 0);

    // 5. Delete single invite code
    let del_res: Value = client
        .delete(format!(
            "{}/api/v1/admin/invites/{id_to_delete}",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(del_res["data"]["deleted"], true);
    assert_eq!(del_res["data"]["id"], id_to_delete);

    let del_again = client
        .delete(format!(
            "{}/api/v1/admin/invites/{id_to_delete}",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap();
    assert_eq!(del_again.status(), 404);

    // 6. Audit logs record all invite operations with targetType == "invite"
    let audit_invites: Value = client
        .get(format!(
            "{}/api/v1/admin/audit-logs?targetType=invite&pageSize=20",
            srv.base_url
        ))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let audit_actions: Vec<String> = audit_invites["data"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|it| it["action"].as_str().unwrap().to_string())
        .collect();
    assert!(audit_actions.contains(&"invite.create".to_string()));
    assert!(audit_actions.contains(&"invite.revoke".to_string()));
    assert!(audit_actions.contains(&"invite.purge_inactive".to_string()));
    assert!(audit_actions.contains(&"invite.delete".to_string()));

    srv.shutdown().await;
}
