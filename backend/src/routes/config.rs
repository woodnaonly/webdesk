use std::sync::Arc;

use axum::{
    extract::{Path, State},
    routing::{delete, get, post},
    Json, Router,
};
use chrono::Utc;
use sqlx::{Sqlite, Transaction};
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    middleware::auth::AuthUser,
    models::{
        default_desktop_config, default_pages_and_dock, default_user_settings, ApiResponse,
        AppState, BackupListResponse, BackupRecord, ConfigBackupRow, CreateBackupRequest,
        DeleteIdResponse, DesktopConfig, LatestBackupTimeResponse, ResetConfigResponse,
        SaveConfigRequest, SaveConfigResponse, UserConfigResponse, UserConfigRow,
    },
};

const MAX_BACKUPS_PER_USER: i64 = 30;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/config", get(get_config).put(save_config))
        .route("/config/reset-settings", post(reset_settings))
        .route("/config/reset-icons", post(reset_icons))
        .route("/backups", get(list_backups).post(create_backup))
        .route("/backups/latest-time", get(latest_backup_time))
        .route("/backups/{id}/restore", post(restore_backup))
        .route("/backups/{id}", delete(delete_backup))
}

async fn get_config(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> AppResult<Json<ApiResponse<UserConfigResponse>>> {
    let row: Option<UserConfigRow> = sqlx::query_as(
        "SELECT user_id, config_json, version, updated_at FROM user_configs WHERE user_id = ?1",
    )
    .bind(&auth.user_id)
    .fetch_optional(&state.db)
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
            let config = default_desktop_config(&state.config.presets_path);
            Ok(ApiResponse::ok(UserConfigResponse {
                config,
                version: 0,
                is_default: true,
                updated_at: Utc::now().to_rfc3339(),
            }))
        }
    }
}

async fn upsert_user_config_tx(
    tx: &mut Transaction<'_, Sqlite>,
    user_id: &str,
    config_json: &str,
    expected_version: Option<i64>,
) -> AppResult<(i64, String)> {
    let existing_version: Option<i64> =
        sqlx::query_scalar("SELECT version FROM user_configs WHERE user_id = ?1")
            .bind(user_id)
            .fetch_optional(&mut **tx)
            .await?;

    let now = Utc::now().to_rfc3339();

    let new_version = match existing_version {
        Some(curr) => {
            if let Some(exp) = expected_version {
                if exp != curr {
                    return Err(AppError::Conflict(
                        "配置版本冲突，请刷新后重试".to_string(),
                    ));
                }
            }
            let next = curr + 1;
            sqlx::query(
                "UPDATE user_configs SET config_json = ?1, version = ?2, updated_at = ?3 WHERE user_id = ?4",
            )
            .bind(config_json)
            .bind(next)
            .bind(&now)
            .bind(user_id)
            .execute(&mut **tx)
            .await?;
            next
        }
        None => {
            if let Some(exp) = expected_version {
                if exp != 0 {
                    return Err(AppError::Conflict(
                        "配置版本冲突，请刷新后重试".to_string(),
                    ));
                }
            }
            sqlx::query(
                "INSERT INTO user_configs (user_id, config_json, version, updated_at) VALUES (?1, ?2, 1, ?3)",
            )
            .bind(user_id)
            .bind(config_json)
            .bind(&now)
            .execute(&mut **tx)
            .await?;
            1
        }
    };

    Ok((new_version, now))
}

async fn prune_old_backups_tx(
    tx: &mut Transaction<'_, Sqlite>,
    user_id: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"
        DELETE FROM config_backups
        WHERE user_id = ?1
          AND id NOT IN (
              SELECT id FROM config_backups
              WHERE user_id = ?1
              ORDER BY created_at DESC, rowid DESC
              LIMIT ?2
          )
        "#,
    )
    .bind(user_id)
    .bind(MAX_BACKUPS_PER_USER)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn save_config(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Json(req): Json<SaveConfigRequest>,
) -> AppResult<Json<ApiResponse<SaveConfigResponse>>> {
    let config_json = serde_json::to_string(&req.config)
        .map_err(|e| AppError::BadRequest(format!("配置序列化失败: {e}")))?;

    let mut tx = state.db.begin().await?;
    let (version, updated_at) =
        upsert_user_config_tx(&mut tx, &auth.user_id, &config_json, req.expected_version).await?;
    tx.commit().await?;

    Ok(ApiResponse::ok(SaveConfigResponse {
        version,
        updated_at,
    }))
}

async fn reset_settings(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> AppResult<Json<ApiResponse<ResetConfigResponse>>> {
    let mut tx = state.db.begin().await?;

    let existing_json: Option<String> =
        sqlx::query_scalar("SELECT config_json FROM user_configs WHERE user_id = ?1")
            .bind(&auth.user_id)
            .fetch_optional(&mut *tx)
            .await?;

    let mut config = match existing_json {
        Some(raw) => serde_json::from_str::<DesktopConfig>(&raw)
            .unwrap_or_else(|_| default_desktop_config(&state.config.presets_path)),
        None => default_desktop_config(&state.config.presets_path),
    };

    config.settings = default_user_settings(&state.config.presets_path);
    let config_json = serde_json::to_string(&config)
        .map_err(|e| AppError::Internal(format!("serialize config failed: {e}")))?;

    let (version, updated_at) =
        upsert_user_config_tx(&mut tx, &auth.user_id, &config_json, None).await?;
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
    let mut tx = state.db.begin().await?;

    let existing_json: Option<String> =
        sqlx::query_scalar("SELECT config_json FROM user_configs WHERE user_id = ?1")
            .bind(&auth.user_id)
            .fetch_optional(&mut *tx)
            .await?;

    let mut config = match existing_json {
        Some(raw) => serde_json::from_str::<DesktopConfig>(&raw)
            .unwrap_or_else(|_| default_desktop_config(&state.config.presets_path)),
        None => default_desktop_config(&state.config.presets_path),
    };

    let (default_pages, default_dock) = default_pages_and_dock(&state.config.presets_path);
    config.pages = default_pages;
    config.dock = default_dock;

    let config_json = serde_json::to_string(&config)
        .map_err(|e| AppError::Internal(format!("serialize config failed: {e}")))?;

    let (version, updated_at) =
        upsert_user_config_tx(&mut tx, &auth.user_id, &config_json, None).await?;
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
    .fetch_all(&state.db)
    .await?;

    Ok(ApiResponse::ok(BackupListResponse { items }))
}

async fn create_backup(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    body: Option<Json<CreateBackupRequest>>,
) -> AppResult<Json<ApiResponse<BackupRecord>>> {
    let req = body.map(|Json(v)| v).unwrap_or_default();

    let note = req
        .note
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("手动备份")
        .to_string();
    if note.chars().count() > 120 {
        return Err(AppError::BadRequest("备份备注不能超过 120 个字符".to_string()));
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

    let mut tx = state.db.begin().await?;

    let config_json = if let Some(cfg) = req.config {
        let json = serde_json::to_string(&cfg)
            .map_err(|e| AppError::BadRequest(format!("配置序列化失败: {e}")))?;
        let _ = upsert_user_config_tx(&mut tx, &auth.user_id, &json, None).await?;
        json
    } else {
        let current: Option<String> =
            sqlx::query_scalar("SELECT config_json FROM user_configs WHERE user_id = ?1")
                .bind(&auth.user_id)
                .fetch_optional(&mut *tx)
                .await?;
        match current {
            Some(json) => json,
            None => {
                let default_cfg = default_desktop_config(&state.config.presets_path);
                serde_json::to_string(&default_cfg)
                    .map_err(|e| AppError::Internal(format!("serialize default config failed: {e}")))?
            }
        }
    };

    let id = Uuid::new_v4().to_string();
    let size_bytes = config_json.len() as i64;
    let created_at = Utc::now().to_rfc3339();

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
    }))
}

async fn restore_backup(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(backup_id): Path<String>,
) -> AppResult<Json<ApiResponse<ResetConfigResponse>>> {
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
    .fetch_optional(&state.db)
    .await?;

    let target = target.ok_or_else(|| AppError::NotFound("备份不存在".to_string()))?;

    let restored_config: DesktopConfig = serde_json::from_str(&target.config_json)
        .map_err(|e| AppError::Internal(format!("backup config JSON corrupted: {e}")))?;

    let mut tx = state.db.begin().await?;

    // Save pre-restore safety snapshot if user already has a cloud config
    let current_json: Option<String> =
        sqlx::query_scalar("SELECT config_json FROM user_configs WHERE user_id = ?1")
            .bind(&auth.user_id)
            .fetch_optional(&mut *tx)
            .await?;

    if let Some(curr_json) = current_json {
        let pre_id = Uuid::new_v4().to_string();
        let pre_size = curr_json.len() as i64;
        let pre_now = Utc::now().to_rfc3339();
        sqlx::query(
            r#"
            INSERT INTO config_backups (id, user_id, note, source, config_json, size_bytes, created_at)
            VALUES (?1, ?2, ?3, 'pre-restore', ?4, ?5, ?6)
            "#,
        )
        .bind(&pre_id)
        .bind(&auth.user_id)
        .bind("恢复前自动备份")
        .bind(&curr_json)
        .bind(pre_size)
        .bind(&pre_now)
        .execute(&mut *tx)
        .await?;

        prune_old_backups_tx(&mut tx, &auth.user_id).await?;
    }

    let (version, updated_at) =
        upsert_user_config_tx(&mut tx, &auth.user_id, &target.config_json, None).await?;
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
    let row: (Option<String>, i64) = sqlx::query_as(
        "SELECT MAX(created_at), COUNT(*) FROM config_backups WHERE user_id = ?1",
    )
    .bind(&auth.user_id)
    .fetch_one(&state.db)
    .await?;

    Ok(ApiResponse::ok(LatestBackupTimeResponse {
        latest_backup_at: row.0,
        total_backups: row.1,
    }))
}
