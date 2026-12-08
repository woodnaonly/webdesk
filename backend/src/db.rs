use std::{collections::HashSet, path::Path, str::FromStr, time::Duration};

use chrono::{Duration as ChronoDuration, Utc};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
    Row, Sqlite, SqlitePool, Transaction,
};

const INIT_MIGRATION_SQL: &str = include_str!("../migrations/0001_init.sql");
pub const MIGRATION_0001_INIT: &str = "0001_init";
pub const MIGRATION_0002_USERS_TOKEN_VERSION: &str = "0002_users_token_version";

/// Initialize the SQLite connection pool, ensure parent directory exists,
/// configure WAL mode, `synchronous = NORMAL`, and foreign key enforcement,
/// and run embedded schema migrations idempotently.
pub async fn init_db(database_url: &str) -> Result<SqlitePool, sqlx::Error> {
    ensure_sqlite_parent_dir(database_url)?;

    let options = SqliteConnectOptions::from_str(database_url)?
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5));

    let max_connections = if database_url.contains(":memory:") {
        1
    } else {
        10
    };

    let pool = SqlitePoolOptions::new()
        .max_connections(max_connections)
        .connect_with(options)
        .await?;

    run_migrations(&pool).await?;

    Ok(pool)
}

/// Run versioned SQLite schema migrations idempotently, tracking applied versions
/// in `_schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`
/// while remaining 100% compatible with legacy databases created before migration tracking.
pub async fn run_migrations(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS _schema_migrations (
            version    TEXT PRIMARY KEY,
            applied_at TEXT NOT NULL
        )
        "#,
    )
    .execute(&mut *tx)
    .await?;

    let applied_rows: Vec<String> = sqlx::query_scalar("SELECT version FROM _schema_migrations")
        .fetch_all(&mut *tx)
        .await?;
    let applied: HashSet<String> = applied_rows.into_iter().collect();

    if !applied.contains(MIGRATION_0001_INIT) {
        sqlx::raw_sql(INIT_MIGRATION_SQL).execute(&mut *tx).await?;
        record_migration_tx(&mut tx, MIGRATION_0001_INIT).await?;
    }

    if !applied.contains(MIGRATION_0002_USERS_TOKEN_VERSION) {
        ensure_users_token_version_column_tx(&mut tx).await?;
        record_migration_tx(&mut tx, MIGRATION_0002_USERS_TOKEN_VERSION).await?;
    }

    tx.commit().await?;
    Ok(())
}

async fn record_migration_tx(
    tx: &mut Transaction<'_, Sqlite>,
    version: &str,
) -> Result<(), sqlx::Error> {
    let applied_at = Utc::now().to_rfc3339();
    sqlx::query("INSERT OR IGNORE INTO _schema_migrations (version, applied_at) VALUES (?1, ?2)")
        .bind(version)
        .bind(applied_at)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Return ordered `(version, applied_at)` rows from `_schema_migrations`.
pub async fn list_applied_migrations(
    pool: &SqlitePool,
) -> Result<Vec<(String, String)>, sqlx::Error> {
    sqlx::query_as("SELECT version, applied_at FROM _schema_migrations ORDER BY version ASC")
        .fetch_all(pool)
        .await
}

/// Idempotently ensure `users.token_version` exists for existing databases created prior to P0-5.
async fn ensure_users_token_version_column_tx(
    tx: &mut Transaction<'_, Sqlite>,
) -> Result<(), sqlx::Error> {
    let rows = sqlx::query("PRAGMA table_info(users)")
        .fetch_all(&mut **tx)
        .await?;

    let has_token_version = rows.iter().any(|row| {
        row.try_get::<String, _>("name")
            .map(|name| name.eq_ignore_ascii_case("token_version"))
            .unwrap_or(false)
    });

    if !has_token_version {
        sqlx::query("ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0")
            .execute(&mut **tx)
            .await?;
        tracing::info!("Added missing column users.token_version via ALTER TABLE");
    }

    Ok(())
}

/// Ensure parent directory exists for file-backed SQLite URLs (supports `sqlite://` and `sqlite:`).
fn ensure_sqlite_parent_dir(database_url: &str) -> Result<(), sqlx::Error> {
    let trimmed = database_url.trim();
    if trimmed == ":memory:" || trimmed.contains(":memory:") {
        return Ok(());
    }

    let without_scheme = trimmed
        .strip_prefix("sqlite://")
        .or_else(|| trimmed.strip_prefix("sqlite:"))
        .unwrap_or(trimmed);

    let path_part = without_scheme.split('?').next().unwrap_or("");
    if path_part.is_empty() || path_part == ":memory:" {
        return Ok(());
    }

    let path = Path::new(path_part);
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(sqlx::Error::Io)?;
        }
    }

    Ok(())
}

/// Fetch a non-expired JSON entry and its remaining valid TTL in seconds (`>= 1`) from SQLite `cache_entries`.
pub async fn cache_get_with_ttl(pool: &SqlitePool, key: &str) -> Option<(String, u64)> {
    let now = Utc::now();
    let now_str = now.to_rfc3339();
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
    let expires_at = (now + ChronoDuration::seconds(ttl_secs.max(1))).to_rfc3339();
    let updated_at = now.to_rfc3339();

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

pub const STALE_CACHE_RETENTION_SECS: i64 = 86_400; // Keep expired upstream API caches for 24h for stale-if-error disaster recovery

/// Purge expired entries from SQLite `cache_entries`:
/// - `share:v1:%` entries are purged strictly when `expires_at <= now`.
/// - General upstream API cache entries are physically deleted only when `expires_at <= now - 86400s`,
///   preserving up to 24 hours of stale fallback data for `cache_get_allow_stale`.
pub async fn purge_expired_cache(pool: &SqlitePool) -> Result<u64, sqlx::Error> {
    let now = Utc::now();
    let now_str = now.to_rfc3339();
    let stale_cutoff_str = (now - ChronoDuration::seconds(STALE_CACHE_RETENTION_SECS)).to_rfc3339();

    let res = sqlx::query(
        r#"
        DELETE FROM cache_entries
        WHERE (cache_key LIKE 'share:v1:%' AND expires_at <= ?1)
           OR (cache_key NOT LIKE 'share:v1:%' AND expires_at <= ?2)
        "#,
    )
    .bind(now_str)
    .bind(stale_cutoff_str)
    .execute(pool)
    .await?;
    Ok(res.rows_affected())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_init_in_memory_db_and_tables() {
        let pool = init_db("sqlite::memory:").await.expect("init memory db");
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN (
                'users', 'user_configs', 'config_backups', 'directory_categories',
                'directory_links', 'wallpapers', 'wallpaper_favorites', 'uploads',
                'ai_user_settings', 'cache_entries'
            )",
        )
        .fetch_one(&pool)
        .await
        .expect("query tables");
        assert_eq!(count, 10);

        // Verify `_schema_migrations` records applied versions and preserves `applied_at` on re-run
        let migrations_first = list_applied_migrations(&pool)
            .await
            .expect("list migrations");
        assert_eq!(migrations_first.len(), 2);
        assert_eq!(migrations_first[0].0, MIGRATION_0001_INIT);
        assert_eq!(migrations_first[1].0, MIGRATION_0002_USERS_TOKEN_VERSION);

        // Idempotent second migration call
        run_migrations(&pool).await.expect("second migration");
        let migrations_second = list_applied_migrations(&pool)
            .await
            .expect("list migrations after re-run");
        assert_eq!(migrations_first, migrations_second);

        // Verify PRAGMA synchronous = NORMAL (1)
        let sync_mode: i64 = sqlx::query_scalar("PRAGMA synchronous")
            .fetch_one(&pool)
            .await
            .expect("query synchronous");
        assert_eq!(sync_mode, 1);

        // Cache helper & purge smoke test
        cache_set(&pool, "k1", r#"{"ok":true}"#, 60)
            .await
            .expect("cache_set");
        let val = cache_get(&pool, "k1").await;
        assert_eq!(val.as_deref(), Some(r#"{"ok":true}"#));

        // Insert already-expired row and verify purge_expired_cache removes it
        sqlx::query(
            "INSERT INTO cache_entries (cache_key, value_json, expires_at, updated_at) VALUES ('expired', '{}', '2000-01-01T00:00:00Z', '2000-01-01T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let purged = purge_expired_cache(&pool).await.unwrap();
        assert_eq!(purged, 1);
    }

    #[tokio::test]
    async fn test_legacy_users_table_alter_adds_token_version() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query(
            r#"
            CREATE TABLE users (
                id            TEXT PRIMARY KEY,
                username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
                email         TEXT UNIQUE COLLATE NOCASE,
                password_hash TEXT NOT NULL,
                nickname      TEXT NOT NULL,
                avatar        TEXT,
                created_at    TEXT NOT NULL,
                updated_at    TEXT NOT NULL
            )
            "#,
        )
        .execute(&pool)
        .await
        .unwrap();

        run_migrations(&pool)
            .await
            .expect("migrate legacy users table");
        run_migrations(&pool).await.expect("idempotent re-run");

        let rows = sqlx::query("PRAGMA table_info(users)")
            .fetch_all(&pool)
            .await
            .unwrap();
        assert!(rows.iter().any(|r| {
            r.try_get::<String, _>("name")
                .map(|n| n == "token_version")
                .unwrap_or(false)
        }));

        let applied = list_applied_migrations(&pool).await.unwrap();
        assert_eq!(applied.len(), 2);
        assert_eq!(applied[0].0, MIGRATION_0001_INIT);
        assert_eq!(applied[1].0, MIGRATION_0002_USERS_TOKEN_VERSION);
    }

    #[tokio::test]
    async fn test_purge_expired_cache_preserves_24h_stale_for_api_but_purges_shares_strictly() {
        let pool = init_db("sqlite::memory:").await.unwrap();
        let now = Utc::now();
        let now_str = now.to_rfc3339();
        let one_hour_ago = (now - ChronoDuration::hours(1)).to_rfc3339();
        let two_days_ago = (now - ChronoDuration::hours(48)).to_rfc3339();

        // 1. Expired share (1h ago) -> MUST be purged immediately
        sqlx::query(
            "INSERT INTO cache_entries (cache_key, value_json, expires_at, updated_at) VALUES (?1, ?2, ?3, ?4)",
        )
        .bind("share:v1:ABC234")
        .bind(r#"{"pages":[]}"#)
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

        let purged = purge_expired_cache(&pool).await.unwrap();
        assert_eq!(purged, 2, "expired share and >24h cache should be deleted");

        assert!(cache_get_allow_stale(&pool, "share:v1:ABC234")
            .await
            .is_none());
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
