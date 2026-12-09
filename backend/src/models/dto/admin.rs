use serde::{Deserialize, Serialize};

use crate::config::RegistrationMode;

use super::{auth::UserProfile, common::deserialize_double_option};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminPaginatedResponse<T: Serialize> {
    pub items: Vec<T>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminMeResponse {
    pub user: UserProfile,
    pub server_version: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminServiceInfo {
    pub version: &'static str,
    pub uptime_seconds: u64,
    pub started_at: String,
    pub environment: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminHealthSummary {
    pub db_ok: bool,
    pub upload_dir_writable: bool,
    pub overall: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminTableStat {
    pub name: &'static str,
    pub rows: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminDatabaseOverview {
    pub db_size_bytes: u64,
    pub wal_size_bytes: u64,
    pub journal_mode: String,
    pub tables: Vec<AdminTableStat>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminCountsOverview {
    pub users: i64,
    pub admins: i64,
    pub disabled_users: i64,
    pub active_sessions: i64,
    pub backups: i64,
    pub uploads: i64,
    pub uploads_total_bytes: i64,
    pub shares: i64,
    pub active_shares: i64,
    pub directory_categories: i64,
    pub directory_links: i64,
    pub wallpapers: i64,
    pub cache_entries: i64,
    pub audit_logs: i64,
    pub invites_total: i64,
    pub invites_available: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminL1CacheStats {
    pub entries: usize,
    pub bytes: usize,
    pub max_entries: usize,
    pub max_bytes: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminCircuitBreakerStatus {
    pub name: String,
    pub state: &'static str,
    pub failures: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminRuntimeMetrics {
    pub http_requests_total: u64,
    pub http_errors_5xx: u64,
    pub auth_login_success: u64,
    pub auth_login_failure: u64,
    pub rate_limit_hits: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminRuntimeOverview {
    pub l1_cache: AdminL1CacheStats,
    pub circuit_breakers: Vec<AdminCircuitBreakerStatus>,
    pub metrics: AdminRuntimeMetrics,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminOverviewResponse {
    pub service: AdminServiceInfo,
    pub health: AdminHealthSummary,
    pub database: AdminDatabaseOverview,
    pub counts: AdminCountsOverview,
    pub runtime: AdminRuntimeOverview,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminUserSummary {
    pub id: String,
    pub username: String,
    pub email: Option<String>,
    pub nickname: String,
    pub avatar: Option<String>,
    pub role: String,
    pub disabled_at: Option<String>,
    pub disabled_reason: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub active_session_count: i64,
    pub backup_count: i64,
    pub upload_count: i64,
    pub upload_bytes: i64,
    pub last_seen_at: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminUserConfigMeta {
    pub exists: bool,
    pub version: i64,
    pub updated_at: Option<String>,
    pub size_bytes: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminUserDetailResponse {
    pub user: AdminUserSummary,
    pub config_meta: AdminUserConfigMeta,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminUpdateUserInput {
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub disabled: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub disabled_reason: Option<Option<String>>,
    #[serde(default)]
    pub nickname: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub email: Option<Option<String>>,
    #[serde(default)]
    pub admin_password: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminResetPasswordInput {
    pub new_password: String,
    pub admin_password: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminDeleteUserInput {
    pub admin_password: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminSessionItem {
    pub id: String,
    pub user_id: String,
    pub username: String,
    pub device_label: String,
    pub user_agent: String,
    pub ip_prefix: String,
    pub created_at: String,
    pub last_seen_at: String,
    pub expires_at: String,
    pub revoked_at: Option<String>,
    pub is_current: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminDirectoryCategory {
    pub id: String,
    pub name: String,
    pub icon: Option<String>,
    pub sort_order: i64,
    pub link_count: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminDirectoryCategoryInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub icon: Option<Option<String>>,
    #[serde(default)]
    pub sort_order: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminDirectoryCategoriesListResponse {
    pub items: Vec<AdminDirectoryCategory>,
    pub total: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminDirectoryLink {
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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminDirectoryLinkInput {
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub description: Option<String>,
    pub category_id: String,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub role_tag: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub icon: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub bg_color: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub icon_text: Option<Option<String>>,
    #[serde(default)]
    pub sort_order: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminWallpaperItem {
    pub id: String,
    pub category: String,
    #[serde(rename = "type")]
    pub wallpaper_type: String,
    pub title: String,
    pub url: String,
    pub thumbnail: Option<String>,
    pub fallback_color: Option<String>,
    pub copyright: Option<String>,
    pub sort_order: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminWallpaperInput {
    pub category: String,
    #[serde(rename = "type")]
    pub wallpaper_type: String,
    pub title: String,
    pub url: String,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub thumbnail: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub fallback_color: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub copyright: Option<Option<String>>,
    #[serde(default)]
    pub sort_order: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminUploadItem {
    pub id: String,
    pub user_id: Option<String>,
    pub username: Option<String>,
    pub url: String,
    pub filename: String,
    pub original_name: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub purpose: String,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminUploadsGcResult {
    pub scanned_files: u64,
    pub removed_orphan_files: u64,
    pub reclaimed_bytes: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminShareItem {
    pub code: String,
    pub size_bytes: i64,
    pub created_at: String,
    pub expires_at: String,
    pub expired: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminSharesPurgeResult {
    pub purged_count: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminL2CacheStats {
    pub total_entries: i64,
    pub expired_entries: i64,
    pub total_bytes: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminCacheStatsResponse {
    pub l1: AdminL1CacheStats,
    pub l2: AdminL2CacheStats,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminCacheClearInput {
    pub scope: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminCacheClearResult {
    pub scope: String,
    pub cleared_l1_entries: u64,
    pub cleared_l2_entries: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminDynamicSettings {
    pub registration_mode: RegistrationMode,
    pub allow_registration: bool,
    pub max_users: u64,
    pub share_require_auth: bool,
    pub directory_proxy_require_auth: bool,
    pub max_upload_quota_mb: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminSettingSources {
    pub registration_mode: &'static str,
    pub allow_registration: &'static str,
    pub max_users: &'static str,
    pub share_require_auth: &'static str,
    pub directory_proxy_require_auth: &'static str,
    pub max_upload_quota_mb: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminRuntimeConfigSnapshot {
    pub environment: String,
    pub dev_mode: bool,
    pub host: String,
    pub port: u16,
    pub cookie_secure: bool,
    pub trust_proxy_headers: bool,
    pub trusted_proxies: Vec<String>,
    pub cors_origins: Vec<String>,
    pub allowed_extension_ids: Vec<String>,
    pub jwt_secret_configured: bool,
    pub jwt_previous_configured: bool,
    pub metrics_token_configured: bool,
    pub admin_users_configured: usize,
    pub upload_dir: String,
    pub frontend_dist_dir: String,
    pub db_path_display: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminConfigResponse {
    pub runtime: AdminRuntimeConfigSnapshot,
    pub settings: AdminDynamicSettings,
    pub setting_sources: AdminSettingSources,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminUpdateSettingsInput {
    #[serde(default)]
    pub registration_mode: Option<RegistrationMode>,
    #[serde(default)]
    pub allow_registration: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub max_users: Option<Option<u64>>,
    #[serde(default)]
    pub share_require_auth: Option<bool>,
    #[serde(default)]
    pub directory_proxy_require_auth: Option<bool>,
    #[serde(default)]
    pub max_upload_quota_mb: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminDbOptimizeResult {
    pub expired_cache_purged: u64,
    pub expired_shares_purged: u64,
    pub expired_sessions_purged: u64,
    pub wal_checkpointed: bool,
    pub optimized: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminBackupExportInput {
    pub admin_password: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminAuditLogItem {
    pub id: String,
    pub actor_user_id: Option<String>,
    pub actor_username: String,
    pub action: String,
    pub target_type: String,
    pub target_id: Option<String>,
    pub detail_json: Option<String>,
    pub client_ip: Option<String>,
    pub request_id: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AdminInviteStatus {
    Available,
    Used,
    Expired,
    Revoked,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminInviteCodeItem {
    pub id: String,
    pub code: String,
    pub status: AdminInviteStatus,
    pub note: Option<String>,
    pub created_by_user_id: Option<String>,
    pub created_by_username: String,
    pub used_by_user_id: Option<String>,
    pub used_by_username: Option<String>,
    pub used_at: Option<String>,
    pub expires_at: Option<String>,
    pub revoked_at: Option<String>,
    pub revoked_by_username: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminInviteSummary {
    pub total: i64,
    pub available: i64,
    pub used: i64,
    pub expired: i64,
    pub revoked: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminInvitesListResponse {
    pub items: Vec<AdminInviteCodeItem>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
    pub summary: AdminInviteSummary,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminCreateInvitesInput {
    #[serde(default)]
    pub count: Option<u32>,
    #[serde(default)]
    pub expires_in_hours: Option<u32>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminCreateInvitesResponse {
    pub items: Vec<AdminInviteCodeItem>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminRevokeInviteResponse {
    pub item: AdminInviteCodeItem,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminPurgeInvitesResponse {
    pub purged_count: u64,
}
