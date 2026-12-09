use std::sync::{atomic::Ordering, Arc};

use axum::{
    extract::State,
    http::StatusCode,
    routing::{delete, get, patch, post, put},
    Json, Router,
};
use serde::Serialize;
use sqlx::{Sqlite, Transaction};

use crate::{
    crypto, db,
    error::{reason_codes, AppError, AppResult},
    middleware::{AdminUser, ClientIp},
    models::{
        AdminCircuitBreakerStatus, AdminCountsOverview, AdminDatabaseOverview, AdminHealthSummary,
        AdminL1CacheStats, AdminMeResponse, AdminOverviewResponse, AdminRuntimeMetrics,
        AdminRuntimeOverview, AdminServiceInfo, AdminTableStat, ApiResponse, AppState, UserRow,
        ARGON2_ACQUIRE_TIMEOUT, MAX_MEMORY_CACHE_ENTRIES, MAX_MEMORY_CACHE_TOTAL_BYTES,
    },
};

mod content;
mod invites;
mod storage;
mod system;
mod users;

const MAX_ADMIN_PASSWORD_BYTES: usize = 1024;
const DEFAULT_PAGE_SIZE: i64 = 20;
const MAX_PAGE_SIZE: i64 = 100;
const MAX_PAGE_NUMBER: i64 = 10_000;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/admin/me", get(get_admin_me))
        .route("/admin/overview", get(get_overview))
        // Users & sessions
        .route("/admin/users", get(users::list_users))
        .route(
            "/admin/users/{id}",
            get(users::get_user_detail)
                .patch(users::patch_user)
                .delete(users::delete_user),
        )
        .route(
            "/admin/users/{id}/reset-password",
            post(users::reset_user_password),
        )
        .route("/admin/users/{id}/sessions", get(users::list_user_sessions))
        .route(
            "/admin/users/{id}/sessions/revoke-all",
            post(users::revoke_all_user_sessions),
        )
        .route("/admin/sessions", get(users::list_sessions))
        .route("/admin/sessions/{id}", delete(users::revoke_session))
        // Invite codes
        .route(
            "/admin/invites",
            get(invites::list_invites).post(invites::create_invites),
        )
        .route(
            "/admin/invites/purge-inactive",
            post(invites::purge_inactive_invites),
        )
        .route("/admin/invites/{id}/revoke", post(invites::revoke_invite))
        .route("/admin/invites/{id}", delete(invites::delete_invite))
        // Directory & Wallpapers CMS
        .route(
            "/admin/directory/categories",
            get(content::list_categories).post(content::create_category),
        )
        .route(
            "/admin/directory/categories/{id}",
            put(content::update_category).delete(content::delete_category),
        )
        .route(
            "/admin/directory/links",
            get(content::list_links).post(content::create_link),
        )
        .route(
            "/admin/directory/links/{id}",
            put(content::update_link).delete(content::delete_link),
        )
        .route(
            "/admin/wallpapers",
            get(content::list_wallpapers).post(content::create_wallpaper),
        )
        .route(
            "/admin/wallpapers/{id}",
            put(content::update_wallpaper).delete(content::delete_wallpaper),
        )
        // Uploads, Shares & Cache governance
        .route("/admin/uploads", get(storage::list_uploads))
        .route("/admin/uploads/{id}", delete(storage::delete_upload))
        .route(
            "/admin/maintenance/uploads-gc",
            post(storage::run_uploads_gc),
        )
        .route("/admin/shares", get(storage::list_shares))
        .route("/admin/shares/{code}", delete(storage::delete_share))
        .route(
            "/admin/shares/purge-expired",
            post(storage::purge_expired_shares),
        )
        .route("/admin/cache/stats", get(storage::get_cache_stats))
        .route("/admin/cache/clear", post(storage::clear_cache))
        // System config, maintenance & audit logs
        .route("/admin/config", get(system::get_config))
        .route("/admin/settings", patch(system::patch_settings))
        .route(
            "/admin/maintenance/db-optimize",
            post(system::run_db_optimize),
        )
        .route("/admin/maintenance/backup", post(system::export_backup))
        .route("/admin/audit-logs", get(system::list_audit_logs))
}

pub(super) fn clamp_pagination(page: Option<i64>, page_size: Option<i64>) -> (i64, i64, i64) {
    let page = page.unwrap_or(1).clamp(1, MAX_PAGE_NUMBER);
    let page_size = page_size
        .unwrap_or(DEFAULT_PAGE_SIZE)
        .clamp(1, MAX_PAGE_SIZE);
    let offset = (page - 1).saturating_mul(page_size);
    (page, page_size, offset)
}

pub(super) fn escape_like_pattern(raw: &str) -> String {
    let mut escaped = String::with_capacity(raw.len() + 2);
    escaped.push('%');
    for ch in raw.chars() {
        match ch {
            '\\' | '%' | '_' => {
                escaped.push('\\');
                escaped.push(ch);
            }
            other => escaped.push(other),
        }
    }
    escaped.push('%');
    escaped
}

/// Secondary sudo authentication check for sensitive admin actions (role change, password reset,
/// user deletion, database backup export). Always runs Argon2id off SQLite locks using the shared
/// `argon2_semaphore` and per-user password-attempt rate limiter.
///
/// Returns HTTP 400 with `reason_codes::INVALID_CREDENTIALS` on password mismatch so the frontend
/// client does not misinterpret it as a 401 session expiration.
pub(super) async fn verify_admin_password(
    state: &AppState,
    admin: &AdminUser,
    client_ip: &ClientIp,
    password: &str,
) -> AppResult<()> {
    let Some(attempt_guard) = state
        .auth_rate_limiter
        .try_reserve_password_attempt(&admin.user_id, &client_ip.rate_key)
    else {
        tracing::warn!(
            event = "admin.sudo.rate_limited",
            actor_user_id = %admin.user_id,
            actor_username = %admin.username,
            client_ip = %client_ip.raw,
            "Admin secondary password verification rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "密码验证尝试次数过多，请稍后再试".to_string(),
        ));
    };

    if password.is_empty() || password.len() > MAX_ADMIN_PASSWORD_BYTES {
        attempt_guard.commit_failure();
        return Err(AppError::with_code(
            StatusCode::BAD_REQUEST,
            reason_codes::INVALID_CREDENTIALS,
            "管理员当前密码不正确",
        ));
    }

    let password_hash: Option<String> =
        sqlx::query_scalar("SELECT password_hash FROM users WHERE id = ?1 LIMIT 1")
            .bind(&admin.user_id)
            .fetch_optional(&state.read_db)
            .await?;

    let Some(password_hash) = password_hash else {
        attempt_guard.commit_failure();
        return Err(AppError::Unauthorized("用户不存在或登录已过期".to_string()));
    };

    let valid = crypto::verify_password_with_semaphore(
        password.to_string(),
        password_hash,
        Arc::clone(&state.argon2_semaphore),
        ARGON2_ACQUIRE_TIMEOUT,
    )
    .await?;

    if !valid {
        attempt_guard.commit_failure();
        tracing::warn!(
            event = "admin.sudo.failed",
            actor_user_id = %admin.user_id,
            actor_username = %admin.username,
            client_ip = %client_ip.raw,
            request_id = %admin.request_id,
            "Admin secondary password verification failed"
        );
        return Err(AppError::with_code(
            StatusCode::BAD_REQUEST,
            reason_codes::INVALID_CREDENTIALS,
            "管理员当前密码不正确",
        ));
    }

    attempt_guard.commit_success();
    Ok(())
}

pub(super) async fn record_audit_tx<D: Serialize>(
    tx: &mut Transaction<'_, Sqlite>,
    admin: &AdminUser,
    client_ip: &ClientIp,
    action: &str,
    target_type: &str,
    target_id: &str,
    detail: &D,
) -> AppResult<()> {
    let detail_json = serde_json::to_string(detail).unwrap_or_else(|_| "{}".to_string());
    db::insert_audit_log_tx(
        tx,
        &db::NewAuditLog {
            actor_user_id: &admin.user_id,
            actor_username: &admin.username,
            action,
            target_type,
            target_id,
            detail_json: &detail_json,
            client_ip: &client_ip.raw,
            request_id: &admin.request_id,
        },
    )
    .await?;

    tracing::info!(
        event = "admin.audit",
        actor_user_id = %admin.user_id,
        actor_username = %admin.username,
        action = %action,
        target_type = %target_type,
        target_id = %target_id,
        client_ip = %client_ip.raw,
        request_id = %admin.request_id,
        "Admin write action audited"
    );
    Ok(())
}

pub(super) async fn record_audit<D: Serialize>(
    state: &AppState,
    admin: &AdminUser,
    client_ip: &ClientIp,
    action: &str,
    target_type: &str,
    target_id: &str,
    detail: &D,
) -> AppResult<()> {
    let detail_json = serde_json::to_string(detail).unwrap_or_else(|_| "{}".to_string());
    db::insert_audit_log(
        &state.db,
        &db::NewAuditLog {
            actor_user_id: &admin.user_id,
            actor_username: &admin.username,
            action,
            target_type,
            target_id,
            detail_json: &detail_json,
            client_ip: &client_ip.raw,
            request_id: &admin.request_id,
        },
    )
    .await?;

    tracing::info!(
        event = "admin.audit",
        actor_user_id = %admin.user_id,
        actor_username = %admin.username,
        action = %action,
        target_type = %target_type,
        target_id = %target_id,
        client_ip = %client_ip.raw,
        request_id = %admin.request_id,
        "Admin write action audited"
    );
    Ok(())
}

async fn get_admin_me(
    State(state): State<Arc<AppState>>,
    admin: AdminUser,
) -> AppResult<Json<ApiResponse<AdminMeResponse>>> {
    let user: UserRow = sqlx::query_as(
        r#"
        SELECT id, username, email, password_hash, nickname, avatar, token_version, role, disabled_at, disabled_reason, created_at, updated_at
        FROM users
        WHERE id = ?1
        LIMIT 1
        "#,
    )
    .bind(&admin.user_id)
    .fetch_optional(&state.read_db)
    .await?
    .ok_or_else(|| AppError::Unauthorized("用户不存在或登录已过期".to_string()))?;

    Ok(ApiResponse::ok(AdminMeResponse {
        user: user.into(),
        server_version: env!("CARGO_PKG_VERSION"),
    }))
}

async fn get_overview(
    State(state): State<Arc<AppState>>,
    _admin: AdminUser,
) -> AppResult<Json<ApiResponse<AdminOverviewResponse>>> {
    let read_ok = !state.read_db.is_closed()
        && sqlx::query_scalar::<_, i32>("SELECT 1")
            .fetch_one(&state.read_db)
            .await
            .is_ok();
    let db_ok = read_ok && state.cached_db_writable().await;
    let upload_dir_writable = state.cached_upload_dir_writable().await;
    let overall = if db_ok && upload_dir_writable {
        "ok"
    } else {
        "degraded"
    };

    let (db_size_bytes, wal_size_bytes) =
        if let Some(db_path) = db::resolve_sqlite_file_path(&state.config.database_url) {
            let main_len = tokio::fs::metadata(&db_path)
                .await
                .map(|m| m.len())
                .unwrap_or(0);
            let wal_path = std::path::PathBuf::from(format!("{}-wal", db_path.display()));
            let wal_len = tokio::fs::metadata(&wal_path)
                .await
                .map(|m| m.len())
                .unwrap_or(0);
            (main_len, wal_len)
        } else {
            (0, 0)
        };

    let journal_mode: String = sqlx::query_scalar("PRAGMA journal_mode")
        .fetch_optional(&state.read_db)
        .await?
        .unwrap_or_else(|| "unknown".to_string());

    let now = db::utc_now_rfc3339();

    let (users_total, admins_total, disabled_users): (i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*),
            COALESCE(SUM(CASE WHEN role = 'admin' THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN disabled_at IS NOT NULL THEN 1 ELSE 0 END), 0)
        FROM users
        "#,
    )
    .fetch_one(&state.read_db)
    .await?;

    let (sessions_total, active_sessions): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*),
            COALESCE(SUM(CASE WHEN revoked_at IS NULL AND expires_at > ?1 THEN 1 ELSE 0 END), 0)
        FROM user_sessions
        "#,
    )
    .bind(&now)
    .fetch_one(&state.read_db)
    .await?;

    let user_configs_total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_configs")
        .fetch_one(&state.read_db)
        .await?;
    let backups_total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM config_backups")
        .fetch_one(&state.read_db)
        .await?;
    let (categories_table_total, directory_categories): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*),
            COALESCE(SUM(CASE WHEN kind = 'category' THEN 1 ELSE 0 END), 0)
        FROM directory_categories
        "#,
    )
    .fetch_one(&state.read_db)
    .await?;
    let directory_links: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM directory_links")
        .fetch_one(&state.read_db)
        .await?;
    let wallpapers_total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM wallpapers")
        .fetch_one(&state.read_db)
        .await?;
    let wallpaper_favorites_total: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM wallpaper_favorites")
            .fetch_one(&state.read_db)
            .await?;
    let (uploads_total, uploads_total_bytes): (i64, i64) =
        sqlx::query_as("SELECT COUNT(*), COALESCE(SUM(size_bytes), 0) FROM uploads")
            .fetch_one(&state.read_db)
            .await?;
    let (shares_total, active_shares): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*),
            COALESCE(SUM(CASE WHEN expires_at > ?1 THEN 1 ELSE 0 END), 0)
        FROM shares
        "#,
    )
    .bind(&now)
    .fetch_one(&state.read_db)
    .await?;
    let cache_entries_total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cache_entries")
        .fetch_one(&state.read_db)
        .await?;
    let system_settings_total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM system_settings")
        .fetch_one(&state.read_db)
        .await?;
    let audit_logs_total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM admin_audit_logs")
        .fetch_one(&state.read_db)
        .await?;
    let (invites_total, invites_available): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*),
            COALESCE(SUM(CASE WHEN used_at IS NULL AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?1) THEN 1 ELSE 0 END), 0)
        FROM invite_codes
        "#,
    )
    .bind(&now)
    .fetch_one(&state.read_db)
    .await?;

    let tables = vec![
        AdminTableStat {
            name: "users",
            rows: users_total,
        },
        AdminTableStat {
            name: "user_sessions",
            rows: sessions_total,
        },
        AdminTableStat {
            name: "user_configs",
            rows: user_configs_total,
        },
        AdminTableStat {
            name: "config_backups",
            rows: backups_total,
        },
        AdminTableStat {
            name: "directory_categories",
            rows: categories_table_total,
        },
        AdminTableStat {
            name: "directory_links",
            rows: directory_links,
        },
        AdminTableStat {
            name: "wallpapers",
            rows: wallpapers_total,
        },
        AdminTableStat {
            name: "wallpaper_favorites",
            rows: wallpaper_favorites_total,
        },
        AdminTableStat {
            name: "uploads",
            rows: uploads_total,
        },
        AdminTableStat {
            name: "shares",
            rows: shares_total,
        },
        AdminTableStat {
            name: "cache_entries",
            rows: cache_entries_total,
        },
        AdminTableStat {
            name: "system_settings",
            rows: system_settings_total,
        },
        AdminTableStat {
            name: "admin_audit_logs",
            rows: audit_logs_total,
        },
        AdminTableStat {
            name: "invite_codes",
            rows: invites_total,
        },
    ];

    let (l1_entries, l1_bytes) = {
        let guard = state.memory_cache.read().await;
        (guard.len(), guard.total_bytes())
    };
    let circuit_breakers = state
        .upstream_breaker
        .snapshot()
        .into_iter()
        .map(|(name, cb_state, failures)| AdminCircuitBreakerStatus {
            name,
            state: cb_state,
            failures,
        })
        .collect();

    let m = &state.metrics;

    Ok(ApiResponse::ok(AdminOverviewResponse {
        service: AdminServiceInfo {
            version: env!("CARGO_PKG_VERSION"),
            uptime_seconds: state.started_at.elapsed().as_secs(),
            started_at: state.started_at_utc.clone(),
            environment: state.config.environment.clone(),
        },
        health: AdminHealthSummary {
            db_ok,
            upload_dir_writable,
            overall,
        },
        database: AdminDatabaseOverview {
            db_size_bytes,
            wal_size_bytes,
            journal_mode,
            tables,
        },
        counts: AdminCountsOverview {
            users: users_total,
            admins: admins_total,
            disabled_users,
            active_sessions,
            backups: backups_total,
            uploads: uploads_total,
            uploads_total_bytes,
            shares: shares_total,
            active_shares,
            directory_categories,
            directory_links,
            wallpapers: wallpapers_total,
            cache_entries: cache_entries_total,
            audit_logs: audit_logs_total,
            invites_total,
            invites_available,
        },
        runtime: AdminRuntimeOverview {
            l1_cache: AdminL1CacheStats {
                entries: l1_entries,
                bytes: l1_bytes,
                max_entries: MAX_MEMORY_CACHE_ENTRIES,
                max_bytes: MAX_MEMORY_CACHE_TOTAL_BYTES,
            },
            circuit_breakers,
            metrics: AdminRuntimeMetrics {
                http_requests_total: m.http_requests_total.load(Ordering::Relaxed),
                http_errors_5xx: m.http_requests_5xx.load(Ordering::Relaxed),
                auth_login_success: m.auth_login_success_total.load(Ordering::Relaxed),
                auth_login_failure: m.auth_login_failure_total.load(Ordering::Relaxed),
                rate_limit_hits: m.http_rate_limited_total.load(Ordering::Relaxed),
            },
        },
    }))
}
