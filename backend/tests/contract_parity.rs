//! Cross-language contract parity integration tests (`@webdesk/shared` <-> Rust Backend <-> `docs/presets.json`).
//!
//! Directly parses `../packages/shared/src/index.ts`, `../docs/presets.json`, and Rust backend sources/APIs
//! so any unilateral drift in auth cookies, protocol envelopes, tile/widget/action enumerations,
//! quota limits, or rate-limit defaults fails `cargo test` immediately.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};

use regex::Regex;
use serde_json::Value;
use webdesk_backend::{
    config::{
        default_trusted_proxies, AppConfig, DEFAULT_DIRECTORY_PROXY_RATE_LIMIT_PER_MIN,
        DEFAULT_EXTENSION_ID, DEFAULT_MAX_UPLOAD_QUOTA_MB, DEFAULT_UPLOAD_RATE_LIMIT_PER_MIN,
        MIN_METRICS_TOKEN_BYTES,
    },
    error::{reason_codes, AppError},
    middleware::{auth::AUTH_COOKIE_NAME, request_id::REQUEST_ID_HEADER},
    models::{
        default_desktop_config_from_presets, load_presets_file, ApiResponse, AuthRateLimiter,
        DesktopConfig, DesktopItem, DesktopPage, DockItem, ShardedRateLimiter,
        AUTH_LOGIN_SUCCESS_RATE_LIMIT_PER_MIN, MAX_LOGIN_FAILURES_PER_WINDOW,
        MAX_LOGIN_IP_FAILURES_PER_WINDOW, MAX_SHARES_PER_WINDOW, MAX_URL_LENGTH, SHARE_WINDOW,
    },
    routes::{
        auth::{MAX_ACTIVE_SESSIONS_PER_USER, MAX_SESSIONS_LIST_LIMIT},
        share::{parse_share_ttl, MAX_SHARE_CONFIG_BYTES},
        upload::{MAX_SVG_UPLOAD_BYTES, MAX_UPLOAD_FILES_PER_USER, UPLOAD_BODY_LIMIT_BYTES},
        wallpaper::{
            MAX_WALLPAPER_FAVORITES_PER_USER, MAX_WALLPAPER_FAVORITES_TOTAL_BYTES,
            MAX_WALLPAPER_FAVORITE_DATA_IMAGE_BYTES, MAX_WALLPAPER_FAVORITE_ID_CHARS,
        },
        widgets::hotlist::resolve_hot_source,
    },
};
use zeroize::Zeroizing;

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("backend crate must reside inside monorepo root")
        .to_path_buf()
}

fn read_repo_file(rel_path: &str) -> String {
    let full = repo_root().join(rel_path);
    fs::read_to_string(&full)
        .unwrap_or_else(|err| panic!("failed to read {}: {err}", full.display()))
}

fn read_shared_contracts_ts() -> String {
    let mut combined = read_repo_file("packages/shared/src/index.ts");
    let constants_path = repo_root().join("packages/shared/src/constants.ts");
    if let Ok(extra) = fs::read_to_string(&constants_path) {
        combined.push('\n');
        combined.push_str(&extra);
    }
    combined
}

/// Evaluate simple integer literal or `*`-chain expressions such as `100`, `10 * 1024 * 1024`, or `65_536`.
fn eval_uint_expr(raw: &str) -> u64 {
    let cleaned = raw.trim().trim_end_matches("as const").trim();
    assert!(
        !cleaned.is_empty(),
        "expected non-empty integer expression, got {raw:?}"
    );
    let mut product = 1u64;
    for factor in cleaned.split('*') {
        let digits: String = factor.trim().chars().filter(|&c| c != '_').collect();
        let parsed = digits.parse::<u64>().unwrap_or_else(|err| {
            panic!("failed to parse integer factor {factor:?} in {raw:?}: {err}")
        });
        product = product
            .checked_mul(parsed)
            .unwrap_or_else(|| panic!("overflow evaluating integer expression {raw:?}"));
    }
    product
}

/// Extract `export const <NAME> = '<value>' as const;` from `packages/shared/src/index.ts`.
fn parse_ts_string_const(ts_src: &str, name: &str) -> String {
    let pattern = format!(
        r#"export\s+const\s+{}\s*=\s*['"]([^'"]+)['"](?:\s+as\s+const)?\s*;"#,
        regex::escape(name)
    );
    let re = Regex::new(&pattern).expect("valid TS string const regex");
    re.captures(ts_src)
        .and_then(|caps| caps.get(1))
        .map(|m| m.as_str().to_string())
        .unwrap_or_else(|| {
            panic!("missing string constant `{name}` in packages/shared/src/index.ts")
        })
}

/// Extract `export const <NAME> = <expr> as const;` numeric constant from `packages/shared/src/index.ts`.
fn parse_ts_uint_const(ts_src: &str, name: &str) -> u64 {
    let pattern = format!(
        r#"export\s+const\s+{}\s*=\s*([0-9_\s*]+)(?:\s+as\s+const)?\s*;"#,
        regex::escape(name)
    );
    let re = Regex::new(&pattern).expect("valid TS uint const regex");
    let expr = re
        .captures(ts_src)
        .and_then(|caps| caps.get(1))
        .map(|m| m.as_str())
        .unwrap_or_else(|| {
            panic!("missing numeric constant `{name}` in packages/shared/src/index.ts")
        });
    eval_uint_expr(expr)
}

/// Extract `(export )?const <NAME> = [ 'a', 'b', ... ] (as const)?;` from TypeScript source.
fn parse_ts_string_array(ts_src: &str, name: &str) -> Vec<String> {
    let pattern = format!(
        r#"(?s)(?:export\s+)?const\s+{}\s*(?::[^=]+)?=\s*\[(.*?)\](?:\s+as\s+const)?\s*;"#,
        regex::escape(name)
    );
    let re = Regex::new(&pattern).expect("valid TS array regex");
    let body = re
        .captures(ts_src)
        .and_then(|caps| caps.get(1))
        .map(|m| m.as_str())
        .unwrap_or_else(|| panic!("missing string array `{name}` in TypeScript source"));

    let item_re = Regex::new(r#"['"]([^'"]+)['"]"#).expect("valid quoted string item regex");
    let items: Vec<String> = item_re
        .captures_iter(body)
        .filter_map(|c| c.get(1).map(|m| m.as_str().to_string()))
        .collect();
    assert!(
        !items.is_empty(),
        "parsed empty string array for `{name}` in TypeScript source"
    );
    items
}

/// Extract `export const <NAME> = { KEY_A: 10, KEY_B: 10 * 1024 * 1024, ... } as const;` from TypeScript source.
fn parse_ts_uint_object(ts_src: &str, name: &str) -> BTreeMap<String, u64> {
    let pattern = format!(
        r#"(?s)export\s+const\s+{}\s*=\s*\{{(.*?)\}}(?:\s+as\s+const)?\s*;"#,
        regex::escape(name)
    );
    let re = Regex::new(&pattern).expect("valid TS object regex");
    let body = re
        .captures(ts_src)
        .and_then(|caps| caps.get(1))
        .map(|m| m.as_str())
        .unwrap_or_else(|| {
            panic!("missing numeric object `{name}` in packages/shared/src/index.ts")
        });

    let entry_re =
        Regex::new(r"(?m)^\s*([A-Z0-9_]+)\s*:\s*([0-9_\s*]+)\s*,?\s*$").expect("valid entry regex");
    let mut map = BTreeMap::new();
    for caps in entry_re.captures_iter(body) {
        let key = caps[1].to_string();
        let val = eval_uint_expr(&caps[2]);
        map.insert(key, val);
    }
    assert!(
        !map.is_empty(),
        "parsed empty numeric object for `{name}` in packages/shared/src/index.ts"
    );
    map
}

/// Extract `(pub )?const <NAME>: <type> = <expr>;` from a Rust source file.
fn parse_rust_uint_const(rs_src: &str, name: &str, file_label: &str) -> u64 {
    let pattern = format!(
        r"(?m)^\s*(?:pub(?:\([^)]*\))?\s+)?const\s+{}\s*:\s*[A-Za-z0-9_]+\s*=\s*([0-9_\s*]+)\s*;",
        regex::escape(name)
    );
    let re = Regex::new(&pattern).expect("valid Rust const regex");
    let expr = re
        .captures(rs_src)
        .and_then(|caps| caps.get(1))
        .map(|m| m.as_str())
        .unwrap_or_else(|| panic!("missing Rust constant `{name}` in {file_label}"));
    eval_uint_expr(expr)
}

fn validate_preset_item_against_shared_contracts(
    item: &DesktopItem,
    item_types: &BTreeSet<String>,
    item_sizes: &BTreeSet<String>,
    widget_types: &BTreeSet<String>,
    system_actions: &BTreeSet<String>,
) {
    assert!(
        item_types.contains(&item.item_type),
        "preset DesktopItem `{}` uses undeclared ITEM_TYPES value `{}`",
        item.id,
        item.item_type
    );
    assert!(
        item_sizes.contains(&item.size),
        "preset DesktopItem `{}` uses undeclared ITEM_SIZES value `{}`",
        item.id,
        item.size
    );
    if item.item_type == "widget" {
        let wt = item.widget_type.as_deref().unwrap_or_else(|| {
            panic!(
                "preset widget DesktopItem `{}` is missing widgetType",
                item.id
            )
        });
        assert!(
            widget_types.contains(wt),
            "preset DesktopItem `{}` uses undeclared WIDGET_TYPES value `{wt}`",
            item.id
        );
    }
    if let Some(ref act) = item.action {
        assert!(
            system_actions.contains(act),
            "preset DesktopItem `{}` uses undeclared SYSTEM_ACTIONS value `{act}`",
            item.id
        );
    }
    if let Some(ref children) = item.children {
        for child in children {
            validate_preset_item_against_shared_contracts(
                child,
                item_types,
                item_sizes,
                widget_types,
                system_actions,
            );
        }
    }
}

#[test]
fn shared_http_protocol_auth_cookie_and_error_codes_match_rust_backend() {
    let shared_ts = read_shared_contracts_ts();
    let lib_rs = read_repo_file("backend/src/lib.rs");

    // 1. Auth cookie, request-id header, API & uploads mount prefixes, and extension ID
    assert_eq!(
        parse_ts_string_const(&shared_ts, "AUTH_COOKIE_NAME"),
        AUTH_COOKIE_NAME
    );
    assert_eq!(AUTH_COOKIE_NAME, "webdesk_token");

    assert_eq!(
        parse_ts_string_const(&shared_ts, "REQUEST_ID_HEADER"),
        REQUEST_ID_HEADER.as_str()
    );
    assert_eq!(
        parse_ts_string_const(&shared_ts, "DEFAULT_EXTENSION_ID"),
        DEFAULT_EXTENSION_ID
    );

    let api_base_path = parse_ts_string_const(&shared_ts, "API_BASE_PATH");
    assert_eq!(api_base_path, "/api/v1");
    assert!(
        lib_rs.contains(&format!(".nest(\"{api_base_path}\", routes::api_router())")),
        "backend/src/lib.rs router must mount API_BASE_PATH `{api_base_path}`"
    );

    let uploads_base_path = parse_ts_string_const(&shared_ts, "UPLOADS_BASE_PATH");
    assert_eq!(uploads_base_path, "/uploads");
    assert!(
        lib_rs.contains(&format!(".nest(\"{uploads_base_path}\", upload_router)")),
        "backend/src/lib.rs router must mount UPLOADS_BASE_PATH `{uploads_base_path}`"
    );

    let api_success_code = parse_ts_uint_const(&shared_ts, "API_SUCCESS_CODE");
    assert_eq!(ApiResponse::ok(()).0.code as u64, api_success_code);

    let ts_trusted_proxies = parse_ts_string_array(&shared_ts, "DEFAULT_TRUSTED_PROXIES");
    let rust_trusted_proxies: Vec<String> = default_trusted_proxies()
        .into_iter()
        .map(|net| net.to_string())
        .collect();
    assert_eq!(ts_trusted_proxies, rust_trusted_proxies);

    // 2. HTTP Error Envelope status codes parity (`API_ERROR_CODES` <-> `AppError::status_code`)
    let error_codes = parse_ts_uint_object(&shared_ts, "API_ERROR_CODES");
    let mut rust_error_pairs = vec![
        (
            "BAD_REQUEST",
            AppError::BadRequest(String::new()).status_code().as_u16() as u64,
        ),
        (
            "UNAUTHORIZED",
            AppError::Unauthorized(String::new()).status_code().as_u16() as u64,
        ),
        (
            "FORBIDDEN",
            AppError::Forbidden(String::new()).status_code().as_u16() as u64,
        ),
        (
            "NOT_FOUND",
            AppError::NotFound(String::new()).status_code().as_u16() as u64,
        ),
        (
            "CONFLICT",
            AppError::Conflict(String::new()).status_code().as_u16() as u64,
        ),
        (
            "PAYLOAD_TOO_LARGE",
            AppError::PayloadTooLarge(String::new())
                .status_code()
                .as_u16() as u64,
        ),
        (
            "UNPROCESSABLE_ENTITY",
            AppError::UnprocessableEntity(String::new())
                .status_code()
                .as_u16() as u64,
        ),
        (
            "TOO_MANY_REQUESTS",
            AppError::TooManyRequests(String::new())
                .status_code()
                .as_u16() as u64,
        ),
        (
            "INTERNAL_SERVER_ERROR",
            AppError::Internal(String::new()).status_code().as_u16() as u64,
        ),
        (
            "BAD_GATEWAY",
            AppError::BadGateway(String::new()).status_code().as_u16() as u64,
        ),
    ];
    if error_codes.contains_key("SERVICE_UNAVAILABLE") {
        rust_error_pairs.push((
            "SERVICE_UNAVAILABLE",
            AppError::Database(sqlx::Error::PoolTimedOut)
                .status_code()
                .as_u16() as u64,
        ));
    }
    assert_eq!(
        error_codes.len(),
        rust_error_pairs.len(),
        "API_ERROR_CODES key count drifted from Rust AppError status mappings"
    );
    for (key, rust_code) in rust_error_pairs {
        assert_eq!(
            error_codes.get(key).copied(),
            Some(rust_code),
            "API_ERROR_CODES.{key} drifted from Rust AppError::status_code()"
        );
    }
}

#[test]
fn shared_enumerations_match_rust_validators_widget_registry_and_presets_json() {
    let shared_ts = read_shared_contracts_ts();
    let presets_raw = read_repo_file("docs/presets.json");
    let widget_registry_ts = read_repo_file("frontend/src/registry/widgetRegistry.ts");
    let hotlist_rs = read_repo_file("backend/src/routes/widgets/hotlist.rs");

    let item_types = parse_ts_string_array(&shared_ts, "ITEM_TYPES");
    let item_sizes = parse_ts_string_array(&shared_ts, "ITEM_SIZES");
    let widget_types = parse_ts_string_array(&shared_ts, "WIDGET_TYPES");
    let system_actions = parse_ts_string_array(&shared_ts, "SYSTEM_ACTIONS");
    let hotlist_sources = parse_ts_string_array(&shared_ts, "HOTLIST_SOURCES");
    let share_ttls = parse_ts_string_array(&shared_ts, "SHARE_TTLS");
    let backup_sources = parse_ts_string_array(&shared_ts, "BACKUP_SOURCES");
    assert_eq!(
        backup_sources,
        vec!["manual", "auto", "pre-restore", "pre-reset"]
    );

    assert_eq!(
        item_types,
        vec!["link", "folder", "widget", "system", "tool"]
    );
    assert_eq!(item_sizes, vec!["1x1", "2x1", "1x2", "2x2", "4x2"]);
    assert_eq!(
        widget_types,
        vec![
            "weather",
            "todo",
            "notes",
            "pomodoro",
            "translate",
            "clock",
            "countdown",
            "hotlist",
            "quotes",
        ]
    );
    assert_eq!(
        system_actions,
        vec![
            "settings",
            "wallpaper",
            "add-icon",
            "bookmarks",
            "extensions",
            "guide",
            "json-tool",
            "qrcode-tool",
            "translate-tool",
        ]
    );

    // 1. Verify frontend WIDGET_REGISTRY keys & ALL_FIVE_SIZES match @webdesk/shared
    let registry_sizes = parse_ts_string_array(&widget_registry_ts, "ALL_FIVE_SIZES");
    assert_eq!(
        registry_sizes, item_sizes,
        "widgetRegistry.ts ALL_FIVE_SIZES drifted from @webdesk/shared ITEM_SIZES"
    );
    let registry_entry_re =
        Regex::new(r"(?m)^\s*([a-z]+)\s*:\s*makeEntry\s*\(").expect("valid makeEntry regex");
    let registry_widgets: Vec<String> = registry_entry_re
        .captures_iter(&widget_registry_ts)
        .map(|c| c[1].to_string())
        .collect();
    assert_eq!(
        registry_widgets, widget_types,
        "widgetRegistry.ts WIDGET_REGISTRY entries drifted from @webdesk/shared WIDGET_TYPES"
    );

    // 2. Verify HOTLIST_SOURCES 1:1 with Rust `resolve_hot_source`
    for src in &hotlist_sources {
        let meta = resolve_hot_source(Some(src))
            .unwrap_or_else(|err| panic!("Rust resolve_hot_source rejected `{src}`: {err}"));
        assert_eq!(meta.id, src);
    }
    assert!(resolve_hot_source(Some("__unknown_source__")).is_err());

    let rust_hot_arm_re =
        Regex::new(r#"(?m)^\s*"([a-z0-9_-]+)"\s*=>\s*Ok\(HotSourceMeta\b"#).unwrap();
    let rust_hot_sources: BTreeSet<String> = rust_hot_arm_re
        .captures_iter(&hotlist_rs)
        .map(|c| c[1].to_string())
        .collect();
    let ts_hot_sources: BTreeSet<String> = hotlist_sources.iter().cloned().collect();
    assert_eq!(
        ts_hot_sources, rust_hot_sources,
        "HOTLIST_SOURCES drifted between @webdesk/shared and backend/src/routes/widgets/hotlist.rs"
    );

    // 3. Verify SHARE_TTLS 1:1 with Rust `parse_share_ttl`
    for ttl in &share_ttls {
        let (parsed_label, secs) = parse_share_ttl(Some(ttl))
            .unwrap_or_else(|err| panic!("Rust parse_share_ttl rejected `{ttl}`: {err}"));
        assert_eq!(parsed_label, ttl);
        assert!(secs > 0);
    }
    assert!(parse_share_ttl(Some("999d")).is_err());

    // 4. Verify docs/presets.json deserializes cleanly into Rust PresetsFile -> DesktopConfig
    //    AND every tile/dock item adheres strictly to @webdesk/shared enumerations.
    let presets_json_val: Value =
        serde_json::from_str(&presets_raw).expect("docs/presets.json must be valid JSON");
    assert!(presets_json_val.is_object());

    let presets_path = repo_root().join("docs/presets.json");
    let presets = load_presets_file(&presets_path.to_string_lossy())
        .expect("Rust load_presets_file must parse docs/presets.json");
    let default_cfg = default_desktop_config_from_presets(&presets);
    default_cfg
        .validate()
        .expect("default DesktopConfig built from docs/presets.json must pass Rust validate()");

    let item_type_set: BTreeSet<String> = item_types.iter().cloned().collect();
    let item_size_set: BTreeSet<String> = item_sizes.iter().cloned().collect();
    let widget_type_set: BTreeSet<String> = widget_types.iter().cloned().collect();
    let system_action_set: BTreeSet<String> = system_actions.iter().cloned().collect();
    let dock_allowed_types: BTreeSet<&str> = ["link", "system", "tool"].into_iter().collect();

    for page in &default_cfg.pages {
        for item in &page.items {
            validate_preset_item_against_shared_contracts(
                item,
                &item_type_set,
                &item_size_set,
                &widget_type_set,
                &system_action_set,
            );
        }
    }

    for dock_item in &default_cfg.dock {
        assert!(
            item_type_set.contains(&dock_item.item_type)
                && dock_allowed_types.contains(dock_item.item_type.as_str()),
            "preset DockItem `{}` uses invalid type `{}`",
            dock_item.id,
            dock_item.item_type
        );
        if let Some(ref act) = dock_item.action {
            assert!(
                system_action_set.contains(act),
                "preset DockItem `{}` uses undeclared SYSTEM_ACTIONS value `{act}`",
                dock_item.id
            );
        }
    }

    // 5. Verify Rust DesktopConfig DTO & validator round-trip every shared enumeration value losslessly
    let mut synthetic_items: Vec<DesktopItem> = Vec::new();
    for (idx, wt) in widget_types.iter().enumerate() {
        let sz = &item_sizes[idx % item_sizes.len()];
        synthetic_items.push(DesktopItem {
            id: format!("parity-widget-{wt}"),
            item_type: "widget".to_string(),
            name: format!("Widget {wt}"),
            size: sz.clone(),
            url: None,
            icon: None,
            icon_text: None,
            bg_color: None,
            description: None,
            children: None,
            widget_type: Some(wt.clone()),
            action: None,
            config: Some(serde_json::json!({})),
            shell: None,
            free_pos: None,
        });
    }
    for (idx, act) in system_actions.iter().enumerate() {
        let item_type = if idx % 2 == 0 { "system" } else { "tool" };
        let sz = &item_sizes[idx % item_sizes.len()];
        synthetic_items.push(DesktopItem {
            id: format!("parity-action-{act}"),
            item_type: item_type.to_string(),
            name: format!("Action {act}"),
            size: sz.clone(),
            url: None,
            icon: None,
            icon_text: Some("A".to_string()),
            bg_color: Some("#1890ff".to_string()),
            description: None,
            children: None,
            widget_type: None,
            action: Some(act.clone()),
            config: None,
            shell: None,
            free_pos: None,
        });
    }
    synthetic_items.push(DesktopItem {
        id: "parity-folder".to_string(),
        item_type: "folder".to_string(),
        name: "Folder".to_string(),
        size: "1x1".to_string(),
        url: None,
        icon: None,
        icon_text: None,
        bg_color: None,
        description: None,
        children: Some(vec![DesktopItem {
            id: "parity-link".to_string(),
            item_type: "link".to_string(),
            name: "Example".to_string(),
            size: "1x1".to_string(),
            url: Some("https://example.com".to_string()),
            icon: None,
            icon_text: Some("EX".to_string()),
            bg_color: Some("#10b981".to_string()),
            description: None,
            children: None,
            widget_type: None,
            action: None,
            config: None,
            shell: None,
            free_pos: None,
        }]),
        widget_type: None,
        action: None,
        config: None,
        shell: None,
        free_pos: None,
    });

    let mut synthetic_cfg = default_cfg.clone();
    synthetic_cfg.pages = vec![DesktopPage {
        id: "page-parity".to_string(),
        name: "契约校验页".to_string(),
        items: synthetic_items,
        pinned: Some(true),
        layout_mode: None,
        layout_locked: None,
    }];
    synthetic_cfg.dock = system_actions
        .iter()
        .map(|act| DockItem {
            id: format!("dock-{act}"),
            item_type: "system".to_string(),
            name: act.clone(),
            url: None,
            icon: None,
            icon_text: Some("S".to_string()),
            bg_color: Some("#3b82f6".to_string()),
            action: Some(act.clone()),
        })
        .collect();

    synthetic_cfg
        .validate()
        .expect("synthetic DesktopConfig covering all shared enumerations must validate");
    let serialized = serde_json::to_string(&synthetic_cfg).expect("serialize synthetic_cfg");
    let round_tripped: DesktopConfig =
        serde_json::from_str(&serialized).expect("deserialize synthetic_cfg");
    round_tripped
        .validate()
        .expect("round-tripped synthetic DesktopConfig must validate");
    assert_eq!(
        round_tripped.pages[0].items.len(),
        widget_types.len() + system_actions.len() + 1
    );
    assert_eq!(round_tripped.dock.len(), system_actions.len());
}

#[test]
fn shared_quota_limits_and_rate_limit_defaults_match_rust_backend() {
    let shared_ts = read_shared_contracts_ts();
    let lib_rs = read_repo_file("backend/src/lib.rs");
    let upload_rs = read_repo_file("backend/src/routes/upload.rs");
    let config_route_rs = read_repo_file("backend/src/routes/config.rs");
    let share_rs = read_repo_file("backend/src/routes/share.rs");
    let search_rs = read_repo_file("backend/src/routes/search.rs");
    let weather_rs = read_repo_file("backend/src/routes/widgets/weather.rs");
    let state_rs = read_repo_file("backend/src/models/state.rs");

    // =========================================================================
    // 1. QUOTA_LIMITS parity
    // =========================================================================
    let quotas = parse_ts_uint_object(&shared_ts, "QUOTA_LIMITS");

    assert_eq!(
        quotas.get("DEFAULT_MAX_UPLOAD_QUOTA_MB").copied(),
        Some(DEFAULT_MAX_UPLOAD_QUOTA_MB),
        "QUOTA_LIMITS.DEFAULT_MAX_UPLOAD_QUOTA_MB drifted from Rust DEFAULT_MAX_UPLOAD_QUOTA_MB"
    );
    assert_eq!(
        AppConfig::default().max_upload_quota_mb,
        DEFAULT_MAX_UPLOAD_QUOTA_MB
    );

    let rust_max_upload_bytes = parse_rust_uint_const(
        &upload_rs,
        "MAX_UPLOAD_BYTES",
        "backend/src/routes/upload.rs",
    );
    assert_eq!(
        quotas.get("MAX_SINGLE_UPLOAD_BYTES").copied(),
        Some(rust_max_upload_bytes),
        "QUOTA_LIMITS.MAX_SINGLE_UPLOAD_BYTES drifted from Rust MAX_UPLOAD_BYTES"
    );

    assert_eq!(
        quotas.get("MAX_SVG_UPLOAD_BYTES").copied(),
        Some(MAX_SVG_UPLOAD_BYTES as u64),
        "QUOTA_LIMITS.MAX_SVG_UPLOAD_BYTES drifted from Rust MAX_SVG_UPLOAD_BYTES"
    );

    assert_eq!(
        quotas.get("UPLOAD_ROUTE_BODY_LIMIT_BYTES").copied(),
        Some(UPLOAD_BODY_LIMIT_BYTES as u64),
        "QUOTA_LIMITS.UPLOAD_ROUTE_BODY_LIMIT_BYTES drifted from Rust UPLOAD_BODY_LIMIT_BYTES"
    );

    let rust_json_body_limit =
        parse_rust_uint_const(&lib_rs, "JSON_API_BODY_LIMIT_BYTES", "backend/src/lib.rs");
    assert_eq!(
        quotas.get("JSON_BODY_LIMIT_BYTES").copied(),
        Some(rust_json_body_limit),
        "QUOTA_LIMITS.JSON_BODY_LIMIT_BYTES drifted from Rust JSON_API_BODY_LIMIT_BYTES"
    );

    assert_eq!(
        quotas.get("MAX_SHARE_PAYLOAD_BYTES").copied(),
        Some(MAX_SHARE_CONFIG_BYTES as u64),
        "QUOTA_LIMITS.MAX_SHARE_PAYLOAD_BYTES drifted from Rust MAX_SHARE_CONFIG_BYTES"
    );

    let rust_max_manual_backups = parse_rust_uint_const(
        &config_route_rs,
        "MAX_MANUAL_BACKUPS_PER_USER",
        "backend/src/routes/config.rs",
    );
    assert_eq!(
        quotas.get("MAX_MANUAL_BACKUPS").copied(),
        Some(rust_max_manual_backups),
        "QUOTA_LIMITS.MAX_MANUAL_BACKUPS drifted from Rust MAX_MANUAL_BACKUPS_PER_USER"
    );

    let rust_max_auto_backups = parse_rust_uint_const(
        &config_route_rs,
        "MAX_AUTO_BACKUPS_PER_USER",
        "backend/src/routes/config.rs",
    );
    assert_eq!(
        quotas.get("MAX_AUTO_BACKUPS").copied(),
        Some(rust_max_auto_backups),
        "QUOTA_LIMITS.MAX_AUTO_BACKUPS drifted from Rust MAX_AUTO_BACKUPS_PER_USER"
    );

    // Behavioral parity for MIN_PROD_JWT_SECRET_BYTES
    let min_jwt_len = *quotas
        .get("MIN_PROD_JWT_SECRET_BYTES")
        .expect("missing MIN_PROD_JWT_SECRET_BYTES") as usize;

    let mut prod_cfg = AppConfig {
        jwt_secret: Zeroizing::new("J".repeat(min_jwt_len - 1)),
        ..AppConfig::default()
    };
    assert!(
        prod_cfg.validate_security(true).is_err(),
        "JWT_SECRET shorter than MIN_PROD_JWT_SECRET_BYTES ({min_jwt_len}) must fail production validation"
    );

    prod_cfg.jwt_secret = Zeroizing::new("J".repeat(min_jwt_len));
    assert!(
        prod_cfg.validate_security(true).is_ok(),
        "JWT_SECRET meeting MIN_PROD_JWT_SECRET_BYTES ({min_jwt_len}) must pass"
    );

    // =========================================================================
    // 2. RATE_LIMIT_DEFAULTS parity
    // =========================================================================
    let rates = parse_ts_uint_object(&shared_ts, "RATE_LIMIT_DEFAULTS");

    assert_eq!(
        rates.get("DIRECTORY_PROXY_PER_MIN").copied(),
        Some(DEFAULT_DIRECTORY_PROXY_RATE_LIMIT_PER_MIN as u64),
        "RATE_LIMIT_DEFAULTS.DIRECTORY_PROXY_PER_MIN drifted from Rust DEFAULT_DIRECTORY_PROXY_RATE_LIMIT_PER_MIN"
    );

    let rust_register_per_min = parse_rust_uint_const(
        &state_rs,
        "MAX_REGISTERS_PER_WINDOW",
        "backend/src/models/state.rs",
    );
    assert_eq!(
        rates.get("AUTH_REGISTER_PER_MIN").copied(),
        Some(rust_register_per_min),
        "RATE_LIMIT_DEFAULTS.AUTH_REGISTER_PER_MIN drifted from Rust MAX_REGISTERS_PER_WINDOW"
    );

    assert_eq!(
        rates.get("AUTH_LOGIN_ACCOUNT_FAILURES_5M").copied(),
        Some(MAX_LOGIN_FAILURES_PER_WINDOW as u64),
        "RATE_LIMIT_DEFAULTS.AUTH_LOGIN_ACCOUNT_FAILURES_5M drifted from Rust MAX_LOGIN_FAILURES_PER_WINDOW"
    );
    assert_eq!(
        rates.get("AUTH_LOGIN_IP_FAILURES_5M").copied(),
        Some(MAX_LOGIN_IP_FAILURES_PER_WINDOW as u64),
        "RATE_LIMIT_DEFAULTS.AUTH_LOGIN_IP_FAILURES_5M drifted from Rust MAX_LOGIN_IP_FAILURES_PER_WINDOW"
    );
    assert_eq!(
        rates.get("SHARE_CREATE_PER_HOUR").copied(),
        Some(MAX_SHARES_PER_WINDOW as u64),
        "RATE_LIMIT_DEFAULTS.SHARE_CREATE_PER_HOUR drifted from Rust MAX_SHARES_PER_WINDOW"
    );

    let rust_share_read_per_min = parse_rust_uint_const(
        &share_rs,
        "SHARE_GET_RATE_LIMIT_PER_MIN",
        "backend/src/routes/share.rs",
    );
    assert_eq!(
        rates.get("SHARE_READ_PER_MIN").copied(),
        Some(rust_share_read_per_min),
        "RATE_LIMIT_DEFAULTS.SHARE_READ_PER_MIN drifted from Rust SHARE_GET_RATE_LIMIT_PER_MIN"
    );

    let rust_translate_per_min = parse_rust_uint_const(
        &search_rs,
        "TRANSLATE_RATE_LIMIT_PER_MIN",
        "backend/src/routes/search.rs",
    );
    assert_eq!(
        rates.get("SEARCH_TRANSLATE_PER_MIN").copied(),
        Some(rust_translate_per_min),
        "RATE_LIMIT_DEFAULTS.SEARCH_TRANSLATE_PER_MIN drifted from Rust TRANSLATE_RATE_LIMIT_PER_MIN"
    );

    let rust_suggest_per_min = parse_rust_uint_const(
        &search_rs,
        "SUGGEST_RATE_LIMIT_PER_MIN",
        "backend/src/routes/search.rs",
    );
    assert_eq!(
        rates.get("SEARCH_SUGGEST_PER_MIN").copied(),
        Some(rust_suggest_per_min),
        "RATE_LIMIT_DEFAULTS.SEARCH_SUGGEST_PER_MIN drifted from Rust SUGGEST_RATE_LIMIT_PER_MIN"
    );

    let rust_weather_anon_per_min = parse_rust_uint_const(
        &weather_rs,
        "WEATHER_ANON_RATE_LIMIT_PER_MIN",
        "backend/src/routes/widgets/weather.rs",
    );
    let rust_weather_city_per_min = parse_rust_uint_const(
        &weather_rs,
        "WEATHER_CITY_SEARCH_RATE_LIMIT_PER_MIN",
        "backend/src/routes/widgets/weather.rs",
    );
    if rates.contains_key("WEATHER_ANON_PER_MIN") {
        assert_eq!(
            rates.get("WEATHER_ANON_PER_MIN").copied(),
            Some(rust_weather_anon_per_min),
            "RATE_LIMIT_DEFAULTS.WEATHER_ANON_PER_MIN drifted from Rust WEATHER_ANON_RATE_LIMIT_PER_MIN"
        );
        assert_eq!(
            rates.get("WEATHER_CITY_SEARCH_PER_MIN").copied(),
            Some(rust_weather_city_per_min),
            "RATE_LIMIT_DEFAULTS.WEATHER_CITY_SEARCH_PER_MIN drifted from Rust WEATHER_CITY_SEARCH_RATE_LIMIT_PER_MIN"
        );
    } else {
        assert_eq!(
            rates.get("WEATHER_COORDS_PER_MIN").copied(),
            Some(rust_weather_anon_per_min),
            "RATE_LIMIT_DEFAULTS.WEATHER_COORDS_PER_MIN drifted from Rust WEATHER_ANON_RATE_LIMIT_PER_MIN"
        );
        assert_eq!(
            rates.get("WEATHER_COORDS_PER_MIN").copied(),
            Some(rust_weather_city_per_min),
            "RATE_LIMIT_DEFAULTS.WEATHER_COORDS_PER_MIN drifted from Rust WEATHER_CITY_SEARCH_RATE_LIMIT_PER_MIN"
        );
    }

    // Behavioral parity verification against live AuthRateLimiter & ShardedRateLimiter thresholds
    let auth_limiter = AuthRateLimiter::default();
    for _ in 0..rust_register_per_min {
        assert!(auth_limiter.check_and_record_register("reg:203.0.113.9".to_string()));
    }
    assert!(!auth_limiter.check_and_record_register("reg:203.0.113.9".to_string()));

    let share_limiter = ShardedRateLimiter::default();
    for _ in 0..MAX_SHARES_PER_WINDOW {
        assert!(share_limiter.check_and_record(
            "share:203.0.113.9",
            SHARE_WINDOW,
            MAX_SHARES_PER_WINDOW
        ));
    }
    assert!(!share_limiter.check_and_record(
        "share:203.0.113.9",
        SHARE_WINDOW,
        MAX_SHARES_PER_WINDOW
    ));
}

#[test]
fn boot_presets_ts_remains_synced_with_presets_json_subset() {
    let presets_raw = read_repo_file("docs/presets.json");
    let boot_presets_ts = read_repo_file("frontend/src/data/bootPresets.ts");

    let presets_val: Value =
        serde_json::from_str(&presets_raw).expect("docs/presets.json must be valid JSON");

    let marker = "export const BOOT_PRESETS: BootPresetsSource = ";
    let start_idx = boot_presets_ts
        .find(marker)
        .expect("bootPresets.ts must contain BOOT_PRESETS export declaration")
        + marker.len();
    let json_slice = boot_presets_ts[start_idx..].trim().trim_end_matches(';');
    let boot_val: Value =
        serde_json::from_str(json_slice).expect("BOOT_PRESETS payload must be valid JSON literal");

    for key in [
        "searchEngines",
        "defaultDesktopPages",
        "defaultDock",
        "defaultSettings",
        "defaultWidgetData",
    ] {
        assert_eq!(
            boot_val.get(key),
            presets_val.get(key),
            "frontend/src/data/bootPresets.ts key `{key}` drifted from docs/presets.json (run `pnpm sync:presets`)"
        );
    }
    assert!(
        boot_val.get("directoryLinks").is_none(),
        "bootPresets.ts must never inline heavy directoryLinks"
    );
    assert!(
        boot_val.get("curatedWallpapers").is_none(),
        "bootPresets.ts must never inline heavy curatedWallpapers"
    );
}

#[test]
fn shared_constants_json_and_error_reason_codes_match_rust_backend() {
    let raw_json = read_repo_file("packages/shared/constants.json");
    let constants: Value =
        serde_json::from_str(&raw_json).expect("packages/shared/constants.json must be valid JSON");

    // 1. Protocol & Defaults parity
    assert_eq!(constants["protocol"]["API_BASE_PATH"], "/api/v1");
    assert_eq!(constants["protocol"]["UPLOADS_BASE_PATH"], "/uploads");
    assert_eq!(constants["protocol"]["AUTH_COOKIE_NAME"], AUTH_COOKIE_NAME);
    assert_eq!(
        constants["protocol"]["REQUEST_ID_HEADER"],
        REQUEST_ID_HEADER.as_str()
    );
    assert_eq!(
        constants["protocol"]["API_SUCCESS_CODE"].as_i64(),
        Some(ApiResponse::ok(()).0.code as i64)
    );
    assert_eq!(
        constants["defaults"]["DEFAULT_EXTENSION_ID"],
        DEFAULT_EXTENSION_ID
    );
    let json_proxies: Vec<String> = constants["defaults"]["DEFAULT_TRUSTED_PROXIES"]
        .as_array()
        .expect("DEFAULT_TRUSTED_PROXIES array")
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    let rust_proxies: Vec<String> = default_trusted_proxies()
        .into_iter()
        .map(|n| n.to_string())
        .collect();
    assert_eq!(json_proxies, rust_proxies);

    // 2. Quotas parity (including all Wave 2A hardening limits)
    let lib_rs = read_repo_file("backend/src/lib.rs");
    let upload_rs = read_repo_file("backend/src/routes/upload.rs");
    let config_route_rs = read_repo_file("backend/src/routes/config.rs");
    let wallpaper_rs = read_repo_file("backend/src/routes/wallpaper.rs");
    let share_rs = read_repo_file("backend/src/routes/share.rs");
    let search_rs = read_repo_file("backend/src/routes/search.rs");
    let weather_rs = read_repo_file("backend/src/routes/widgets/weather.rs");
    let state_rs = read_repo_file("backend/src/models/state.rs");

    let quotas = constants["quotas"]
        .as_object()
        .expect("constants.json quotas object");

    assert_eq!(
        quotas["DEFAULT_MAX_UPLOAD_QUOTA_MB"].as_u64(),
        Some(DEFAULT_MAX_UPLOAD_QUOTA_MB)
    );
    assert_eq!(
        quotas["MAX_SINGLE_UPLOAD_BYTES"].as_u64(),
        Some(parse_rust_uint_const(
            &upload_rs,
            "MAX_UPLOAD_BYTES",
            "backend/src/routes/upload.rs"
        ))
    );
    assert_eq!(
        quotas["MAX_SVG_UPLOAD_BYTES"].as_u64(),
        Some(MAX_SVG_UPLOAD_BYTES as u64)
    );
    assert_eq!(
        quotas["UPLOAD_ROUTE_BODY_LIMIT_BYTES"].as_u64(),
        Some(UPLOAD_BODY_LIMIT_BYTES as u64)
    );
    assert_eq!(
        quotas["JSON_BODY_LIMIT_BYTES"].as_u64(),
        Some(parse_rust_uint_const(
            &lib_rs,
            "JSON_API_BODY_LIMIT_BYTES",
            "backend/src/lib.rs"
        ))
    );
    assert_eq!(
        quotas["MAX_SHARE_PAYLOAD_BYTES"].as_u64(),
        Some(MAX_SHARE_CONFIG_BYTES as u64)
    );
    assert_eq!(
        quotas["MAX_MANUAL_BACKUPS"].as_u64(),
        Some(parse_rust_uint_const(
            &config_route_rs,
            "MAX_MANUAL_BACKUPS_PER_USER",
            "backend/src/routes/config.rs"
        ))
    );
    assert_eq!(
        quotas["MAX_AUTO_BACKUPS"].as_u64(),
        Some(parse_rust_uint_const(
            &config_route_rs,
            "MAX_AUTO_BACKUPS_PER_USER",
            "backend/src/routes/config.rs"
        ))
    );
    assert_eq!(quotas["MIN_PROD_JWT_SECRET_BYTES"].as_u64(), Some(32));
    assert_eq!(
        quotas["MIN_METRICS_TOKEN_BYTES"].as_u64(),
        Some(MIN_METRICS_TOKEN_BYTES as u64)
    );
    assert_eq!(
        quotas["MAX_URL_LENGTH"].as_u64(),
        Some(MAX_URL_LENGTH as u64)
    );
    assert_eq!(
        quotas["MAX_WALLPAPER_FAVORITE_ID_CHARS"].as_u64(),
        Some(MAX_WALLPAPER_FAVORITE_ID_CHARS as u64)
    );
    assert_eq!(
        quotas["MAX_WALLPAPER_FAVORITE_DATA_IMAGE_BYTES"].as_u64(),
        Some(MAX_WALLPAPER_FAVORITE_DATA_IMAGE_BYTES as u64)
    );
    assert_eq!(
        quotas["MAX_WALLPAPER_FAVORITES_PER_USER"].as_u64(),
        Some(MAX_WALLPAPER_FAVORITES_PER_USER as u64)
    );
    assert_eq!(
        quotas["MAX_WALLPAPER_FAVORITES_TOTAL_BYTES"].as_u64(),
        Some(MAX_WALLPAPER_FAVORITES_TOTAL_BYTES as u64)
    );
    assert_eq!(
        quotas["MAX_UPLOAD_FILES_PER_USER"].as_u64(),
        Some(MAX_UPLOAD_FILES_PER_USER as u64)
    );
    assert_eq!(
        quotas["MAX_ACTIVE_SESSIONS_PER_USER"].as_u64(),
        Some(MAX_ACTIVE_SESSIONS_PER_USER as u64)
    );
    assert_eq!(
        quotas["MAX_SESSIONS_LIST_LIMIT"].as_u64(),
        Some(MAX_SESSIONS_LIST_LIMIT as u64)
    );

    // 3. Rate limits parity
    let rates = constants["rateLimits"]
        .as_object()
        .expect("constants.json rateLimits object");
    assert_eq!(
        rates["DIRECTORY_PROXY_PER_MIN"].as_u64(),
        Some(DEFAULT_DIRECTORY_PROXY_RATE_LIMIT_PER_MIN as u64)
    );
    assert_eq!(
        rates["UPLOAD_PER_MIN"].as_u64(),
        Some(DEFAULT_UPLOAD_RATE_LIMIT_PER_MIN as u64)
    );
    assert_eq!(
        rates["CONFIG_WRITE_PER_MIN"].as_u64(),
        Some(parse_rust_uint_const(
            &config_route_rs,
            "CONFIG_WRITE_RATE_LIMIT_PER_MIN",
            "backend/src/routes/config.rs"
        ))
    );
    assert_eq!(
        rates["BACKUP_WRITE_PER_MIN"].as_u64(),
        Some(parse_rust_uint_const(
            &config_route_rs,
            "BACKUP_WRITE_RATE_LIMIT_PER_MIN",
            "backend/src/routes/config.rs"
        ))
    );
    assert_eq!(
        rates["WALLPAPER_FAV_WRITE_PER_MIN"].as_u64(),
        Some(parse_rust_uint_const(
            &wallpaper_rs,
            "WALLPAPER_FAV_WRITE_RATE_LIMIT_PER_MIN",
            "backend/src/routes/wallpaper.rs"
        ))
    );
    assert_eq!(
        rates["AUTH_REGISTER_PER_MIN"].as_u64(),
        Some(parse_rust_uint_const(
            &state_rs,
            "MAX_REGISTERS_PER_WINDOW",
            "backend/src/models/state.rs"
        ))
    );
    assert_eq!(
        rates["AUTH_LOGIN_SUCCESS_PER_MIN"].as_u64(),
        Some(AUTH_LOGIN_SUCCESS_RATE_LIMIT_PER_MIN as u64)
    );
    assert_eq!(
        rates["AUTH_LOGIN_ACCOUNT_FAILURES_5M"].as_u64(),
        Some(MAX_LOGIN_FAILURES_PER_WINDOW as u64)
    );
    assert_eq!(
        rates["AUTH_LOGIN_IP_FAILURES_5M"].as_u64(),
        Some(MAX_LOGIN_IP_FAILURES_PER_WINDOW as u64)
    );
    assert_eq!(
        rates["SHARE_CREATE_PER_HOUR"].as_u64(),
        Some(MAX_SHARES_PER_WINDOW as u64)
    );
    assert_eq!(
        rates["SHARE_READ_PER_MIN"].as_u64(),
        Some(parse_rust_uint_const(
            &share_rs,
            "SHARE_GET_RATE_LIMIT_PER_MIN",
            "backend/src/routes/share.rs"
        ))
    );
    assert_eq!(
        rates["SEARCH_TRANSLATE_PER_MIN"].as_u64(),
        Some(parse_rust_uint_const(
            &search_rs,
            "TRANSLATE_RATE_LIMIT_PER_MIN",
            "backend/src/routes/search.rs"
        ))
    );
    assert_eq!(
        rates["SEARCH_SUGGEST_PER_MIN"].as_u64(),
        Some(parse_rust_uint_const(
            &search_rs,
            "SUGGEST_RATE_LIMIT_PER_MIN",
            "backend/src/routes/search.rs"
        ))
    );
    assert_eq!(
        rates["WEATHER_ANON_PER_MIN"].as_u64(),
        Some(parse_rust_uint_const(
            &weather_rs,
            "WEATHER_ANON_RATE_LIMIT_PER_MIN",
            "backend/src/routes/widgets/weather.rs"
        ))
    );
    assert_eq!(
        rates["WEATHER_USER_PER_MIN"].as_u64(),
        Some(parse_rust_uint_const(
            &weather_rs,
            "WEATHER_USER_RATE_LIMIT_PER_MIN",
            "backend/src/routes/widgets/weather.rs"
        ))
    );
    assert_eq!(
        rates["WEATHER_CITY_SEARCH_PER_MIN"].as_u64(),
        Some(parse_rust_uint_const(
            &weather_rs,
            "WEATHER_CITY_SEARCH_RATE_LIMIT_PER_MIN",
            "backend/src/routes/widgets/weather.rs"
        ))
    );
    assert_eq!(
        rates["WEATHER_FORCE_REFRESH_PER_MIN"].as_u64(),
        Some(parse_rust_uint_const(
            &weather_rs,
            "WEATHER_FORCE_REFRESH_RATE_LIMIT_PER_MIN",
            "backend/src/routes/widgets/weather.rs"
        ))
    );

    // 4. API_ERROR_REASON_CODES parity between `packages/shared/src/constants.ts` and `error::reason_codes`
    let shared_ts = read_shared_contracts_ts();
    let reason_block_re =
        Regex::new(r"(?s)export\s+const\s+API_ERROR_REASON_CODES\s*=\s*\{(.*?)\}\s*as\s+const\s*;")
            .expect("valid reason codes regex");
    let reason_body = reason_block_re
        .captures(&shared_ts)
        .and_then(|c| c.get(1))
        .expect("API_ERROR_REASON_CODES block in constants.ts")
        .as_str();
    let pair_re =
        Regex::new(r#"(?m)^\s*([A-Z0-9_]+)\s*:\s*['"]([A-Z0-9_]+)['"]\s*,?\s*$"#).unwrap();
    let ts_reason_codes: BTreeMap<String, String> = pair_re
        .captures_iter(reason_body)
        .map(|c| (c[1].to_string(), c[2].to_string()))
        .collect();

    let rust_reason_codes: BTreeMap<&str, &str> = BTreeMap::from([
        ("BAD_REQUEST", reason_codes::BAD_REQUEST),
        ("VALIDATION_FAILED", reason_codes::VALIDATION_FAILED),
        ("UNAUTHORIZED", reason_codes::UNAUTHORIZED),
        ("INVALID_CREDENTIALS", reason_codes::INVALID_CREDENTIALS),
        ("SESSION_REVOKED", reason_codes::SESSION_REVOKED),
        ("FORBIDDEN", reason_codes::FORBIDDEN),
        ("ADMIN_REQUIRED", reason_codes::ADMIN_REQUIRED),
        ("ACCOUNT_DISABLED", reason_codes::ACCOUNT_DISABLED),
        (
            "ADMIN_SELF_ACTION_FORBIDDEN",
            reason_codes::ADMIN_SELF_ACTION_FORBIDDEN,
        ),
        ("LAST_ADMIN_PROTECTED", reason_codes::LAST_ADMIN_PROTECTED),
        ("REGISTRATION_DISABLED", reason_codes::REGISTRATION_DISABLED),
        ("INVITE_CODE_REQUIRED", reason_codes::INVITE_CODE_REQUIRED),
        ("INVITE_CODE_INVALID", reason_codes::INVITE_CODE_INVALID),
        ("MAX_USERS_REACHED", reason_codes::MAX_USERS_REACHED),
        ("NOT_FOUND", reason_codes::NOT_FOUND),
        ("CONFLICT", reason_codes::CONFLICT),
        ("USER_ALREADY_EXISTS", reason_codes::USER_ALREADY_EXISTS),
        (
            "CONFIG_VERSION_CONFLICT",
            reason_codes::CONFIG_VERSION_CONFLICT,
        ),
        ("PAYLOAD_TOO_LARGE", reason_codes::PAYLOAD_TOO_LARGE),
        ("QUOTA_EXCEEDED", reason_codes::QUOTA_EXCEEDED),
        ("UNPROCESSABLE_ENTITY", reason_codes::UNPROCESSABLE_ENTITY),
        ("TOO_MANY_REQUESTS", reason_codes::TOO_MANY_REQUESTS),
        ("INTERNAL_SERVER_ERROR", reason_codes::INTERNAL_SERVER_ERROR),
        ("BAD_GATEWAY", reason_codes::BAD_GATEWAY),
        ("SERVICE_UNAVAILABLE", reason_codes::SERVICE_UNAVAILABLE),
        ("DATABASE_BUSY", reason_codes::DATABASE_BUSY),
    ]);

    assert_eq!(
        ts_reason_codes.len(),
        rust_reason_codes.len(),
        "API_ERROR_REASON_CODES count drifted from Rust error::reason_codes"
    );
    let json_reason_codes = constants["protocol"]["API_ERROR_REASON_CODES"]
        .as_object()
        .expect("constants.json protocol.API_ERROR_REASON_CODES object");
    assert_eq!(
        json_reason_codes.len(),
        rust_reason_codes.len(),
        "constants.json API_ERROR_REASON_CODES count drifted from Rust error::reason_codes"
    );
    for (k, rust_val) in rust_reason_codes {
        assert_eq!(
            ts_reason_codes.get(k).map(String::as_str),
            Some(rust_val),
            "API_ERROR_REASON_CODES.{k} drifted from Rust reason_codes::{k}"
        );
        assert_eq!(
            json_reason_codes.get(k).and_then(|v| v.as_str()),
            Some(rust_val),
            "constants.json API_ERROR_REASON_CODES.{k} drifted from Rust reason_codes::{k}"
        );
    }
}
