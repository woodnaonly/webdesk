use std::sync::Arc;

use axum::{
    extract::{Path as AxumPath, State},
    Json,
};
use chrono::{Duration as ChronoDuration, Utc};
use serde::Deserialize;
use serde_json::json;
use sqlx::{QueryBuilder, Sqlite};
use uuid::Uuid;

use crate::{
    db,
    error::{AppError, AppJson, AppQuery, AppResult},
    middleware::{AdminUser, ClientIp},
    models::{
        AdminCreateInvitesInput, AdminCreateInvitesResponse, AdminInviteCodeItem,
        AdminInviteStatus, AdminInviteSummary, AdminInvitesListResponse, AdminPurgeInvitesResponse,
        AdminRevokeInviteResponse, ApiResponse, AppState, DeleteIdResponse, InviteCodeRow,
    },
};

use super::{clamp_pagination, escape_like_pattern, record_audit_tx};

const MAX_CREATE_INVITES_BATCH: u32 = 50;
const MIN_EXPIRES_IN_HOURS: u32 = 1;
const MAX_EXPIRES_IN_HOURS: u32 = 87_600; // 10 years
const MAX_INVITE_NOTE_CHARS: usize = 120;
const MAX_CODE_COLLISION_RETRIES: usize = 16;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminInvitesQuery {
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    page_size: Option<i64>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    q: Option<String>,
}

fn push_invite_filters<'a>(
    qb: &mut QueryBuilder<'a, Sqlite>,
    status: &'a Option<AdminInviteStatus>,
    q_like: &'a Option<String>,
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

    if let Some(st) = status {
        push_cond(qb);
        match st {
            AdminInviteStatus::Available => {
                qb.push("used_at IS NULL AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ");
                qb.push_bind(now);
                qb.push(")");
            }
            AdminInviteStatus::Used => {
                qb.push("used_at IS NOT NULL");
            }
            AdminInviteStatus::Expired => {
                qb.push("used_at IS NULL AND revoked_at IS NULL AND expires_at IS NOT NULL AND expires_at <= ");
                qb.push_bind(now);
            }
            AdminInviteStatus::Revoked => {
                qb.push("used_at IS NULL AND revoked_at IS NOT NULL");
            }
        }
    }

    if let Some(ref pattern) = q_like {
        push_cond(qb);
        qb.push("(code LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\' OR COALESCE(note, '') LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\' OR created_by_username LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\' OR COALESCE(used_by_username, '') LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\')");
    }
}

pub async fn list_invites(
    State(state): State<Arc<AppState>>,
    _admin: AdminUser,
    AppQuery(params): AppQuery<AdminInvitesQuery>,
) -> AppResult<Json<ApiResponse<AdminInvitesListResponse>>> {
    let (page, page_size, offset) = clamp_pagination(params.page, params.page_size);

    let status = match params
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        None | Some("all") => None,
        Some("available") => Some(AdminInviteStatus::Available),
        Some("used") => Some(AdminInviteStatus::Used),
        Some("expired") => Some(AdminInviteStatus::Expired),
        Some("revoked") => Some(AdminInviteStatus::Revoked),
        Some(_) => {
            return Err(AppError::validation_failed(
                "status 过滤参数仅支持 all、available、used、expired 或 revoked",
            ));
        }
    };

    let q_like = params
        .q
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(escape_like_pattern);

    let now = db::utc_now_rfc3339();

    let (summary_total, summary_available, summary_used, summary_expired, summary_revoked): (
        i64,
        i64,
        i64,
        i64,
        i64,
    ) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*),
            COALESCE(SUM(CASE WHEN used_at IS NULL AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?1) THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN used_at IS NOT NULL THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN used_at IS NULL AND revoked_at IS NULL AND expires_at IS NOT NULL AND expires_at <= ?1 THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN used_at IS NULL AND revoked_at IS NOT NULL THEN 1 ELSE 0 END), 0)
        FROM invite_codes
        "#,
    )
    .bind(&now)
    .fetch_one(&state.read_db)
    .await?;

    let mut count_qb: QueryBuilder<'_, Sqlite> =
        QueryBuilder::new("SELECT COUNT(*) FROM invite_codes");
    push_invite_filters(&mut count_qb, &status, &q_like, &now);
    let total: i64 = count_qb
        .build_query_scalar()
        .fetch_one(&state.read_db)
        .await?;

    let mut list_qb: QueryBuilder<'_, Sqlite> = QueryBuilder::new(
        r#"
        SELECT
            id,
            code,
            note,
            created_by_user_id,
            created_by_username,
            used_by_user_id,
            used_by_username,
            used_at,
            expires_at,
            revoked_at,
            revoked_by_username,
            created_at
        FROM invite_codes
        "#,
    );
    push_invite_filters(&mut list_qb, &status, &q_like, &now);
    list_qb.push(" ORDER BY created_at DESC, rowid DESC LIMIT ");
    list_qb.push_bind(page_size);
    list_qb.push(" OFFSET ");
    list_qb.push_bind(offset);

    let rows: Vec<InviteCodeRow> = list_qb.build_query_as().fetch_all(&state.read_db).await?;
    let items = rows
        .into_iter()
        .map(|row| db::invite_row_to_item(row, &now))
        .collect();

    Ok(ApiResponse::ok(AdminInvitesListResponse {
        items,
        total,
        page,
        page_size,
        summary: AdminInviteSummary {
            total: summary_total,
            available: summary_available,
            used: summary_used,
            expired: summary_expired,
            revoked: summary_revoked,
        },
    }))
}

pub async fn create_invites(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AppJson(req): AppJson<AdminCreateInvitesInput>,
) -> AppResult<Json<ApiResponse<AdminCreateInvitesResponse>>> {
    let count = req.count.unwrap_or(1);
    if !(1..=MAX_CREATE_INVITES_BATCH).contains(&count) {
        return Err(AppError::validation_failed(format!(
            "单次生成邀请码数量需在 1~{MAX_CREATE_INVITES_BATCH} 之间"
        )));
    }

    if let Some(hours) = req.expires_in_hours {
        if !(MIN_EXPIRES_IN_HOURS..=MAX_EXPIRES_IN_HOURS).contains(&hours) {
            return Err(AppError::validation_failed(format!(
                "邀请码有效期需在 {MIN_EXPIRES_IN_HOURS}~{MAX_EXPIRES_IN_HOURS} 小时之间"
            )));
        }
    }

    let note = match req.note {
        None => None,
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                None
            } else {
                if trimmed.chars().count() > MAX_INVITE_NOTE_CHARS {
                    return Err(AppError::validation_failed(format!(
                        "备注长度不能超过 {MAX_INVITE_NOTE_CHARS} 字符"
                    )));
                }
                Some(trimmed.to_string())
            }
        }
    };

    let now_dt = Utc::now();
    let now = db::format_utc_rfc3339(now_dt);
    let expires_at = req
        .expires_in_hours
        .map(|h| db::format_utc_rfc3339(now_dt + ChronoDuration::hours(i64::from(h))));

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    let mut created_items: Vec<AdminInviteCodeItem> = Vec::with_capacity(count as usize);

    for _ in 0..count {
        let mut inserted = None;
        for _ in 0..MAX_CODE_COLLISION_RETRIES {
            let id = Uuid::new_v4().to_string();
            let code = db::generate_invite_code();
            let res = sqlx::query(
                r#"
                INSERT INTO invite_codes (
                    id, code, note, created_by_user_id, created_by_username, expires_at, created_at
                )
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                "#,
            )
            .bind(&id)
            .bind(&code)
            .bind(&note)
            .bind(&admin.user_id)
            .bind(&admin.username)
            .bind(&expires_at)
            .bind(&now)
            .execute(&mut *tx)
            .await;

            match res {
                Ok(_) => {
                    inserted = Some(AdminInviteCodeItem {
                        id,
                        code,
                        status: AdminInviteStatus::Available,
                        note: note.clone(),
                        created_by_user_id: Some(admin.user_id.clone()),
                        created_by_username: admin.username.clone(),
                        used_by_user_id: None,
                        used_by_username: None,
                        used_at: None,
                        expires_at: expires_at.clone(),
                        revoked_at: None,
                        revoked_by_username: None,
                        created_at: now.clone(),
                    });
                    break;
                }
                Err(sqlx::Error::Database(ref db_err)) if db_err.is_unique_violation() => {
                    continue;
                }
                Err(err) => {
                    let _ = tx.rollback().await;
                    return Err(AppError::Database(err));
                }
            }
        }

        let Some(item) = inserted else {
            let _ = tx.rollback().await;
            return Err(AppError::Internal(
                "生成唯一邀请码失败，请稍后重试".to_string(),
            ));
        };
        created_items.push(item);
    }

    let created_ids: Vec<&str> = created_items.iter().map(|i| i.id.as_str()).collect();
    let target_id = if created_items.len() == 1 {
        created_items[0].id.as_str()
    } else {
        "batch"
    };
    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        "invite.create",
        "invite",
        target_id,
        &json!({
            "count": created_items.len(),
            "expiresInHours": req.expires_in_hours,
            "expiresAt": expires_at,
            "note": note,
            "ids": created_ids,
        }),
    )
    .await?;

    tx.commit().await?;

    Ok(ApiResponse::ok(AdminCreateInvitesResponse {
        items: created_items,
    }))
}

pub async fn revoke_invite(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AxumPath(raw_id): AxumPath<String>,
) -> AppResult<Json<ApiResponse<AdminRevokeInviteResponse>>> {
    let id = raw_id.trim();
    if id.is_empty() {
        return Err(AppError::NotFound("邀请码不存在".to_string()));
    }

    let now = db::utc_now_rfc3339();
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let row: Option<InviteCodeRow> = sqlx::query_as(
        r#"
        SELECT
            id,
            code,
            note,
            created_by_user_id,
            created_by_username,
            used_by_user_id,
            used_by_username,
            used_at,
            expires_at,
            revoked_at,
            revoked_by_username,
            created_at
        FROM invite_codes
        WHERE id = ?1
        LIMIT 1
        "#,
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(mut row) = row else {
        let _ = tx.rollback().await;
        return Err(AppError::NotFound("邀请码不存在".to_string()));
    };

    match db::compute_invite_status(
        row.used_at.as_deref(),
        row.revoked_at.as_deref(),
        row.expires_at.as_deref(),
        &now,
    ) {
        AdminInviteStatus::Used => {
            let _ = tx.rollback().await;
            return Err(AppError::Conflict("该邀请码已被使用，无法撤销".to_string()));
        }
        AdminInviteStatus::Revoked => {
            let _ = tx.rollback().await;
            return Err(AppError::Conflict("该邀请码已被撤销".to_string()));
        }
        AdminInviteStatus::Expired => {
            let _ = tx.rollback().await;
            return Err(AppError::Conflict("该邀请码已过期，无需撤销".to_string()));
        }
        AdminInviteStatus::Available => {}
    }

    let update_res = sqlx::query(
        r#"
        UPDATE invite_codes
        SET revoked_at = ?1, revoked_by_username = ?2
        WHERE id = ?3 AND used_at IS NULL AND revoked_at IS NULL
        "#,
    )
    .bind(&now)
    .bind(&admin.username)
    .bind(id)
    .execute(&mut *tx)
    .await?;

    if update_res.rows_affected() != 1 {
        let _ = tx.rollback().await;
        return Err(AppError::Conflict("邀请码状态已变更，无法撤销".to_string()));
    }

    row.revoked_at = Some(now.clone());
    row.revoked_by_username = Some(admin.username.clone());

    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        "invite.revoke",
        "invite",
        id,
        &json!({
            "id": id,
            "note": row.note,
            "revokedAt": now,
        }),
    )
    .await?;

    tx.commit().await?;

    Ok(ApiResponse::ok(AdminRevokeInviteResponse {
        item: db::invite_row_to_item(row, &now),
    }))
}

pub async fn delete_invite(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AxumPath(raw_id): AxumPath<String>,
) -> AppResult<Json<ApiResponse<DeleteIdResponse>>> {
    let id = raw_id.trim();
    if id.is_empty() {
        return Err(AppError::NotFound("邀请码不存在".to_string()));
    }

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let existing: Option<(Option<String>, Option<String>)> =
        sqlx::query_as("SELECT note, used_by_username FROM invite_codes WHERE id = ?1 LIMIT 1")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;

    let Some((note, used_by_username)) = existing else {
        let _ = tx.rollback().await;
        return Err(AppError::NotFound("邀请码不存在".to_string()));
    };

    sqlx::query("DELETE FROM invite_codes WHERE id = ?1")
        .bind(id)
        .execute(&mut *tx)
        .await?;

    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        "invite.delete",
        "invite",
        id,
        &json!({
            "id": id,
            "note": note,
            "usedByUsername": used_by_username,
        }),
    )
    .await?;

    tx.commit().await?;

    Ok(ApiResponse::ok(DeleteIdResponse {
        deleted: true,
        id: id.to_string(),
    }))
}

pub async fn purge_inactive_invites(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
) -> AppResult<Json<ApiResponse<AdminPurgeInvitesResponse>>> {
    let now = db::utc_now_rfc3339();
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let res = sqlx::query(
        r#"
        DELETE FROM invite_codes
        WHERE used_at IS NULL
          AND (
              revoked_at IS NOT NULL
              OR (expires_at IS NOT NULL AND expires_at <= ?1)
          )
        "#,
    )
    .bind(&now)
    .execute(&mut *tx)
    .await?;

    let result = AdminPurgeInvitesResponse {
        purged_count: res.rows_affected(),
    };

    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        "invite.purge_inactive",
        "invite",
        "inactive",
        &result,
    )
    .await?;

    tx.commit().await?;

    Ok(ApiResponse::ok(result))
}
