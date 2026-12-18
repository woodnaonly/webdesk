use chrono::{Duration as ChronoDuration, Utc};
use sqlx::{Sqlite, SqlitePool, Transaction};

use crate::models::UserSessionRow;

use super::format_utc_rfc3339;

/// Retain revoked `user_sessions` audit rows for 7 days before periodic cleanup removes them.
pub const USER_SESSION_REVOKED_RETENTION_DAYS: i64 = 7;

/// Hard cap on concurrent active sessions per user; oldest sessions (`last_seen_at ASC, created_at ASC`)
/// are automatically evicted when creating a new session at or above this limit.
pub const MAX_ACTIVE_SESSIONS_PER_USER: i64 = 50;

/// Maximum rows returned by `GET /api/v1/auth/sessions`.
pub const MAX_SESSIONS_LIST_LIMIT: i64 = 100;

/// Parameters for inserting a new `user_sessions` record within a write transaction.
#[derive(Debug, Clone, Copy)]
pub struct NewUserSession<'a> {
    pub id: &'a str,
    pub user_id: &'a str,
    pub device_label: &'a str,
    pub user_agent: &'a str,
    pub ip_prefix: &'a str,
    pub now: &'a str,
    pub expires_at: &'a str,
}

/// Insert a new session inside an active `BEGIN IMMEDIATE` transaction while enforcing
/// `max_active` active sessions per user. If the user already has `>= max_active` active
/// sessions, automatically revokes the oldest ones (`last_seen_at ASC, created_at ASC, rowid ASC`)
/// and returns their revoked session IDs so callers can invalidate them from memory cache.
pub async fn create_user_session_tx(
    tx: &mut Transaction<'_, Sqlite>,
    session: &NewUserSession<'_>,
    max_active: i64,
) -> Result<Vec<String>, sqlx::Error> {
    let mut evicted_ids = Vec::new();
    if max_active > 0 {
        let active_count: i64 = sqlx::query_scalar(
            r#"
            SELECT COUNT(*)
            FROM user_sessions
            WHERE user_id = ?1 AND revoked_at IS NULL AND expires_at > ?2
            "#,
        )
        .bind(session.user_id)
        .bind(session.now)
        .fetch_one(&mut **tx)
        .await?;

        if active_count >= max_active {
            let to_evict = active_count.saturating_sub(max_active).saturating_add(1);
            evicted_ids = sqlx::query_scalar(
                r#"
                UPDATE user_sessions
                SET revoked_at = ?1
                WHERE id IN (
                    SELECT id
                    FROM user_sessions
                    WHERE user_id = ?2 AND revoked_at IS NULL AND expires_at > ?1
                    ORDER BY last_seen_at ASC, created_at ASC, rowid ASC
                    LIMIT ?3
                )
                RETURNING id
                "#,
            )
            .bind(session.now)
            .bind(session.user_id)
            .bind(to_evict)
            .fetch_all(&mut **tx)
            .await?;
        }
    }

    sqlx::query(
        r#"
        INSERT INTO user_sessions (id, user_id, device_label, user_agent, ip_prefix, created_at, last_seen_at, expires_at, revoked_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7, NULL)
        "#,
    )
    .bind(session.id)
    .bind(session.user_id)
    .bind(session.device_label)
    .bind(session.user_agent)
    .bind(session.ip_prefix)
    .bind(session.now)
    .bind(session.expires_at)
    .execute(&mut **tx)
    .await?;

    Ok(evicted_ids)
}

/// List active (non-revoked, unexpired) sessions for a user ordered by most recent activity,
/// capped by `limit` (clamped to `1..=MAX_SESSIONS_LIST_LIMIT`).
pub async fn list_active_user_sessions(
    pool: &SqlitePool,
    user_id: &str,
    now_str: &str,
    limit: i64,
) -> Result<Vec<UserSessionRow>, sqlx::Error> {
    let clamped_limit = limit.clamp(1, MAX_SESSIONS_LIST_LIMIT);
    sqlx::query_as(
        r#"
        SELECT id, user_id, device_label, user_agent, ip_prefix, created_at, last_seen_at, expires_at, revoked_at
        FROM user_sessions
        WHERE user_id = ?1 AND revoked_at IS NULL AND expires_at > ?2
        ORDER BY last_seen_at DESC, created_at DESC
        LIMIT ?3
        "#,
    )
    .bind(user_id)
    .bind(now_str)
    .bind(clamped_limit)
    .fetch_all(pool)
    .await
}

/// Re-verify inside a `BEGIN IMMEDIATE` transaction that `session_id` still belongs to `user_id`,
/// has not been revoked, and has not expired.
pub async fn is_session_active_tx(
    tx: &mut Transaction<'_, Sqlite>,
    session_id: &str,
    user_id: &str,
    now_str: &str,
) -> Result<bool, sqlx::Error> {
    let exists: i64 = sqlx::query_scalar(
        r#"
        SELECT EXISTS (
            SELECT 1
            FROM user_sessions
            WHERE id = ?1 AND user_id = ?2 AND revoked_at IS NULL AND expires_at > ?3
        )
        "#,
    )
    .bind(session_id)
    .bind(user_id)
    .bind(now_str)
    .fetch_one(&mut **tx)
    .await?;
    Ok(exists != 0)
}

/// Extend an active, non-revoked session's sliding `expires_at` and refresh its metadata
/// (`last_seen_at`, `ip_prefix`, `device_label`, `user_agent`) inside a `BEGIN IMMEDIATE` transaction.
/// Returns `true` if the session was active and updated, or `false` if already revoked/expired/missing.
#[allow(clippy::too_many_arguments)]
pub async fn refresh_user_session_tx(
    tx: &mut Transaction<'_, Sqlite>,
    session_id: &str,
    user_id: &str,
    device_label: &str,
    user_agent: &str,
    ip_prefix: &str,
    now_str: &str,
    new_expires_at: &str,
) -> Result<bool, sqlx::Error> {
    let res = sqlx::query(
        r#"
        UPDATE user_sessions
        SET expires_at = CASE WHEN expires_at < ?1 THEN ?1 ELSE expires_at END,
            last_seen_at = CASE WHEN last_seen_at < ?2 THEN ?2 ELSE last_seen_at END,
            ip_prefix = ?3,
            device_label = CASE WHEN ?4 != '' THEN ?4 ELSE device_label END,
            user_agent = CASE WHEN ?5 != '' THEN ?5 ELSE user_agent END
        WHERE id = ?6 AND user_id = ?7 AND revoked_at IS NULL AND expires_at > ?2
        "#,
    )
    .bind(new_expires_at)
    .bind(now_str)
    .bind(ip_prefix)
    .bind(device_label)
    .bind(user_agent)
    .bind(session_id)
    .bind(user_id)
    .execute(&mut **tx)
    .await?;
    Ok(res.rows_affected() == 1)
}

/// Flush a coalesced batch of `(session_id, last_seen_rfc3339)` updates in a single `BEGIN IMMEDIATE`
/// transaction so read-only GET requests never contend on the single-writer SQLite pool.
pub async fn batch_update_session_last_seen(
    pool: &SqlitePool,
    updates: &[(String, String)],
) -> Result<u64, sqlx::Error> {
    if updates.is_empty() || pool.is_closed() {
        return Ok(0);
    }

    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let mut updated = 0u64;
    for (sid, ts) in updates {
        let res = sqlx::query(
            r#"
            UPDATE user_sessions
            SET last_seen_at = ?1
            WHERE id = ?2 AND revoked_at IS NULL AND last_seen_at < ?1
            "#,
        )
        .bind(ts)
        .bind(sid)
        .execute(&mut *tx)
        .await?;
        updated = updated.saturating_add(res.rows_affected());
    }
    tx.commit().await?;
    Ok(updated)
}

/// Purge expired `user_sessions` rows (`expires_at <= now`) or rows revoked more than
/// `USER_SESSION_REVOKED_RETENTION_DAYS` (7 days) ago using indexed deletes (`idx_user_sessions_expires`
/// and partial index `idx_user_sessions_revoked`).
pub async fn purge_expired_user_sessions(pool: &SqlitePool) -> Result<u64, sqlx::Error> {
    let now = Utc::now();
    let now_str = format_utc_rfc3339(now);
    let revoked_cutoff =
        format_utc_rfc3339(now - ChronoDuration::days(USER_SESSION_REVOKED_RETENTION_DAYS));

    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let expired = sqlx::query("DELETE FROM user_sessions WHERE expires_at <= ?1")
        .bind(&now_str)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    let revoked =
        sqlx::query("DELETE FROM user_sessions WHERE revoked_at IS NOT NULL AND revoked_at <= ?1")
            .bind(&revoked_cutoff)
            .execute(&mut *tx)
            .await?
            .rows_affected();
    tx.commit().await?;

    Ok(expired.saturating_add(revoked))
}
