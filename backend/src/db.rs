use std::{path::Path, str::FromStr, time::Duration};

use chrono::{Duration as ChronoDuration, Utc};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
    Row, SqlitePool,
};

const INIT_MIGRATION_SQL: &str = include_str!("../migrations/0001_init.sql");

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

    let max_connections = if database_url.contains(":memory:") { 1 } else { 10 };

    let pool = SqlitePoolOptions::new()
        .max_connections(max_connections)
        .connect_with(options)
        .await?;

    run_migrations(&pool).await?;

    Ok(pool)
}

/// Run the embedded initial SQLite migration and incremental column migrations idempotently.
pub async fn run_migrations(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    sqlx::raw_sql(INIT_MIGRATION_SQL).execute(pool).await?;
    ensure_users_token_version_column(pool).await?;
    Ok(())
}

/// Idempotently ensure `users.token_version` exists for existing databases created prior to P0-5.
async fn ensure_users_token_version_column(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    let rows = sqlx::query("PRAGMA table_info(users)")
        .fetch_all(pool)
        .await?;

    let has_token_version = rows.iter().any(|row| {
        row.try_get::<String, _>("name")
            .map(|name| name.eq_ignore_ascii_case("token_version"))
            .unwrap_or(false)
    });

    if !has_token_version {
        sqlx::query("ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0")
            .execute(pool)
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

/// Fetch a non-expired JSON entry from SQLite `cache_entries`.
pub async fn cache_get(pool: &SqlitePool, key: &str) -> Option<String> {
    let now = Utc::now().to_rfc3339();
    sqlx::query_scalar::<_, String>(
        "SELECT value_json FROM cache_entries WHERE cache_key = ?1 AND expires_at > ?2",
    )
    .bind(key)
    .bind(now)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten()
}

/// Fetch a JSON entry from SQLite `cache_entries` even if expired (used as emergency stale fallback when upstream APIs are down).
pub async fn cache_get_allow_stale(pool: &SqlitePool, key: &str) -> Option<String> {
    sqlx::query_scalar::<_, String>(
        "SELECT value_json FROM cache_entries WHERE cache_key = ?1",
    )
    .bind(key)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten()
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

    sqlx::query(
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
    .await?;

    Ok(())
}

/// Purge all expired entries from SQLite `cache_entries`.
pub async fn purge_expired_cache(pool: &SqlitePool) -> Result<u64, sqlx::Error> {
    let now = Utc::now().to_rfc3339();
    let res = sqlx::query("DELETE FROM cache_entries WHERE expires_at <= ?1")
        .bind(now)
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

        // Idempotent second migration call
        run_migrations(&pool).await.expect("second migration");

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

        run_migrations(&pool).await.expect("migrate legacy users table");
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
    }
}
