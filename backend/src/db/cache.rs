use chrono::{Duration as ChronoDuration, Utc};
use sqlx::SqlitePool;

use super::format_utc_rfc3339;

/// Maximum total rows retained in `cache_entries` after periodic cleanup (watermark protection).
pub const MAX_CACHE_ENTRIES_ROWS: i64 = 10_000;

/// Keep expired upstream API caches for 24h for stale-if-error disaster recovery.
pub const STALE_CACHE_RETENTION_SECS: i64 = 86_400;

/// Fetch a non-expired JSON entry and its remaining valid TTL in seconds (`>= 1`) from SQLite `cache_entries`.
pub async fn cache_get_with_ttl(pool: &SqlitePool, key: &str) -> Option<(String, u64)> {
    let now = Utc::now();
    let now_str = format_utc_rfc3339(now);
    match sqlx::query_as::<_, (String, String)>(
        "SELECT value_json, expires_at FROM cache_entries WHERE cache_key = ?1 AND expires_at > ?2",
    )
    .bind(key)
    .bind(&now_str)
    .fetch_optional(pool)
    .await
    {
        Ok(Some((value_json, expires_at_str))) => {
            let remaining_secs = chrono::DateTime::parse_from_rfc3339(&expires_at_str)
                .ok()
                .map(|exp| {
                    let diff_ms = (exp.with_timezone(&Utc) - now).num_milliseconds();
                    if diff_ms <= 0 {
                        0
                    } else {
                        ((diff_ms + 999) / 1000) as u64
                    }
                })?;
            if remaining_secs == 0 {
                None
            } else {
                Some((value_json, remaining_secs))
            }
        }
        Ok(None) => None,
        Err(err) => {
            tracing::warn!(
                cache_key = %key,
                error = %err,
                "Failed to read cache entry from SQLite cache_entries"
            );
            None
        }
    }
}

/// Fetch a non-expired JSON entry from SQLite `cache_entries`.
pub async fn cache_get(pool: &SqlitePool, key: &str) -> Option<String> {
    cache_get_with_ttl(pool, key).await.map(|(val, _)| val)
}

/// Fetch a JSON entry from SQLite `cache_entries` even if expired (used as emergency stale fallback when upstream APIs are down).
pub async fn cache_get_allow_stale(pool: &SqlitePool, key: &str) -> Option<String> {
    match sqlx::query_scalar::<_, String>(
        "SELECT value_json FROM cache_entries WHERE cache_key = ?1",
    )
    .bind(key)
    .fetch_optional(pool)
    .await
    {
        Ok(val) => val,
        Err(err) => {
            tracing::warn!(
                cache_key = %key,
                error = %err,
                "Failed to read stale cache entry from SQLite cache_entries"
            );
            None
        }
    }
}

/// Upsert a JSON entry into SQLite `cache_entries` with TTL in seconds.
pub async fn cache_set(
    pool: &SqlitePool,
    key: &str,
    value_json: &str,
    ttl_secs: i64,
) -> Result<(), sqlx::Error> {
    let now = Utc::now();
    let expires_at = format_utc_rfc3339(now + ChronoDuration::seconds(ttl_secs.max(1)));
    let updated_at = format_utc_rfc3339(now);

    if let Err(err) = sqlx::query(
        r#"
        INSERT INTO cache_entries (cache_key, value_json, expires_at, updated_at)
        VALUES (?1, ?2, ?3, ?4)
        ON CONFLICT(cache_key) DO UPDATE SET
            value_json = excluded.value_json,
            expires_at = excluded.expires_at,
            updated_at = excluded.updated_at
        "#,
    )
    .bind(key)
    .bind(value_json)
    .bind(expires_at)
    .bind(updated_at)
    .execute(pool)
    .await
    {
        tracing::warn!(
            cache_key = %key,
            error = %err,
            "Failed to write cache entry into SQLite cache_entries"
        );
        return Err(err);
    }

    Ok(())
}

/// Purge expired entries from SQLite `cache_entries` and enforce `MAX_CACHE_ENTRIES_ROWS` watermark protection.
pub async fn purge_expired_cache(pool: &SqlitePool) -> Result<u64, sqlx::Error> {
    purge_expired_cache_with_watermark(pool, MAX_CACHE_ENTRIES_ROWS).await
}

/// Purge expired entries from `cache_entries` (retaining 24h stale window for API fallback)
/// and evict oldest rows whenever total count exceeds `max_rows`.
/// Uses `idx_cache_entries_expires` directly with a single range predicate.
pub async fn purge_expired_cache_with_watermark(
    pool: &SqlitePool,
    max_rows: i64,
) -> Result<u64, sqlx::Error> {
    let now = Utc::now();
    let stale_cutoff_str =
        format_utc_rfc3339(now - ChronoDuration::seconds(STALE_CACHE_RETENTION_SECS));

    let api_res = sqlx::query("DELETE FROM cache_entries WHERE expires_at <= ?1")
        .bind(&stale_cutoff_str)
        .execute(pool)
        .await?;

    let mut removed = api_res.rows_affected();

    // Watermark protection: cap total `cache_entries` row count by evicting oldest `updated_at` rows
    if max_rows > 0 {
        let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cache_entries")
            .fetch_one(pool)
            .await?;
        if total > max_rows {
            let excess = total - max_rows;
            let wm_res = sqlx::query(
                r#"
                DELETE FROM cache_entries
                WHERE cache_key IN (
                    SELECT cache_key FROM cache_entries
                    ORDER BY updated_at ASC
                    LIMIT ?1
                )
                "#,
            )
            .bind(excess)
            .execute(pool)
            .await?;
            removed = removed.saturating_add(wm_res.rows_affected());
        }
    }

    Ok(removed)
}
