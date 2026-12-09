use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

use axum::{
    extract::State,
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sqlx::{QueryBuilder, Sqlite};
use uuid::Uuid;

use crate::{
    config::RegistrationMode,
    db,
    error::{AppError, AppJson, AppQuery, AppResult},
    middleware::{AdminUser, ClientIp},
    models::{
        AdminAuditLogItem, AdminAuditLogRow, AdminBackupExportInput, AdminConfigResponse,
        AdminDbOptimizeResult, AdminDynamicSettings, AdminPaginatedResponse,
        AdminRuntimeConfigSnapshot, AdminSettingSources, AdminUpdateSettingsInput, ApiResponse,
        AppState,
    },
};

use super::{
    clamp_pagination, escape_like_pattern, record_audit, record_audit_tx, verify_admin_password,
};

const MAX_UPLOAD_QUOTA_MB_UPPER: u64 = 102_400; // 100 GB ceiling
const MAX_USERS_UPPER: u64 = 10_000_000;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminAuditLogsQuery {
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    page_size: Option<i64>,
    #[serde(default)]
    action: Option<String>,
    #[serde(default)]
    actor: Option<String>,
    #[serde(default)]
    target_type: Option<String>,
}

/// RAII cleanup guard ensuring temporary SQLite backup files inside `<db_dir>/.admin_tmp/`
/// are always deleted even on early error, cancellation, or panic.
struct BackupTempFileGuard {
    path: Option<PathBuf>,
}

impl BackupTempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path: Some(path) }
    }

    fn path(&self) -> &Path {
        self.path.as_deref().expect("backup temp path active")
    }

    async fn remove_now(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = tokio::fs::remove_file(&path).await;
        }
    }
}

impl Drop for BackupTempFileGuard {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

fn redacted_db_path_display(database_url: &str) -> String {
    if db::is_sqlite_memory_url(database_url) {
        ":memory:".to_string()
    } else if let Some(path) = db::resolve_sqlite_file_path(database_url) {
        path.display().to_string()
    } else {
        "sqlite (configured)".to_string()
    }
}

async fn build_config_response(state: &AppState) -> AdminConfigResponse {
    let cfg = &state.config;
    let rs = state.runtime_settings.read().await.clone();

    AdminConfigResponse {
        runtime: AdminRuntimeConfigSnapshot {
            environment: cfg.environment.clone(),
            dev_mode: cfg.dev_mode,
            host: cfg.host.clone(),
            port: cfg.port,
            cookie_secure: cfg.cookie_secure,
            trust_proxy_headers: cfg.trust_proxy_headers,
            trusted_proxies: cfg
                .trusted_proxies
                .iter()
                .map(ToString::to_string)
                .collect(),
            cors_origins: cfg.cors_origins.clone(),
            allowed_extension_ids: cfg.allowed_extension_ids.clone(),
            jwt_secret_configured: !cfg.jwt_secret.is_empty(),
            jwt_previous_configured: cfg.jwt_secret_previous.is_some(),
            metrics_token_configured: cfg.metrics_token.is_some(),
            admin_users_configured: cfg.admin_users.len(),
            upload_dir: cfg.upload_dir.clone(),
            frontend_dist_dir: cfg.frontend_dist_dir.clone(),
            db_path_display: redacted_db_path_display(&cfg.database_url),
        },
        settings: AdminDynamicSettings {
            registration_mode: rs.registration_mode,
            allow_registration: rs.allow_registration,
            max_users: rs.max_users.unwrap_or(0),
            share_require_auth: rs.share_require_auth,
            directory_proxy_require_auth: rs.directory_proxy_require_auth,
            max_upload_quota_mb: rs.max_upload_quota_mb,
        },
        setting_sources: AdminSettingSources {
            registration_mode: rs.registration_mode_source.as_str(),
            allow_registration: rs.allow_registration_source.as_str(),
            max_users: rs.max_users_source.as_str(),
            share_require_auth: rs.share_require_auth_source.as_str(),
            directory_proxy_require_auth: rs.directory_proxy_require_auth_source.as_str(),
            max_upload_quota_mb: rs.max_upload_quota_mb_source.as_str(),
        },
    }
}

pub async fn get_config(
    State(state): State<Arc<AppState>>,
    _admin: AdminUser,
) -> AppResult<Json<ApiResponse<AdminConfigResponse>>> {
    Ok(ApiResponse::ok(build_config_response(&state).await))
}

pub async fn patch_settings(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AppJson(req): AppJson<AdminUpdateSettingsInput>,
) -> AppResult<Json<ApiResponse<AdminConfigResponse>>> {
    if let Some(quota_mb) = req.max_upload_quota_mb {
        if quota_mb == 0 || quota_mb > MAX_UPLOAD_QUOTA_MB_UPPER {
            return Err(AppError::validation_failed(format!(
                "单用户上传配额需在 1~{MAX_UPLOAD_QUOTA_MB_UPPER} MB 之间"
            )));
        }
    }

    let normalized_max_users: Option<Option<u64>> = match req.max_users {
        None => None,
        Some(None) | Some(Some(0)) => Some(None),
        Some(Some(limit)) => {
            if limit > MAX_USERS_UPPER {
                return Err(AppError::validation_failed(format!(
                    "最大用户数上限不能超过 {MAX_USERS_UPPER}"
                )));
            }
            Some(Some(limit))
        }
    };

    let mut changed = Map::new();
    let current_registration_mode = state.runtime_settings.read().await.registration_mode;
    let target_registration_mode: Option<RegistrationMode> =
        match (req.registration_mode, req.allow_registration) {
            (Some(mode), _) => Some(mode),
            (None, Some(false)) => Some(RegistrationMode::Closed),
            (None, Some(true)) => Some(match current_registration_mode {
                RegistrationMode::Closed => RegistrationMode::Open,
                other => other,
            }),
            (None, None) => None,
        };

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    if let Some(mode) = target_registration_mode {
        let mode_json = serde_json::to_string(&mode).unwrap_or_else(|_| "\"open\"".to_string());
        let allow_reg = mode.allows_registration();
        let allow_json = serde_json::to_string(&allow_reg).unwrap_or_else(|_| "true".to_string());
        db::upsert_system_setting_tx(
            &mut tx,
            db::SETTING_REGISTRATION_MODE,
            &mode_json,
            Some(&admin.username),
        )
        .await?;
        db::upsert_system_setting_tx(
            &mut tx,
            db::SETTING_ALLOW_REGISTRATION,
            &allow_json,
            Some(&admin.username),
        )
        .await?;
        changed.insert(
            "registrationMode".to_string(),
            Value::String(mode.as_str().to_string()),
        );
        changed.insert("allowRegistration".to_string(), Value::Bool(allow_reg));
    }

    if let Some(max_users_opt) = normalized_max_users {
        let val_json = serde_json::to_string(&max_users_opt).unwrap_or_else(|_| "null".to_string());
        db::upsert_system_setting_tx(
            &mut tx,
            db::SETTING_MAX_USERS,
            &val_json,
            Some(&admin.username),
        )
        .await?;
        changed.insert(
            "maxUsers".to_string(),
            Value::Number(max_users_opt.unwrap_or(0).into()),
        );
    }

    if let Some(share_auth) = req.share_require_auth {
        let val_json = serde_json::to_string(&share_auth).unwrap_or_else(|_| "false".to_string());
        db::upsert_system_setting_tx(
            &mut tx,
            db::SETTING_SHARE_REQUIRE_AUTH,
            &val_json,
            Some(&admin.username),
        )
        .await?;
        changed.insert("shareRequireAuth".to_string(), Value::Bool(share_auth));
    }

    if let Some(dir_auth) = req.directory_proxy_require_auth {
        let val_json = serde_json::to_string(&dir_auth).unwrap_or_else(|_| "false".to_string());
        db::upsert_system_setting_tx(
            &mut tx,
            db::SETTING_DIRECTORY_PROXY_REQUIRE_AUTH,
            &val_json,
            Some(&admin.username),
        )
        .await?;
        changed.insert(
            "directoryProxyRequireAuth".to_string(),
            Value::Bool(dir_auth),
        );
    }

    if let Some(quota_mb) = req.max_upload_quota_mb {
        let val_json = quota_mb.to_string();
        db::upsert_system_setting_tx(
            &mut tx,
            db::SETTING_MAX_UPLOAD_QUOTA_MB,
            &val_json,
            Some(&admin.username),
        )
        .await?;
        changed.insert(
            "maxUploadQuotaMb".to_string(),
            Value::Number(quota_mb.into()),
        );
    }

    if !changed.is_empty() {
        record_audit_tx(
            &mut tx,
            &admin,
            &client_ip,
            "settings.update",
            "system_settings",
            "runtime",
            &Value::Object(changed),
        )
        .await?;
    }

    tx.commit().await?;

    // Hot-reload settings into in-memory `AppState` so changes take effect immediately.
    let reloaded = db::load_runtime_settings(&state.db, &state.config).await?;
    *state.runtime_settings.write().await = reloaded;

    Ok(ApiResponse::ok(build_config_response(&state).await))
}

pub async fn run_db_optimize(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
) -> AppResult<Json<ApiResponse<AdminDbOptimizeResult>>> {
    let expired_cache_purged = db::purge_expired_cache(&state.db).await?;
    let expired_shares_purged = db::purge_expired_shares(&state.db).await?;
    let expired_sessions_purged = db::purge_expired_user_sessions(&state.db).await?;
    let wal_checkpointed = db::wal_checkpoint_passive(&state.db).await.is_ok();
    let optimized = db::optimize_db(&state.db).await.is_ok();

    let result = AdminDbOptimizeResult {
        expired_cache_purged,
        expired_shares_purged,
        expired_sessions_purged,
        wal_checkpointed,
        optimized,
    };

    record_audit(
        &state,
        &admin,
        &client_ip,
        "maintenance.db_optimize",
        "database",
        "sqlite",
        &result,
    )
    .await?;

    Ok(ApiResponse::ok(result))
}

/// Resolve an isolated temporary staging directory for SQLite `VACUUM INTO` snapshots.
/// Never writes to `/tmp` (small container tmpfs) or inside `UPLOAD_DIR` (`ServeDir` exposed).
fn resolve_backup_temp_dir(state: &AppState) -> PathBuf {
    if let Some(db_path) = db::resolve_sqlite_file_path(&state.config.database_url) {
        if let Some(parent) = db_path.parent() {
            if !parent.as_os_str().is_empty() {
                return parent.join(".admin_tmp");
            }
        }
        return PathBuf::from(".admin_tmp");
    }

    // Fallback for `:memory:` test databases: place alongside `upload_dir`, strictly outside `upload_dir`.
    let upload_dir = Path::new(&state.config.upload_dir);
    match upload_dir.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join(".admin_tmp"),
        _ => PathBuf::from(".admin_tmp"),
    }
}

pub async fn export_backup(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AppJson(req): AppJson<AdminBackupExportInput>,
) -> AppResult<Response> {
    verify_admin_password(&state, &admin, &client_ip, &req.admin_password).await?;

    let _backup_lock = state.backup_lock.lock().await;

    let tmp_dir = resolve_backup_temp_dir(&state);
    tokio::fs::create_dir_all(&tmp_dir)
        .await
        .map_err(|e| AppError::Internal(format!("create backup temp dir failed: {e}")))?;

    let tmp_file = tmp_dir.join(format!("backup-{}.db", Uuid::new_v4()));
    let mut guard = BackupTempFileGuard::new(tmp_file);
    let tmp_path_str = guard.path().to_string_lossy().to_string();

    sqlx::query("VACUUM INTO ?1")
        .bind(&tmp_path_str)
        .execute(&state.db)
        .await?;

    let bytes = tokio::fs::read(guard.path())
        .await
        .map_err(|e| AppError::Internal(format!("read backup snapshot failed: {e}")))?;

    guard.remove_now().await;

    let filename = format!("webdesk-backup-{}.db", Utc::now().format("%Y%m%d-%H%M%S"));

    record_audit(
        &state,
        &admin,
        &client_ip,
        "maintenance.backup_export",
        "database",
        &filename,
        &json!({
            "filename": filename,
            "sizeBytes": bytes.len(),
        }),
    )
    .await?;

    let mut resp = (StatusCode::OK, bytes).into_response();
    resp.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    if let Ok(cd) = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\"")) {
        resp.headers_mut().insert(header::CONTENT_DISPOSITION, cd);
    }
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );

    Ok(resp)
}

fn push_audit_filters<'a>(
    qb: &mut QueryBuilder<'a, Sqlite>,
    action_like: &'a Option<String>,
    actor_raw: &'a Option<String>,
    actor_like: &'a Option<String>,
    target_type: &'a Option<String>,
) {
    let mut has_where = false;
    let mut push_cond = |qb: &mut QueryBuilder<'a, Sqlite>| {
        if has_where {
            qb.push(" AND ");
        } else {
            qb.push(" WHERE ");
            has_where = true;
        }
    };

    if let Some(ref pattern) = action_like {
        push_cond(qb);
        qb.push("action LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\'");
    }

    if let (Some(ref raw), Some(ref pattern)) = (actor_raw, actor_like) {
        push_cond(qb);
        qb.push("(actor_username LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\' OR actor_user_id = ");
        qb.push_bind(raw.as_str());
        qb.push(")");
    }

    if let Some(ref tt) = target_type {
        push_cond(qb);
        qb.push("target_type = ");
        qb.push_bind(tt.as_str());
    }
}

fn non_empty_opt(s: String) -> Option<String> {
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

pub async fn list_audit_logs(
    State(state): State<Arc<AppState>>,
    _admin: AdminUser,
    AppQuery(params): AppQuery<AdminAuditLogsQuery>,
) -> AppResult<Json<ApiResponse<AdminPaginatedResponse<AdminAuditLogItem>>>> {
    let (page, page_size, offset) = clamp_pagination(params.page, params.page_size);
    let action_like = params
        .action
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(escape_like_pattern);
    let actor_raw = params
        .actor
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let actor_like = actor_raw.as_deref().map(escape_like_pattern);
    let target_type = params
        .target_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
        .map(ToString::to_string);

    let mut count_qb: QueryBuilder<'_, Sqlite> =
        QueryBuilder::new("SELECT COUNT(*) FROM admin_audit_logs");
    push_audit_filters(
        &mut count_qb,
        &action_like,
        &actor_raw,
        &actor_like,
        &target_type,
    );
    let total: i64 = count_qb
        .build_query_scalar()
        .fetch_one(&state.read_db)
        .await?;

    let mut list_qb: QueryBuilder<'_, Sqlite> = QueryBuilder::new(
        r#"
        SELECT id, actor_user_id, actor_username, action, target_type, target_id, detail_json, client_ip, request_id, created_at
        FROM admin_audit_logs
        "#,
    );
    push_audit_filters(
        &mut list_qb,
        &action_like,
        &actor_raw,
        &actor_like,
        &target_type,
    );
    list_qb.push(" ORDER BY created_at DESC, rowid DESC LIMIT ");
    list_qb.push_bind(page_size);
    list_qb.push(" OFFSET ");
    list_qb.push_bind(offset);

    let rows: Vec<AdminAuditLogRow> = list_qb.build_query_as().fetch_all(&state.read_db).await?;

    let items = rows
        .into_iter()
        .map(|r| AdminAuditLogItem {
            id: r.id,
            actor_user_id: non_empty_opt(r.actor_user_id),
            actor_username: r.actor_username,
            action: r.action,
            target_type: r.target_type,
            target_id: non_empty_opt(r.target_id),
            detail_json: non_empty_opt(r.detail_json),
            client_ip: non_empty_opt(r.client_ip),
            request_id: non_empty_opt(r.request_id),
            created_at: r.created_at,
        })
        .collect();

    Ok(ApiResponse::ok(AdminPaginatedResponse {
        items,
        total,
        page,
        page_size,
    }))
}
