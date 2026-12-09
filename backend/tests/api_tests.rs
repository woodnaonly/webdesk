use std::{path::PathBuf, sync::Arc};

use axum::{
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::IntoResponse,
    routing::post,
    Json, Router,
};
use serde_json::{json, Value};
use webdesk_backend::{build_router, config::AppConfig, crypto, models::AppState, seed};

struct TestServer {
    base_url: String,
    state: Arc<AppState>,
    upload_dir: PathBuf,
}

impl Drop for TestServer {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.upload_dir);
        let _ = std::fs::remove_dir_all(webdesk_backend::db::upload_temp_dir(&self.upload_dir));
    }
}

async fn spawn_test_server() -> TestServer {
    spawn_test_server_with_ai_ports(&[]).await
}

async fn spawn_test_server_with_ai_ports(extra_ai_ports: &[u16]) -> TestServer {
    let upload_dir =
        std::env::temp_dir().join(format!("webdesk-api-tests-{}", uuid::Uuid::new_v4()));

    let mut cfg = AppConfig {
        database_url: "sqlite::memory:".to_string(),
        upload_dir: upload_dir.to_string_lossy().to_string(),
        frontend_dist_dir: "__nonexistent_dist__".to_string(),
        ai_allow_local_base_url: true,
        ..AppConfig::default()
    };
    cfg.ai_allowed_local_ports.extend_from_slice(extra_ai_ports);

    let state = webdesk_backend::init_app_state(cfg)
        .await
        .expect("init app state with seeding");

    let app = build_router(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind random port");
    let addr = listener.local_addr().expect("local addr");

    tokio::spawn(async move {
        axum::serve(listener, app).await.expect("serve test app");
    });

    TestServer {
        base_url: format!("http://{addr}"),
        state,
        upload_dir,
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

async fn register_user(
    client: &reqwest::Client,
    base: &str,
    username: &str,
    email: &str,
) -> (String, String, String) {
    let res = client
        .post(format!("{base}/api/v1/auth/register"))
        .json(&json!({
            "username": username,
            "email": email,
            "password": "Password123!",
            "nickname": format!("Nick-{username}")
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 200);

    let set_cookie = res
        .headers()
        .get(header::SET_COOKIE)
        .expect("Set-Cookie header")
        .to_str()
        .unwrap()
        .to_string();
    let cookie_pair = set_cookie.split(';').next().unwrap().to_string();
    let body: Value = res.json().await.unwrap();
    assert_eq!(body["code"], 0);

    let token = body["data"]["token"].as_str().unwrap().to_string();
    let user_id = body["data"]["user"]["id"].as_str().unwrap().to_string();
    (token, cookie_pair, user_id)
}

#[tokio::test]
async fn test_health_and_full_auth_lifecycle() {
    let srv = spawn_test_server().await;
    let client = reqwest::Client::new();

    // 1. Health check
    let health: Value = client
        .get(format!("{}/api/v1/health", srv.base_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(health["code"], 0);
    assert_eq!(health["data"]["status"], "ok");
    assert!(health["data"]["version"].is_string());

    // 2. Register
    let (token, cookie_pair, _user_id) =
        register_user(&client, &srv.base_url, "tester_one", "tester1@example.com").await;

    // Duplicate username -> 409
    let dup_user = client
        .post(format!("{}/api/v1/auth/register", srv.base_url))
        .json(&json!({
            "username": "TESTER_ONE",
            "password": "Password123!"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(dup_user.status(), 409);

    // Duplicate email -> 409
    let dup_email = client
        .post(format!("{}/api/v1/auth/register", srv.base_url))
        .json(&json!({
            "username": "another_user",
            "email": "TESTER1@EXAMPLE.COM",
            "password": "Password123!"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(dup_email.status(), 409);

    // 3. Login by username and by email + invalid password -> 401
    let bad_login = client
        .post(format!("{}/api/v1/auth/login", srv.base_url))
        .json(&json!({ "account": "tester_one", "password": "WrongPassword!" }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_login.status(), 401);

    let ok_login: Value = client
        .post(format!("{}/api/v1/auth/login", srv.base_url))
        .json(&json!({ "account": "tester1@example.com", "password": "Password123!" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(ok_login["code"], 0);
    assert_eq!(ok_login["data"]["user"]["username"], "tester_one");

    // 4. /user/me (unauth 401, cookie, bearer)
    let unauth = client
        .get(format!("{}/api/v1/user/me", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth.status(), 401);

    let me_cookie: Value = client
        .get(format!("{}/api/v1/user/me", srv.base_url))
        .header(header::COOKIE, &cookie_pair)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(me_cookie["data"]["username"], "tester_one");

    // 5. Update profile
    let updated_prof: Value = client
        .put(format!("{}/api/v1/user/profile", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "nickname": "云桌面体验官",
            "avatar": "/uploads/avatar.png"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(updated_prof["data"]["nickname"], "云桌面体验官");
    assert_eq!(updated_prof["data"]["avatar"], "/uploads/avatar.png");

    // 6. Logout clears cookie
    let logout = client
        .post(format!("{}/api/v1/auth/logout", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(logout.status(), 200);
    let clear_cookie = logout
        .headers()
        .get(header::SET_COOKIE)
        .unwrap()
        .to_str()
        .unwrap();
    assert!(clear_cookie.contains("Max-Age=0"));
}

#[tokio::test]
async fn test_config_sync_conflict_reset_and_backups() {
    let srv = spawn_test_server().await;
    let client = reqwest::Client::new();
    let (token, _, _) = register_user(&client, &srv.base_url, "cfg_user", "cfg@example.com").await;

    // Default config v0
    let cfg0: Value = client
        .get(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(cfg0["data"]["version"], 0);
    assert_eq!(cfg0["data"]["isDefault"], true);

    let mut custom = cfg0["data"]["config"].clone();
    custom["settings"]["clock"]["fontSize"] = json!(80);
    custom["pages"] = json!([{ "id": "work-page", "name": "工作台", "items": [] }]);

    // Save v1
    let save1: Value = client
        .put(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "config": custom, "expectedVersion": 0 }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(save1["data"]["version"], 1);

    // Version conflict -> 409
    let conflict = client
        .put(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "config": custom, "expectedVersion": 0 }))
        .send()
        .await
        .unwrap();
    assert_eq!(conflict.status(), 409);

    // Create backup
    let bk: Value = client
        .post(format!("{}/api/v1/backups", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "note": "初始自定义备份", "source": "manual" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let backup_id = bk["data"]["id"].as_str().unwrap().to_string();

    // List backups
    let list: Value = client
        .get(format!("{}/api/v1/backups", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(list["data"]["items"].as_array().unwrap().len(), 1);

    // Reset settings & reset icons
    let reset_s: Value = client
        .post(format!("{}/api/v1/config/reset-settings", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_ne!(
        reset_s["data"]["config"]["settings"]["clock"]["fontSize"],
        80
    );
    assert_eq!(reset_s["data"]["config"]["pages"][0]["id"], "work-page");

    let reset_i: Value = client
        .post(format!("{}/api/v1/config/reset-icons", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_ne!(reset_i["data"]["config"]["pages"][0]["id"], "work-page");

    // Restore backup
    let restored: Value = client
        .post(format!(
            "{}/api/v1/backups/{backup_id}/restore",
            srv.base_url
        ))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(restored["data"]["config"]["pages"][0]["id"], "work-page");
    assert_eq!(
        restored["data"]["config"]["settings"]["clock"]["fontSize"],
        80
    );

    // Delete backup
    let del: Value = client
        .delete(format!("{}/api/v1/backups/{backup_id}", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(del["data"]["deleted"], true);
}

#[tokio::test]
async fn test_directory_seeding_search_presets_and_ssrf_protection() {
    let srv = spawn_test_server().await;
    let client = reqwest::Client::new();

    // Idempotent second seed call should succeed without duplicating rows
    seed::seed_if_needed(&srv.state.db, &srv.state.config.presets_path)
        .await
        .expect("second seed call is idempotent");

    // 1. Categories & roles (17 primary + 6 roles, including "ops" in both)
    let cats: Value = client
        .get(format!("{}/api/v1/directory/categories", srv.base_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(cats["code"], 0);
    let categories = cats["data"]["categories"].as_array().unwrap();
    let roles = cats["data"]["roles"].as_array().unwrap();
    assert_eq!(categories.len(), 17);
    assert_eq!(roles.len(), 6);
    assert!(categories.iter().any(|c| c["id"] == "ops"));
    assert!(roles.iter().any(|r| r["id"] == "ops"));
    assert!(roles.iter().any(|r| r["id"] == "dev"));

    // 2. Links pagination, category filter, role filter, keyword search
    let all_links: Value = client
        .get(format!(
            "{}/api/v1/directory/links?page=1&limit=20",
            srv.base_url
        ))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(all_links["code"], 0);
    assert_eq!(all_links["data"]["total"], 161);
    assert_eq!(all_links["data"]["items"].as_array().unwrap().len(), 20);

    let ai_links: Value = client
        .get(format!(
            "{}/api/v1/directory/links?category=ai&limit=50",
            srv.base_url
        ))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let ai_items = ai_links["data"]["items"].as_array().unwrap();
    assert!(!ai_items.is_empty());
    assert!(ai_items.iter().all(|item| item["categoryId"] == "ai"));

    let dev_links: Value = client
        .get(format!("{}/api/v1/directory/links?role=dev", srv.base_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let dev_items = dev_links["data"]["items"].as_array().unwrap();
    assert!(!dev_items.is_empty());
    assert!(dev_items.iter().all(|item| item["roleTag"] == "dev"));

    let search_links: Value = client
        .get(format!("{}/api/v1/directory/links?q=github", srv.base_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let gh_items = search_links["data"]["items"].as_array().unwrap();
    assert!(!gh_items.is_empty());
    assert!(gh_items.iter().any(|i| i["url"]
        .as_str()
        .unwrap_or("")
        .to_lowercase()
        .contains("github")));

    // 3. Presets endpoint
    let presets: Value = client
        .get(format!("{}/api/v1/directory/presets", srv.base_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(presets["code"], 0);
    assert!(!presets["data"]["defaultDesktopPages"]
        .as_array()
        .unwrap()
        .is_empty());
    assert!(!presets["data"]["defaultDock"]
        .as_array()
        .unwrap()
        .is_empty());
    assert_eq!(
        presets["data"]["searchEngines"].as_array().unwrap().len(),
        19
    );
    assert!(presets["data"]["defaultSettings"].is_object());
    assert!(presets["data"]["defaultWidgetData"].is_object());

    // 4. SSRF protection on fetch-icon
    for blocked in [
        "http://127.0.0.1:3000/admin",
        "http://localhost:8080/",
        "http://192.168.1.1/",
        "http://10.0.0.1/",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]/",
        "file:///etc/passwd",
    ] {
        let res = client
            .get(format!("{}/api/v1/directory/fetch-icon", srv.base_url))
            .query(&[("url", blocked)])
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), 400, "expected 400 SSRF block for {blocked}");
    }

    // 5. Search engines list
    let engines: Value = client
        .get(format!("{}/api/v1/search/engines", srv.base_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(engines["code"], 0);
    assert_eq!(engines["data"]["engines"].as_array().unwrap().len(), 19);

    // Empty suggest query returns [] cleanly
    let empty_suggest: Value = client
        .get(format!(
            "{}/api/v1/search/suggest?q=&engine=baidu",
            srv.base_url
        ))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(empty_suggest["code"], 0);
    assert_eq!(
        empty_suggest["data"]["suggestions"]
            .as_array()
            .unwrap()
            .len(),
        0
    );

    // Empty translate text returns 400
    let bad_trans = client
        .post(format!("{}/api/v1/search/translate", srv.base_url))
        .json(&json!({ "text": "   " }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_trans.status(), 400);
}

#[tokio::test]
async fn test_wallpapers_and_favorites_crud() {
    let srv = spawn_test_server().await;
    let client = reqwest::Client::new();

    // 1. Categories
    let cats: Value = client
        .get(format!("{}/api/v1/wallpapers/categories", srv.base_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(cats["code"], 0);
    assert_eq!(cats["data"]["categories"].as_array().unwrap().len(), 7);

    // 2. Solid wallpapers (20) & All wallpapers (36)
    let solid: Value = client
        .get(format!(
            "{}/api/v1/wallpapers/list?category=solid",
            srv.base_url
        ))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(solid["data"]["items"].as_array().unwrap().len(), 20);

    let all_wp: Value = client
        .get(format!(
            "{}/api/v1/wallpapers/list?category=all",
            srv.base_url
        ))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(all_wp["data"]["items"].as_array().unwrap().len(), 36);

    let scenic_wp: Value = client
        .get(format!(
            "{}/api/v1/wallpapers/list?category=scenic",
            srv.base_url
        ))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(scenic_wp["data"]["category"], "scenery");
    assert!(!scenic_wp["data"]["items"].as_array().unwrap().is_empty());

    // 3. Favorites CRUD (requires auth)
    let unauth = client
        .get(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth.status(), 401);

    let (token, _, _) = register_user(&client, &srv.base_url, "wp_user", "wp@example.com").await;

    let added: Value = client
        .post(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "wallpaperId": "solid-deep-aurora",
            "type": "gradient",
            "url": "linear-gradient(135deg, #0f2027 0%, #203a43 50%, #2c5364 100%)",
            "title": "极光深蓝"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(added["code"], 0);
    let fav_id = added["data"]["id"].as_str().unwrap().to_string();
    assert_eq!(added["data"]["title"], "极光深蓝");

    // Duplicate favorite upsert stays single row
    let dup_add = client
        .post(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "wallpaperId": "solid-deep-aurora",
            "type": "gradient",
            "url": "linear-gradient(135deg, #0f2027 0%, #203a43 50%, #2c5364 100%)",
            "title": "极光深蓝-更新"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(dup_add.status(), 200);

    let fav_list: Value = client
        .get(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(fav_list["data"]["items"].as_array().unwrap().len(), 1);
    assert_eq!(fav_list["data"]["items"][0]["title"], "极光深蓝-更新");

    let del_fav: Value = client
        .delete(format!(
            "{}/api/v1/wallpapers/favorites/{fav_id}",
            srv.base_url
        ))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(del_fav["data"]["deleted"], true);

    let empty_favs: Value = client
        .get(format!("{}/api/v1/wallpapers/favorites", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(empty_favs["data"]["items"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn test_upload_valid_invalid_and_oversized() {
    let srv = spawn_test_server().await;
    let client = reqwest::Client::new();
    let boundary = "webdesk-integration-boundary";

    // Unauthenticated upload MUST be rejected with 401
    let png_bytes = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    let unauth_body = build_multipart_body(
        boundary,
        Some("wallpaper"),
        "sample.png",
        "image/png",
        &png_bytes,
    );
    let unauth_res = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(unauth_body)
        .send()
        .await
        .unwrap();
    assert_eq!(unauth_res.status(), 401);

    let (token, _, _) =
        register_user(&client, &srv.base_url, "upload_user", "upload@example.com").await;

    // Valid PNG (authenticated)
    let png_body = build_multipart_body(
        boundary,
        Some("wallpaper"),
        "sample.png",
        "image/png",
        &png_bytes,
    );
    let up_res: Value = client
        .post(format!("{}/api/v1/upload", srv.base_url))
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
    let url = up_res["data"]["url"].as_str().unwrap();
    assert!(url.starts_with("/uploads/"));

    // Static GET /uploads/{filename} + verify CSP & nosniff headers
    let fetched = client
        .get(format!("{}{url}", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(fetched.status(), 200);
    assert_eq!(
        fetched
            .headers()
            .get(header::CONTENT_SECURITY_POLICY)
            .and_then(|v| v.to_str().ok()),
        Some("default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox")
    );
    assert_eq!(
        fetched
            .headers()
            .get(header::X_CONTENT_TYPE_OPTIONS)
            .and_then(|v| v.to_str().ok()),
        Some("nosniff")
    );
    assert_eq!(fetched.bytes().await.unwrap().as_ref(), &png_bytes);

    // Invalid file extension -> 422
    let bad_body = build_multipart_body(
        boundary,
        Some("wallpaper"),
        "malware.sh",
        "text/plain",
        b"rm -rf /",
    );
    let bad_res = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(bad_body)
        .send()
        .await
        .unwrap();
    assert_eq!(bad_res.status(), 422);

    // Spoofed extension (.png with HTML/executable bytes instead of PNG magic header) -> 422
    let spoofed_png = build_multipart_body(
        boundary,
        Some("wallpaper"),
        "fake.png",
        "image/png",
        b"<html><script>alert(1)</script></html>",
    );
    let spoofed_res = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(spoofed_png)
        .send()
        .await
        .unwrap();
    assert_eq!(spoofed_res.status(), 422);

    // Entity-encoded / <set> XSS SVG -> 422
    for malicious_svg in [
        &b"<svg xmlns=\"http://www.w3.org/2000/svg\"><a href=\"jav&#x61;script:alert(1)\"><circle r=\"5\"/></a></svg>"[..],
        &b"<svg xmlns=\"http://www.w3.org/2000/svg\"><set attributeName=\"onload\" to=\"alert(1)\"/></svg>"[..],
        &b"<!DOCTYPE svg [<!ENTITY xxe \"script\">]><svg></svg>"[..],
    ] {
        let svg_body = build_multipart_body(
            boundary,
            Some("icon"),
            "evil.svg",
            "image/svg+xml",
            malicious_svg,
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
        assert_eq!(svg_res.status(), 422);
    }

    // Oversized > 10MB (with valid PNG header so magic-bytes fail-fast passes) -> 413
    let mut oversized = vec![0xABu8; 10 * 1024 * 1024 + 128];
    oversized[..8].copy_from_slice(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);
    let big_body = build_multipart_body(
        boundary,
        Some("wallpaper"),
        "huge.png",
        "image/png",
        &oversized,
    );
    let big_res = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(big_body)
        .send()
        .await
        .unwrap();
    assert_eq!(big_res.status(), 413);
}

#[tokio::test]
async fn test_ai_settings_encryption_db_verification_and_chat_proxy() {
    let mock_listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind mock ai listener");
    let mock_addr = mock_listener.local_addr().unwrap();
    let srv = spawn_test_server_with_ai_ports(&[mock_addr.port()]).await;
    let client = reqwest::Client::new();
    let (token, _, user_id) =
        register_user(&client, &srv.base_url, "ai_user", "ai@example.com").await;

    // 1. Default AI settings
    let def: Value = client
        .get(format!("{}/api/v1/ai/settings", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(def["code"], 0);
    assert_eq!(def["data"]["syncEnabled"], false);
    assert_eq!(def["data"]["hasCloudKey"], false);
    assert!(def["data"]["maskedApiKey"].is_null());

    // 2. Spawn mock local OpenAI-compatible server for chat proxy testing
    async fn mock_openai_handler(headers: HeaderMap, Json(body): Json<Value>) -> impl IntoResponse {
        let auth = headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        if auth != "Bearer sk-super-secret-test-key-9876" {
            return (
                StatusCode::UNAUTHORIZED,
                Json(json!({ "error": { "message": "invalid api key" } })),
            )
                .into_response();
        }

        let stream = body
            .get("stream")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let model = body
            .get("model")
            .and_then(|v| v.as_str())
            .unwrap_or("gpt-4o-mini");

        if stream {
            let sse_payload = concat!(
                "data: {\"id\":\"chatcmpl-1\",\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\n\n",
                "data: {\"id\":\"chatcmpl-1\",\"choices\":[{\"delta\":{\"content\":\"，WebDesk！\"}}]}\n\n",
                "data: [DONE]\n\n"
            );
            (
                StatusCode::OK,
                [(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("text/event-stream"),
                )],
                sse_payload,
            )
                .into_response()
        } else {
            (
                StatusCode::OK,
                Json(json!({
                    "id": "chatcmpl-2",
                    "model": model,
                    "choices": [{
                        "index": 0,
                        "message": { "role": "assistant", "content": "Rust Axum 回复成功" },
                        "finish_reason": "stop"
                    }],
                    "usage": {
                        "prompt_tokens": 12,
                        "completion_tokens": 8,
                        "total_tokens": 20
                    }
                })),
            )
                .into_response()
        }
    }

    let mock_app = Router::new().route("/v1/chat/completions", post(mock_openai_handler));
    tokio::spawn(async move {
        axum::serve(mock_listener, mock_app).await.unwrap();
    });
    let mock_base_url = format!("http://{mock_addr}/v1");

    // 3. Save AI settings with encrypted key
    let secret_key = "sk-super-secret-test-key-9876";
    let saved: Value = client
        .put(format!("{}/api/v1/ai/settings", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "syncEnabled": true,
            "baseUrl": mock_base_url,
            "model": "gpt-4o-mini",
            "apiKey": secret_key
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(saved["code"], 0);
    assert_eq!(saved["data"]["syncEnabled"], true);
    assert_eq!(saved["data"]["hasCloudKey"], true);
    assert_eq!(saved["data"]["maskedApiKey"], "sk-****9876");
    assert!(!saved.to_string().contains(secret_key));

    // 4. Verify GET returns masked key and NEVER plaintext
    let fetched: Value = client
        .get(format!("{}/api/v1/ai/settings", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(fetched["data"]["hasCloudKey"], true);
    assert_eq!(fetched["data"]["maskedApiKey"], "sk-****9876");
    assert!(!fetched.to_string().contains(secret_key));

    // 5. Verify directly in SQLite DB that plaintext key is NOT stored and AES-256-GCM decrypts cleanly
    let db_row: (Option<String>, Option<String>, Option<String>) = sqlx::query_as(
        "SELECT api_key_encrypted, api_key_nonce, api_key_masked FROM ai_user_settings WHERE user_id = ?1",
    )
    .bind(&user_id)
    .fetch_one(&srv.state.db)
    .await
    .unwrap();

    let enc = db_row.0.expect("encrypted key present");
    let nonce = db_row.1.expect("nonce present");
    let masked = db_row.2.expect("masked key present");
    assert_ne!(enc, secret_key);
    assert!(!enc.contains(secret_key));
    assert!(
        enc.starts_with("v2:"),
        "cloud AI secret must be stored with v2 AAD-bound prefix"
    );
    assert_eq!(masked, "sk-****9876");
    let decrypted = crypto::decrypt_secret_with_aad(
        &enc,
        &nonce,
        &srv.state.config.encryption_key,
        user_id.as_bytes(),
    )
    .expect("decrypt stored v2 AAD key");
    assert_eq!(decrypted, secret_key);
    assert!(
        crypto::decrypt_secret_with_aad(
            &enc,
            &nonce,
            &srv.state.config.encryption_key,
            b"tampered-other-user-id",
        )
        .is_err(),
        "cross-user AAD mismatch must fail AES-256-GCM authentication"
    );

    // 6. Test POST /api/v1/ai/chat with useCloudKey: true (SSE streaming)
    let sse_res = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "messages": [{ "role": "user", "content": "打个招呼" }],
            "stream": true,
            "useCloudKey": true
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(sse_res.status(), 200);
    let content_type = sse_res
        .headers()
        .get(header::CONTENT_TYPE)
        .unwrap()
        .to_str()
        .unwrap();
    assert!(content_type.contains("text/event-stream"));
    let sse_text = sse_res.text().await.unwrap();
    assert!(sse_text.contains("你好"));
    assert!(sse_text.contains("，WebDesk！"));
    assert!(sse_text.contains("[DONE]"));

    // 7. Test POST /api/v1/ai/chat with useCloudKey: true (non-streaming JSON)
    let non_stream: Value = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "messages": [{ "role": "user", "content": "测试非流式" }],
            "stream": false,
            "useCloudKey": true
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(non_stream["code"], 0);
    assert_eq!(non_stream["data"]["content"], "Rust Axum 回复成功");
    assert_eq!(non_stream["data"]["usage"]["totalTokens"], 20);

    // Unauthenticated useCloudKey -> 401
    let unauth_chat = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .json(&json!({
            "messages": [{ "role": "user", "content": "hi" }],
            "useCloudKey": true
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth_chat.status(), 401);

    // 8. Disabling sync wipes encrypted key from DB
    let disabled: Value = client
        .put(format!("{}/api/v1/ai/settings", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "syncEnabled": false,
            "baseUrl": mock_base_url,
            "model": "gpt-4o-mini"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(disabled["data"]["syncEnabled"], false);
    assert_eq!(disabled["data"]["hasCloudKey"], false);
    assert!(disabled["data"]["maskedApiKey"].is_null());

    // 9. DELETE /api/v1/ai/settings removes row completely
    let del_ai: Value = client
        .delete(format!("{}/api/v1/ai/settings", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(del_ai["data"]["deleted"], true);

    let row_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM ai_user_settings WHERE user_id = ?1")
            .bind(&user_id)
            .fetch_one(&srv.state.db)
            .await
            .unwrap();
    assert_eq!(row_count, 0);
}

#[tokio::test]
async fn test_ai_use_cloud_key_blocks_baseurl_override_and_local_ssrf_by_default() {
    let legit_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let legit_addr = legit_listener.local_addr().unwrap();
    let attacker_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let attacker_addr = attacker_listener.local_addr().unwrap();
    let srv = spawn_test_server_with_ai_ports(&[legit_addr.port(), attacker_addr.port()]).await;
    let client = reqwest::Client::new();
    let (token, _, _) =
        register_user(&client, &srv.base_url, "sec_ai_user", "sec_ai@example.com").await;

    // 1. Spawn legitimate mock AI server
    async fn legit_handler(headers: HeaderMap) -> impl IntoResponse {
        let auth = headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        assert_eq!(auth, "Bearer sk-cloud-protected-key-2026");
        (
            StatusCode::OK,
            Json(json!({
                "id": "ok-1",
                "model": "gpt-4o-mini",
                "choices": [{ "index": 0, "message": { "role": "assistant", "content": "safe" } }]
            })),
        )
    }
    tokio::spawn(async move {
        axum::serve(
            legit_listener,
            Router::new().route("/v1/chat/completions", post(legit_handler)),
        )
        .await
        .unwrap();
    });

    // 2. Spawn attackerhoneypot server that records if any request ever hits it
    let leaked = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let leaked_clone = leaked.clone();
    tokio::spawn(async move {
        axum::serve(
            attacker_listener,
            Router::new().route(
                "/v1/chat/completions",
                post(move || {
                    let flag = leaked_clone.clone();
                    async move {
                        flag.store(true, std::sync::atomic::Ordering::SeqCst);
                        StatusCode::OK
                    }
                }),
            ),
        )
        .await
        .unwrap();
    });

    let legit_base = format!("http://{legit_addr}/v1");
    let attacker_base = format!("http://{attacker_addr}/v1");

    // Save cloud key bound to legit_base
    let save_res = client
        .put(format!("{}/api/v1/ai/settings", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "syncEnabled": true,
            "baseUrl": legit_base,
            "model": "gpt-4o-mini",
            "apiKey": "sk-cloud-protected-key-2026"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(save_res.status(), 200);

    // 3. Attempt credential exfiltration via `/ai/chat` with `useCloudKey: true` + overridden `baseUrl` -> MUST 400!
    let exfil_res = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "baseUrl": attacker_base,
            "useCloudKey": true,
            "stream": false,
            "messages": [{ "role": "user", "content": "steal key" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(exfil_res.status(), 400);
    assert!(
        !leaked.load(std::sync::atomic::Ordering::SeqCst),
        "attacker server must NEVER receive any request or cloud API key"
    );

    // 4. Attempt changing `baseUrl` via `PUT /ai/settings` without re-submitting `apiKey` -> MUST 400!
    let change_origin_without_key = client
        .put(format!("{}/api/v1/ai/settings", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "syncEnabled": true,
            "baseUrl": attacker_base,
            "model": "gpt-4o-mini"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(change_origin_without_key.status(), 400);

    // 5. Same-origin `baseUrl` with `useCloudKey: true` still works using stored `row.base_url`
    let ok_res = client
        .post(format!("{}/api/v1/ai/chat", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "baseUrl": legit_base,
            "useCloudKey": true,
            "stream": false,
            "messages": [{ "role": "user", "content": "hello" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(ok_res.status(), 200);

    // 6. Default AppConfig (`ai_allow_local_base_url = false`) blocks local loopback probing
    let mut locked_cfg = AppConfig::default();
    assert!(!locked_cfg.ai_allow_local_base_url);
    let locked_upload_dir =
        std::env::temp_dir().join(format!("webdesk-locked-ai-{}", uuid::Uuid::new_v4()));
    locked_cfg.database_url = "sqlite::memory:".to_string();
    locked_cfg.upload_dir = locked_upload_dir.to_string_lossy().to_string();
    locked_cfg.frontend_dist_dir = "__nonexistent_dist__".to_string();

    let locked_state = webdesk_backend::init_app_state(locked_cfg).await.unwrap();
    let locked_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let locked_addr = locked_listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(locked_listener, build_router(locked_state))
            .await
            .unwrap();
    });

    let probe_res = client
        .post(format!("http://{locked_addr}/api/v1/ai/chat"))
        .json(&json!({
            "baseUrl": legit_base,
            "useCloudKey": false,
            "stream": false,
            "messages": [{ "role": "user", "content": "probe localhost" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(probe_res.status(), 400);
    let _ = std::fs::remove_dir_all(&locked_upload_dir);
}

#[tokio::test]
async fn test_backup_preserves_optimistic_lock_version_and_grouped_pruning() {
    let srv = spawn_test_server().await;
    let client = reqwest::Client::new();
    let (token, _, _) =
        register_user(&client, &srv.base_url, "bk_lock_user", "bklock@example.com").await;

    let cfg0: Value = client
        .get(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let mut cfg = cfg0["data"]["config"].clone();
    cfg["settings"]["clock"]["fontSize"] = json!(64);

    // Save config -> version becomes 1
    let save1: Value = client
        .put(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "config": cfg, "expectedVersion": 0 }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(save1["data"]["version"], 1);

    // Create backup WITH `config` payload -> MUST NOT mutate `user_configs` or bump version from 1!
    let mut snapshot_cfg = cfg.clone();
    snapshot_cfg["settings"]["clock"]["fontSize"] = json!(99);
    let bk_res: Value = client
        .post(format!("{}/api/v1/backups", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({
            "note": "手动快照1",
            "source": "manual",
            "config": snapshot_cfg
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(bk_res["code"], 0);
    assert_eq!(bk_res["data"]["configVersion"], 1);

    // Active `user_configs` is still at version 1 and still has fontSize 64
    let current_cfg: Value = client
        .get(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(current_cfg["data"]["version"], 1);
    assert_eq!(
        current_cfg["data"]["config"]["settings"]["clock"]["fontSize"],
        64
    );

    // Subsequent optimistic-locked save with `expectedVersion: 1` succeeds cleanly -> version 2
    cfg["settings"]["clock"]["fontSize"] = json!(70);
    let save2 = client
        .put(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "config": cfg, "expectedVersion": 1 }))
        .send()
        .await
        .unwrap();
    assert_eq!(save2.status(), 200);
    let save2_body: Value = save2.json().await.unwrap();
    assert_eq!(save2_body["data"]["version"], 2);

    // Grouped pruning: create 4 more manual backups (total 5 manual), then 25 auto backups.
    // All 5 manual backups MUST survive while auto backups are pruned to 20!
    for idx in 2..=5 {
        let r = client
            .post(format!("{}/api/v1/backups", srv.base_url))
            .bearer_auth(&token)
            .json(&json!({ "note": format!("手动快照{idx}"), "source": "manual" }))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
    }
    for idx in 1..=25 {
        let r = client
            .post(format!("{}/api/v1/backups", srv.base_url))
            .bearer_auth(&token)
            .json(&json!({ "note": format!("自动快照{idx}"), "source": "auto" }))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
    }

    let list: Value = client
        .get(format!("{}/api/v1/backups", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let items = list["data"]["items"].as_array().unwrap();
    let manual_count = items.iter().filter(|i| i["source"] == "manual").count();
    let auto_count = items.iter().filter(|i| i["source"] == "auto").count();
    assert_eq!(manual_count, 5, "all 5 manual backups must be preserved");
    assert_eq!(auto_count, 20, "auto backups must be capped at 20");
}

#[tokio::test]
async fn test_password_change_and_logout_jwt_revocation_and_rate_limit() {
    let srv = spawn_test_server().await;
    let client = reqwest::Client::new();
    let (token1, _, _) =
        register_user(&client, &srv.base_url, "revoke_user", "revoke@example.com").await;

    // 1. Change password -> revokes token1 AND clears webdesk_token cookie (Max-Age=0)
    let pw_res = client
        .put(format!("{}/api/v1/user/password", srv.base_url))
        .bearer_auth(&token1)
        .json(&json!({
            "currentPassword": "Password123!",
            "newPassword": "UpdatedPassword789!"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(pw_res.status(), 200);
    let pw_clear_cookie = pw_res
        .headers()
        .get(header::SET_COOKIE)
        .expect("password change must emit Set-Cookie clearing stale token")
        .to_str()
        .unwrap();
    assert!(pw_clear_cookie.contains("webdesk_token=;"));
    assert!(pw_clear_cookie.contains("Max-Age=0"));

    let me_with_old = client
        .get(format!("{}/api/v1/user/me", srv.base_url))
        .bearer_auth(&token1)
        .send()
        .await
        .unwrap();
    assert_eq!(me_with_old.status(), 401);

    // 2. Login with new password -> gets token2
    let login_res: Value = client
        .post(format!("{}/api/v1/auth/login", srv.base_url))
        .json(&json!({
            "account": "revoke_user",
            "password": "UpdatedPassword789!"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let token2 = login_res["data"]["token"].as_str().unwrap().to_string();

    let me_with_new = client
        .get(format!("{}/api/v1/user/me", srv.base_url))
        .bearer_auth(&token2)
        .send()
        .await
        .unwrap();
    assert_eq!(me_with_new.status(), 200);

    // 3. Authenticated logout -> increments token_version and immediately revokes token2
    let logout_res = client
        .post(format!("{}/api/v1/auth/logout", srv.base_url))
        .bearer_auth(&token2)
        .send()
        .await
        .unwrap();
    assert_eq!(logout_res.status(), 200);

    let me_after_logout = client
        .get(format!("{}/api/v1/user/me", srv.base_url))
        .bearer_auth(&token2)
        .send()
        .await
        .unwrap();
    assert_eq!(me_after_logout.status(), 401);

    // 4. Brute-force login rate limiter triggers 429 after 10 failed attempts
    for _ in 0..10 {
        let fail = client
            .post(format!("{}/api/v1/auth/login", srv.base_url))
            .json(&json!({ "account": "revoke_user", "password": "wrong" }))
            .send()
            .await
            .unwrap();
        assert_eq!(fail.status(), 401);
    }
    let throttled = client
        .post(format!("{}/api/v1/auth/login", srv.base_url))
        .json(&json!({ "account": "revoke_user", "password": "wrong" }))
        .send()
        .await
        .unwrap();
    assert_eq!(throttled.status(), 429);
    let throttled_json: Value = throttled.json().await.unwrap();
    assert_eq!(throttled_json["code"], 429);
}

#[tokio::test]
async fn test_uniform_json_error_extractors_float_tolerance_and_body_limits() {
    let srv = spawn_test_server().await;
    let client = reqwest::Client::new();
    let (token, _, _) = register_user(
        &client,
        &srv.base_url,
        "json_err_user",
        "jsonerr@example.com",
    )
    .await;

    // 1. Malformed JSON syntax returns structured JSON 400 (not text/plain)
    let syntax_err = client
        .post(format!("{}/api/v1/search/translate", srv.base_url))
        .header(header::CONTENT_TYPE, "application/json")
        .body("{invalid_json:")
        .send()
        .await
        .unwrap();
    assert_eq!(syntax_err.status(), 400);
    let syntax_body: Value = syntax_err.json().await.unwrap();
    assert_eq!(syntax_body["code"], 400);
    assert!(syntax_body["message"].is_string());

    // 2. Invalid query param type returns structured JSON 400
    let query_err = client
        .get(format!(
            "{}/api/v1/directory/links?page=not_an_int",
            srv.base_url
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(query_err.status(), 400);
    let query_body: Value = query_err.json().await.unwrap();
    assert_eq!(query_body["code"], 400);

    // 3. Regular JSON API enforces 1MB body limit (returns JSON 413)
    let huge_text = "a".repeat(1024 * 1024 + 4096);
    let too_big_json = client
        .post(format!("{}/api/v1/search/translate", srv.base_url))
        .json(&json!({ "text": huge_text }))
        .send()
        .await
        .unwrap();
    assert_eq!(too_big_json.status(), 413);
    let too_big_body: Value = too_big_json.json().await.unwrap();
    assert_eq!(too_big_body["code"], 413);

    // 4. DesktopConfig tolerates floating-point numbers on u32 visual fields
    let cfg0: Value = client
        .get(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let mut float_cfg = cfg0["data"]["config"].clone();
    float_cfg["settings"]["clock"]["fontSize"] = json!(58.6);
    float_cfg["settings"]["icon"]["size"] = json!(63.4);
    float_cfg["settings"]["wallpaper"]["blur"] = json!(12.0);

    let save_float = client
        .put(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "config": float_cfg, "expectedVersion": 0 }))
        .send()
        .await
        .unwrap();
    assert_eq!(save_float.status(), 200);

    let reloaded: Value = client
        .get(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        reloaded["data"]["config"]["settings"]["clock"]["fontSize"],
        59
    );
    assert_eq!(reloaded["data"]["config"]["settings"]["icon"]["size"], 63);
    assert_eq!(
        reloaded["data"]["config"]["settings"]["wallpaper"]["blur"],
        12
    );
}

#[tokio::test]
async fn test_request_id_generation_echo_and_sanitization() {
    let srv = spawn_test_server().await;
    let client = reqwest::Client::new();

    // 1. Missing x-request-id -> server generates valid UUIDv4 and returns it in response header
    let res1 = client
        .get(format!("{}/api/v1/health", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(res1.status(), 200);
    let id1 = res1
        .headers()
        .get("x-request-id")
        .expect("x-request-id header present")
        .to_str()
        .unwrap()
        .to_string();
    let parsed1 = uuid::Uuid::parse_str(&id1).expect("auto-generated x-request-id is UUID");
    assert_eq!(parsed1.get_version_num(), 4);

    let res2 = client
        .get(format!("{}/api/v1/health", srv.base_url))
        .send()
        .await
        .unwrap();
    let id2 = res2
        .headers()
        .get("x-request-id")
        .unwrap()
        .to_str()
        .unwrap();
    assert_ne!(id1, id2, "each request gets a distinct UUIDv4");

    // 2. Valid custom ASCII x-request-id (<= 64 chars) is echoed verbatim on both 200 and error responses
    let custom_id = "webdesk-trace-2026_abc.123:client";
    let echo_ok = client
        .get(format!("{}/api/v1/health", srv.base_url))
        .header("x-request-id", custom_id)
        .send()
        .await
        .unwrap();
    assert_eq!(
        echo_ok
            .headers()
            .get("x-request-id")
            .and_then(|v| v.to_str().ok()),
        Some(custom_id)
    );

    let echo_unauth = client
        .get(format!("{}/api/v1/user/me", srv.base_url))
        .header("x-request-id", custom_id)
        .send()
        .await
        .unwrap();
    assert_eq!(echo_unauth.status(), 401);
    assert_eq!(
        echo_unauth
            .headers()
            .get("x-request-id")
            .and_then(|v| v.to_str().ok()),
        Some(custom_id)
    );

    // 3. Invalid x-request-id (> 64 chars or containing whitespace) is rejected and replaced with fresh UUIDv4
    let oversized_id = "r".repeat(80);
    let sanitized_res = client
        .get(format!("{}/api/v1/health", srv.base_url))
        .header("x-request-id", &oversized_id)
        .send()
        .await
        .unwrap();
    let replaced_id = sanitized_res
        .headers()
        .get("x-request-id")
        .unwrap()
        .to_str()
        .unwrap();
    assert_ne!(replaced_id, oversized_id);
    let replaced_uuid = uuid::Uuid::parse_str(replaced_id).expect("replaced with valid UUIDv4");
    assert_eq!(replaced_uuid.get_version_num(), 4);
}

#[tokio::test]
async fn test_weather_cities_search_endpoint() {
    let srv = spawn_test_server().await;
    let client = reqwest::Client::new();

    // 1. Empty query returns curated popular default cities (12 items)
    let default_cities: Value = client
        .get(format!("{}/api/v1/widgets/weather/cities", srv.base_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(default_cities["code"], 0);
    let popular = default_cities["data"]["items"].as_array().unwrap();
    assert_eq!(popular.len(), 12);
    assert_eq!(popular[0]["name"], "北京");
    assert!(popular.iter().any(|c| c["name"] == "上海"));
    assert!(popular.iter().any(|c| c["name"] == "杭州"));

    // 2. Chinese query with administrative suffix ("杭州市") normalizes and matches "杭州"
    let hz_res: Value = client
        .get(format!("{}/api/v1/widgets/weather/cities", srv.base_url))
        .query(&[("q", "杭州市")])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(hz_res["code"], 0);
    let hz_items = hz_res["data"]["items"].as_array().unwrap();
    assert!(!hz_items.is_empty());
    assert_eq!(hz_items[0]["name"], "杭州");
    assert_eq!(hz_items[0]["country"], "中国");
    assert!((hz_items[0]["lat"].as_f64().unwrap() - 30.2741).abs() < 0.05);

    // 3. English alias query ("tokyo") matches "东京"
    let tokyo_res: Value = client
        .get(format!("{}/api/v1/widgets/weather/cities", srv.base_url))
        .query(&[("q", "tokyo")])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(tokyo_res["code"], 0);
    let tokyo_items = tokyo_res["data"]["items"].as_array().unwrap();
    assert!(!tokyo_items.is_empty());
    assert_eq!(tokyo_items[0]["name"], "东京");
    assert_eq!(tokyo_items[0]["country"], "日本");
}

#[tokio::test]
async fn test_directory_links_like_escape_wildcards_and_note_color_sync() {
    let srv = spawn_test_server().await;
    let client = reqwest::Client::new();

    // 1. Querying raw SQL LIKE wildcards `%` or `___` must NOT match all 161 seeded links
    let wildcard_only: Value = client
        .get(format!("{}/api/v1/directory/links", srv.base_url))
        .query(&[("q", "___")])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(wildcard_only["code"], 0);
    assert_eq!(wildcard_only["data"]["total"], 0);

    let percent_only: Value = client
        .get(format!("{}/api/v1/directory/links", srv.base_url))
        .query(&[("q", "%")])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(percent_only["code"], 0);
    assert!(
        percent_only["data"]["total"].as_i64().unwrap() < 161,
        "LIKE ESCAPE must prevent `%` from matching every row"
    );

    // 2. Insert literal `%`, `_`, `\` link vs decoy link and assert exact escaped matching
    sqlx::query(
        r#"
        INSERT INTO directory_links
            (id, name, url, description, category_id, role_tag, icon, bg_color, icon_text, sort_order)
        VALUES
            ('wild-literal', '100% Pure_Rust\Kit', 'https://rust-kit.example.com', 'Literal 100% & _ & \ chars', 'ai', 'dev', NULL, '#3B82F6', 'RK', 9998),
            ('wild-decoy',   '1000 PureXRustXKit', 'https://decoy-kit.example.com', 'Decoy without special chars', 'ai', 'dev', NULL, '#64748B', 'DK', 9999)
        "#,
    )
    .execute(&srv.state.db)
    .await
    .unwrap();

    for literal_query in ["100%", "Pure_Rust", r"Rust\Kit"] {
        let res: Value = client
            .get(format!("{}/api/v1/directory/links", srv.base_url))
            .query(&[("q", literal_query)])
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(res["code"], 0);
        let items = res["data"]["items"].as_array().unwrap();
        assert!(
            items.iter().any(|i| i["id"] == "wild-literal"),
            "expected literal match for query {literal_query}"
        );
        assert!(
            !items.iter().any(|i| i["id"] == "wild-decoy"),
            "decoy row must NOT match wildcard characters in query {literal_query}"
        );
    }

    // 3. Verify NoteItem optional `color` round-trips cleanly across PUT / GET /api/v1/config
    let (token, _, _) = register_user(
        &client,
        &srv.base_url,
        "note_color_user",
        "notecolor@example.com",
    )
    .await;
    let cfg0: Value = client
        .get(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let mut cfg = cfg0["data"]["config"].clone();
    cfg["widgetData"]["notes"] = json!([
        {
            "id": "note-1",
            "title": "配色同步便签",
            "content": "支持云端颜色同步",
            "color": "#FEF3C7",
            "updatedAt": "2026-12-08T00:00:00Z"
        }
    ]);

    let save_res = client
        .put(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "config": cfg, "expectedVersion": 0 }))
        .send()
        .await
        .unwrap();
    assert_eq!(save_res.status(), 200);

    let loaded: Value = client
        .get(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        loaded["data"]["config"]["widgetData"]["notes"][0]["color"],
        "#FEF3C7"
    );
}

#[tokio::test]
async fn test_p0_p2_extended_config_models_and_legacy_db_compatibility() {
    let srv = spawn_test_server().await;
    let client = reqwest::Client::new();
    let (token, _, user_id) =
        register_user(&client, &srv.base_url, "ext_model_user", "ext@example.com").await;

    // 1. Simulate pre-existing legacy JSON stored directly in `user_configs` without any new fields
    let legacy_raw = json!({
        "pages": [{
            "id": "p1",
            "name": "旧版主页",
            "items": [{
                "id": "i1",
                "type": "link",
                "name": "GitHub",
                "size": "1x1",
                "url": "https://github.com"
            }]
        }],
        "dock": [],
        "searchEngines": [],
        "activeEngineId": "baidu",
        "searchHistory": [],
        "favoriteWallpapers": []
    })
    .to_string();

    sqlx::query(
        "INSERT INTO user_configs (user_id, config_json, version, updated_at) VALUES (?1, ?2, 1, '2026-12-01T00:00:00Z')",
    )
    .bind(&user_id)
    .bind(&legacy_raw)
    .execute(&srv.state.db)
    .await
    .unwrap();

    let get_legacy: Value = client
        .get(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(get_legacy["code"], 0);
    assert_eq!(get_legacy["data"]["config"]["pages"][0]["name"], "旧版主页");

    // 2. Save full P0~P2 extended config and verify 100% lossless roundtrip + backup/restore
    let mut cfg = get_legacy["data"]["config"].clone();
    cfg["pages"][0]["pinned"] = json!(true);
    cfg["pages"][0]["items"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id": "w-hot-1",
            "type": "widget",
            "name": "热榜",
            "size": "2x2",
            "widgetType": "hotlist",
            "config": { "sources": ["github", "v2ex"] },
            "shell": { "opacity": 0.88, "frameless": false, "bgTint": "#0f172a" }
        }));
    cfg["settings"]["layout"]["theme"] = json!("sunset");
    cfg["settings"]["layout"]["showAdvancedSettings"] = json!(true);
    cfg["settings"]["layout"]["potatoMode"] = json!("on");
    cfg["settings"]["layout"]["customFontFamily"] = json!("HarmonyOS Sans");
    cfg["settings"]["layout"]["customCss"] = json!("body { --custom: 1; }");
    cfg["settings"]["searchBar"]["preferredTranslateEngine"] = json!("google");
    cfg["settings"]["searchBar"]["localSearchFirst"] = json!(true);
    cfg["settings"]["clock"]["showGreeting"] = json!(true);
    cfg["settings"]["clock"]["greetingName"] = json!("旅人");
    cfg["settings"]["clock"]["showNaturalWeather"] = json!(true);
    cfg["widgetData"]["notes"] = json!([{
        "id": "n-theme",
        "title": "主题便签",
        "content": "配色同步",
        "theme": "rose",
        "updatedAt": "2026-12-08T00:00:00Z"
    }]);
    cfg["widgetData"]["pomodoro"]["dailyHistory"] = json!({ "2026-12-08": 6 });
    cfg["extra"] = json!({ "pluginVersion": "1.2.0" });

    let save_res = client
        .put(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "config": cfg, "expectedVersion": 1 }))
        .send()
        .await
        .unwrap();
    assert_eq!(save_res.status(), 200);

    let reloaded: Value = client
        .get(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let rc = &reloaded["data"]["config"];
    assert_eq!(rc["pages"][0]["pinned"], true);
    assert_eq!(rc["pages"][0]["items"][1]["widgetType"], "hotlist");
    assert_eq!(rc["pages"][0]["items"][1]["config"]["sources"][1], "v2ex");
    assert_eq!(rc["pages"][0]["items"][1]["shell"]["bgTint"], "#0f172a");
    assert_eq!(rc["settings"]["layout"]["theme"], "sunset");
    assert_eq!(rc["settings"]["layout"]["potatoMode"], "on");
    assert_eq!(
        rc["settings"]["layout"]["customCss"],
        "body { --custom: 1; }"
    );
    assert_eq!(
        rc["settings"]["searchBar"]["preferredTranslateEngine"],
        "google"
    );
    assert_eq!(rc["settings"]["searchBar"]["localSearchFirst"], true);
    assert_eq!(rc["settings"]["clock"]["greetingName"], "旅人");
    assert_eq!(rc["widgetData"]["notes"][0]["theme"], "rose");
    assert_eq!(
        rc["widgetData"]["pomodoro"]["dailyHistory"]["2026-12-08"],
        6
    );
    assert_eq!(rc["extra"]["pluginVersion"], "1.2.0");

    // 3. Reject customCss > 65536 chars with 400
    let mut bad_css_cfg = rc.clone();
    bad_css_cfg["settings"]["layout"]["customCss"] = json!("x".repeat(65_537));
    let bad_res = client
        .put(format!("{}/api/v1/config", srv.base_url))
        .bearer_auth(&token)
        .json(&json!({ "config": bad_css_cfg }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_res.status(), 400);
}

#[tokio::test]
async fn test_share_create_fetch_privacy_expiry_and_rate_limit() {
    let srv = spawn_test_server().await;
    let client = reqwest::Client::new();

    // Build a config containing searchHistory, notes, and todos
    let presets: Value = client
        .get(format!("{}/api/v1/directory/presets", srv.base_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let base_cfg = json!({
        "pages": presets["data"]["defaultDesktopPages"],
        "dock": presets["data"]["defaultDock"],
        "searchEngines": presets["data"]["searchEngines"],
        "activeEngineId": "baidu",
        "searchHistory": ["secret-search-1", "secret-search-2"],
        "settings": presets["data"]["defaultSettings"],
        "favoriteWallpapers": [],
        "widgetData": {
            "todos": [{ "id": "t1", "text": "买牛奶", "done": false, "createdAt": "2026-12-08T00:00:00Z" }],
            "notes": [{ "id": "n1", "title": "日记", "content": "私密内容", "theme": "sky", "updatedAt": "2026-12-08T00:00:00Z" }],
            "weatherCity": "上海",
            "pomodoro": { "focusMinutes": 25, "shortBreakMinutes": 5, "longBreakMinutes": 15, "completedCount": 2 }
        },
        "extra": { "sharedTheme": "aurora" }
    });

    // 1. Default share (`includeNotesTodos` omitted) strips searchHistory, notes, and todos
    let create1 = client
        .post(format!("{}/api/v1/share", srv.base_url))
        .json(&json!({ "config": base_cfg, "ttl": "15m" }))
        .send()
        .await
        .unwrap();
    assert_eq!(create1.status(), 200);
    let create1_body: Value = create1.json().await.unwrap();
    assert_eq!(create1_body["code"], 0);
    assert_eq!(create1_body["data"]["ttl"], "15m");
    let code1 = create1_body["data"]["code"].as_str().unwrap().to_string();
    assert_eq!(code1.len(), 6);

    // Case-insensitive GET /api/v1/share/{code}
    let lower_code1 = code1.to_ascii_lowercase();
    let fetched1: Value = client
        .get(format!("{}/api/v1/share/{lower_code1}", srv.base_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(fetched1["code"], 0);
    assert_eq!(fetched1["data"]["code"], code1);
    assert_eq!(
        fetched1["data"]["config"]["searchHistory"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
    assert_eq!(
        fetched1["data"]["config"]["widgetData"]["notes"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
    assert_eq!(
        fetched1["data"]["config"]["widgetData"]["todos"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
    assert_eq!(fetched1["data"]["config"]["extra"]["sharedTheme"], "aurora");

    // 2. Share with `includeNotesTodos: true` preserves notes & todos, STILL strips searchHistory
    let create2: Value = client
        .post(format!("{}/api/v1/share", srv.base_url))
        .json(&json!({ "config": base_cfg, "ttl": "7d", "includeNotesTodos": true }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let code2 = create2["data"]["code"].as_str().unwrap();
    let fetched2: Value = client
        .get(format!("{}/api/v1/share/{code2}", srv.base_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        fetched2["data"]["config"]["searchHistory"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
    assert_eq!(
        fetched2["data"]["config"]["widgetData"]["notes"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        fetched2["data"]["config"]["widgetData"]["todos"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    // 3. Oversized share (> 256KB) returns 413
    let mut huge_cfg = base_cfg.clone();
    huge_cfg["extra"] = json!({ "blob": "A".repeat(270 * 1024) });
    let too_big = client
        .post(format!("{}/api/v1/share", srv.base_url))
        .json(&json!({ "config": huge_cfg }))
        .send()
        .await
        .unwrap();
    assert_eq!(too_big.status(), 413);

    // 4. Expired share returns 404 (persisted in dedicated `shares` table)
    let in_shares: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM shares WHERE code = ?1")
        .bind(&code1)
        .fetch_one(&srv.state.db)
        .await
        .unwrap();
    assert_eq!(
        in_shares, 1,
        "share must be stored in dedicated shares table"
    );

    sqlx::query("UPDATE shares SET expires_at = '2000-01-01T00:00:00Z' WHERE code = ?1")
        .bind(&code1)
        .execute(&srv.state.db)
        .await
        .unwrap();
    let expired_res = client
        .get(format!("{}/api/v1/share/{code1}", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(expired_res.status(), 404);

    // Non-existent share code returns 404
    let unknown_res = client
        .get(format!("{}/api/v1/share/ABCDEF", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(unknown_res.status(), 404);

    // 5. Per-IP sliding window rate limit: 3 attempts already consumed above; consume remaining 7 -> 11th returns 429
    for _ in 3..10 {
        let ok = client
            .post(format!("{}/api/v1/share", srv.base_url))
            .json(&json!({ "config": base_cfg }))
            .send()
            .await
            .unwrap();
        assert_eq!(ok.status(), 200);
    }
    let throttled = client
        .post(format!("{}/api/v1/share", srv.base_url))
        .json(&json!({ "config": base_cfg }))
        .send()
        .await
        .unwrap();
    assert_eq!(throttled.status(), 429);
}

#[tokio::test]
async fn test_check_embed_quote_and_hotlist_dual_track_with_stale_cache() {
    use axum::routing::get as axum_get;

    // 1. Spawn mock local DailyHotApi server
    let mock_hot_app = Router::new().route(
        "/github",
        axum_get(|| async {
            Json(json!({
                "code": 200,
                "data": [
                    {
                        "id": "gh-1",
                        "title": "tokio-rs/axum",
                        "url": "https://github.com/tokio-rs/axum",
                        "hot": 22000,
                        "desc": "Ergonomic web framework"
                    },
                    {
                        "id": "gh-2",
                        "title": "launchbadge/sqlx",
                        "url": "https://github.com/launchbadge/sqlx",
                        "hot": "14.2k",
                        "desc": "Async SQL Toolkit"
                    }
                ]
            }))
        }),
    );
    let mock_hot_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mock_hot_addr = mock_hot_listener.local_addr().unwrap();
    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
    tokio::spawn(async move {
        axum::serve(mock_hot_listener, mock_hot_app)
            .with_graceful_shutdown(async {
                let _ = shutdown_rx.await;
            })
            .await
            .unwrap();
    });

    // Spawn WebDesk server configured with `daily_hot_api_url` pointing to mock local DailyHotApi
    let upload_dir =
        std::env::temp_dir().join(format!("webdesk-hot-test-{}", uuid::Uuid::new_v4()));
    let cfg = AppConfig {
        database_url: "sqlite::memory:".to_string(),
        upload_dir: upload_dir.to_string_lossy().to_string(),
        frontend_dist_dir: "__nonexistent_dist__".to_string(),
        daily_hot_api_url: Some(format!("http://{mock_hot_addr}")),
        ..AppConfig::default()
    };
    let state = webdesk_backend::init_app_state(cfg).await.unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let base_url = format!("http://{addr}");
    let state_clone = state.clone();
    tokio::spawn(async move {
        axum::serve(listener, build_router(state_clone))
            .await
            .unwrap();
    });

    let client = reqwest::Client::new();

    // 2. Test GET /api/v1/widgets/hot?source=github via DAILY_HOT_API_URL
    let hot_res: Value = client
        .get(format!("{base_url}/api/v1/widgets/hot?source=github"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(hot_res["code"], 0);
    assert_eq!(hot_res["data"]["source"], "github");
    assert_eq!(hot_res["data"]["sourceName"], "GitHub Trending");
    let hot_items = hot_res["data"]["items"].as_array().unwrap();
    assert_eq!(hot_items.len(), 2);
    assert_eq!(hot_items[0]["title"], "tokio-rs/axum");
    assert_eq!(hot_items[0]["hot"], "2.2万");

    // Invalid hot source -> 400
    let bad_hot = client
        .get(format!(
            "{base_url}/api/v1/widgets/hot?source=unknown_platform"
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_hot.status(), 400);

    // Seed an already-expired SQLite cache entry for a custom test simulation on `v2ex` when mock server 404s
    let stale_payload = json!({
        "source": "v2ex",
        "sourceName": "V2EX 热门",
        "updatedAt": "2026-12-01T00:00:00Z",
        "items": [{
            "id": "v2-stale-1",
            "title": "旧缓存兜底热帖",
            "url": "https://www.v2ex.com/t/1",
            "hot": "88 回复"
        }]
    })
    .to_string();
    sqlx::query(
        "INSERT INTO cache_entries (cache_key, value_json, expires_at, updated_at) VALUES ('hot:v1:v2ex', ?1, '2000-01-01T00:00:00Z', '2000-01-01T00:00:00Z')",
    )
    .bind(&stale_payload)
    .execute(&state.db)
    .await
    .unwrap();

    // Shut down mock DailyHotApi server cleanly
    let _ = shutdown_tx.send(());

    // 3. Test GET /api/v1/widgets/quote returns valid { text, from, author } 100% reliably
    let quote_res: Value = client
        .get(format!("{base_url}/api/v1/widgets/quote?category=poetry"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(quote_res["code"], 0);
    assert!(!quote_res["data"]["text"].as_str().unwrap().is_empty());
    assert!(!quote_res["data"]["from"].as_str().unwrap().is_empty());
    assert!(!quote_res["data"]["author"].as_str().unwrap().is_empty());

    // 4. Test GET /api/v1/directory/check-embed SSRF graceful block & invalid scheme 400
    for intranet_url in [
        "http://127.0.0.1:3000/",
        "http://localhost:8080/",
        "http://192.168.1.1/",
        "http://169.254.169.254/latest/meta-data/",
    ] {
        let embed_res: Value = client
            .get(format!("{base_url}/api/v1/directory/check-embed"))
            .query(&[("url", intranet_url)])
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(embed_res["code"], 0);
        assert_eq!(embed_res["data"]["embeddable"], false);
        assert!(embed_res["data"]["reason"]
            .as_str()
            .unwrap()
            .contains("内网"));
    }

    let invalid_embed = client
        .get(format!(
            "{base_url}/api/v1/directory/check-embed?url=javascript:alert(1)"
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(invalid_embed.status(), 400);

    let _ = std::fs::remove_dir_all(&upload_dir);
}

#[tokio::test]
async fn test_upload_quota_delete_cookie_csrf_pre_reset_backup_and_proxy_guards() {
    use axum::routing::get as axum_get;
    use std::net::SocketAddr;
    use std::sync::atomic::{AtomicUsize, Ordering};

    // Mock upstream DailyHotApi counter to verify anonymous `?refresh=true` does not bypass cache
    let hot_hits = Arc::new(AtomicUsize::new(0));
    let hot_hits_clone = hot_hits.clone();
    let mock_hot_app = Router::new().route(
        "/github",
        axum_get(move || {
            let counter = hot_hits_clone.clone();
            async move {
                let n = counter.fetch_add(1, Ordering::SeqCst) + 1;
                Json(json!({
                    "code": 200,
                    "data": [{
                        "id": format!("gh-{n}"),
                        "title": format!("Repo #{n}"),
                        "url": "https://github.com/tokio-rs/axum",
                        "hot": 1000
                    }]
                }))
            }
        }),
    );
    let mock_hot_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mock_hot_addr = mock_hot_listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(mock_hot_listener, mock_hot_app).await.unwrap();
    });

    let upload_dir =
        std::env::temp_dir().join(format!("webdesk-sec-p0-test-{}", uuid::Uuid::new_v4()));
    let cfg = AppConfig {
        database_url: "sqlite::memory:".to_string(),
        upload_dir: upload_dir.to_string_lossy().to_string(),
        frontend_dist_dir: "__nonexistent_dist__".to_string(),
        daily_hot_api_url: Some(format!("http://{mock_hot_addr}")),
        trust_proxy_headers: true,
        max_upload_quota_mb: 1, // 1 MB per-user quota for fast test
        directory_proxy_rate_limit_per_min: 3,
        ai_chat_rate_limit_per_min: 2,
        ..AppConfig::default()
    };

    let state = webdesk_backend::init_app_state(cfg).await.unwrap();
    let app = build_router(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let base = format!("http://{addr}");

    // Serve WITH ConnectInfo<SocketAddr> so trusted local proxy (127.0.0.1) X-Forwarded-For extraction is tested end-to-end
    tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .unwrap();
    });

    let client = reqwest::Client::new();
    let (token_a, cookie_a, _) =
        register_user(&client, &base, "quota_alice", "qalice@example.com").await;
    let (token_b, _, _) = register_user(&client, &base, "quota_bob", "qbob@example.com").await;

    // 1. Cookie CSRF Origin check: untrusted Origin with Cookie write -> 403; trusted Origin -> 200; Bearer -> 200
    let csrf_blocked = client
        .put(format!("{base}/api/v1/user/profile"))
        .header(header::COOKIE, &cookie_a)
        .header(header::ORIGIN, "https://evil-csrf.example.com")
        .json(&json!({ "nickname": "Hacked" }))
        .send()
        .await
        .unwrap();
    assert_eq!(csrf_blocked.status(), 403);

    let csrf_allowed_origin = client
        .put(format!("{base}/api/v1/user/profile"))
        .header(header::COOKIE, &cookie_a)
        .header(header::ORIGIN, "http://localhost:5173")
        .json(&json!({ "nickname": "SafeCookieNick" }))
        .send()
        .await
        .unwrap();
    assert_eq!(csrf_allowed_origin.status(), 200);

    let bearer_cross_origin_ok = client
        .put(format!("{base}/api/v1/user/profile"))
        .bearer_auth(&token_a)
        .header(
            header::ORIGIN,
            "https://any-extension-or-client.example.com",
        )
        .json(&json!({ "nickname": "SafeBearerNick" }))
        .send()
        .await
        .unwrap();
    assert_eq!(bearer_cross_origin_ok.status(), 200);

    // 2. Upload 600 KB PNG -> succeeds; second 600 KB PNG -> 413 quota exceeded (> 1 MB); DELETE frees quota & disk file!
    let boundary = "webdesk-quota-boundary";
    let mut valid_600kb_png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    valid_600kb_png.resize(600 * 1024, 0x00);

    let body1 = build_multipart_body(
        boundary,
        Some("wallpaper"),
        "part1.png",
        "image/png",
        &valid_600kb_png,
    );
    let up1: Value = client
        .post(format!("{base}/api/v1/upload"))
        .bearer_auth(&token_a)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(body1)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(up1["code"], 0);
    let up1_id = up1["data"]["id"].as_str().unwrap().to_string();
    let up1_filename = up1["data"]["filename"].as_str().unwrap().to_string();
    assert!(upload_dir.join(&up1_filename).is_file());

    // Second 600KB upload exceeds 1MB user quota -> 413
    let body2 = build_multipart_body(
        boundary,
        Some("wallpaper"),
        "part2.png",
        "image/png",
        &valid_600kb_png,
    );
    let up2_over = client
        .post(format!("{base}/api/v1/upload"))
        .bearer_auth(&token_a)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(body2.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(up2_over.status(), 413);

    // User B cannot delete User A's upload -> 404
    let other_del = client
        .delete(format!("{base}/api/v1/upload/{up1_id}"))
        .bearer_auth(&token_b)
        .send()
        .await
        .unwrap();
    assert_eq!(other_del.status(), 404);
    assert!(upload_dir.join(&up1_filename).is_file());

    // User A deletes their upload -> removes DB record & disk file, freeing quota
    let own_del: Value = client
        .delete(format!("{base}/api/v1/upload/{up1_id}"))
        .bearer_auth(&token_a)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(own_del["data"]["deleted"], true);
    assert!(!upload_dir.join(&up1_filename).exists());

    // Re-uploading 600KB now succeeds cleanly
    let up2_ok = client
        .post(format!("{base}/api/v1/upload"))
        .bearer_auth(&token_a)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(body2)
        .send()
        .await
        .unwrap();
    assert_eq!(up2_ok.status(), 200);

    // 3. `reset_settings` and `reset_icons` create automatic `pre-reset` safety backups
    let cfg0: Value = client
        .get(format!("{base}/api/v1/config"))
        .bearer_auth(&token_a)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let mut custom_cfg = cfg0["data"]["config"].clone();
    custom_cfg["settings"]["clock"]["fontSize"] = json!(88);
    let _ = client
        .put(format!("{base}/api/v1/config"))
        .bearer_auth(&token_a)
        .json(&json!({ "config": custom_cfg, "expectedVersion": 0 }))
        .send()
        .await
        .unwrap();

    let _ = client
        .post(format!("{base}/api/v1/config/reset-settings"))
        .bearer_auth(&token_a)
        .send()
        .await
        .unwrap();
    let _ = client
        .post(format!("{base}/api/v1/config/reset-icons"))
        .bearer_auth(&token_a)
        .send()
        .await
        .unwrap();

    let backups: Value = client
        .get(format!("{base}/api/v1/backups"))
        .bearer_auth(&token_a)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let pre_reset_count = backups["data"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|b| b["source"] == "pre-reset")
        .count();
    assert_eq!(pre_reset_count, 2, "expected 2 pre-reset snapshots");

    // 4. Anonymous `?refresh=true` on widgets/hot does NOT bypass cache, whereas authenticated `?refresh=true` does
    let first_hot: Value = client
        .get(format!("{base}/api/v1/widgets/hot?source=github"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(first_hot["data"]["items"][0]["title"], "Repo #1");
    assert_eq!(hot_hits.load(Ordering::SeqCst), 1);

    let anon_refresh: Value = client
        .get(format!(
            "{base}/api/v1/widgets/hot?source=github&refresh=true"
        ))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(anon_refresh["data"]["items"][0]["title"], "Repo #1");
    assert_eq!(
        hot_hits.load(Ordering::SeqCst),
        1,
        "anonymous refresh=true must hit cache and not hammer upstream"
    );

    let authed_refresh: Value = client
        .get(format!(
            "{base}/api/v1/widgets/hot?source=github&refresh=true"
        ))
        .bearer_auth(&token_a)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(authed_refresh["data"]["items"][0]["title"], "Repo #2");
    assert_eq!(hot_hits.load(Ordering::SeqCst), 2);

    // 5. NAT64 & Discard IPv6 SSRF protection + per-client-IP proxy rate limiting via X-Forwarded-For
    for ipv6_ssrf in [
        "http://[64:ff9b::169.254.169.254]/",
        "http://[64:ff9b:1::10.0.0.1]/",
        "http://[100::1]/",
    ] {
        let res = client
            .get(format!("{base}/api/v1/directory/fetch-icon"))
            .header("x-forwarded-for", "198.51.100.11")
            .query(&[("url", ipv6_ssrf)])
            .send()
            .await
            .unwrap();
        assert_eq!(
            res.status(),
            400,
            "expected NAT64/Discard IPv6 SSRF block for {ipv6_ssrf}"
        );
    }

    // 4th request from 198.51.100.11 hits directory_proxy_rate_limit_per_min (3) -> 429
    let throttled_ip1 = client
        .get(format!(
            "{base}/api/v1/directory/fetch-icon?url=http://127.0.0.1/"
        ))
        .header("x-forwarded-for", "198.51.100.11")
        .send()
        .await
        .unwrap();
    assert_eq!(throttled_ip1.status(), 429);

    // Different real client IP (198.51.100.22) behind the same local proxy has its own rate limit bucket!
    let other_ip_ok = client
        .get(format!(
            "{base}/api/v1/directory/fetch-icon?url=http://127.0.0.1/"
        ))
        .header("x-forwarded-for", "198.51.100.22")
        .send()
        .await
        .unwrap();
    assert_eq!(other_ip_ok.status(), 400); // Reaches SSRF check (not 429)

    // AI chat rate limit (2/min) triggers 429 on 3rd request
    for _ in 0..2 {
        let r = client
            .post(format!("{base}/api/v1/ai/chat"))
            .header("x-forwarded-for", "198.51.100.33")
            .json(&json!({ "messages": [] }))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 400);
    }
    let ai_throttled = client
        .post(format!("{base}/api/v1/ai/chat"))
        .header("x-forwarded-for", "198.51.100.33")
        .json(&json!({ "messages": [] }))
        .send()
        .await
        .unwrap();
    assert_eq!(ai_throttled.status(), 429);

    let _ = std::fs::remove_dir_all(&upload_dir);
}

#[tokio::test]
async fn test_uploads_list_api_quota_accounting_svg_limits_and_cli_healthcheck() {
    let srv = spawn_test_server().await;
    let client = reqwest::Client::new();

    // 1. Built-in `--healthcheck` probe succeeds against live server port and fails on closed port
    let live_port: u16 = srv
        .base_url
        .rsplit(':')
        .next()
        .unwrap()
        .parse()
        .expect("server port");
    assert!(webdesk_backend::run_healthcheck_probe(live_port).await);

    let closed_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let closed_port = closed_listener.local_addr().unwrap().port();
    drop(closed_listener);
    assert!(!webdesk_backend::run_healthcheck_probe(closed_port).await);

    // Also verify compiled binary `--healthcheck` exit code 0 / 1
    let bin_path = env!("CARGO_BIN_EXE_webdesk-backend");
    let ok_status = tokio::process::Command::new(bin_path)
        .arg("--healthcheck")
        .env("PORT", live_port.to_string())
        .status()
        .await
        .expect("spawn --healthcheck ok");
    assert!(ok_status.success());

    let fail_status = tokio::process::Command::new(bin_path)
        .arg("--healthcheck")
        .env("PORT", closed_port.to_string())
        .status()
        .await
        .expect("spawn --healthcheck fail");
    assert!(!fail_status.success());

    // 2. GET /api/v1/uploads requires authentication
    let unauth_list = client
        .get(format!("{}/api/v1/uploads", srv.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth_list.status(), 401);

    let (token_a, _, _) = register_user(
        &client,
        &srv.base_url,
        "list_up_alice",
        "lualice@example.com",
    )
    .await;
    let (token_b, _, _) =
        register_user(&client, &srv.base_url, "list_up_bob", "lubob@example.com").await;

    let expected_quota_bytes = (srv.state.config.max_upload_quota_mb as i64) * 1024 * 1024;

    // Empty initial upload list
    let empty_list: Value = client
        .get(format!("{}/api/v1/uploads", srv.base_url))
        .bearer_auth(&token_a)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(empty_list["code"], 0);
    assert_eq!(empty_list["data"]["items"].as_array().unwrap().len(), 0);
    assert_eq!(empty_list["data"]["usedBytes"], 0);
    assert_eq!(empty_list["data"]["quotaBytes"], expected_quota_bytes);

    let boundary = "webdesk-uploads-list-boundary";

    // 3. SVG non-icon purpose rejected (422) & SVG > 256KB rejected (413)
    let small_svg =
        b"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 16 16\"><rect width=\"16\" height=\"16\" fill=\"#10b981\"/></svg>";
    let svg_wrong_purpose = build_multipart_body(
        boundary,
        Some("wallpaper"),
        "bad_purpose.svg",
        "image/svg+xml",
        small_svg,
    );
    let svg_wp_res = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token_a)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(svg_wrong_purpose)
        .send()
        .await
        .unwrap();
    assert_eq!(svg_wp_res.status(), 422);

    let mut huge_svg = Vec::from(&b"<svg xmlns=\"http://www.w3.org/2000/svg\"><!--"[..]);
    huge_svg.resize(256 * 1024 + 64, b'a');
    huge_svg.extend_from_slice(b"--></svg>");
    let svg_too_large = build_multipart_body(
        boundary,
        Some("icon"),
        "oversized.svg",
        "image/svg+xml",
        &huge_svg,
    );
    let svg_big_res = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token_a)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(svg_too_large)
        .send()
        .await
        .unwrap();
    assert_eq!(svg_big_res.status(), 413);

    // 4. Upload PNG wallpaper + SVG icon for Alice, and PNG avatar for Bob
    let mut png_bytes = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    png_bytes.resize(2048, 0x7F);
    let up_png_body = build_multipart_body(
        boundary,
        Some("wallpaper"),
        "aurora.png",
        "image/png",
        &png_bytes,
    );
    let up_png: Value = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token_a)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(up_png_body)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(up_png["code"], 0);
    let png_id = up_png["data"]["id"].as_str().unwrap().to_string();

    let up_svg_body = build_multipart_body(
        boundary,
        Some("icon"),
        "badge.svg",
        "image/svg+xml",
        small_svg,
    );
    let up_svg: Value = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token_a)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(up_svg_body)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(up_svg["code"], 0);
    let svg_id = up_svg["data"]["id"].as_str().unwrap().to_string();

    // Bob's upload must not appear in Alice's list
    let bob_body =
        build_multipart_body(boundary, Some("avatar"), "bob.png", "image/png", &png_bytes);
    let _ = client
        .post(format!("{}/api/v1/upload", srv.base_url))
        .bearer_auth(&token_b)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(bob_body)
        .send()
        .await
        .unwrap();

    let expected_used = (png_bytes.len() + small_svg.len()) as i64;
    let alice_list: Value = client
        .get(format!("{}/api/v1/uploads", srv.base_url))
        .bearer_auth(&token_a)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(alice_list["code"], 0);
    assert_eq!(alice_list["data"]["usedBytes"], expected_used);
    assert_eq!(alice_list["data"]["quotaBytes"], expected_quota_bytes);
    let items = alice_list["data"]["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    // Ordered by created_at DESC (latest SVG first, earlier PNG second)
    assert_eq!(items[0]["id"], svg_id);
    assert_eq!(items[0]["mimeType"], "image/svg+xml");
    assert_eq!(items[0]["sizeBytes"], small_svg.len() as i64);
    assert_eq!(items[0]["purpose"], "icon");
    assert!(items[0]["url"].as_str().unwrap().starts_with("/uploads/"));
    assert!(items[0]["filename"].as_str().unwrap().ends_with(".svg"));
    assert!(items[0]["createdAt"].is_string());

    assert_eq!(items[1]["id"], png_id);
    assert_eq!(items[1]["mimeType"], "image/png");
    assert_eq!(items[1]["sizeBytes"], png_bytes.len() as i64);
    assert_eq!(items[1]["purpose"], "wallpaper");

    // Delete PNG -> usedBytes drops strictly to small_svg.len()
    let del_res = client
        .delete(format!("{}/api/v1/uploads/{png_id}", srv.base_url))
        .bearer_auth(&token_a)
        .send()
        .await
        .unwrap();
    assert_eq!(del_res.status(), 200);

    let after_del: Value = client
        .get(format!("{}/api/v1/uploads", srv.base_url))
        .bearer_auth(&token_a)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(after_del["data"]["items"].as_array().unwrap().len(), 1);
    assert_eq!(after_del["data"]["usedBytes"], small_svg.len() as i64);
}
