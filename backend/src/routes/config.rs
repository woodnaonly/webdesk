use std::{sync::Arc, time::Duration};

use axum::{
    extract::{Path, State},
    routing::{get, post},
    Json, Router,
};
use sqlx::{Sqlite, Transaction};
use uuid::Uuid;

use crate::{
    db,
    error::{AppBytes, AppError, AppJson, AppResult},
    middleware::auth::AuthUser,
    models::{
        default_desktop_config_from_presets, default_pages_and_dock_from_presets,
        default_user_settings_from_presets, ApiResponse, AppState, BackupDetailResponse,
        BackupListResponse, BackupRecord, ConfigBackupRow, ConfigVersionResponse,
        CreateBackupRequest, DeleteIdResponse, DesktopConfig, LatestBackupTimeResponse,
        ResetConfigResponse, SaveConfigRequest, SaveConfigResponse, UserConfigResponse,
        UserConfigRow,
    },
};

const MAX_MANUAL_BACKUPS_PER_USER: i64 = 20;
const MAX_AUTO_BACKUPS_PER_USER: i64 = 20;
const CONFIG_WRITE_RATE_LIMIT_PER_MIN: usize = 60;
const BACKUP_WRITE_RATE_LIMIT_PER_MIN: usize = 60;

fn enforce_config_write_rate_limit(state: &AppState, user_id: &str) -> AppResult<()> {
    if !state.write_rate_limiter.check_and_record(
        &format!("config_write:user:{user_id}"),
        Duration::from_secs(60),
        CONFIG_WRITE_RATE_LIMIT_PER_MIN,
    ) {
        tracing::warn!(
            event = "config.write.rate_limited",
            user_id = %user_id,
            "Config write rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "配置保存过于频繁，请稍后再试".to_string(),
        ));
    }
    Ok(())
}

fn enforce_backup_write_rate_limit(state: &AppState, user_id: &str) -> AppResult<()> {
    if !state.write_rate_limiter.check_and_record(
        &format!("backup_write:user:{user_id}"),
        Duration::from_secs(60),
        BACKUP_WRITE_RATE_LIMIT_PER_MIN,
    ) {
        tracing::warn!(
            event = "backups.write.rate_limited",
            user_id = %user_id,
            "Backup write rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "备份操作过于频繁，请稍后再试".to_string(),
        ));
    }
    Ok(())
}

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/config", get(get_config).put(save_config))
        .route("/config/version", get(get_config_version))
        .route("/config/reset-settings", post(reset_settings))
        .route("/config/reset-icons", post(reset_icons))
        .route("/backups", get(list_backups).post(create_backup))
        .route("/backups/latest-time", get(latest_backup_time))
        .route("/backups/{id}/restore", post(restore_backup))
        .route(
            "/backups/{id}",
            get(get_backup_detail).delete(delete_backup),
        )
}

async fn get_config_version(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> AppResult<Json<ApiResponse<ConfigVersionResponse>>> {
    let row: Option<(i64, String)> =
        sqlx::query_as("SELECT version, updated_at FROM user_configs WHERE user_id = ?1")
            .bind(&auth.user_id)
            .fetch_optional(&state.read_db)
            .await?;

    let (version, updated_at) = row.unwrap_or_else(|| (0, db::utc_now_rfc3339()));
    Ok(ApiResponse::ok(ConfigVersionResponse {
        version,
        updated_at,
    }))
}

async fn get_config(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> AppResult<Json<ApiResponse<UserConfigResponse>>> {
    let row: Option<UserConfigRow> = sqlx::query_as(
        "SELECT user_id, config_json, version, updated_at FROM user_configs WHERE user_id = ?1",
    )
    .bind(&auth.user_id)
    .fetch_optional(&state.read_db)
    .await?;

    match row {
        Some(row) => {
            let config: DesktopConfig = serde_json::from_str(&row.config_json)
                .map_err(|e| AppError::Internal(format!("stored config JSON corrupted: {e}")))?;
            Ok(ApiResponse::ok(UserConfigResponse {
                config,
                version: row.version,
                is_default: false,
                updated_at: row.updated_at,
            }))
        }
        None => {
            let config = default_desktop_config_from_presets(&state.presets);
            Ok(ApiResponse::ok(UserConfigResponse {
                config,
                version: 0,
                is_default: true,
                updated_at: db::utc_now_rfc3339(),
            }))
        }
    }
}

/// Unconditional upsert inside an already-acquired `BEGIN IMMEDIATE` write transaction.
async fn force_upsert_user_config_tx(
    tx: &mut Transaction<'_, Sqlite>,
    user_id: &str,
    config_json: &str,
) -> AppResult<(i64, String)> {
    let now = db::utc_now_rfc3339();
    let new_version: i64 = sqlx::query_scalar(
        r#"
        INSERT INTO user_configs (user_id, config_json, version, updated_at)
        VALUES (?1, ?2, 1, ?3)
        ON CONFLICT(user_id) DO UPDATE SET
            config_json = excluded.config_json,
            version = user_configs.version + 1,
            updated_at = excluded.updated_at
        RETURNING version
        "#,
    )
    .bind(user_id)
    .bind(config_json)
    .bind(&now)
    .fetch_one(&mut **tx)
    .await?;

    Ok((new_version, now))
}

/// Group-aware backup pruning: keep up to `MAX_MANUAL_BACKUPS_PER_USER` manual snapshots
/// AND up to `MAX_AUTO_BACKUPS_PER_USER` auto/pre-restore snapshots independently,
/// so automatic snapshots never evict manual user backups.
async fn prune_old_backups_tx(
    tx: &mut Transaction<'_, Sqlite>,
    user_id: &str,
) -> Result<(), sqlx::Error> {
    // 1. Prune excess manual backups
    sqlx::query(
        r#"
        DELETE FROM config_backups
        WHERE user_id = ?1
          AND source = 'manual'
          AND id NOT IN (
              SELECT id FROM config_backups
              WHERE user_id = ?1 AND source = 'manual'
              ORDER BY created_at DESC, rowid DESC
              LIMIT ?2
          )
        "#,
    )
    .bind(user_id)
    .bind(MAX_MANUAL_BACKUPS_PER_USER)
    .execute(&mut **tx)
    .await?;

    // 2. Prune excess auto & pre-restore/pre-reset backups independently using `source IN (...)`
    //    so SQLite can utilize `idx_config_backups_user_source_created(user_id, source, created_at DESC)`.
    sqlx::query(
        r#"
        DELETE FROM config_backups
        WHERE user_id = ?1
          AND source IN ('auto', 'pre-restore', 'pre-reset')
          AND id NOT IN (
              SELECT id FROM config_backups
              WHERE user_id = ?1 AND source IN ('auto', 'pre-restore', 'pre-reset')
              ORDER BY created_at DESC, rowid DESC
              LIMIT ?2
          )
        "#,
    )
    .bind(user_id)
    .bind(MAX_AUTO_BACKUPS_PER_USER)
    .execute(&mut **tx)
    .await?;

    Ok(())
}

/// Save config using single-statement atomic conditional queries (eliminating DEFERRED read->write lock upgrade `SQLITE_BUSY`).
async fn save_config(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    AppJson(req): AppJson<SaveConfigRequest>,
) -> AppResult<Json<ApiResponse<SaveConfigResponse>>> {
    enforce_config_write_rate_limit(&state, &auth.user_id)?;
    req.config
        .validate_with_origins(&state.config.cors_origins)
        .map_err(AppError::BadRequest)?;
    let config_json = serde_json::to_string(&req.config)
        .map_err(|e| AppError::BadRequest(format!("配置序列化失败: {e}")))?;

    let now = db::utc_now_rfc3339();

    let version: i64 = match req.expected_version {
        Some(exp) if exp < 0 => {
            return Err(AppError::config_version_conflict(
                "配置版本冲突，请刷新后重试",
            ));
        }
        Some(0) => {
            let res = sqlx::query(
                "INSERT OR IGNORE INTO user_configs (user_id, config_json, version, updated_at) VALUES (?1, ?2, 1, ?3)",
            )
            .bind(&auth.user_id)
            .bind(&config_json)
            .bind(&now)
            .execute(&state.db)
            .await?;

            if res.rows_affected() == 0 {
                return Err(AppError::config_version_conflict(
                    "配置版本冲突，请刷新后重试",
                ));
            }
            1
        }
        Some(exp) => {
            let updated_ver: Option<i64> = sqlx::query_scalar(
                r#"
                UPDATE user_configs
                SET config_json = ?1, version = version + 1, updated_at = ?2
                WHERE user_id = ?3 AND version = ?4
                RETURNING version
                "#,
            )
            .bind(&config_json)
            .bind(&now)
            .bind(&auth.user_id)
            .bind(exp)
            .fetch_optional(&state.db)
            .await?;

            match updated_ver {
                Some(v) => v,
                None => {
                    return Err(AppError::config_version_conflict(
                        "配置版本冲突，请刷新后重试",
                    ));
                }
            }
        }
        None => {
            sqlx::query_scalar(
                r#"
                INSERT INTO user_configs (user_id, config_json, version, updated_at)
                VALUES (?1, ?2, 1, ?3)
                ON CONFLICT(user_id) DO UPDATE SET
                    config_json = excluded.config_json,
                    version = user_configs.version + 1,
                    updated_at = excluded.updated_at
                RETURNING version
                "#,
            )
            .bind(&auth.user_id)
            .bind(&config_json)
            .bind(&now)
            .fetch_one(&state.db)
            .await?
        }
    };

    Ok(ApiResponse::ok(SaveConfigResponse {
        version,
        updated_at: now,
    }))
}

/// Save an automatic safety snapshot (`pre-reset` or `pre-restore`) before destructive config overwrite.
async fn save_safety_backup_tx(
    tx: &mut Transaction<'_, Sqlite>,
    user_id: &str,
    note: &str,
    source: &str,
    config_json: &str,
) -> Result<(), sqlx::Error> {
    let pre_id = Uuid::new_v4().to_string();
    let pre_size = config_json.len() as i64;
    let pre_now = db::utc_now_rfc3339();
    sqlx::query(
        r#"
        INSERT INTO config_backups (id, user_id, note, source, config_json, size_bytes, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
        "#,
    )
    .bind(&pre_id)
    .bind(user_id)
    .bind(note)
    .bind(source)
    .bind(config_json)
    .bind(pre_size)
    .bind(&pre_now)
    .execute(&mut **tx)
    .await?;

    prune_old_backups_tx(tx, user_id).await?;
    Ok(())
}

async fn reset_settings(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> AppResult<Json<ApiResponse<ResetConfigResponse>>> {
    enforce_config_write_rate_limit(&state, &auth.user_id)?;
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let existing_json: Option<String> =
        sqlx::query_scalar("SELECT config_json FROM user_configs WHERE user_id = ?1")
            .bind(&auth.user_id)
            .fetch_optional(&mut *tx)
            .await?;

    if let Some(ref curr_json) = existing_json {
        save_safety_backup_tx(
            &mut tx,
            &auth.user_id,
            "重置设置前自动备份",
            "pre-reset",
            curr_json,
        )
        .await?;
    }

    let mut config = match existing_json {
        Some(raw) => serde_json::from_str::<DesktopConfig>(&raw).unwrap_or_else(|err| {
            tracing::warn!(
                user_id = %auth.user_id,
                error = %err,
                "Failed to deserialize stored user_configs JSON during reset_settings; falling back to preset defaults"
            );
            default_desktop_config_from_presets(&state.presets)
        }),
        None => default_desktop_config_from_presets(&state.presets),
    };

    config.settings = default_user_settings_from_presets(&state.presets);
    let config_json = serde_json::to_string(&config)
        .map_err(|e| AppError::Internal(format!("serialize config failed: {e}")))?;

    let (version, updated_at) =
        force_upsert_user_config_tx(&mut tx, &auth.user_id, &config_json).await?;
    tx.commit().await?;

    Ok(ApiResponse::ok(ResetConfigResponse {
        config,
        version,
        updated_at,
    }))
}

async fn reset_icons(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> AppResult<Json<ApiResponse<ResetConfigResponse>>> {
    enforce_config_write_rate_limit(&state, &auth.user_id)?;
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let existing_json: Option<String> =
        sqlx::query_scalar("SELECT config_json FROM user_configs WHERE user_id = ?1")
            .bind(&auth.user_id)
            .fetch_optional(&mut *tx)
            .await?;

    if let Some(ref curr_json) = existing_json {
        save_safety_backup_tx(
            &mut tx,
            &auth.user_id,
            "重置图标前自动备份",
            "pre-reset",
            curr_json,
        )
        .await?;
    }

    let mut config = match existing_json {
        Some(raw) => serde_json::from_str::<DesktopConfig>(&raw).unwrap_or_else(|err| {
            tracing::warn!(
                user_id = %auth.user_id,
                error = %err,
                "Failed to deserialize stored user_configs JSON during reset_icons; falling back to preset defaults"
            );
            default_desktop_config_from_presets(&state.presets)
        }),
        None => default_desktop_config_from_presets(&state.presets),
    };

    let (default_pages, default_dock) = default_pages_and_dock_from_presets(&state.presets);
    config.pages = default_pages;
    config.dock = default_dock;

    let config_json = serde_json::to_string(&config)
        .map_err(|e| AppError::Internal(format!("serialize config failed: {e}")))?;

    let (version, updated_at) =
        force_upsert_user_config_tx(&mut tx, &auth.user_id, &config_json).await?;
    tx.commit().await?;

    Ok(ApiResponse::ok(ResetConfigResponse {
        config,
        version,
        updated_at,
    }))
}

async fn list_backups(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> AppResult<Json<ApiResponse<BackupListResponse>>> {
    let items: Vec<BackupRecord> = sqlx::query_as(
        r#"
        SELECT id, note, source, size_bytes, created_at
        FROM config_backups
        WHERE user_id = ?1
        ORDER BY created_at DESC, rowid DESC
        "#,
    )
    .bind(&auth.user_id)
    .fetch_all(&state.read_db)
    .await?;

    Ok(ApiResponse::ok(BackupListResponse { items }))
}

async fn get_backup_detail(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(backup_id): Path<String>,
) -> AppResult<Json<ApiResponse<BackupDetailResponse>>> {
    let row: Option<ConfigBackupRow> = sqlx::query_as(
        r#"
        SELECT id, user_id, note, source, config_json, size_bytes, created_at
        FROM config_backups
        WHERE id = ?1 AND user_id = ?2
        LIMIT 1
        "#,
    )
    .bind(&backup_id)
    .bind(&auth.user_id)
    .fetch_optional(&state.read_db)
    .await?;

    let Some(row) = row else {
        return Err(AppError::NotFound("备份不存在".to_string()));
    };

    let config: DesktopConfig = serde_json::from_str(&row.config_json)
        .map_err(|e| AppError::Internal(format!("backup config JSON corrupted: {e}")))?;

    Ok(ApiResponse::ok(BackupDetailResponse {
        id: row.id,
        note: row.note,
        source: row.source,
        size_bytes: row.size_bytes,
        created_at: row.created_at,
        config_version: None,
        config,
    }))
}

async fn create_backup(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    AppBytes(body_bytes): AppBytes,
) -> AppResult<Json<ApiResponse<BackupRecord>>> {
    enforce_backup_write_rate_limit(&state, &auth.user_id)?;
    let req: CreateBackupRequest = if body_bytes.iter().all(|b| b.is_ascii_whitespace()) {
        CreateBackupRequest::default()
    } else {
        serde_json::from_slice(&body_bytes)
            .map_err(|_| AppError::BadRequest("请求参数格式或字段类型不正确".to_string()))?
    };

    let note = req
        .note
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("手动备份")
        .to_string();
    if note.chars().count() > 120 {
        return Err(AppError::BadRequest(
            "备份备注不能超过 120 个字符".to_string(),
        ));
    }

    let source = match req.source.as_deref().map(str::trim) {
        None | Some("") | Some("manual") => "manual".to_string(),
        Some("auto") => "auto".to_string(),
        Some(_) => {
            return Err(AppError::BadRequest(
                "备份来源仅支持 manual 或 auto".to_string(),
            ))
        }
    };

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    // Fetch current `user_configs` without mutating it or bumping its optimistic-lock `version`!
    let current_row: Option<(String, i64)> =
        sqlx::query_as("SELECT config_json, version FROM user_configs WHERE user_id = ?1")
            .bind(&auth.user_id)
            .fetch_optional(&mut *tx)
            .await?;

    let current_version = current_row.as_ref().map(|(_, v)| *v).unwrap_or(0);

    let config_json = if let Some(cfg) = req.config {
        cfg.validate_with_origins(&state.config.cors_origins)
            .map_err(AppError::BadRequest)?;
        serde_json::to_string(&cfg)
            .map_err(|e| AppError::BadRequest(format!("配置序列化失败: {e}")))?
    } else if let Some((existing_json, _)) = current_row {
        existing_json
    } else {
        let default_cfg = default_desktop_config_from_presets(&state.presets);
        serde_json::to_string(&default_cfg)
            .map_err(|e| AppError::Internal(format!("serialize default config failed: {e}")))?
    };

    let id = Uuid::new_v4().to_string();
    let size_bytes = config_json.len() as i64;
    let created_at = db::utc_now_rfc3339();

    sqlx::query(
        r#"
        INSERT INTO config_backups (id, user_id, note, source, config_json, size_bytes, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
        "#,
    )
    .bind(&id)
    .bind(&auth.user_id)
    .bind(&note)
    .bind(&source)
    .bind(&config_json)
    .bind(size_bytes)
    .bind(&created_at)
    .execute(&mut *tx)
    .await?;

    prune_old_backups_tx(&mut tx, &auth.user_id).await?;
    tx.commit().await?;

    Ok(ApiResponse::ok(BackupRecord {
        id,
        note,
        source,
        size_bytes,
        created_at,
        config_version: Some(current_version),
    }))
}

async fn restore_backup(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(backup_id): Path<String>,
) -> AppResult<Json<ApiResponse<ResetConfigResponse>>> {
    enforce_backup_write_rate_limit(&state, &auth.user_id)?;

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let target: Option<ConfigBackupRow> = sqlx::query_as(
        r#"
        SELECT id, user_id, note, source, config_json, size_bytes, created_at
        FROM config_backups
        WHERE id = ?1 AND user_id = ?2
        LIMIT 1
        "#,
    )
    .bind(&backup_id)
    .bind(&auth.user_id)
    .fetch_optional(&mut *tx)
    .await?;

    let target = target.ok_or_else(|| AppError::NotFound("备份不存在".to_string()))?;

    let restored_config: DesktopConfig = serde_json::from_str(&target.config_json)
        .map_err(|e| AppError::Internal(format!("backup config JSON corrupted: {e}")))?;

    restored_config
        .validate_with_origins(&state.config.cors_origins)
        .map_err(|msg| AppError::UnprocessableEntity(format!("备份配置安全校验失败: {msg}")))?;

    // Save pre-restore safety snapshot if user already has a cloud config
    let current_json: Option<String> =
        sqlx::query_scalar("SELECT config_json FROM user_configs WHERE user_id = ?1")
            .bind(&auth.user_id)
            .fetch_optional(&mut *tx)
            .await?;

    if let Some(curr_json) = current_json {
        save_safety_backup_tx(
            &mut tx,
            &auth.user_id,
            "恢复前自动备份",
            "pre-restore",
            &curr_json,
        )
        .await?;
    }

    let (version, updated_at) =
        force_upsert_user_config_tx(&mut tx, &auth.user_id, &target.config_json).await?;
    tx.commit().await?;

    Ok(ApiResponse::ok(ResetConfigResponse {
        config: restored_config,
        version,
        updated_at,
    }))
}

async fn delete_backup(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(backup_id): Path<String>,
) -> AppResult<Json<ApiResponse<DeleteIdResponse>>> {
    enforce_backup_write_rate_limit(&state, &auth.user_id)?;
    let result = sqlx::query("DELETE FROM config_backups WHERE id = ?1 AND user_id = ?2")
        .bind(&backup_id)
        .bind(&auth.user_id)
        .execute(&state.db)
        .await?;

    if result.rows_affected() == 0 {
        return Err(AppError::NotFound("备份不存在".to_string()));
    }

    Ok(ApiResponse::ok(DeleteIdResponse {
        deleted: true,
        id: backup_id,
    }))
}

async fn latest_backup_time(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> AppResult<Json<ApiResponse<LatestBackupTimeResponse>>> {
    let row: (Option<String>, i64) =
        sqlx::query_as("SELECT MAX(created_at), COUNT(*) FROM config_backups WHERE user_id = ?1")
            .bind(&auth.user_id)
            .fetch_one(&state.read_db)
            .await?;

    Ok(ApiResponse::ok(LatestBackupTimeResponse {
        latest_backup_at: row.0,
        total_backups: row.1,
    }))
}
