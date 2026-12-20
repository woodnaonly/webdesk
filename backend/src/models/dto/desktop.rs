use serde::{Deserialize, Serialize};

use super::{
    common::{default_true, deserialize_lenient_u32, deserialize_optional_lenient_u32},
    widgets::{WeatherCoords, WidgetData},
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FreePosition {
    pub anchor: String,
    pub x: f64,
    pub y: f64,
}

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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub free_pos: Option<FreePosition>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout_locked: Option<bool>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bang: Option<String>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_switch_engine: Option<bool>,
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
            tab_switch_engine: None,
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
pub struct ClockZoneItem {
    pub id: String,
    pub timezone: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weather_city: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weather_coords: Option<WeatherCoords>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weather_external_provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weather_external_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zones: Option<Vec<ClockZoneItem>>,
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
            weather_external_provider: None,
            weather_external_url: None,
            zones: None,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotate_favorites: Option<bool>,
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
            rotate_favorites: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutSettings {
    pub mode: String,
    pub theme: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locale: Option<String>,
    pub scroll_switch_page: bool,
    pub show_page_indicator: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_advanced_settings: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub free_snap_to_grid: Option<bool>,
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
            locale: None,
            scroll_switch_page: true,
            show_page_indicator: true,
            show_advanced_settings: None,
            free_snap_to_grid: None,
            potato_mode: None,
            custom_font_family: None,
            custom_font_url: None,
            custom_css: None,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_bg_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_bg_opacity: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_color: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_lenient_u32"
    )]
    pub text_scale: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_text_color: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_lenient_u32"
    )]
    pub folder_text_size: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub search_text_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ui_text_color: Option<String>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<ColorSettings>,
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
        crate::models::validators::validate_desktop_config(self)
    }

    /// Validate incoming user config fields while permitting production same-origin `blob:https://...`
    /// URLs matching configured trusted `allowed_origins`.
    pub fn validate_with_origins(&self, allowed_origins: &[String]) -> Result<(), String> {
        crate::models::validators::validate_desktop_config_with_origins(self, allowed_origins)
    }
}

pub(crate) fn default_active_engine_id() -> String {
    "baidu".to_string()
}
