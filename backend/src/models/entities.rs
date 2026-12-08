use serde::Serialize;
use sqlx::FromRow;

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

#[derive(Debug, Clone, FromRow)]
pub struct UserConfigRow {
    pub user_id: String,
    pub config_json: String,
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

#[derive(Debug, Clone, FromRow)]
pub struct DirectoryCategoryRow {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub icon: Option<String>,
    pub sort_order: i64,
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
