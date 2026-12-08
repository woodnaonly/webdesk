use axum::Json;
use serde::{Deserialize, Deserializer, Serialize};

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

pub const MAX_CUSTOM_CSS_CHARS: usize = 65_536;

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
        let theme = self.settings.layout.theme.trim();
        if !theme.is_empty() && !matches!(theme, "light" | "dark" | "auto" | "sunset") {
            return Err("主题模式仅支持 light、dark、auto 或 sunset".to_string());
        }

        if let Some(ref css) = self.settings.layout.custom_css {
            if css.chars().count() > MAX_CUSTOM_CSS_CHARS {
                return Err(format!(
                    "自定义 CSS 长度不能超过 {} 个字符",
                    MAX_CUSTOM_CSS_CHARS
                ));
            }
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
        assert_eq!(roundtrip["pages"][0]["items"][0]["config"]["targetDate"], "2026-12-31");
        assert_eq!(roundtrip["pages"][0]["items"][0]["shell"]["borderRadius"], 20);
        assert_eq!(roundtrip["pages"][0]["items"][1]["widgetType"], "hotlist");
        assert_eq!(roundtrip["pages"][0]["items"][2]["widgetType"], "quotes");
        assert_eq!(roundtrip["settings"]["searchBar"]["preferredTranslateEngine"], "deepl");
        assert_eq!(roundtrip["settings"]["searchBar"]["localSearchFirst"], true);
        assert_eq!(roundtrip["settings"]["clock"]["showGreeting"], true);
        assert_eq!(roundtrip["settings"]["clock"]["greetingName"], "Wood");
        assert_eq!(roundtrip["settings"]["clock"]["showNaturalWeather"], true);
        assert_eq!(roundtrip["settings"]["layout"]["theme"], "sunset");
        assert_eq!(roundtrip["settings"]["layout"]["showAdvancedSettings"], true);
        assert_eq!(roundtrip["settings"]["layout"]["potatoMode"], "auto");
        assert_eq!(roundtrip["settings"]["layout"]["customFontFamily"], "LXGW WenKai");
        assert_eq!(roundtrip["widgetData"]["notes"][0]["theme"], "emerald");
        assert_eq!(roundtrip["widgetData"]["pomodoro"]["dailyHistory"]["2026-12-08"], 5);
        assert_eq!(roundtrip["extra"]["schemaRev"], 2);

        // Oversized custom_css (> 65536 chars) fails validation
        cfg.settings.layout.custom_css = Some("a".repeat(MAX_CUSTOM_CSS_CHARS + 1));
        assert!(cfg.validate().is_err());

        // Invalid theme mode fails validation
        cfg.settings.layout.custom_css = None;
        cfg.settings.layout.theme = "unknown-theme".to_string();
        assert!(cfg.validate().is_err());
    }
}
