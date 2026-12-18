//! WebDesk v2.1.0 backend feature & security regression tests.

mod common;

use chrono::{Duration as ChronoDuration, Utc};
use serde_json::{json, Value};
use sqlx::{sqlite::SqlitePoolOptions, Row};
use webdesk_backend::{
    db::{
        self, format_utc_rfc3339, list_applied_migrations, run_migrations,
        MIGRATION_0010_SHARE_METADATA,
    },
    models::{
        default_desktop_config_from_presets, load_presets_file, DesktopConfig, ExtensionProfile,
        SearchEngine, TodoItem, MAX_DESKTOP_ITEM_DESCRIPTION_CHARS, MAX_EXTENSION_PROFILES,
        MAX_EXTENSION_PROFILE_IDS,
    },
    routes::{
        directory::{extract_html_meta, extract_html_title, normalize_hex_theme_color},
        search::{build_translate_links, parse_google_translate_payload},
        widgets::{
            rss::{parse_rss_or_atom, rss_cache_key, RssFeedItem, RssFeedResponse},
            weather::{map_us_aqi_label, parse_open_meteo_forecast_payload, WeatherResponse},
        },
    },
};

use common::{register_user, TestServer};

fn sample_desktop_config() -> DesktopConfig {
    let presets = load_presets_file("../docs/presets.json").expect("load docs/presets.json");
    default_desktop_config_from_presets(&presets)
}

#[tokio::test]
async fn migration_0010_share_metadata_is_idempotent_for_partial_legacy_schemas() {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();

    // Simulate a legacy DB that already has `shares` with only `owner_user_id` added manually
    sqlx::query(
        r#"
        CREATE TABLE shares (
            code          TEXT PRIMARY KEY,
            value_json    TEXT NOT NULL,
            size_bytes    INTEGER NOT NULL DEFAULT 0,
            owner_user_id TEXT,
            expires_at    TEXT NOT NULL,
            created_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL
        )
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO shares (code, value_json, size_bytes, owner_user_id, expires_at, created_at, updated_at) VALUES ('OLD234', '{}', 2, 'u-old', '2099-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
    )
    .execute(&pool)
    .await
    .unwrap();

    run_migrations(&pool)
        .await
        .expect("run migrations on partial legacy shares table");
    run_migrations(&pool)
        .await
        .expect("second migration run must be idempotent");

    let cols: Vec<String> = sqlx::query("PRAGMA table_info(shares)")
        .fetch_all(&pool)
        .await
        .unwrap()
        .into_iter()
        .map(|r| r.get::<String, _>("name"))
        .collect();
    for expected in ["owner_user_id", "title", "scope"] {
        assert!(
            cols.iter().any(|c| c == expected),
            "missing shares.{expected} column"
        );
    }

    let idx_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_shares_owner_created'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(idx_count, 1);

    let (owner, title, scope): (Option<String>, Option<String>, String) =
        sqlx::query_as("SELECT owner_user_id, title, scope FROM shares WHERE code = 'OLD234'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(owner.as_deref(), Some("u-old"));
    assert_eq!(title, None);
    assert_eq!(scope, "full");

    let applied = list_applied_migrations(&pool).await.unwrap();
    assert!(applied
        .iter()
        .any(|(ver, _)| ver == MIGRATION_0010_SHARE_METADATA));
}

#[tokio::test]
async fn config_version_and_backup_detail_enforce_auth_and_ownership() {
    let server = TestServer::spawn_default().await;
    let client = reqwest::Client::new();

    // Unauthenticated requests rejected with 401
    assert_eq!(
        client
            .get(format!("{}/api/v1/config/version", server.base_url))
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    assert_eq!(
        client
            .get(format!("{}/api/v1/backups/nonexistent", server.base_url))
            .send()
            .await
            .unwrap()
            .status(),
        401
    );

    let (alice_token, _, _) = register_user(
        &client,
        &server.base_url,
        "v21_alice",
        "v21_alice@example.com",
    )
    .await;
    let (bob_token, _, _) =
        register_user(&client, &server.base_url, "v21_bob", "v21_bob@example.com").await;

    // Fresh user starts at version 0
    let v0: Value = client
        .get(format!("{}/api/v1/config/version", server.base_url))
        .bearer_auth(&alice_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(v0["code"], 0);
    assert_eq!(v0["data"]["version"], 0);
    assert!(v0["data"]["updatedAt"]
        .as_str()
        .is_some_and(|s| !s.is_empty()));

    // Save v2.1.0 enriched DesktopConfig (todo dueDate, pomodoro bindings, bang, rotateFavorites, extensionProfiles, rssUrl)
    let mut cfg = sample_desktop_config();
    cfg.pages[0].items[0].description = Some("轻量云桌面简介".to_string());
    cfg.search_engines[0].bang = Some("bd".to_string());
    cfg.settings.wallpaper.rotate_favorites = Some(true);
    cfg.widget_data.todos.push(TodoItem {
        id: "todo-v21".to_string(),
        text: "发布 v2.1.0".to_string(),
        done: false,
        priority: Some("high".to_string()),
        due_date: Some("2026-12-31".to_string()),
        created_at: "2026-12-09T00:00:00Z".to_string(),
    });
    cfg.widget_data.pomodoro.bound_todo_id = Some("todo-v21".to_string());
    cfg.widget_data.pomodoro.auto_start_next = Some(true);
    cfg.widget_data.pomodoro.notify_desktop = Some(true);
    cfg.widget_data.extension_profiles = Some(vec![ExtensionProfile {
        id: "prof-dev".to_string(),
        name: "开发模式".to_string(),
        enabled_ids: vec!["ext-devtools".to_string()],
        disabled_ids: vec!["ext-shopping".to_string()],
        updated_at: Some("2026-12-09T00:00:00Z".to_string()),
    }]);

    let save_res: Value = client
        .put(format!("{}/api/v1/config", server.base_url))
        .bearer_auth(&alice_token)
        .json(&json!({ "config": cfg, "expectedVersion": 0 }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(save_res["code"], 0);
    assert_eq!(save_res["data"]["version"], 1);
    let saved_updated_at = save_res["data"]["updatedAt"].as_str().unwrap().to_string();

    // GET /config/version matches saved version and updatedAt
    let v1: Value = client
        .get(format!("{}/api/v1/config/version", server.base_url))
        .bearer_auth(&alice_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(v1["data"]["version"], 1);
    assert_eq!(v1["data"]["updatedAt"], saved_updated_at);

    // Verify GET /config preserved all v2.1.0 fields losslessly
    let fetched_cfg: Value = client
        .get(format!("{}/api/v1/config", server.base_url))
        .bearer_auth(&alice_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        fetched_cfg["data"]["config"]["searchEngines"][0]["bang"],
        "bd"
    );
    assert_eq!(
        fetched_cfg["data"]["config"]["settings"]["wallpaper"]["rotateFavorites"],
        true
    );
    assert_eq!(
        fetched_cfg["data"]["config"]["widgetData"]["pomodoro"]["boundTodoId"],
        "todo-v21"
    );
    assert_eq!(
        fetched_cfg["data"]["config"]["widgetData"]["extensionProfiles"][0]["name"],
        "开发模式"
    );

    // Create a cloud backup and fetch its detail via GET /api/v1/backups/{id}
    let backup_created: Value = client
        .post(format!("{}/api/v1/backups", server.base_url))
        .bearer_auth(&alice_token)
        .json(&json!({ "note": "发版前快照", "source": "manual" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(backup_created["code"], 0);
    let backup_id = backup_created["data"]["id"].as_str().unwrap().to_string();

    let detail_res = client
        .get(format!("{}/api/v1/backups/{backup_id}", server.base_url))
        .bearer_auth(&alice_token)
        .send()
        .await
        .unwrap();
    assert_eq!(detail_res.status(), 200);
    let detail_json: Value = detail_res.json().await.unwrap();
    assert_eq!(detail_json["code"], 0);
    assert_eq!(detail_json["data"]["id"], backup_id);
    assert_eq!(detail_json["data"]["note"], "发版前快照");
    assert_eq!(detail_json["data"]["source"], "manual");
    assert!(detail_json["data"]["sizeBytes"].as_i64().unwrap() > 0);
    let backup_todos = detail_json["data"]["config"]["widgetData"]["todos"]
        .as_array()
        .expect("backup todos array");
    let v21_todo = backup_todos
        .iter()
        .find(|item| item["id"] == "todo-v21")
        .expect("backup must contain todo-v21");
    assert_eq!(v21_todo["dueDate"], "2026-12-31");

    // Cross-user IDOR attempt returns 404
    let bob_detail = client
        .get(format!("{}/api/v1/backups/{backup_id}", server.base_url))
        .bearer_auth(&bob_token)
        .send()
        .await
        .unwrap();
    assert_eq!(bob_detail.status(), 404);

    // Non-existent backup returns 404
    let missing_detail = client
        .get(format!("{}/api/v1/backups/does-not-exist", server.base_url))
        .bearer_auth(&alice_token)
        .send()
        .await
        .unwrap();
    assert_eq!(missing_detail.status(), 404);

    server.shutdown().await;
}

#[tokio::test]
async fn share_metadata_list_mine_and_owner_delete_work_end_to_end() {
    let server = TestServer::spawn_default().await;
    let client = reqwest::Client::new();
    let cfg = sample_desktop_config();

    let (alice_token, _, alice_id) = register_user(
        &client,
        &server.base_url,
        "sh_alice",
        "sh_alice@example.com",
    )
    .await;
    let (bob_token, _, _) =
        register_user(&client, &server.base_url, "sh_bob", "sh_bob@example.com").await;

    // 1. Validation rejects invalid scope and >60-char title
    let bad_scope = client
        .post(format!("{}/api/v1/share", server.base_url))
        .bearer_auth(&alice_token)
        .json(&json!({ "config": cfg, "scope": "invalid" }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_scope.status(), 400);

    let bad_title = client
        .post(format!("{}/api/v1/share", server.base_url))
        .bearer_auth(&alice_token)
        .json(&json!({ "config": cfg, "title": "标".repeat(61) }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_title.status(), 400);

    // 2. Alice creates two shares with title + scope
    let s1: Value = client
        .post(format!("{}/api/v1/share", server.base_url))
        .bearer_auth(&alice_token)
        .json(&json!({
            "config": cfg,
            "ttl": "24h",
            "title": "  前端开发单页  ",
            "scope": "page"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(s1["code"], 0);
    let code1 = s1["data"]["code"].as_str().unwrap().to_string();
    assert_eq!(s1["data"]["title"], "前端开发单页");
    assert_eq!(s1["data"]["scope"], "page");

    let s2: Value = client
        .post(format!("{}/api/v1/share", server.base_url))
        .bearer_auth(&alice_token)
        .json(&json!({
            "config": cfg,
            "ttl": "7d",
            "title": "日落主题",
            "scope": "theme"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let code2 = s2["data"]["code"].as_str().unwrap().to_string();
    assert_eq!(s2["data"]["scope"], "theme");

    // 3. Anonymous user creates a share (owner_user_id IS NULL, default scope = "full")
    let anon_share: Value = client
        .post(format!("{}/api/v1/share", server.base_url))
        .json(&json!({ "config": cfg }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(anon_share["code"], 0);
    let anon_code = anon_share["data"]["code"].as_str().unwrap().to_string();
    assert_eq!(anon_share["data"]["scope"], "full");
    assert!(anon_share["data"].get("title").is_none());

    // Insert an expired share owned by Alice directly to verify `/share/mine` filters expired rows
    let past = format_utc_rfc3339(Utc::now() - ChronoDuration::hours(2));
    sqlx::query(
        "INSERT INTO shares (code, value_json, size_bytes, owner_user_id, title, scope, expires_at, created_at, updated_at) VALUES ('EXP234', '{}', 2, ?1, '已过期', 'full', ?2, ?2, ?2)",
    )
    .bind(&alice_id)
    .bind(&past)
    .execute(&server.state.db)
    .await
    .unwrap();

    // 4. GET /api/v1/share/{code} returns title, scope, and accurate `isOwner`
    let alice_view: Value = client
        .get(format!("{}/api/v1/share/{code1}", server.base_url))
        .bearer_auth(&alice_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(alice_view["data"]["title"], "前端开发单页");
    assert_eq!(alice_view["data"]["scope"], "page");
    assert_eq!(alice_view["data"]["isOwner"], true);

    let bob_view: Value = client
        .get(format!("{}/api/v1/share/{code1}", server.base_url))
        .bearer_auth(&bob_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(bob_view["data"]["isOwner"], false);

    let anon_view: Value = client
        .get(format!("{}/api/v1/share/{code1}", server.base_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(anon_view["data"]["isOwner"], false);

    // 5. GET /api/v1/share/mine requires auth and lists only Alice's unexpired shares (newest first)
    assert_eq!(
        client
            .get(format!("{}/api/v1/share/mine", server.base_url))
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    let mine: Value = client
        .get(format!("{}/api/v1/share/mine", server.base_url))
        .bearer_auth(&alice_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(mine["code"], 0);
    let items = mine["data"]["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["code"], code2);
    assert_eq!(items[0]["title"], "日落主题");
    assert_eq!(items[0]["scope"], "theme");
    assert_eq!(items[1]["code"], code1);

    let bob_mine: Value = client
        .get(format!("{}/api/v1/share/mine", server.base_url))
        .bearer_auth(&bob_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(bob_mine["data"]["items"].as_array().unwrap().len(), 0);

    // 6. DELETE /api/v1/share/{code} ownership enforcement
    // Anonymous caller -> 401
    assert_eq!(
        client
            .delete(format!("{}/api/v1/share/{code1}", server.base_url))
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    // Bob cannot delete Alice's share -> 403
    assert_eq!(
        client
            .delete(format!("{}/api/v1/share/{code1}", server.base_url))
            .bearer_auth(&bob_token)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    // Alice cannot delete an anonymous share -> 403
    assert_eq!(
        client
            .delete(format!("{}/api/v1/share/{anon_code}", server.base_url))
            .bearer_auth(&alice_token)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    // Non-existent / invalid code -> 404
    assert_eq!(
        client
            .delete(format!("{}/api/v1/share/ZZZZZZ", server.base_url))
            .bearer_auth(&alice_token)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    // Owner deletes own share -> 200 `{ deleted: true, code }`
    let del_res = client
        .delete(format!(
            "{}/api/v1/share/{}",
            server.base_url,
            code1.to_lowercase()
        ))
        .bearer_auth(&alice_token)
        .send()
        .await
        .unwrap();
    assert_eq!(del_res.status(), 200);
    let del_json: Value = del_res.json().await.unwrap();
    assert_eq!(del_json["code"], 0);
    assert_eq!(del_json["data"]["deleted"], true);
    assert_eq!(del_json["data"]["code"], code1);

    // Deleted share is now 404 and absent from `/share/mine`
    assert_eq!(
        client
            .get(format!("{}/api/v1/share/{code1}", server.base_url))
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    let mine_after: Value = client
        .get(format!("{}/api/v1/share/mine", server.base_url))
        .bearer_auth(&alice_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(mine_after["data"]["items"].as_array().unwrap().len(), 1);
    assert_eq!(mine_after["data"]["items"][0]["code"], code2);

    server.shutdown().await;
}

#[test]
fn fetch_icon_meta_parser_extracts_theme_color_og_title_and_description() {
    assert_eq!(
        normalize_hex_theme_color("#f0a").as_deref(),
        Some("#FF00AA")
    );
    assert_eq!(
        normalize_hex_theme_color("  #1a2b3c ").as_deref(),
        Some("#1A2B3C")
    );
    for invalid in [
        "red",
        "rgb(1,2,3)",
        "#1234",
        "#12345678",
        "#ggg",
        "javascript:1",
    ] {
        assert_eq!(
            normalize_hex_theme_color(invalid),
            None,
            "expected invalid theme-color {invalid:?} to be rejected"
        );
    }

    let long_desc = "这".repeat(200);
    let html = format!(
        r##"
        <html>
          <head>
            <title>   </title>
            <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#111">
            <meta name="theme-color" content="#0ea5e9">
            <meta property="og:title" content="  WebDesk &amp; &#x4E91;&#26700;&#38754;  ">
            <meta name="description" content="  Hello &mdash; {long_desc}  ">
          </head>
        </html>
        "##
    );
    assert_eq!(extract_html_title(&html), None);
    let meta = extract_html_meta(&html);
    assert_eq!(meta.theme_color.as_deref(), Some("#0EA5E9"));
    assert_eq!(meta.og_title.as_deref(), Some("WebDesk & 云桌面"));
    let desc = meta.description.expect("meta description");
    assert!(desc.starts_with("Hello — 这"));
    assert_eq!(desc.chars().count(), 140);

    // Fallback to media theme-color & og:description when unconditioned / name=description absent
    let og_only_html = r##"
        <html>
          <head>
            <meta name="theme-color" media="(prefers-color-scheme: light)" content="#abc">
            <meta name="theme-color" content="not-a-hex">
            <meta property="og:description" content="OpenGraph &amp; Description">
          </head>
        </html>
    "##;
    let og_meta = extract_html_meta(og_only_html);
    assert_eq!(og_meta.theme_color.as_deref(), Some("#AABBCC"));
    assert_eq!(
        og_meta.description.as_deref(),
        Some("OpenGraph & Description")
    );
}

#[test]
fn weather_hourly_uv_aqi_parsing_and_backward_compat_work() {
    assert_eq!(map_us_aqi_label(0), "优");
    assert_eq!(map_us_aqi_label(50), "优");
    assert_eq!(map_us_aqi_label(51), "良");
    assert_eq!(map_us_aqi_label(100), "良");
    assert_eq!(map_us_aqi_label(125), "轻度污染");
    assert_eq!(map_us_aqi_label(175), "中度污染");
    assert_eq!(map_us_aqi_label(250), "重度污染");
    assert_eq!(map_us_aqi_label(350), "严重污染");

    let mut hourly_times = Vec::new();
    let mut hourly_temps = Vec::new();
    let mut hourly_codes = Vec::new();
    let mut hourly_precips = Vec::new();
    for h in 0..36 {
        let day = if h < 24 { "2026-12-09" } else { "2026-12-10" };
        hourly_times.push(format!("{day}T{:02}:00", h % 24));
        hourly_temps.push(10.0 + (h as f64) * 0.5);
        hourly_codes.push(if h % 4 == 0 { 61 } else { 1 });
        hourly_precips.push((h * 3) % 100);
    }

    let payload = json!({
        "current": {
            "time": "2026-12-09T10:15",
            "temperature_2m": 16.5,
            "relative_humidity_2m": 55,
            "apparent_temperature": 15.8,
            "weather_code": 1,
            "wind_speed_10m": 12.3,
            "uv_index": 4.2
        },
        "hourly": {
            "time": hourly_times,
            "temperature_2m": hourly_temps,
            "weather_code": hourly_codes,
            "precipitation_probability": hourly_precips
        },
        "daily": {
            "time": ["2026-12-09", "2026-12-10"],
            "temperature_2m_max": [20.0, 18.0],
            "temperature_2m_min": [9.0, 7.0],
            "weather_code": [1, 61],
            "sunrise": ["2026-12-09T06:45", "2026-12-10T06:46"],
            "sunset": ["2026-12-09T17:10", "2026-12-10T17:10"],
            "precipitation_probability_max": [15, 80],
            "uv_index_max": [5.1, 2.4]
        }
    });

    let parsed = parse_open_meteo_forecast_payload(
        &payload,
        "杭州",
        "中国",
        30.27,
        120.15,
        Some((42, map_us_aqi_label(42).to_string())),
    )
    .expect("parse weather payload");
    assert_eq!(parsed.uv_index, Some(4.2));
    assert_eq!(parsed.aqi, Some(42));
    assert_eq!(parsed.aqi_label.as_deref(), Some("优"));
    assert_eq!(parsed.daily[0].precip_prob, Some(15));
    assert_eq!(parsed.daily[0].uv_index_max, Some(5.1));
    assert_eq!(parsed.daily[1].precip_prob, Some(80));

    let hourly = parsed.hourly.expect("hourly data");
    assert_eq!(hourly.len(), 12);
    assert_eq!(hourly[0].time, "2026-12-09T10:00");
    assert_eq!(hourly[1].time, "2026-12-09T12:00");
    assert_eq!(hourly[11].time, "2026-12-10T08:00");
    assert_eq!(hourly[0].precip_prob, Some(30));

    // When AQI fails, weather response still succeeds cleanly with None
    let no_aqi =
        parse_open_meteo_forecast_payload(&payload, "杭州", "中国", 30.27, 120.15, None).unwrap();
    assert!(no_aqi.aqi.is_none());
    assert!(no_aqi.aqi_label.is_none());

    // Backward compatibility with legacy cached WeatherResponse without new optional fields
    let legacy_weather = json!({
        "city": "北京",
        "country": "中国",
        "lat": 39.9,
        "lon": 116.4,
        "temperature": 18.0,
        "feelsLike": 17.5,
        "humidity": 40,
        "windSpeed": 5.0,
        "weatherCode": 0,
        "conditionText": "晴",
        "icon": "clear",
        "daily": [],
        "updatedAt": "2026-12-09T00:00:00Z",
        "isFallback": false
    });
    let deserialized: WeatherResponse = serde_json::from_value(legacy_weather).unwrap();
    assert!(deserialized.uv_index.is_none());
    assert!(deserialized.aqi.is_none());
    assert!(deserialized.hourly.is_none());
}

#[test]
fn rss_and_atom_parser_handles_cdata_strips_html_and_blocks_unsafe_links() {
    let rss_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0">
      <channel>
        <title><![CDATA[Rust &amp; WebDesk 周刊]]></title>
        <item>
          <guid>post-1</guid>
          <title><![CDATA[<b>安全</b>解析 5 &lt; 10]]></title>
          <link>https://example.com/posts/1</link>
          <pubDate>Wed, 09 Dec 2026 08:00:00 GMT</pubDate>
          <description><![CDATA[<script>alert(1)</script><p>Hello <b>World</b> &mdash; 测试摘要</p>]]></description>
        </item>
        <item>
          <title>恶意脚本条目</title>
          <link>javascript:alert(1)</link>
          <description>Should be dropped</description>
        </item>
        <item>
          <title>XML转义HTML</title>
          <link>/posts/relative</link>
          <description>&lt;div&gt;Escaped &lt;em&gt;HTML&lt;/em&gt; &amp;amp; entities&lt;/div&gt;</description>
        </item>
      </channel>
    </rss>"#;

    let (title, items) =
        parse_rss_or_atom(rss_xml, "https://example.com/feed.xml", 15).expect("parse rss 2.0");
    assert_eq!(title, "Rust & WebDesk 周刊");
    assert_eq!(items.len(), 2, "javascript: link item must be dropped");
    assert_eq!(items[0].id, "post-1");
    assert_eq!(items[0].title, "安全 解析 5 < 10");
    assert_eq!(items[0].url, "https://example.com/posts/1");
    assert_eq!(
        items[0].published_at.as_deref(),
        Some("Wed, 09 Dec 2026 08:00:00 GMT")
    );
    let desc0 = items[0].desc.as_deref().unwrap();
    assert!(!desc0.contains("<script"));
    assert!(!desc0.contains("alert(1)"));
    assert!(!desc0.contains('<'));
    assert_eq!(desc0, "Hello World — 测试摘要");
    assert_eq!(items[1].url, "https://example.com/posts/relative");
    assert_eq!(items[1].desc.as_deref(), Some("Escaped HTML & entities"));

    let atom_xml = r#"<?xml version="1.0" encoding="utf-8"?>
    <feed xmlns="http://www.w3.org/2005/Atom">
      <title>Atom Feed 示例</title>
      <entry>
        <id>urn:uuid:atom-1</id>
        <title>Atom 第一篇</title>
        <link rel="self" href="https://atom.example.com/self.xml" />
        <link rel="alternate" type="text/html" href="https://atom.example.com/article/1" />
        <updated>2026-12-09T12:00:00Z</updated>
        <summary type="html">&lt;p&gt;纯文本&lt;b&gt;摘要&lt;/b&gt;&lt;/p&gt;</summary>
      </entry>
    </feed>"#;

    let (atom_title, atom_items) =
        parse_rss_or_atom(atom_xml, "https://atom.example.com/feed.atom", 15).expect("parse atom");
    assert_eq!(atom_title, "Atom Feed 示例");
    assert_eq!(atom_items.len(), 1);
    assert_eq!(atom_items[0].id, "urn:uuid:atom-1");
    assert_eq!(atom_items[0].url, "https://atom.example.com/article/1");
    assert_eq!(
        atom_items[0].published_at.as_deref(),
        Some("2026-12-09T12:00:00Z")
    );
    assert_eq!(atom_items[0].desc.as_deref(), Some("纯文本 摘要"));

    // Plain HTML page must not parse as a valid RSS/Atom feed
    assert!(parse_rss_or_atom(
        "<!doctype html><html><body><h1>Login</h1></body></html>",
        "https://example.com/",
        15
    )
    .is_none());
}

#[tokio::test]
async fn rss_endpoint_blocks_ssrf_targets_and_serves_cached_feed_with_limit() {
    let server = TestServer::spawn_default().await;
    let client = reqwest::Client::new();

    // Missing/empty url -> 400
    assert_eq!(
        client
            .get(format!("{}/api/v1/widgets/rss?url=", server.base_url))
            .send()
            .await
            .unwrap()
            .status(),
        400
    );

    // SSRF targets strictly rejected with 400
    for blocked in [
        "http://127.0.0.1/rss.xml",
        "http://localhost/feed.xml",
        "http://169.254.169.254/latest/meta-data",
        "http://192.168.1.1/feed",
        "http://10.0.0.1/feed",
        "https://example.com:8443/feed.xml",
        "file:///etc/passwd",
        "javascript:alert(1)",
    ] {
        let resp = client
            .get(format!("{}/api/v1/widgets/rss", server.base_url))
            .query(&[("url", blocked)])
            .send()
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            400,
            "expected SSRF/unsafe RSS target {blocked} to be rejected with 400"
        );
    }

    // Seed L2 cache for a valid public feed URL and verify response contract + limit clamping
    let feed_url = "https://example.com/feed.xml";
    let key = rss_cache_key(feed_url);
    let cached_feed = RssFeedResponse {
        feed_url: feed_url.to_string(),
        title: "示例订阅".to_string(),
        updated_at: "2026-12-09T12:00:00.000Z".to_string(),
        items: (1..=5)
            .map(|i| RssFeedItem {
                id: format!("id-{i}"),
                title: format!("文章 {i}"),
                url: format!("https://example.com/p/{i}"),
                published_at: Some("2026-12-09T10:00:00Z".to_string()),
                desc: Some(format!("摘要 {i}")),
            })
            .collect(),
    };
    db::cache_set(
        &server.state.db,
        &key,
        &serde_json::to_string(&cached_feed).unwrap(),
        600,
    )
    .await
    .unwrap();

    let res = client
        .get(format!("{}/api/v1/widgets/rss", server.base_url))
        .query(&[("url", feed_url), ("limit", "2")])
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 200);
    let body: Value = res.json().await.unwrap();
    assert_eq!(body["code"], 0);
    assert_eq!(body["data"]["feedUrl"], feed_url);
    assert_eq!(body["data"]["title"], "示例订阅");
    let items = body["data"]["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["title"], "文章 1");
    assert_eq!(items[0]["publishedAt"], "2026-12-09T10:00:00Z");

    server.shutdown().await;
}

#[test]
fn google_translate_dict_phonetic_and_youdao_link_work() {
    let payload = json!([
        [
            ["你好", "hello", null, null, 10],
            [null, null, "Nǐ hǎo", "həˈlō"]
        ],
        [
            [
                "interjection",
                ["你好", "喂", "哈喽", "你好", "您好", "嗨", "多余项"]
            ],
            ["noun", ["问候"]],
            ["verb", ["打招呼"]],
            ["adjective", ["友好的"]],
            ["adverb", ["应该被截断的第五个词性"]]
        ],
        "en"
    ]);

    let parsed = parse_google_translate_payload(&payload, "hello", "auto")
        .expect("parse google translate payload");
    assert_eq!(parsed.translated_text, "你好");
    assert_eq!(parsed.detected_lang, "en");
    assert_eq!(parsed.phonetic.as_deref(), Some("həˈlō"));
    let defs = parsed.definitions.expect("definitions");
    assert_eq!(defs.len(), 4, "definitions must be capped at 4 entries");
    assert_eq!(defs[0].pos, "interjection");
    assert_eq!(
        defs[0].terms,
        vec!["你好", "喂", "哈喽", "您好", "嗨"],
        "terms must deduplicate and cap at 5"
    );

    // Long sentence without dictionary definitions
    let sentence_payload = json!([[["你好世界", "hello world", null, null, 1]], null, "en"]);
    let sentence =
        parse_google_translate_payload(&sentence_payload, "hello world", "auto").unwrap();
    assert_eq!(sentence.translated_text, "你好世界");
    assert!(sentence.phonetic.is_none());
    assert!(sentence.definitions.is_none());

    // Youdao link encodes query parameter cleanly
    let links = build_translate_links("hello world & 编程", "auto", "zh-CN", true);
    assert_eq!(
        links.youdao,
        "https://dict.youdao.com/result?word=hello%20world%20%26%20%E7%BC%96%E7%A8%8B&lang=en"
    );
}

#[test]
fn v21_dto_validators_enforce_due_date_bang_description_profiles_and_rss_url() {
    let base = sample_desktop_config();

    // 1. TodoItem.due_date strict YYYY-MM-DD
    for valid_date in ["2026-12-31", "2024-02-29", ""] {
        let mut cfg = base.clone();
        cfg.widget_data.todos.push(TodoItem {
            id: "t-ok".to_string(),
            text: "ok".to_string(),
            done: false,
            priority: None,
            due_date: Some(valid_date.to_string()),
            created_at: "2026-12-09T00:00:00Z".to_string(),
        });
        assert!(
            cfg.validate().is_ok(),
            "expected dueDate {valid_date:?} to pass"
        );
    }
    for bad_date in [
        "2026/12/31",
        "2026-02-30",
        "2026-13-01",
        "2026-1-5",
        "not-a-date",
    ] {
        let mut cfg = base.clone();
        cfg.widget_data.todos.push(TodoItem {
            id: "t-bad".to_string(),
            text: "bad".to_string(),
            done: false,
            priority: None,
            due_date: Some(bad_date.to_string()),
            created_at: "2026-12-09T00:00:00Z".to_string(),
        });
        assert!(
            cfg.validate().is_err(),
            "expected dueDate {bad_date:?} to fail"
        );
    }

    // 2. DesktopItem.description max 160 chars
    let mut desc_ok = base.clone();
    desc_ok.pages[0].items[0].description = Some("a".repeat(MAX_DESKTOP_ITEM_DESCRIPTION_CHARS));
    assert!(desc_ok.validate().is_ok());

    let mut desc_too_long = base.clone();
    desc_too_long.pages[0].items[0].description =
        Some("a".repeat(MAX_DESKTOP_ITEM_DESCRIPTION_CHARS + 1));
    assert!(desc_too_long.validate().is_err());

    // 3. SearchEngine.bang ASCII alnum, max 12 chars
    let mut bang_ok = base.clone();
    bang_ok.search_engines.push(SearchEngine {
        id: "gh-custom".to_string(),
        name: "GitHub".to_string(),
        url: "https://github.com/search?q={query}".to_string(),
        icon: None,
        enabled: true,
        default_active: None,
        is_custom: Some(true),
        bang: Some("gh2026".to_string()),
    });
    assert!(bang_ok.validate().is_ok());

    for bad_bang in ["g h", "gh!", "中文", "1234567890123"] {
        let mut cfg = base.clone();
        cfg.search_engines[0].bang = Some(bad_bang.to_string());
        assert!(
            cfg.validate().is_err(),
            "expected bang {bad_bang:?} to fail"
        );
    }

    // 4. WidgetData.extension_profiles limits (<= 20 profiles, <= 200 ids each)
    let mut too_many_profiles = base.clone();
    too_many_profiles.widget_data.extension_profiles = Some(
        (0..=MAX_EXTENSION_PROFILES)
            .map(|i| ExtensionProfile {
                id: format!("p-{i}"),
                name: format!("预设 {i}"),
                enabled_ids: vec![],
                disabled_ids: vec![],
                updated_at: None,
            })
            .collect(),
    );
    assert!(too_many_profiles.validate().is_err());

    let mut too_many_ids = base.clone();
    too_many_ids.widget_data.extension_profiles = Some(vec![ExtensionProfile {
        id: "p-big".to_string(),
        name: "大预设".to_string(),
        enabled_ids: (0..=MAX_EXTENSION_PROFILE_IDS)
            .map(|i| format!("ext-{i}"))
            .collect(),
        disabled_ids: vec![],
        updated_at: None,
    }]);
    assert!(too_many_ids.validate().is_err());

    // 5. Hotlist widget config `rssUrl` validation
    let mut rss_ok = base.clone();
    rss_ok.pages[0].items[0].config = Some(json!({
        "rssUrl": "https://example.com/rss.xml",
        "rssTitle": "技术博客"
    }));
    assert!(rss_ok.validate().is_ok());

    let mut rss_bad = base.clone();
    rss_bad.pages[0].items[0].config = Some(json!({
        "rssUrl": "javascript:alert(1)"
    }));
    assert!(rss_bad.validate().is_err());
}

#[tokio::test]
async fn auth_sliding_session_refresh_extends_expiry_preserves_sid_and_rejects_revoked() {
    let server = TestServer::spawn_default().await;
    let client = reqwest::Client::new();

    // 1. Register user -> creates tracked session with `sid`
    let (token, _cookie_pair, user_id) = register_user(
        &client,
        &server.base_url,
        "slider_alice",
        "slider_alice@example.com",
    )
    .await;
    let initial_claims =
        webdesk_backend::crypto::verify_jwt(&token, server.state.config.jwt_secret.as_str())
            .expect("verify initial JWT");
    let sid = initial_claims
        .sid
        .clone()
        .expect("new session token must carry sid");

    // Fresh token (< half lifetime) should expose X-Session-Expires-At without X-Session-Refresh
    let fresh_me = client
        .get(format!("{}/api/v1/user/me", server.base_url))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(fresh_me.status(), 200);
    assert!(fresh_me.headers().get("x-session-expires-at").is_some());
    assert!(fresh_me.headers().get("x-session-refresh").is_none());

    // 2. Simulate an aging token (> half of 7-day lifetime elapsed) with the same `sid`
    let now = Utc::now();
    let aging_iat = (now - ChronoDuration::days(5)).timestamp().max(0) as u64;
    let aging_exp = (now + ChronoDuration::days(2)).timestamp().max(0) as u64;
    let old_db_expires_at = format_utc_rfc3339(now + ChronoDuration::days(2));
    sqlx::query("UPDATE user_sessions SET expires_at = ?1 WHERE id = ?2")
        .bind(&old_db_expires_at)
        .bind(&sid)
        .execute(&server.state.db)
        .await
        .unwrap();
    server.state.invalidate_session_cache(&sid).await;
    // Clear revocation tombstone planted by invalidate_session_cache for test setup
    server.state.session_cache.write().await.remove(&sid);

    let aging_claims = webdesk_backend::crypto::Claims {
        sub: user_id.clone(),
        username: "slider_alice".to_string(),
        iat: aging_iat,
        exp: aging_exp,
        ver: initial_claims.ver,
        sid: Some(sid.clone()),
    };
    let aging_token = jsonwebtoken::encode(
        &jsonwebtoken::Header::new(jsonwebtoken::Algorithm::HS256),
        &aging_claims,
        &jsonwebtoken::EncodingKey::from_secret(server.state.config.jwt_secret.as_bytes()).unwrap(),
    )
    .unwrap();

    let aging_me = client
        .get(format!("{}/api/v1/user/me", server.base_url))
        .bearer_auth(&aging_token)
        .send()
        .await
        .unwrap();
    assert_eq!(aging_me.status(), 200);
    assert_eq!(
        aging_me
            .headers()
            .get("x-session-refresh")
            .and_then(|v| v.to_str().ok()),
        Some("1")
    );

    // 3. Refresh via Bearer token -> reuses same `sid`, extends DB expires_at & JWT exp, sets cookie
    let refresh_res = client
        .post(format!("{}/api/v1/auth/refresh", server.base_url))
        .bearer_auth(&aging_token)
        .header("user-agent", "Mozilla/5.0 Chrome/130.0.0.0 Windows")
        .send()
        .await
        .unwrap();
    assert_eq!(refresh_res.status(), 200);
    assert_eq!(
        refresh_res
            .headers()
            .get("cache-control")
            .and_then(|v| v.to_str().ok()),
        Some("no-store")
    );
    let set_cookie = refresh_res
        .headers()
        .get("set-cookie")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(set_cookie.contains("webdesk_token="));

    let refresh_body: Value = refresh_res.json().await.unwrap();
    let refreshed_token = refresh_body["data"]["token"]
        .as_str()
        .expect("refreshed token")
        .to_string();
    let refreshed_claims = webdesk_backend::crypto::verify_jwt(
        &refreshed_token,
        server.state.config.jwt_secret.as_str(),
    )
    .expect("verify refreshed JWT");
    assert_eq!(
        refreshed_claims.sid.as_deref(),
        Some(sid.as_str()),
        "sliding refresh must preserve existing session ID"
    );
    assert!(
        refreshed_claims.exp > aging_exp + 25 * 86_400,
        "refreshed JWT exp must extend close to full default 30-day window"
    );

    let (session_count, db_expires_after): (i64, String) = sqlx::query_as(
        "SELECT (SELECT COUNT(*) FROM user_sessions WHERE user_id = ?1 AND revoked_at IS NULL), expires_at FROM user_sessions WHERE id = ?2",
    )
    .bind(&user_id)
    .bind(&sid)
    .fetch_one(&server.state.db)
    .await
    .unwrap();
    assert_eq!(session_count, 1, "must not duplicate device session rows");
    assert!(
        db_expires_after > old_db_expires_at,
        "DB session expires_at must be extended"
    );

    // 4. Cookie-based refresh enforces CSRF origin check (fail-closed without Origin/Referer)
    let cookie_header = format!("webdesk_token={refreshed_token}");
    let csrf_rejected = client
        .post(format!("{}/api/v1/auth/refresh", server.base_url))
        .header("cookie", &cookie_header)
        .send()
        .await
        .unwrap();
    assert_eq!(csrf_rejected.status(), 403);

    let cookie_ok = client
        .post(format!("{}/api/v1/auth/refresh", server.base_url))
        .header("cookie", &cookie_header)
        .header("origin", &server.base_url)
        .send()
        .await
        .unwrap();
    assert_eq!(cookie_ok.status(), 200);

    // 5. Legacy JWT without `sid` is recommended for refresh and seamlessly upgraded to a tracked session
    let legacy_token = webdesk_backend::crypto::sign_jwt_with_version(
        &user_id,
        "slider_alice",
        initial_claims.ver,
        server.state.config.jwt_secret.as_str(),
        server.state.config.jwt_expires_days,
    )
    .unwrap();
    let legacy_me = client
        .get(format!("{}/api/v1/user/me", server.base_url))
        .bearer_auth(&legacy_token)
        .send()
        .await
        .unwrap();
    assert_eq!(legacy_me.status(), 200);
    assert_eq!(
        legacy_me
            .headers()
            .get("x-session-refresh")
            .and_then(|v| v.to_str().ok()),
        Some("1")
    );
    let upgraded_res = client
        .post(format!("{}/api/v1/auth/refresh", server.base_url))
        .bearer_auth(&legacy_token)
        .send()
        .await
        .unwrap();
    assert_eq!(upgraded_res.status(), 200);
    let upgraded_body: Value = upgraded_res.json().await.unwrap();
    let upgraded_claims = webdesk_backend::crypto::verify_jwt(
        upgraded_body["data"]["token"].as_str().unwrap(),
        server.state.config.jwt_secret.as_str(),
    )
    .unwrap();
    assert!(
        upgraded_claims.sid.is_some(),
        "legacy token refresh must upgrade to a tracked sid"
    );

    // 6. Revoked session MUST be rejected on /auth/refresh
    let logout_res = client
        .post(format!("{}/api/v1/auth/logout", server.base_url))
        .bearer_auth(&refreshed_token)
        .send()
        .await
        .unwrap();
    assert_eq!(logout_res.status(), 200);

    let revoked_refresh = client
        .post(format!("{}/api/v1/auth/refresh", server.base_url))
        .bearer_auth(&refreshed_token)
        .send()
        .await
        .unwrap();
    assert_eq!(revoked_refresh.status(), 401);
}
