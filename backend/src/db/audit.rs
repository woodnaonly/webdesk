use chrono::{Duration as ChronoDuration, Utc};
use sqlx::{Sqlite, SqlitePool, Transaction};
use uuid::Uuid;

use super::{format_utc_rfc3339, utc_now_rfc3339};

/// Retain admin audit logs for 90 days by default.
pub const AUDIT_LOG_RETENTION_DAYS: i64 = 90;

/// Maximum rows retained in `admin_audit_logs` during periodic cleanup.
pub const MAX_AUDIT_LOG_ROWS: i64 = 50_000;

#[derive(Debug, Clone, Copy)]
pub struct NewAuditLog<'a> {
    pub actor_user_id: &'a str,
    pub actor_username: &'a str,
    pub action: &'a str,
    pub target_type: &'a str,
    pub target_id: &'a str,
    pub detail_json: &'a str,
    pub client_ip: &'a str,
    pub request_id: &'a str,
}

pub async fn insert_audit_log_tx(
    tx: &mut Transaction<'_, Sqlite>,
    entry: &NewAuditLog<'_>,
) -> Result<String, sqlx::Error> {
    let id = Uuid::new_v4().to_string();
    let created_at = utc_now_rfc3339();
    sqlx::query(
        r#"
        INSERT INTO admin_audit_logs
            (id, actor_user_id, actor_username, action, target_type, target_id, detail_json, client_ip, request_id, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
        "#,
    )
    .bind(&id)
    .bind(entry.actor_user_id)
    .bind(entry.actor_username)
    .bind(entry.action)
    .bind(entry.target_type)
    .bind(entry.target_id)
    .bind(entry.detail_json)
    .bind(entry.client_ip)
    .bind(entry.request_id)
    .bind(&created_at)
    .execute(&mut **tx)
    .await?;
    Ok(id)
}

pub async fn insert_audit_log(
    pool: &SqlitePool,
    entry: &NewAuditLog<'_>,
) -> Result<String, sqlx::Error> {
    let id = Uuid::new_v4().to_string();
    let created_at = utc_now_rfc3339();
    sqlx::query(
        r#"
        INSERT INTO admin_audit_logs
            (id, actor_user_id, actor_username, action, target_type, target_id, detail_json, client_ip, request_id, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
        "#,
    )
    .bind(&id)
    .bind(entry.actor_user_id)
    .bind(entry.actor_username)
    .bind(entry.action)
    .bind(entry.target_type)
    .bind(entry.target_id)
    .bind(entry.detail_json)
    .bind(entry.client_ip)
    .bind(entry.request_id)
    .bind(&created_at)
    .execute(pool)
    .await?;
    Ok(id)
}

/// Purge admin audit logs older than `AUDIT_LOG_RETENTION_DAYS` and enforce `MAX_AUDIT_LOG_ROWS` watermark.
pub async fn purge_old_audit_logs(pool: &SqlitePool) -> Result<u64, sqlx::Error> {
    let cutoff = format_utc_rfc3339(Utc::now() - ChronoDuration::days(AUDIT_LOG_RETENTION_DAYS));
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;

    let mut removed = sqlx::query("DELETE FROM admin_audit_logs WHERE created_at <= ?1")
        .bind(&cutoff)
        .execute(&mut *tx)
        .await?
        .rows_affected();

    let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM admin_audit_logs")
        .fetch_one(&mut *tx)
        .await?;

    if total > MAX_AUDIT_LOG_ROWS {
        let excess = total - MAX_AUDIT_LOG_ROWS;
        let wm = sqlx::query(
            r#"
            DELETE FROM admin_audit_logs
            WHERE id IN (
                SELECT id FROM admin_audit_logs
                ORDER BY created_at ASC, rowid ASC
                LIMIT ?1
            )
            "#,
        )
        .bind(excess)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        removed = removed.saturating_add(wm);
    }

    tx.commit().await?;
    Ok(removed)
}
