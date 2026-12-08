use std::{
    collections::HashMap,
    fs,
    path::Path,
    sync::Arc,
    time::{Duration, Instant},
};

use axum::Json;
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use serde::{Deserialize, Deserializer, Serialize};
use sqlx::{FromRow, SqlitePool};
use tokio::sync::{Mutex, RwLock};

use crate::{config::AppConfig, net_guard, seed};

// ============================================================================
// 1. Standard API Response Envelope & Shared AppState
// ============================================================================

pub const MAX_MEMORY_CACHE_ENTRIES: usize = 2048;
const MAX_RATE_LIMIT_KEYS: usize = 4096;
const LOGIN_WINDOW: Duration = Duration::from_secs(300);
const MAX_LOGIN_FAILURES_PER_WINDOW: usize = 10;
const REGISTER_WINDOW: Duration = Duration::from_secs(60);
const MAX_REGISTERS_PER_WINDOW: usize = 15;

#[derive(Debug, Default)]
pub struct AuthRateLimiter {
    login_failures: HashMap<String, Vec<Instant>>,
    register_attempts: HashMap<String, Vec<Instant>>,
}

impl AuthRateLimiter {
    pub fn check_login_allowed(&mut self, key: &str) -> bool {
        let now = Instant::now();
        if let Some(timestamps) = self.login_failures.get_mut(key) {
            timestamps.retain(|&t| now.duration_since(t) < LOGIN_WINDOW);
            if timestamps.len() >= MAX_LOGIN_FAILURES_PER_WINDOW {
                return false;
            }
            if timestamps.is_empty() {
                self.login_failures.remove(key);
            }
        }
        true
    }

    pub fn record_login_failure(&mut self, key: String) {
        let now = Instant::now();
        if !self.login_failures.contains_key(&key) && self.login_failures.len() >= MAX_RATE_LIMIT_KEYS
        {
            self.login_failures.retain(|_, list| {
                list.retain(|&t| now.duration_since(t) < LOGIN_WINDOW);
                !list.is_empty()
            });
            if self.login_failures.len() >= MAX_RATE_LIMIT_KEYS {
                if let Some(oldest_key) = self
                    .login_failures
                    .iter()
                    .min_by_key(|(_, list)| list.last().copied().unwrap_or(now))
                    .map(|(k, _)| k.clone())
                {
                    self.login_failures.remove(&oldest_key);
                }
            }
        }
        let list = self.login_failures.entry(key).or_default();
        list.retain(|&t| now.duration_since(t) < LOGIN_WINDOW);
        list.push(now);
    }

    pub fn clear_login_failures(&mut self, key: &str) {
        self.login_failures.remove(key);
    }

    pub fn check_and_record_register(&mut self, key: String) -> bool {
        let now = Instant::now();
        if !self.register_attempts.contains_key(&key)
            && self.register_attempts.len() >= MAX_RATE_LIMIT_KEYS
        {
            self.register_attempts.retain(|_, list| {
                list.retain(|&t| now.duration_since(t) < REGISTER_WINDOW);
                !list.is_empty()
            });
            if self.register_attempts.len() >= MAX_RATE_LIMIT_KEYS {
                if let Some(oldest_key) = self
                    .register_attempts
                    .iter()
                    .min_by_key(|(_, list)| list.last().copied().unwrap_or(now))
                    .map(|(k, _)| k.clone())
                {
                    self.register_attempts.remove(&oldest_key);
                }
            }
        }

        let list = self.register_attempts.entry(key).or_default();
        list.retain(|&t| now.duration_since(t) < REGISTER_WINDOW);
        if list.len() >= MAX_REGISTERS_PER_WINDOW {
            return false;
        }
        list.push(now);
        true
    }
}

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

#[derive(Debug, Clone)]
pub struct MemoryCacheEntry {
    pub value: serde_json::Value,
    pub expires_at: DateTime<Utc>,
}

pub struct AppState {
    pub db: SqlitePool,
    pub config: AppConfig,
    pub presets: Arc<PresetsFile>,
    pub http_client: reqwest::Client,
    pub icon_http_client: reqwest::Client,
    pub ai_http_client: reqwest::Client,
    pub memory_cache: RwLock<HashMap<String, MemoryCacheEntry>>,
    pub auth_rate_limiter: Mutex<AuthRateLimiter>,
}

impl AppState {
    pub fn new(db: SqlitePool, config: AppConfig) -> Self {
        let presets = seed::load_presets_with_fallback(&config.presets_path)
            .unwrap_or_else(|_| PresetsFile::default());
        Self::new_with_presets(db, config, Arc::new(presets))
    }

    pub fn new_with_presets(
        db: SqlitePool,
        config: AppConfig,
        presets: Arc<PresetsFile>,
    ) -> Self {
        let http_client = net_guard::build_general_http_client();
        let icon_http_client = net_guard::build_icon_http_client(5);
        let ai_http_client = net_guard::build_ai_http_client(config.ai_allow_local_base_url);

        Self {
            db,
            config,
            presets,
            http_client,
            icon_http_client,
            ai_http_client,
            memory_cache: RwLock::new(HashMap::new()),
            auth_rate_limiter: Mutex::new(AuthRateLimiter::default()),
        }
    }

    pub async fn mem_cache_get(&self, key: &str) -> Option<serde_json::Value> {
        let now = Utc::now();
        let guard = self.memory_cache.read().await;
        guard
            .get(key)
            .filter(|entry| entry.expires_at > now)
            .map(|entry| entry.value.clone())
    }

    pub async fn mem_cache_set(&self, key: String, value: serde_json::Value, ttl_secs: i64) {
        let now = Utc::now();
        let expires_at = now + ChronoDuration::seconds(ttl_secs.max(1));
        let mut guard = self.memory_cache.write().await;

        if !guard.contains_key(&key) && guard.len() >= MAX_MEMORY_CACHE_ENTRIES {
            // Step 1: purge all expired entries
            guard.retain(|_, entry| entry.expires_at > now);

            // Step 2: if still at capacity, evict the entry expiring soonest
            while guard.len() >= MAX_MEMORY_CACHE_ENTRIES {
                if let Some(evict_key) = guard
                    .iter()
                    .min_by_key(|(_, entry)| entry.expires_at)
                    .map(|(k, _)| k.clone())
                {
                    guard.remove(&evict_key);
                } else {
                    break;
                }
            }
        }

        guard.insert(key, MemoryCacheEntry { value, expires_at });
    }
}

#[derive(Debug, Serialize)]
pub struct HealthData {
    pub status: &'static str,
    pub version: &'static str,
    pub time: String,
}

// ============================================================================
// 2. Auth & User Models
// ============================================================================

#[derive(Debug, Clone, FromRow)]
pub struct UserRow {
    pub id: String,
    pub username: String,
    pub email: Option<String>,
    pub password_hash: String,
    pub nickname: String,
    pub avatar: Option<String>,
    #[sqlx(default)]
    pub token_version: i64,
    pub created_at: String,
    pub updated_at: String,
}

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
// 3. Desktop Layout, Settings & Widget Data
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutSettings {
    pub mode: String,
    pub theme: String,
    pub scroll_switch_page: bool,
    pub show_page_indicator: bool,
}

impl Default for LayoutSettings {
    fn default() -> Self {
        Self {
            mode: "widget".to_string(),
            theme: "auto".to_string(),
            scroll_switch_page: true,
            show_page_indicator: true,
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
    pub updated_at: String,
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
}

impl Default for PomodoroState {
    fn default() -> Self {
        Self {
            focus_minutes: 25,
            short_break_minutes: 5,
            long_break_minutes: 15,
            completed_count: 0,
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
}

fn default_active_engine_id() -> String {
    "baidu".to_string()
}

// ============================================================================
// 4. Config Sync & Cloud Backup Models
// ============================================================================

#[derive(Debug, Clone, FromRow)]
pub struct UserConfigRow {
    pub user_id: String,
    pub config_json: String,
    pub version: i64,
    pub updated_at: String,
}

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

#[derive(Debug, Clone, FromRow)]
pub struct ConfigBackupRow {
    pub id: String,
    pub user_id: String,
    pub note: String,
    pub source: String,
    pub config_json: String,
    pub size_bytes: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupRecord {
    pub id: String,
    pub note: String,
    pub source: String,
    pub size_bytes: i64,
    pub created_at: String,
    #[sqlx(default)]
    #[serde(rename = "configVersion", skip_serializing_if = "Option::is_none")]
    pub config_version: Option<i64>,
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

// ============================================================================
// 5. Upload Models
// ============================================================================

#[derive(Debug, Clone, FromRow)]
pub struct UploadRow {
    pub id: String,
    pub user_id: Option<String>,
    pub purpose: String,
    pub filename: String,
    pub original_name: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub created_at: String,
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
// 6. Directory, Wallpaper & AI Shared Models (for backend-features)
// ============================================================================

#[derive(Debug, Clone, FromRow)]
pub struct DirectoryCategoryRow {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub icon: Option<String>,
    pub sort_order: i64,
}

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

#[derive(Debug, Clone, FromRow)]
pub struct DirectoryLinkRow {
    pub id: String,
    pub name: String,
    pub url: String,
    pub description: String,
    pub category_id: String,
    pub role_tag: Option<String>,
    pub icon: Option<String>,
    pub bg_color: Option<String>,
    pub icon_text: Option<String>,
    pub sort_order: i64,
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

#[derive(Debug, Clone, FromRow)]
pub struct WallpaperRow {
    pub id: String,
    pub category: String,
    #[sqlx(rename = "type")]
    pub wallpaper_type: String,
    pub title: String,
    pub url: String,
    pub thumbnail: Option<String>,
    pub fallback_color: Option<String>,
    pub copyright: Option<String>,
    pub sort_order: i64,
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

#[derive(Debug, Clone, FromRow)]
pub struct WallpaperFavoriteRow {
    pub id: String,
    pub user_id: String,
    pub wallpaper_id: Option<String>,
    #[sqlx(rename = "type")]
    pub wallpaper_type: String,
    pub url: String,
    pub thumbnail: Option<String>,
    pub title: String,
    pub created_at: String,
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

#[derive(Debug, Clone, FromRow)]
pub struct AiUserSettingsRow {
    pub user_id: String,
    pub sync_enabled: i64,
    pub base_url: String,
    pub model: String,
    pub api_key_encrypted: Option<String>,
    pub api_key_nonce: Option<String>,
    pub api_key_masked: Option<String>,
    pub updated_at: String,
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

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetsFile {
    #[serde(default)]
    pub search_engines: Vec<SearchEngine>,
    #[serde(default)]
    pub categories: Vec<DirectoryCategory>,
    #[serde(default)]
    pub roles: Option<Vec<RoleCategory>>,
    #[serde(default)]
    pub directory_links: Vec<DirectoryLink>,
    #[serde(default)]
    pub default_desktop_pages: Vec<DesktopPage>,
    #[serde(default)]
    pub default_dock: Vec<DockItem>,
    #[serde(default)]
    pub default_settings: Option<UserSettings>,
    #[serde(default)]
    pub default_widget_data: Option<WidgetData>,
    #[serde(default)]
    pub solid_wallpapers: Vec<WallpaperItem>,
    #[serde(default)]
    pub curated_wallpapers: Vec<WallpaperItem>,
}

// ============================================================================
// 7. Preset Loading & Fallback Default DesktopConfig Helpers
// ============================================================================

/// Attempt to load and parse `docs/presets.json` from the configured path.
pub fn load_presets_file(presets_path: &str) -> Option<PresetsFile> {
    let candidates = [presets_path, "../docs/presets.json", "docs/presets.json"];
    for candidate in candidates {
        if Path::new(candidate).is_file() {
            if let Ok(raw) = fs::read_to_string(candidate) {
                if let Ok(parsed) = serde_json::from_str::<PresetsFile>(&raw) {
                    return Some(parsed);
                }
            }
        }
    }
    None
}

pub fn default_user_settings_from_presets(presets: &PresetsFile) -> UserSettings {
    presets.default_settings.clone().unwrap_or_default()
}

pub fn default_desktop_config_from_presets(presets: &PresetsFile) -> DesktopConfig {
    let active_engine_id = presets
        .search_engines
        .iter()
        .find(|e| e.default_active == Some(true) || e.enabled)
        .map(|e| e.id.clone())
        .unwrap_or_else(default_active_engine_id);

    DesktopConfig {
        pages: if presets.default_desktop_pages.is_empty() {
            fallback_default_pages()
        } else {
            presets.default_desktop_pages.clone()
        },
        dock: if presets.default_dock.is_empty() {
            fallback_default_dock()
        } else {
            presets.default_dock.clone()
        },
        search_engines: if presets.search_engines.is_empty() {
            fallback_search_engines()
        } else {
            presets.search_engines.clone()
        },
        active_engine_id,
        search_history: Vec::new(),
        settings: presets.default_settings.clone().unwrap_or_default(),
        favorite_wallpapers: Vec::new(),
        widget_data: presets.default_widget_data.clone().unwrap_or_default(),
    }
}

pub fn default_pages_and_dock_from_presets(
    presets: &PresetsFile,
) -> (Vec<DesktopPage>, Vec<DockItem>) {
    let pages = if presets.default_desktop_pages.is_empty() {
        fallback_default_pages()
    } else {
        presets.default_desktop_pages.clone()
    };
    let dock = if presets.default_dock.is_empty() {
        fallback_default_dock()
    } else {
        presets.default_dock.clone()
    };
    (pages, dock)
}

pub fn default_user_settings(presets_path: &str) -> UserSettings {
    load_presets_file(presets_path)
        .map(|p| default_user_settings_from_presets(&p))
        .unwrap_or_default()
}

/// Build the default `DesktopConfig`, preferring `docs/presets.json` when available
/// and falling back gracefully to built-in defaults.
pub fn default_desktop_config(presets_path: &str) -> DesktopConfig {
    if let Some(presets) = load_presets_file(presets_path) {
        return default_desktop_config_from_presets(&presets);
    }

    default_desktop_config_from_presets(&PresetsFile::default())
}

pub fn default_pages_and_dock(presets_path: &str) -> (Vec<DesktopPage>, Vec<DockItem>) {
    if let Some(presets) = load_presets_file(presets_path) {
        return default_pages_and_dock_from_presets(&presets);
    }
    (fallback_default_pages(), fallback_default_dock())
}

fn fallback_default_pages() -> Vec<DesktopPage> {
    vec![DesktopPage {
        id: "page-1".to_string(),
        name: "主页".to_string(),
        items: vec![
            DesktopItem {
                id: "item-bilibili".to_string(),
                item_type: "link".to_string(),
                name: "哔哩哔哩".to_string(),
                size: "1x1".to_string(),
                url: Some("https://www.bilibili.com".to_string()),
                icon: Some("https://www.bilibili.com/favicon.ico".to_string()),
                icon_text: Some("B站".to_string()),
                bg_color: Some("#FB7299".to_string()),
                description: Some("国内知名的视频弹幕网站".to_string()),
                children: None,
                widget_type: None,
                action: None,
            },
            DesktopItem {
                id: "item-zhihu".to_string(),
                item_type: "link".to_string(),
                name: "知乎".to_string(),
                size: "1x1".to_string(),
                url: Some("https://www.zhihu.com".to_string()),
                icon: Some("https://static.zhihu.com/heifetz/favicon.ico".to_string()),
                icon_text: Some("知".to_string()),
                bg_color: Some("#0066FF".to_string()),
                description: Some("有问题，就会有答案".to_string()),
                children: None,
                widget_type: None,
                action: None,
            },
            DesktopItem {
                id: "item-ai-chat".to_string(),
                item_type: "tool".to_string(),
                name: "AI助手".to_string(),
                size: "2x2".to_string(),
                url: None,
                icon: None,
                icon_text: Some("AI".to_string()),
                bg_color: Some("#6366F1".to_string()),
                description: Some("快捷 AI 对话助手".to_string()),
                children: None,
                widget_type: None,
                action: Some("ai-chat".to_string()),
            },
            DesktopItem {
                id: "item-settings".to_string(),
                item_type: "system".to_string(),
                name: "设置".to_string(),
                size: "1x1".to_string(),
                url: None,
                icon: None,
                icon_text: Some("设".to_string()),
                bg_color: Some("#64748B".to_string()),
                description: Some("桌面与账号设置".to_string()),
                children: None,
                widget_type: None,
                action: Some("settings".to_string()),
            },
            DesktopItem {
                id: "item-add-icon".to_string(),
                item_type: "system".to_string(),
                name: "添加图标".to_string(),
                size: "1x1".to_string(),
                url: None,
                icon: None,
                icon_text: Some("+".to_string()),
                bg_color: Some("#3B82F6".to_string()),
                description: Some("添加新网站或组件".to_string()),
                children: None,
                widget_type: None,
                action: Some("add-icon".to_string()),
            },
        ],
    }]
}

fn fallback_default_dock() -> Vec<DockItem> {
    vec![
        DockItem {
            id: "dock-bilibili".to_string(),
            item_type: "link".to_string(),
            name: "哔哩哔哩".to_string(),
            url: Some("https://www.bilibili.com".to_string()),
            icon: Some("https://www.bilibili.com/favicon.ico".to_string()),
            icon_text: Some("B站".to_string()),
            bg_color: Some("#FB7299".to_string()),
            action: None,
        },
        DockItem {
            id: "dock-ai".to_string(),
            item_type: "tool".to_string(),
            name: "AI助手".to_string(),
            url: None,
            icon: None,
            icon_text: Some("AI".to_string()),
            bg_color: Some("#6366F1".to_string()),
            action: Some("ai-chat".to_string()),
        },
        DockItem {
            id: "dock-settings".to_string(),
            item_type: "system".to_string(),
            name: "设置".to_string(),
            url: None,
            icon: None,
            icon_text: Some("设".to_string()),
            bg_color: Some("#64748B".to_string()),
            action: Some("settings".to_string()),
        },
    ]
}

fn fallback_search_engines() -> Vec<SearchEngine> {
    vec![
        SearchEngine {
            id: "baidu".to_string(),
            name: "百度".to_string(),
            url: "https://www.baidu.com/s?wd={query}".to_string(),
            icon: Some("https://www.baidu.com/favicon.ico".to_string()),
            enabled: true,
            default_active: Some(true),
            is_custom: Some(false),
        },
        SearchEngine {
            id: "google".to_string(),
            name: "Google".to_string(),
            url: "https://www.google.com/search?q={query}".to_string(),
            icon: Some("https://www.google.com/favicon.ico".to_string()),
            enabled: true,
            default_active: Some(true),
            is_custom: Some(false),
        },
        SearchEngine {
            id: "bing".to_string(),
            name: "必应".to_string(),
            url: "https://cn.bing.com/search?q={query}".to_string(),
            icon: Some("https://cn.bing.com/favicon.ico".to_string()),
            enabled: true,
            default_active: Some(true),
            is_custom: Some(false),
        },
    ]
}
