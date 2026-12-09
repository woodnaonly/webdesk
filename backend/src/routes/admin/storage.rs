use std::{path::Path, sync::Arc};

use axum::{
    extract::{Path as AxumPath, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{FromRow, QueryBuilder, Sqlite};

use crate::{
    db,
    error::{AppError, AppJson, AppQuery, AppResult},
    middleware::{AdminUser, ClientIp},
    models::{
        AdminCacheClearInput, AdminCacheClearResult, AdminCacheStatsResponse, AdminL1CacheStats,
        AdminL2CacheStats, AdminPaginatedResponse, AdminShareItem, AdminSharesPurgeResult,
        AdminUploadItem, AdminUploadsGcResult, ApiResponse, AppState, DeleteIdResponse,
        MAX_MEMORY_CACHE_ENTRIES, MAX_MEMORY_CACHE_TOTAL_BYTES,
    },
};

use super::{clamp_pagination, escape_like_pattern, record_audit, record_audit_tx};

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminUploadsQuery {
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    page_size: Option<i64>,
    #[serde(default)]
    user_id: Option<String>,
    #[serde(default)]
    q: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminSharesQuery {
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    page_size: Option<i64>,
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    status: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminDeleteShareResponse {
    pub deleted: bool,
    pub code: String,
}

#[derive(Debug, FromRow)]
struct AdminUploadJoinedRow {
    id: String,
    user_id: Option<String>,
    username: Option<String>,
    filename: String,
    original_name: String,
    mime_type: String,
    size_bytes: i64,
    purpose: String,
    created_at: String,
}

#[derive(Debug, FromRow)]
struct AdminShareMetaRow {
    code: String,
    size_bytes: i64,
    created_at: String,
    expires_at: String,
}

// ============================================================
// Uploads Governance
// ============================================================

fn push_upload_filters<'a>(
    qb: &mut QueryBuilder<'a, Sqlite>,
    user_id: &'a Option<String>,
    q_like: &'a Option<String>,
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

    if let Some(ref uid) = user_id {
        push_cond(qb);
        qb.push("up.user_id = ");
        qb.push_bind(uid.as_str());
    }

    if let Some(ref pattern) = q_like {
        push_cond(qb);
        qb.push("(up.original_name LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\' OR up.filename LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\' OR up.purpose LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\' OR COALESCE(u.username, '') LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\')");
    }
}

pub async fn list_uploads(
    State(state): State<Arc<AppState>>,
    _admin: AdminUser,
    AppQuery(params): AppQuery<AdminUploadsQuery>,
) -> AppResult<Json<ApiResponse<AdminPaginatedResponse<AdminUploadItem>>>> {
    let (page, page_size, offset) = clamp_pagination(params.page, params.page_size);
    let user_id = params
        .user_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let q_like = params
        .q
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(escape_like_pattern);

    let mut count_qb: QueryBuilder<'_, Sqlite> =
        QueryBuilder::new("SELECT COUNT(*) FROM uploads up LEFT JOIN users u ON u.id = up.user_id");
    push_upload_filters(&mut count_qb, &user_id, &q_like);
    let total: i64 = count_qb
        .build_query_scalar()
        .fetch_one(&state.read_db)
        .await?;

    let mut list_qb: QueryBuilder<'_, Sqlite> = QueryBuilder::new(
        r#"
        SELECT
            up.id,
            up.user_id,
            u.username,
            up.filename,
            up.original_name,
            up.mime_type,
            up.size_bytes,
            up.purpose,
            up.created_at
        FROM uploads up
        LEFT JOIN users u ON u.id = up.user_id
        "#,
    );
    push_upload_filters(&mut list_qb, &user_id, &q_like);
    list_qb.push(" ORDER BY up.created_at DESC, up.rowid DESC LIMIT ");
    list_qb.push_bind(page_size);
    list_qb.push(" OFFSET ");
    list_qb.push_bind(offset);

    let rows: Vec<AdminUploadJoinedRow> =
        list_qb.build_query_as().fetch_all(&state.read_db).await?;

    let items = rows
        .into_iter()
        .map(|row| {
            let url = format!("/uploads/{}", row.filename);
            AdminUploadItem {
                id: row.id,
                user_id: row.user_id,
                username: row.username,
                url,
                filename: row.filename,
                original_name: row.original_name,
                mime_type: row.mime_type,
                size_bytes: row.size_bytes,
                purpose: row.purpose,
                created_at: row.created_at,
            }
        })
        .collect();

    Ok(ApiResponse::ok(AdminPaginatedResponse {
        items,
        total,
        page,
        page_size,
    }))
}

pub async fn delete_upload(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AxumPath(raw_id): AxumPath<String>,
) -> AppResult<Json<ApiResponse<DeleteIdResponse>>> {
    let id = raw_id.trim();
    if id.is_empty() {
        return Err(AppError::NotFound("上传文件记录不存在".to_string()));
    }

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let existing: Option<(Option<String>, String, String, i64)> = sqlx::query_as(
        "SELECT user_id, filename, original_name, size_bytes FROM uploads WHERE id = ?1 LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some((owner_user_id, filename, original_name, size_bytes)) = existing else {
        let _ = tx.rollback().await;
        return Err(AppError::NotFound("上传文件记录不存在".to_string()));
    };

    // Detach first so if physical deletion fails, orphan GC can safely retry later.
    sqlx::query("UPDATE uploads SET user_id = NULL WHERE id = ?1")
        .bind(id)
        .execute(&mut *tx)
        .await?;

    let upload_dir = Path::new(&state.config.upload_dir);
    let mut physically_gone = true;
    if let Some(safe_name) = Path::new(&filename).file_name() {
        let file_path = upload_dir.join(safe_name);
        if let Err(err) = tokio::fs::remove_file(&file_path).await {
            if err.kind() != std::io::ErrorKind::NotFound {
                physically_gone = false;
                tracing::warn!(
                    error = %err,
                    upload_id = %id,
                    path = %file_path.display(),
                    "Failed to delete physical upload file during admin deletion; detached for orphan GC"
                );
            }
        }
    }

    if physically_gone {
        sqlx::query("DELETE FROM uploads WHERE id = ?1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }

    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        "upload.delete",
        "upload",
        id,
        &json!({
            "ownerUserId": owner_user_id,
            "filename": filename,
            "originalName": original_name,
            "sizeBytes": size_bytes,
            "physicallyDeleted": physically_gone,
        }),
    )
    .await?;

    tx.commit().await?;

    Ok(ApiResponse::ok(DeleteIdResponse {
        deleted: true,
        id: id.to_string(),
    }))
}

pub async fn run_uploads_gc(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
) -> AppResult<Json<ApiResponse<AdminUploadsGcResult>>> {
    let report = db::cleanup_orphan_uploads_detailed(
        &state.db,
        &state.read_db,
        Path::new(&state.config.upload_dir),
    )
    .await?;

    let result = AdminUploadsGcResult {
        scanned_files: report.scanned_files,
        removed_orphan_files: report.removed_orphan_files,
        reclaimed_bytes: report.reclaimed_bytes,
    };

    record_audit(
        &state,
        &admin,
        &client_ip,
        "maintenance.uploads_gc",
        "upload",
        "gc",
        &result,
    )
    .await?;

    Ok(ApiResponse::ok(result))
}

// ============================================================
// Shares Governance (metadata-only, never exposes `value_json`)
// ============================================================

fn push_share_filters<'a>(
    qb: &mut QueryBuilder<'a, Sqlite>,
    q_like: &'a Option<String>,
    status: &'a Option<String>,
    now: &'a str,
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

    if let Some(ref pattern) = q_like {
        push_cond(qb);
        qb.push("code LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\'");
    }

    if let Some(ref st) = status {
        match st.as_str() {
            "active" => {
                push_cond(qb);
                qb.push("expires_at > ");
                qb.push_bind(now);
            }
            "expired" => {
                push_cond(qb);
                qb.push("expires_at <= ");
                qb.push_bind(now);
            }
            _ => {}
        }
    }
}

pub async fn list_shares(
    State(state): State<Arc<AppState>>,
    _admin: AdminUser,
    AppQuery(params): AppQuery<AdminSharesQuery>,
) -> AppResult<Json<ApiResponse<AdminPaginatedResponse<AdminShareItem>>>> {
    let (page, page_size, offset) = clamp_pagination(params.page, params.page_size);
    let q_like = params
        .q
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| escape_like_pattern(&s.to_ascii_uppercase()));

    let status = match params
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        None | Some("all") => None,
        Some("active") => Some("active".to_string()),
        Some("expired") => Some("expired".to_string()),
        Some(_) => {
            return Err(AppError::validation_failed(
                "status 过滤参数仅支持 active 或 expired",
            ));
        }
    };

    let now = db::utc_now_rfc3339();

    let mut count_qb: QueryBuilder<'_, Sqlite> = QueryBuilder::new("SELECT COUNT(*) FROM shares");
    push_share_filters(&mut count_qb, &q_like, &status, &now);
    let total: i64 = count_qb
        .build_query_scalar()
        .fetch_one(&state.read_db)
        .await?;

    let mut list_qb: QueryBuilder<'_, Sqlite> =
        QueryBuilder::new("SELECT code, size_bytes, created_at, expires_at FROM shares");
    push_share_filters(&mut list_qb, &q_like, &status, &now);
    list_qb.push(" ORDER BY created_at DESC, rowid DESC LIMIT ");
    list_qb.push_bind(page_size);
    list_qb.push(" OFFSET ");
    list_qb.push_bind(offset);

    let rows: Vec<AdminShareMetaRow> = list_qb.build_query_as().fetch_all(&state.read_db).await?;

    let items = rows
        .into_iter()
        .map(|row| {
            let expired = row.expires_at.as_str() <= now.as_str();
            AdminShareItem {
                code: row.code,
                size_bytes: row.size_bytes,
                created_at: row.created_at,
                expires_at: row.expires_at,
                expired,
            }
        })
        .collect();

    Ok(ApiResponse::ok(AdminPaginatedResponse {
        items,
        total,
        page,
        page_size,
    }))
}

pub async fn delete_share(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AxumPath(raw_code): AxumPath<String>,
) -> AppResult<Json<ApiResponse<AdminDeleteShareResponse>>> {
    let code = raw_code.trim().to_ascii_uppercase();
    if code.is_empty() {
        return Err(AppError::NotFound("分享记录不存在".to_string()));
    }

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let res = sqlx::query("DELETE FROM shares WHERE code = ?1")
        .bind(&code)
        .execute(&mut *tx)
        .await?;

    if res.rows_affected() == 0 {
        let _ = tx.rollback().await;
        return Err(AppError::NotFound("分享记录不存在".to_string()));
    }

    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        "share.delete",
        "share",
        &code,
        &json!({ "code": code }),
    )
    .await?;

    tx.commit().await?;

    Ok(ApiResponse::ok(AdminDeleteShareResponse {
        deleted: true,
        code,
    }))
}

pub async fn purge_expired_shares(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
) -> AppResult<Json<ApiResponse<AdminSharesPurgeResult>>> {
    let purged_count = db::purge_expired_shares(&state.db).await?;
    let result = AdminSharesPurgeResult { purged_count };

    record_audit(
        &state,
        &admin,
        &client_ip,
        "share.purge_expired",
        "share",
        "expired",
        &result,
    )
    .await?;

    Ok(ApiResponse::ok(result))
}

// ============================================================
// Cache Governance (L1 Memory + L2 SQLite `cache_entries`)
// ============================================================

pub async fn get_cache_stats(
    State(state): State<Arc<AppState>>,
    _admin: AdminUser,
) -> AppResult<Json<ApiResponse<AdminCacheStatsResponse>>> {
    let (l1_entries, l1_bytes) = {
        let guard = state.memory_cache.read().await;
        (guard.len(), guard.total_bytes())
    };

    let now = db::utc_now_rfc3339();
    let (l2_total, l2_expired, l2_bytes): (i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*),
            COALESCE(SUM(CASE WHEN expires_at <= ?1 THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(LENGTH(CAST(value_json AS BLOB))), 0)
        FROM cache_entries
        "#,
    )
    .bind(&now)
    .fetch_one(&state.read_db)
    .await?;

    Ok(ApiResponse::ok(AdminCacheStatsResponse {
        l1: AdminL1CacheStats {
            entries: l1_entries,
            bytes: l1_bytes,
            max_entries: MAX_MEMORY_CACHE_ENTRIES,
            max_bytes: MAX_MEMORY_CACHE_TOTAL_BYTES,
        },
        l2: AdminL2CacheStats {
            total_entries: l2_total,
            expired_entries: l2_expired,
            total_bytes: l2_bytes,
        },
    }))
}

pub async fn clear_cache(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AppJson(req): AppJson<AdminCacheClearInput>,
) -> AppResult<Json<ApiResponse<AdminCacheClearResult>>> {
    let scope = req.scope.trim();
    if !matches!(scope, "all" | "l1" | "l2" | "expired_l2") {
        return Err(AppError::validation_failed(
            "scope 仅支持 all、l1、l2 或 expired_l2",
        ));
    }

    let cleared_l1_entries = if matches!(scope, "all" | "l1") {
        let mut guard = state.memory_cache.write().await;
        guard.clear() as u64
    } else {
        0
    };

    let cleared_l2_entries = match scope {
        "all" | "l2" => sqlx::query("DELETE FROM cache_entries")
            .execute(&state.db)
            .await?
            .rows_affected(),
        "expired_l2" => {
            let now = db::utc_now_rfc3339();
            sqlx::query("DELETE FROM cache_entries WHERE expires_at <= ?1")
                .bind(&now)
                .execute(&state.db)
                .await?
                .rows_affected()
        }
        _ => 0,
    };

    let result = AdminCacheClearResult {
        scope: scope.to_string(),
        cleared_l1_entries,
        cleared_l2_entries,
    };

    record_audit(
        &state,
        &admin,
        &client_ip,
        "cache.clear",
        "cache",
        scope,
        &result,
    )
    .await?;

    Ok(ApiResponse::ok(result))
}
