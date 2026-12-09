use std::{path::Path, sync::Arc};

use axum::{
    extract::{Path as AxumPath, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{FromRow, QueryBuilder, Sqlite};

use crate::{
    crypto, db,
    error::{AppError, AppJson, AppQuery, AppResult},
    middleware::{AdminUser, ClientIp},
    models::{
        AdminDeleteUserInput, AdminPaginatedResponse, AdminResetPasswordInput, AdminSessionItem,
        AdminUpdateUserInput, AdminUserConfigMeta, AdminUserDetailResponse, AdminUserSummary,
        ApiResponse, AppState, DeleteIdResponse, RevokeOtherSessionsResponse, UserRow,
        ARGON2_ACQUIRE_TIMEOUT,
    },
    routes::auth::{validate_optional_email, validate_password},
};

use super::{clamp_pagination, escape_like_pattern, record_audit_tx, verify_admin_password};

const MAX_DISABLED_REASON_CHARS: usize = 256;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminUsersQuery {
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    page_size: Option<i64>,
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    role: Option<String>,
    #[serde(default)]
    status: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminSessionsQuery {
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    page_size: Option<i64>,
    #[serde(default)]
    user_id: Option<String>,
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    include_revoked: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminUserSessionsQuery {
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    page_size: Option<i64>,
    #[serde(default)]
    include_revoked: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminResetPasswordResponse {
    pub updated: bool,
    pub revoked_sessions: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminRevokeSessionResponse {
    pub deleted: bool,
    pub revoked: bool,
    pub id: String,
}

#[derive(Debug, FromRow)]
struct AdminUserSummaryRow {
    id: String,
    username: String,
    email: Option<String>,
    nickname: String,
    avatar: Option<String>,
    role: String,
    disabled_at: Option<String>,
    disabled_reason: Option<String>,
    created_at: String,
    updated_at: String,
    active_session_count: i64,
    backup_count: i64,
    upload_count: i64,
    upload_bytes: i64,
    last_seen_at: Option<String>,
}

impl From<AdminUserSummaryRow> for AdminUserSummary {
    fn from(r: AdminUserSummaryRow) -> Self {
        Self {
            id: r.id,
            username: r.username,
            email: r.email,
            nickname: r.nickname,
            avatar: r.avatar,
            role: if r.role.trim().is_empty() {
                "user".to_string()
            } else {
                r.role
            },
            disabled_at: r.disabled_at,
            disabled_reason: r.disabled_reason,
            created_at: r.created_at,
            updated_at: r.updated_at,
            active_session_count: r.active_session_count,
            backup_count: r.backup_count,
            upload_count: r.upload_count,
            upload_bytes: r.upload_bytes,
            last_seen_at: r.last_seen_at,
        }
    }
}

#[derive(Debug, FromRow)]
struct AdminSessionJoinedRow {
    id: String,
    user_id: String,
    username: String,
    device_label: String,
    user_agent: String,
    ip_prefix: String,
    created_at: String,
    last_seen_at: String,
    expires_at: String,
    revoked_at: Option<String>,
}

async fn fetch_user_summary(
    pool: &sqlx::SqlitePool,
    user_id: &str,
    now: &str,
) -> AppResult<Option<AdminUserSummary>> {
    let row: Option<AdminUserSummaryRow> = sqlx::query_as(
        r#"
        SELECT
            u.id,
            u.username,
            u.email,
            u.nickname,
            u.avatar,
            u.role,
            u.disabled_at,
            u.disabled_reason,
            u.created_at,
            u.updated_at,
            (SELECT COUNT(*) FROM user_sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > ?1) AS active_session_count,
            (SELECT COUNT(*) FROM config_backups b WHERE b.user_id = u.id) AS backup_count,
            (SELECT COUNT(*) FROM uploads up WHERE up.user_id = u.id) AS upload_count,
            (SELECT COALESCE(SUM(up.size_bytes), 0) FROM uploads up WHERE up.user_id = u.id) AS upload_bytes,
            (SELECT MAX(s.last_seen_at) FROM user_sessions s WHERE s.user_id = u.id) AS last_seen_at
        FROM users u
        WHERE u.id = ?2
        LIMIT 1
        "#,
    )
    .bind(now)
    .bind(user_id)
    .fetch_optional(pool)
    .await?;

    Ok(row.map(Into::into))
}

fn push_user_filters<'a>(
    qb: &mut QueryBuilder<'a, Sqlite>,
    q_raw: &'a Option<String>,
    q_like: &'a Option<String>,
    role: &'a Option<String>,
    status: &'a Option<String>,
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

    if let (Some(ref raw), Some(ref pattern)) = (q_raw, q_like) {
        push_cond(qb);
        qb.push("(u.username LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\' OR COALESCE(u.email, '') LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\' OR u.nickname LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\' OR u.id = ");
        qb.push_bind(raw.as_str());
        qb.push(")");
    }

    if let Some(ref r) = role {
        push_cond(qb);
        qb.push("u.role = ");
        qb.push_bind(r.as_str());
    }

    if let Some(ref st) = status {
        match st.as_str() {
            "active" => {
                push_cond(qb);
                qb.push("u.disabled_at IS NULL");
            }
            "disabled" => {
                push_cond(qb);
                qb.push("u.disabled_at IS NOT NULL");
            }
            _ => {}
        }
    }
}

pub async fn list_users(
    State(state): State<Arc<AppState>>,
    _admin: AdminUser,
    AppQuery(params): AppQuery<AdminUsersQuery>,
) -> AppResult<Json<ApiResponse<AdminPaginatedResponse<AdminUserSummary>>>> {
    let (page, page_size, offset) = clamp_pagination(params.page, params.page_size);

    let q_raw = params
        .q
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let q_like = q_raw.as_deref().map(escape_like_pattern);

    let role = match params
        .role
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        None | Some("all") => None,
        Some("admin") => Some("admin".to_string()),
        Some("user") => Some("user".to_string()),
        Some(_) => {
            return Err(AppError::validation_failed(
                "role 过滤参数仅支持 user 或 admin",
            ));
        }
    };

    let status = match params
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        None | Some("all") => None,
        Some("active") => Some("active".to_string()),
        Some("disabled") => Some("disabled".to_string()),
        Some(_) => {
            return Err(AppError::validation_failed(
                "status 过滤参数仅支持 active 或 disabled",
            ));
        }
    };

    let mut count_qb: QueryBuilder<'_, Sqlite> = QueryBuilder::new("SELECT COUNT(*) FROM users u");
    push_user_filters(&mut count_qb, &q_raw, &q_like, &role, &status);
    let total: i64 = count_qb
        .build_query_scalar()
        .fetch_one(&state.read_db)
        .await?;

    let now = db::utc_now_rfc3339();
    let mut list_qb: QueryBuilder<'_, Sqlite> = QueryBuilder::new(
        r#"
        SELECT
            u.id,
            u.username,
            u.email,
            u.nickname,
            u.avatar,
            u.role,
            u.disabled_at,
            u.disabled_reason,
            u.created_at,
            u.updated_at,
            (SELECT COUNT(*) FROM user_sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > "#,
    );
    list_qb.push_bind(now.as_str());
    list_qb.push(
        r#") AS active_session_count,
            (SELECT COUNT(*) FROM config_backups b WHERE b.user_id = u.id) AS backup_count,
            (SELECT COUNT(*) FROM uploads up WHERE up.user_id = u.id) AS upload_count,
            (SELECT COALESCE(SUM(up.size_bytes), 0) FROM uploads up WHERE up.user_id = u.id) AS upload_bytes,
            (SELECT MAX(s.last_seen_at) FROM user_sessions s WHERE s.user_id = u.id) AS last_seen_at
        FROM users u"#,
    );
    push_user_filters(&mut list_qb, &q_raw, &q_like, &role, &status);
    list_qb.push(" ORDER BY u.created_at DESC, u.rowid DESC LIMIT ");
    list_qb.push_bind(page_size);
    list_qb.push(" OFFSET ");
    list_qb.push_bind(offset);

    let rows: Vec<AdminUserSummaryRow> = list_qb.build_query_as().fetch_all(&state.read_db).await?;

    Ok(ApiResponse::ok(AdminPaginatedResponse {
        items: rows.into_iter().map(Into::into).collect(),
        total,
        page,
        page_size,
    }))
}

pub async fn get_user_detail(
    State(state): State<Arc<AppState>>,
    _admin: AdminUser,
    AxumPath(raw_id): AxumPath<String>,
) -> AppResult<Json<ApiResponse<AdminUserDetailResponse>>> {
    let user_id = raw_id.trim();
    if user_id.is_empty() {
        return Err(AppError::NotFound("用户不存在".to_string()));
    }

    let now = db::utc_now_rfc3339();
    let user = fetch_user_summary(&state.read_db, user_id, &now)
        .await?
        .ok_or_else(|| AppError::NotFound("用户不存在".to_string()))?;

    let cfg_row: Option<(i64, String, i64)> = sqlx::query_as(
        r#"
        SELECT version, updated_at, LENGTH(CAST(config_json AS BLOB))
        FROM user_configs
        WHERE user_id = ?1
        LIMIT 1
        "#,
    )
    .bind(user_id)
    .fetch_optional(&state.read_db)
    .await?;

    let config_meta = match cfg_row {
        Some((version, updated_at, size_bytes)) => AdminUserConfigMeta {
            exists: true,
            version,
            updated_at: Some(updated_at),
            size_bytes,
        },
        None => AdminUserConfigMeta {
            exists: false,
            version: 0,
            updated_at: None,
            size_bytes: 0,
        },
    };

    Ok(ApiResponse::ok(AdminUserDetailResponse {
        user,
        config_meta,
    }))
}

pub async fn patch_user(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AxumPath(raw_id): AxumPath<String>,
    AppJson(req): AppJson<AdminUpdateUserInput>,
) -> AppResult<Json<ApiResponse<AdminUserSummary>>> {
    let target_id = raw_id.trim();
    if target_id.is_empty() {
        return Err(AppError::NotFound("用户不存在".to_string()));
    }

    let validated_role = match req.role.as_deref().map(str::trim) {
        None => None,
        Some("admin") => Some("admin".to_string()),
        Some("user") => Some("user".to_string()),
        Some(_) => {
            return Err(AppError::validation_failed("用户角色仅支持 user 或 admin"));
        }
    };

    let validated_nickname = match req.nickname {
        Some(nick) => {
            let trimmed = nick.trim();
            if trimmed.is_empty() || trimmed.chars().count() > 64 {
                return Err(AppError::validation_failed("昵称长度需在 1~64 位之间"));
            }
            Some(trimmed.to_string())
        }
        None => None,
    };

    let validated_email = match req.email {
        Some(email_patch) => Some(validate_optional_email(email_patch)?),
        None => None,
    };

    let validated_reason = match req.disabled_reason {
        Some(None) => Some(None),
        Some(Some(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                Some(None)
            } else if trimmed.chars().count() > MAX_DISABLED_REASON_CHARS {
                return Err(AppError::validation_failed(format!(
                    "禁用原因长度不能超过 {MAX_DISABLED_REASON_CHARS} 个字符"
                )));
            } else {
                Some(Some(trimmed.to_string()))
            }
        }
        None => None,
    };

    // Pre-check current role on read_db to run Argon2 sudo password check OUTSIDE SQLite write lock.
    let existing_preview: Option<(String, Option<String>)> =
        sqlx::query_as("SELECT role, disabled_at FROM users WHERE id = ?1 LIMIT 1")
            .bind(target_id)
            .fetch_optional(&state.read_db)
            .await?;

    let Some((preview_role, _)) = existing_preview else {
        return Err(AppError::NotFound("用户不存在".to_string()));
    };

    let mut password_verified = false;
    let role_is_changing_preview = validated_role
        .as_deref()
        .is_some_and(|new_role| new_role != preview_role);

    if role_is_changing_preview {
        let Some(ref admin_pwd) = req.admin_password else {
            return Err(AppError::validation_failed(
                "修改用户角色需要提供管理员当前密码",
            ));
        };
        if admin_pwd.is_empty() {
            return Err(AppError::validation_failed(
                "修改用户角色需要提供管理员当前密码",
            ));
        }
        verify_admin_password(&state, &admin, &client_ip, admin_pwd).await?;
        password_verified = true;
    }

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let target: UserRow = sqlx::query_as(
        r#"
        SELECT id, username, email, password_hash, nickname, avatar, token_version, role, disabled_at, disabled_reason, created_at, updated_at
        FROM users
        WHERE id = ?1
        LIMIT 1
        "#,
    )
    .bind(target_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound("用户不存在".to_string()))?;

    let old_role = if target.role.trim().is_empty() {
        "user".to_string()
    } else {
        target.role.clone()
    };
    let was_disabled = target.disabled_at.is_some();

    let next_role = validated_role.unwrap_or_else(|| old_role.clone());
    if next_role != old_role && !password_verified {
        let _ = tx.rollback().await;
        return Err(AppError::validation_failed(
            "修改用户角色需要提供管理员当前密码",
        ));
    }

    let next_disabled = req.disabled.unwrap_or(was_disabled);

    // Anti-self-lockout guard
    if target.id == admin.user_id {
        if next_role != "admin" {
            let _ = tx.rollback().await;
            return Err(AppError::admin_self_action_forbidden(
                "不能降权当前登录的管理员账号",
            ));
        }
        if next_disabled {
            let _ = tx.rollback().await;
            return Err(AppError::admin_self_action_forbidden(
                "不能禁用当前登录的管理员账号",
            ));
        }
    }

    let was_active_admin = old_role == "admin" && !was_disabled;
    let remains_active_admin = next_role == "admin" && !next_disabled;
    if was_active_admin && !remains_active_admin {
        let active_admins: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM users WHERE role = 'admin' AND disabled_at IS NULL",
        )
        .fetch_one(&mut *tx)
        .await?;
        if active_admins <= 1 {
            let _ = tx.rollback().await;
            return Err(AppError::last_admin_protected(
                "系统至少需要保留一名活跃管理员，禁止禁用或降权最后一名管理员",
            ));
        }
    }

    let next_nickname = validated_nickname.unwrap_or_else(|| target.nickname.clone());
    let next_email = match validated_email {
        Some(email_opt) => {
            if let Some(ref em) = email_opt {
                let dup: Option<String> = sqlx::query_scalar(
                    "SELECT id FROM users WHERE email = ?1 AND id != ?2 LIMIT 1",
                )
                .bind(em)
                .bind(&target.id)
                .fetch_optional(&mut *tx)
                .await?;
                if dup.is_some() {
                    let _ = tx.rollback().await;
                    return Err(AppError::Conflict("该邮箱已被其他账号使用".to_string()));
                }
            }
            email_opt
        }
        None => target.email.clone(),
    };

    let now = db::utc_now_rfc3339();
    let (next_disabled_at, next_disabled_reason) = if next_disabled {
        let ts = target.disabled_at.clone().unwrap_or_else(|| now.clone());
        let reason = match validated_reason {
            Some(r) => r,
            None => target.disabled_reason.clone(),
        };
        (Some(ts), reason)
    } else {
        (None, None)
    };

    let being_disabled = !was_disabled && next_disabled;
    let being_demoted = old_role == "admin" && next_role != "admin";
    let should_bump_version = being_disabled || being_demoted;
    let next_token_version = if should_bump_version {
        target.token_version.saturating_add(1)
    } else {
        target.token_version
    };

    let update_res = sqlx::query(
        r#"
        UPDATE users
        SET role = ?1,
            disabled_at = ?2,
            disabled_reason = ?3,
            nickname = ?4,
            email = ?5,
            token_version = ?6,
            updated_at = ?7
        WHERE id = ?8
        "#,
    )
    .bind(&next_role)
    .bind(&next_disabled_at)
    .bind(&next_disabled_reason)
    .bind(&next_nickname)
    .bind(&next_email)
    .bind(next_token_version)
    .bind(&now)
    .bind(&target.id)
    .execute(&mut *tx)
    .await;

    if let Err(err) = update_res {
        if let sqlx::Error::Database(ref db_err) = err {
            if db_err.is_unique_violation() {
                let _ = tx.rollback().await;
                return Err(AppError::Conflict("该邮箱已被其他账号使用".to_string()));
            }
        }
        return Err(AppError::Database(err));
    }

    let revoked_ids: Vec<String> = if should_bump_version {
        sqlx::query_scalar(
            "UPDATE user_sessions SET revoked_at = ?1 WHERE user_id = ?2 AND revoked_at IS NULL RETURNING id",
        )
        .bind(&now)
        .bind(&target.id)
        .fetch_all(&mut *tx)
        .await?
    } else {
        Vec::new()
    };

    let action = if old_role != next_role {
        "user.role_change"
    } else if being_disabled {
        "user.disable"
    } else if was_disabled && !next_disabled {
        "user.enable"
    } else {
        "user.update"
    };

    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        action,
        "user",
        &target.id,
        &json!({
            "username": target.username,
            "oldRole": old_role,
            "newRole": next_role,
            "oldDisabled": was_disabled,
            "newDisabled": next_disabled,
            "disabledReason": next_disabled_reason,
            "revokedSessions": revoked_ids.len(),
        }),
    )
    .await?;

    tx.commit().await?;

    // Synchronize auth & session caches immediately so disabled/demoted users are cut off in real time
    if next_disabled {
        state
            .invalidate_auth_cache_disabled(&target.id, next_token_version)
            .await;
        state
            .invalidate_user_sessions_cache(&target.id, None, &revoked_ids)
            .await;
    } else if was_disabled || being_demoted {
        state
            .invalidate_auth_cache_with_version(&target.id, next_token_version)
            .await;
        state
            .invalidate_user_sessions_cache(&target.id, None, &revoked_ids)
            .await;
    } else {
        state.invalidate_auth_cache(&target.id).await;
    }

    let updated = fetch_user_summary(&state.read_db, &target.id, &now)
        .await?
        .ok_or_else(|| AppError::NotFound("用户不存在".to_string()))?;

    Ok(ApiResponse::ok(updated))
}

pub async fn reset_user_password(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AxumPath(raw_id): AxumPath<String>,
    AppJson(req): AppJson<AdminResetPasswordInput>,
) -> AppResult<Json<ApiResponse<AdminResetPasswordResponse>>> {
    let target_id = raw_id.trim();
    if target_id.is_empty() {
        return Err(AppError::NotFound("用户不存在".to_string()));
    }

    verify_admin_password(&state, &admin, &client_ip, &req.admin_password).await?;
    validate_password(&req.new_password)?;

    let target_exists: Option<String> =
        sqlx::query_scalar("SELECT username FROM users WHERE id = ?1 LIMIT 1")
            .bind(target_id)
            .fetch_optional(&state.read_db)
            .await?;

    let Some(target_username) = target_exists else {
        return Err(AppError::NotFound("用户不存在".to_string()));
    };

    let new_hash = crypto::hash_password_with_semaphore(
        req.new_password,
        Arc::clone(&state.argon2_semaphore),
        ARGON2_ACQUIRE_TIMEOUT,
    )
    .await?;

    let now = db::utc_now_rfc3339();
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let next_token_version: Option<i64> = sqlx::query_scalar(
        r#"
        UPDATE users
        SET password_hash = ?1,
            token_version = token_version + 1,
            updated_at = ?2
        WHERE id = ?3
        RETURNING token_version
        "#,
    )
    .bind(&new_hash)
    .bind(&now)
    .bind(target_id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(next_ver) = next_token_version else {
        let _ = tx.rollback().await;
        return Err(AppError::NotFound("用户不存在".to_string()));
    };

    let revoked_ids: Vec<String> = sqlx::query_scalar(
        "UPDATE user_sessions SET revoked_at = ?1 WHERE user_id = ?2 AND revoked_at IS NULL RETURNING id",
    )
    .bind(&now)
    .bind(target_id)
    .fetch_all(&mut *tx)
    .await?;

    let revoked_count = revoked_ids.len() as u64;

    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        "user.reset_password",
        "user",
        target_id,
        &json!({
            "username": target_username,
            "revokedSessions": revoked_count,
        }),
    )
    .await?;

    tx.commit().await?;

    state
        .auth_rate_limiter
        .clear_password_change_failures(target_id);
    state
        .invalidate_auth_cache_with_version(target_id, next_ver)
        .await;
    state
        .invalidate_user_sessions_cache(target_id, None, &revoked_ids)
        .await;

    Ok(ApiResponse::ok(AdminResetPasswordResponse {
        updated: true,
        revoked_sessions: revoked_count,
    }))
}

pub async fn delete_user(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AxumPath(raw_id): AxumPath<String>,
    AppJson(req): AppJson<AdminDeleteUserInput>,
) -> AppResult<Json<ApiResponse<DeleteIdResponse>>> {
    let target_id = raw_id.trim();
    if target_id.is_empty() {
        return Err(AppError::NotFound("用户不存在".to_string()));
    }

    if target_id == admin.user_id {
        return Err(AppError::admin_self_action_forbidden(
            "不能删除当前登录的管理员账号",
        ));
    }

    verify_admin_password(&state, &admin, &client_ip, &req.admin_password).await?;

    let now = db::utc_now_rfc3339();
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let target: Option<(String, String, Option<String>, i64)> = sqlx::query_as(
        "SELECT username, role, disabled_at, token_version FROM users WHERE id = ?1 LIMIT 1",
    )
    .bind(target_id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some((target_username, target_role, target_disabled_at, target_token_version)) = target
    else {
        let _ = tx.rollback().await;
        return Err(AppError::NotFound("用户不存在".to_string()));
    };

    if target_role == "admin" && target_disabled_at.is_none() {
        let active_admins: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM users WHERE role = 'admin' AND disabled_at IS NULL",
        )
        .fetch_one(&mut *tx)
        .await?;
        if active_admins <= 1 {
            let _ = tx.rollback().await;
            return Err(AppError::last_admin_protected(
                "系统至少需要保留一名活跃管理员，禁止删除最后一名管理员",
            ));
        }
    }

    let owned_uploads: Vec<(String, String)> =
        sqlx::query_as("SELECT id, filename FROM uploads WHERE user_id = ?1")
            .bind(target_id)
            .fetch_all(&mut *tx)
            .await?;

    sqlx::query(
        "UPDATE user_sessions SET revoked_at = ?1 WHERE user_id = ?2 AND revoked_at IS NULL",
    )
    .bind(&now)
    .bind(target_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query("UPDATE uploads SET user_id = NULL WHERE user_id = ?1")
        .bind(target_id)
        .execute(&mut *tx)
        .await?;

    sqlx::query("DELETE FROM users WHERE id = ?1")
        .bind(target_id)
        .execute(&mut *tx)
        .await?;

    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        "user.delete",
        "user",
        target_id,
        &json!({
            "username": target_username,
            "role": target_role,
            "detachedUploads": owned_uploads.len(),
        }),
    )
    .await?;

    tx.commit().await?;

    state
        .auth_rate_limiter
        .clear_password_change_failures(target_id);
    state
        .invalidate_auth_cache_with_version(target_id, target_token_version.saturating_add(1))
        .await;
    state
        .invalidate_user_sessions_cache(target_id, None, &[])
        .await;

    // Best-effort immediate physical upload reclamation (mirrors `routes::auth::delete_me`)
    if !owned_uploads.is_empty() {
        let upload_dir = Path::new(&state.config.upload_dir);
        let mut unlinked_ids = Vec::new();
        for (upload_id, filename) in owned_uploads {
            let mut physically_gone = true;
            if let Some(safe_name) = Path::new(&filename).file_name() {
                let file_path = upload_dir.join(safe_name);
                if let Err(err) = tokio::fs::remove_file(&file_path).await {
                    if err.kind() != std::io::ErrorKind::NotFound {
                        physically_gone = false;
                        tracing::warn!(
                            error = %err,
                            upload_id = %upload_id,
                            path = %file_path.display(),
                            "Failed to delete physical upload file during admin user deletion; deferred to orphan GC"
                        );
                    }
                }
            }
            if physically_gone {
                unlinked_ids.push(upload_id);
            }
        }

        if !unlinked_ids.is_empty() {
            if let Ok(mut cleanup_tx) = state.db.begin_with("BEGIN IMMEDIATE").await {
                for upload_id in &unlinked_ids {
                    let _ = sqlx::query("DELETE FROM uploads WHERE id = ?1 AND user_id IS NULL")
                        .bind(upload_id)
                        .execute(&mut *cleanup_tx)
                        .await;
                }
                let _ = cleanup_tx.commit().await;
            }
        }
    }

    Ok(ApiResponse::ok(DeleteIdResponse {
        deleted: true,
        id: target_id.to_string(),
    }))
}

fn push_session_filters<'a>(
    qb: &mut QueryBuilder<'a, Sqlite>,
    user_id: &'a Option<String>,
    q_like: &'a Option<String>,
    include_revoked: bool,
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

    if !include_revoked {
        push_cond(qb);
        qb.push("s.revoked_at IS NULL AND s.expires_at > ");
        qb.push_bind(now);
    }

    if let Some(ref uid) = user_id {
        push_cond(qb);
        qb.push("s.user_id = ");
        qb.push_bind(uid.as_str());
    }

    if let Some(ref pattern) = q_like {
        push_cond(qb);
        qb.push("(u.username LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\' OR s.device_label LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\' OR s.ip_prefix LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\' OR s.user_agent LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\')");
    }
}

struct SessionListFilter {
    page: i64,
    page_size: i64,
    offset: i64,
    user_id: Option<String>,
    q_like: Option<String>,
    include_revoked: bool,
}

async fn query_sessions_paginated(
    state: &AppState,
    admin: &AdminUser,
    filter: SessionListFilter,
) -> AppResult<AdminPaginatedResponse<AdminSessionItem>> {
    let SessionListFilter {
        page,
        page_size,
        offset,
        user_id,
        q_like,
        include_revoked,
    } = filter;
    let now = db::utc_now_rfc3339();

    let mut count_qb: QueryBuilder<'_, Sqlite> =
        QueryBuilder::new("SELECT COUNT(*) FROM user_sessions s JOIN users u ON u.id = s.user_id");
    push_session_filters(&mut count_qb, &user_id, &q_like, include_revoked, &now);
    let total: i64 = count_qb
        .build_query_scalar()
        .fetch_one(&state.read_db)
        .await?;

    let mut list_qb: QueryBuilder<'_, Sqlite> = QueryBuilder::new(
        r#"
        SELECT
            s.id,
            s.user_id,
            u.username,
            s.device_label,
            s.user_agent,
            s.ip_prefix,
            s.created_at,
            s.last_seen_at,
            s.expires_at,
            s.revoked_at
        FROM user_sessions s
        JOIN users u ON u.id = s.user_id
        "#,
    );
    push_session_filters(&mut list_qb, &user_id, &q_like, include_revoked, &now);
    list_qb.push(" ORDER BY s.last_seen_at DESC, s.created_at DESC LIMIT ");
    list_qb.push_bind(page_size);
    list_qb.push(" OFFSET ");
    list_qb.push_bind(offset);

    let rows: Vec<AdminSessionJoinedRow> =
        list_qb.build_query_as().fetch_all(&state.read_db).await?;

    let items = rows
        .into_iter()
        .map(|row| {
            let is_current = admin.session_id.as_deref() == Some(row.id.as_str());
            AdminSessionItem {
                id: row.id,
                user_id: row.user_id,
                username: row.username,
                device_label: row.device_label,
                user_agent: row.user_agent,
                ip_prefix: row.ip_prefix,
                created_at: row.created_at,
                last_seen_at: row.last_seen_at,
                expires_at: row.expires_at,
                revoked_at: row.revoked_at,
                is_current,
            }
        })
        .collect();

    Ok(AdminPaginatedResponse {
        items,
        total,
        page,
        page_size,
    })
}

pub async fn list_sessions(
    State(state): State<Arc<AppState>>,
    admin: AdminUser,
    AppQuery(params): AppQuery<AdminSessionsQuery>,
) -> AppResult<Json<ApiResponse<AdminPaginatedResponse<AdminSessionItem>>>> {
    let (page, page_size, offset) = clamp_pagination(params.page, params.page_size);
    let user_id = params
        .user_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let q_raw = params
        .q
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let q_like = q_raw.as_deref().map(escape_like_pattern);
    let include_revoked = params.include_revoked.unwrap_or(false);

    let result = query_sessions_paginated(
        &state,
        &admin,
        SessionListFilter {
            page,
            page_size,
            offset,
            user_id,
            q_like,
            include_revoked,
        },
    )
    .await?;

    Ok(ApiResponse::ok(result))
}

pub async fn list_user_sessions(
    State(state): State<Arc<AppState>>,
    admin: AdminUser,
    AxumPath(raw_id): AxumPath<String>,
    AppQuery(params): AppQuery<AdminUserSessionsQuery>,
) -> AppResult<Json<ApiResponse<AdminPaginatedResponse<AdminSessionItem>>>> {
    let user_id = raw_id.trim();
    if user_id.is_empty() {
        return Err(AppError::NotFound("用户不存在".to_string()));
    }

    let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM users WHERE id = ?1 LIMIT 1")
        .bind(user_id)
        .fetch_optional(&state.read_db)
        .await?;
    if exists.is_none() {
        return Err(AppError::NotFound("用户不存在".to_string()));
    }

    let (page, page_size, offset) =
        clamp_pagination(params.page, Some(params.page_size.unwrap_or(50)));
    let include_revoked = params.include_revoked.unwrap_or(false);

    let result = query_sessions_paginated(
        &state,
        &admin,
        SessionListFilter {
            page,
            page_size,
            offset,
            user_id: Some(user_id.to_string()),
            q_like: None,
            include_revoked,
        },
    )
    .await?;

    Ok(ApiResponse::ok(result))
}

pub async fn revoke_session(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AxumPath(raw_id): AxumPath<String>,
) -> AppResult<Json<ApiResponse<AdminRevokeSessionResponse>>> {
    let session_id = raw_id.trim();
    if session_id.is_empty() {
        return Err(AppError::NotFound("会话不存在或已注销".to_string()));
    }

    let now = db::utc_now_rfc3339();
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let revoked_user_id: Option<String> = sqlx::query_scalar(
        "UPDATE user_sessions SET revoked_at = ?1 WHERE id = ?2 AND revoked_at IS NULL RETURNING user_id",
    )
    .bind(&now)
    .bind(session_id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(target_user_id) = revoked_user_id else {
        let _ = tx.rollback().await;
        return Err(AppError::NotFound("会话不存在或已注销".to_string()));
    };

    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        "session.revoke",
        "session",
        session_id,
        &json!({
            "targetUserId": target_user_id,
        }),
    )
    .await?;

    tx.commit().await?;

    state.invalidate_session_cache(session_id).await;

    Ok(ApiResponse::ok(AdminRevokeSessionResponse {
        deleted: true,
        revoked: true,
        id: session_id.to_string(),
    }))
}

pub async fn revoke_all_user_sessions(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AxumPath(raw_id): AxumPath<String>,
) -> AppResult<Json<ApiResponse<RevokeOtherSessionsResponse>>> {
    let target_id = raw_id.trim();
    if target_id.is_empty() {
        return Err(AppError::NotFound("用户不存在".to_string()));
    }

    let now = db::utc_now_rfc3339();
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let target_username: Option<String> =
        sqlx::query_scalar("SELECT username FROM users WHERE id = ?1 LIMIT 1")
            .bind(target_id)
            .fetch_optional(&mut *tx)
            .await?;

    let Some(target_username) = target_username else {
        let _ = tx.rollback().await;
        return Err(AppError::NotFound("用户不存在".to_string()));
    };

    let revoked_ids: Vec<String> = sqlx::query_scalar(
        "UPDATE user_sessions SET revoked_at = ?1 WHERE user_id = ?2 AND revoked_at IS NULL AND expires_at > ?1 RETURNING id",
    )
    .bind(&now)
    .bind(target_id)
    .fetch_all(&mut *tx)
    .await?;

    let revoked_count = revoked_ids.len() as u64;

    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        "user.sessions_revoke_all",
        "user",
        target_id,
        &json!({
            "username": target_username,
            "revokedCount": revoked_count,
        }),
    )
    .await?;

    tx.commit().await?;

    state
        .invalidate_user_sessions_cache(target_id, None, &revoked_ids)
        .await;

    Ok(ApiResponse::ok(RevokeOtherSessionsResponse {
        revoked_count,
    }))
}
