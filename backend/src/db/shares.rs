use sqlx::{Sqlite, SqlitePool};

use super::utc_now_rfc3339;

/// Maximum total rows retained in `shares` (global watermark protection).
pub const MAX_SHARES_ROWS: i64 = 10_000;

/// Maximum total serialized JSON bytes retained in `shares` (128 MB global byte watermark).
pub const MAX_SHARES_TOTAL_BYTES: i64 = 128 * 1024 * 1024;

/// Purge expired `shares` rows (`expires_at <= now`) and enforce `MAX_SHARES_ROWS` + `MAX_SHARES_TOTAL_BYTES` watermarks.
pub async fn purge_expired_shares(pool: &SqlitePool) -> Result<u64, sqlx::Error> {
    purge_expired_shares_with_watermarks(pool, MAX_SHARES_ROWS, MAX_SHARES_TOTAL_BYTES).await
}

/// Enforce a global row watermark on `shares`, evicting oldest rows (`created_at ASC, rowid ASC`) first.
pub async fn enforce_shares_watermark(
    pool: &SqlitePool,
    max_rows: i64,
) -> Result<u64, sqlx::Error> {
    if max_rows <= 0 {
        return Ok(0);
    }
    let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM shares")
        .fetch_one(pool)
        .await?;
    if total <= max_rows {
        return Ok(0);
    }
    let excess = total - max_rows;
    let res = sqlx::query(
        r#"
        DELETE FROM shares
        WHERE code IN (
            SELECT code FROM shares
            ORDER BY created_at ASC, rowid ASC
            LIMIT ?1
        )
        "#,
    )
    .bind(excess)
    .execute(pool)
    .await?;
    Ok(res.rows_affected())
}

/// Enforce a global total-bytes watermark on `shares.size_bytes` using the covering index
/// `idx_shares_created_size(created_at, size_bytes)` (eliminating 128MB full-table blob scans),
/// evicting oldest rows (`created_at ASC, rowid ASC`) inside a single `BEGIN IMMEDIATE` transaction
/// until total bytes <= `max_total_bytes`.
pub async fn enforce_shares_byte_watermark(
    pool: &SqlitePool,
    max_total_bytes: i64,
) -> Result<u64, sqlx::Error> {
    if max_total_bytes <= 0 {
        return Ok(0);
    }

    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let mut total_bytes: i64 =
        sqlx::query_scalar("SELECT COALESCE(SUM(size_bytes), 0) FROM shares")
            .fetch_one(&mut *tx)
            .await?;
    if total_bytes <= max_total_bytes {
        tx.commit().await?;
        return Ok(0);
    }

    let mut removed_total = 0u64;
    while total_bytes > max_total_bytes {
        let oldest: Vec<(String, i64)> = sqlx::query_as(
            r#"
            SELECT code, size_bytes
            FROM shares
            ORDER BY created_at ASC, rowid ASC
            LIMIT 100
            "#,
        )
        .fetch_all(&mut *tx)
        .await?;
        if oldest.is_empty() {
            break;
        }

        let mut to_delete: Vec<String> = Vec::new();
        for (code, byte_len) in oldest {
            to_delete.push(code);
            total_bytes = total_bytes.saturating_sub(byte_len.max(0));
            if total_bytes <= max_total_bytes {
                break;
            }
        }

        let mut qb: sqlx::QueryBuilder<Sqlite> =
            sqlx::QueryBuilder::new("DELETE FROM shares WHERE code IN (");
        let mut separated = qb.separated(", ");
        for code in &to_delete {
            separated.push_bind(code);
        }
        separated.push_unseparated(")");
        let res = qb.build().execute(&mut *tx).await?;
        removed_total = removed_total.saturating_add(res.rows_affected());
        if res.rows_affected() == 0 {
            break;
        }
    }

    tx.commit().await?;
    Ok(removed_total)
}

/// Enforce both row-count and total-byte watermarks on `shares`.
pub async fn enforce_shares_watermarks(
    pool: &SqlitePool,
    max_rows: i64,
    max_total_bytes: i64,
) -> Result<u64, sqlx::Error> {
    let row_evicted = enforce_shares_watermark(pool, max_rows).await?;
    let byte_evicted = enforce_shares_byte_watermark(pool, max_total_bytes).await?;
    Ok(row_evicted.saturating_add(byte_evicted))
}

/// Purge expired `shares` rows strictly when `expires_at <= now`, then enforce `max_rows` watermark.
pub async fn purge_expired_shares_with_watermark(
    pool: &SqlitePool,
    max_rows: i64,
) -> Result<u64, sqlx::Error> {
    purge_expired_shares_with_watermarks(pool, max_rows, MAX_SHARES_TOTAL_BYTES).await
}

/// Purge expired `shares` rows strictly when `expires_at <= now`, then enforce row & byte watermarks.
pub async fn purge_expired_shares_with_watermarks(
    pool: &SqlitePool,
    max_rows: i64,
    max_total_bytes: i64,
) -> Result<u64, sqlx::Error> {
    let now_str = utc_now_rfc3339();
    let expired_res = sqlx::query("DELETE FROM shares WHERE expires_at <= ?1")
        .bind(now_str)
        .execute(pool)
        .await?;
    let wm_removed = enforce_shares_watermarks(pool, max_rows, max_total_bytes).await?;
    Ok(expired_res.rows_affected().saturating_add(wm_removed))
}

#[cfg(test)]
mod tests {
    use chrono::{Duration as ChronoDuration, Utc};

    use super::*;
    use crate::db::{
        cache_get, cache_get_allow_stale, format_utc_rfc3339, init_db, purge_expired_cache,
    };

    #[tokio::test]
    async fn test_shares_byte_watermark_evicts_oldest_entries() {
        let pool = init_db("sqlite::memory:").await.unwrap();
        let now = Utc::now();
        let expires = format_utc_rfc3339(now + ChronoDuration::hours(24));
        let payload = "x".repeat(100);
        let size_bytes = payload.len() as i64;

        for idx in 0..5 {
            let created = format_utc_rfc3339(now + ChronoDuration::seconds(idx));
            sqlx::query(
                "INSERT INTO shares (code, value_json, size_bytes, expires_at, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            )
            .bind(format!("CODE0{idx}"))
            .bind(&payload)
            .bind(size_bytes)
            .bind(&expires)
            .bind(&created)
            .execute(&pool)
            .await
            .unwrap();
        }

        let evicted = enforce_shares_byte_watermark(&pool, 250).await.unwrap();
        assert_eq!(evicted, 3);

        let remaining: Vec<String> =
            sqlx::query_scalar("SELECT code FROM shares ORDER BY created_at ASC")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(remaining, vec!["CODE03", "CODE04"]);
    }

    #[tokio::test]
    async fn test_purge_expired_cache_preserves_24h_stale_for_api_and_purges_shares_table() {
        let pool = init_db("sqlite::memory:").await.unwrap();
        let now = Utc::now();
        let now_str = format_utc_rfc3339(now);
        let one_hour_ago = format_utc_rfc3339(now - ChronoDuration::hours(1));
        let two_days_ago = format_utc_rfc3339(now - ChronoDuration::hours(48));

        // 1. Expired share in `shares` table (1h ago) -> MUST be purged strictly by `purge_expired_shares`
        sqlx::query(
            "INSERT INTO shares (code, value_json, size_bytes, expires_at, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
        )
        .bind("ABC234")
        .bind(r#"{"pages":[]}"#)
        .bind(12i64)
        .bind(&one_hour_ago)
        .bind(&now_str)
        .execute(&pool)
        .await
        .unwrap();

        // 2. Expired external API cache (1h ago, within 24h disaster window) -> MUST be retained for stale fallback
        sqlx::query(
            "INSERT INTO cache_entries (cache_key, value_json, expires_at, updated_at) VALUES (?1, ?2, ?3, ?4)",
        )
        .bind("hot:v1:github")
        .bind(r#"{"source":"github"}"#)
        .bind(&one_hour_ago)
        .bind(&now_str)
        .execute(&pool)
        .await
        .unwrap();

        // 3. Very old external API cache (48h ago, beyond 24h window) -> MUST be purged
        sqlx::query(
            "INSERT INTO cache_entries (cache_key, value_json, expires_at, updated_at) VALUES (?1, ?2, ?3, ?4)",
        )
        .bind("hot:v1:weibo")
        .bind(r#"{"source":"weibo"}"#)
        .bind(&two_days_ago)
        .bind(&now_str)
        .execute(&pool)
        .await
        .unwrap();

        let purged_cache = purge_expired_cache(&pool).await.unwrap();
        assert_eq!(purged_cache, 1, ">24h cache entry should be deleted");

        let purged_shares = purge_expired_shares(&pool).await.unwrap();
        assert_eq!(purged_shares, 1, "expired share row should be deleted");

        assert!(cache_get_allow_stale(&pool, "hot:v1:weibo").await.is_none());
        // Within 24h stale window: normal `cache_get` misses, `cache_get_allow_stale` hits!
        assert!(cache_get(&pool, "hot:v1:github").await.is_none());
        assert_eq!(
            cache_get_allow_stale(&pool, "hot:v1:github")
                .await
                .as_deref(),
            Some(r#"{"source":"github"}"#)
        );
    }
}
