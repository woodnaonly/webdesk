use std::{path::Path, str::FromStr, time::Duration};

use chrono::{Duration as ChronoDuration, Utc};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions},
    SqlitePool,
};

const INIT_MIGRATION_SQL: &str = include_str!("../migrations/0001_init.sql");

/// Initialize the SQLite connection pool, ensure parent directory exists,
/// configure WAL mode and foreign key enforcement, and run embedded schema migrations idempotently.
pub async fn init_db(database_url: &str) -> Result<SqlitePool, sqlx::Error> {
    ensure_sqlite_parent_dir(database_url)?;

    let options = SqliteConnectOptions::from_str(database_url)?
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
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

/// Run the embedded initial SQLite migration idempotently.
pub async fn run_migrations(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    sqlx::raw_sql(INIT_MIGRATION_SQL).execute(pool).await?;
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

        // Cache helper smoke test
        cache_set(&pool, "k1", r#"{"ok":true}"#, 60)
            .await
            .expect("cache_set");
        let val = cache_get(&pool, "k1").await;
        assert_eq!(val.as_deref(), Some(r#"{"ok":true}"#));
    }
}
