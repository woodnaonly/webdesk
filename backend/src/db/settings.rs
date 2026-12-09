use serde::{Deserialize, Serialize};
use sqlx::{Sqlite, SqlitePool, Transaction};

use crate::config::AppConfig;
pub use crate::config::RegistrationMode;

use super::utc_now_rfc3339;

pub const SETTING_REGISTRATION_MODE: &str = "runtime.registration_mode";
pub const SETTING_ALLOW_REGISTRATION: &str = "runtime.allow_registration";
pub const SETTING_MAX_USERS: &str = "runtime.max_users";
pub const SETTING_SHARE_REQUIRE_AUTH: &str = "runtime.share_require_auth";
pub const SETTING_DIRECTORY_PROXY_REQUIRE_AUTH: &str = "runtime.directory_proxy_require_auth";
pub const SETTING_MAX_UPLOAD_QUOTA_MB: &str = "runtime.max_upload_quota_mb";

pub const SEED_FLAG_DIRECTORY_CATEGORIES: &str = "seed.directory_categories.initialized";
pub const SEED_FLAG_DIRECTORY_LINKS: &str = "seed.directory_links.initialized";
pub const SEED_FLAG_WALLPAPERS: &str = "seed.wallpapers.initialized";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SettingSource {
    Env,
    Db,
}

impl SettingSource {
    pub fn as_str(&self) -> &'static str {
        match self {
            SettingSource::Env => "env",
            SettingSource::Db => "db",
        }
    }
}

#[derive(Debug, Clone)]
pub struct RuntimeSettings {
    pub registration_mode: RegistrationMode,
    pub registration_mode_source: SettingSource,
    pub allow_registration: bool,
    pub allow_registration_source: SettingSource,
    pub max_users: Option<u64>,
    pub max_users_source: SettingSource,
    pub share_require_auth: bool,
    pub share_require_auth_source: SettingSource,
    pub directory_proxy_require_auth: bool,
    pub directory_proxy_require_auth_source: SettingSource,
    pub max_upload_quota_mb: u64,
    pub max_upload_quota_mb_source: SettingSource,
}

impl RuntimeSettings {
    pub fn from_config(config: &AppConfig) -> Self {
        let registration_mode = config.effective_registration_mode();
        Self {
            registration_mode,
            registration_mode_source: SettingSource::Env,
            allow_registration: registration_mode.allows_registration(),
            allow_registration_source: SettingSource::Env,
            max_users: config.max_users,
            max_users_source: SettingSource::Env,
            share_require_auth: config.share_require_auth,
            share_require_auth_source: SettingSource::Env,
            directory_proxy_require_auth: config.directory_proxy_require_auth,
            directory_proxy_require_auth_source: SettingSource::Env,
            max_upload_quota_mb: config.max_upload_quota_mb,
            max_upload_quota_mb_source: SettingSource::Env,
        }
    }
}

/// Load runtime business settings from `system_settings`, falling back to `AppConfig` env values.
pub async fn load_runtime_settings(
    pool: &SqlitePool,
    config: &AppConfig,
) -> Result<RuntimeSettings, sqlx::Error> {
    let mut settings = RuntimeSettings::from_config(config);

    let rows: Vec<(String, String)> = sqlx::query_as(
        r#"
        SELECT key, value_json
        FROM system_settings
        WHERE key IN (?1, ?2, ?3, ?4, ?5, ?6)
        "#,
    )
    .bind(SETTING_REGISTRATION_MODE)
    .bind(SETTING_ALLOW_REGISTRATION)
    .bind(SETTING_MAX_USERS)
    .bind(SETTING_SHARE_REQUIRE_AUTH)
    .bind(SETTING_DIRECTORY_PROXY_REQUIRE_AUTH)
    .bind(SETTING_MAX_UPLOAD_QUOTA_MB)
    .fetch_all(pool)
    .await?;

    let mut db_registration_mode: Option<RegistrationMode> = None;
    let mut db_allow_registration: Option<bool> = None;

    for (key, value_json) in rows {
        match key.as_str() {
            SETTING_REGISTRATION_MODE => {
                if let Ok(mode) = serde_json::from_str::<RegistrationMode>(&value_json) {
                    db_registration_mode = Some(mode);
                }
            }
            SETTING_ALLOW_REGISTRATION => {
                if let Ok(v) = serde_json::from_str::<bool>(&value_json) {
                    db_allow_registration = Some(v);
                }
            }
            SETTING_MAX_USERS => {
                if let Ok(v) = serde_json::from_str::<Option<u64>>(&value_json) {
                    settings.max_users = v;
                    settings.max_users_source = SettingSource::Db;
                }
            }
            SETTING_SHARE_REQUIRE_AUTH => {
                if let Ok(v) = serde_json::from_str::<bool>(&value_json) {
                    settings.share_require_auth = v;
                    settings.share_require_auth_source = SettingSource::Db;
                }
            }
            SETTING_DIRECTORY_PROXY_REQUIRE_AUTH => {
                if let Ok(v) = serde_json::from_str::<bool>(&value_json) {
                    settings.directory_proxy_require_auth = v;
                    settings.directory_proxy_require_auth_source = SettingSource::Db;
                }
            }
            SETTING_MAX_UPLOAD_QUOTA_MB => {
                if let Ok(v) = serde_json::from_str::<u64>(&value_json) {
                    if v > 0 {
                        settings.max_upload_quota_mb = v;
                        settings.max_upload_quota_mb_source = SettingSource::Db;
                    }
                }
            }
            _ => {}
        }
    }

    if let Some(mode) = db_registration_mode {
        settings.registration_mode = mode;
        settings.registration_mode_source = SettingSource::Db;
        settings.allow_registration = mode.allows_registration();
        settings.allow_registration_source = SettingSource::Db;
    } else if let Some(allow_reg) = db_allow_registration {
        let mode = RegistrationMode::from_allow_registration(allow_reg);
        settings.registration_mode = mode;
        settings.registration_mode_source = SettingSource::Db;
        settings.allow_registration = allow_reg;
        settings.allow_registration_source = SettingSource::Db;
    }

    Ok(settings)
}

pub async fn upsert_system_setting_tx(
    tx: &mut Transaction<'_, Sqlite>,
    key: &str,
    value_json: &str,
    updated_by: Option<&str>,
) -> Result<(), sqlx::Error> {
    let now = utc_now_rfc3339();
    sqlx::query(
        r#"
        INSERT INTO system_settings (key, value_json, updated_by, updated_at)
        VALUES (?1, ?2, ?3, ?4)
        ON CONFLICT(key) DO UPDATE SET
            value_json = excluded.value_json,
            updated_by = excluded.updated_by,
            updated_at = excluded.updated_at
        "#,
    )
    .bind(key)
    .bind(value_json)
    .bind(updated_by)
    .bind(&now)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn is_seed_initialized(pool: &SqlitePool, key: &str) -> Result<bool, sqlx::Error> {
    let val: Option<String> =
        sqlx::query_scalar("SELECT value_json FROM system_settings WHERE key = ?1 LIMIT 1")
            .bind(key)
            .fetch_optional(pool)
            .await?;
    Ok(val
        .as_deref()
        .is_some_and(|raw| raw.trim().eq_ignore_ascii_case("true")))
}

pub async fn mark_seed_initialized(pool: &SqlitePool, key: &str) -> Result<(), sqlx::Error> {
    let now = utc_now_rfc3339();
    sqlx::query(
        r#"
        INSERT OR IGNORE INTO system_settings (key, value_json, updated_by, updated_at)
        VALUES (?1, 'true', 'system', ?2)
        "#,
    )
    .bind(key)
    .bind(&now)
    .execute(pool)
    .await?;
    Ok(())
}

/// Promote existing users whose username or email matches `admin_users` (case-insensitive) to `admin`.
pub async fn bootstrap_admin_users(
    pool: &SqlitePool,
    admin_users: &[String],
) -> Result<Vec<(String, String)>, sqlx::Error> {
    if admin_users.is_empty() {
        return Ok(Vec::new());
    }

    let now = utc_now_rfc3339();
    let mut promoted = Vec::new();
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;

    for ident in admin_users {
        let trimmed = ident.trim();
        if trimmed.is_empty() {
            continue;
        }
        let rows: Vec<(String, String)> = sqlx::query_as(
            r#"
            UPDATE users
            SET role = 'admin', updated_at = ?1
            WHERE (username = ?2 OR email = ?2) AND role != 'admin'
            RETURNING id, username
            "#,
        )
        .bind(&now)
        .bind(trimmed)
        .fetch_all(&mut *tx)
        .await?;
        promoted.extend(rows);
    }

    tx.commit().await?;
    Ok(promoted)
}
