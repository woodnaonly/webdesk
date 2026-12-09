use std::{path::PathBuf, str::FromStr, time::Duration};

use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
    SqlitePool,
};

use super::migrations::run_migrations;

/// Default connection-pool acquire timeout for SQLite pools (avoids 30s default stall).
pub const SQLITE_POOL_ACQUIRE_TIMEOUT: Duration = Duration::from_secs(8);

/// Bound SQLite WAL journal file growth to 64 MB.
pub const SQLITE_JOURNAL_SIZE_LIMIT_BYTES: i64 = 64 * 1024 * 1024;

/// Return `true` when `database_url` points to an in-memory SQLite database
/// (`:memory:` or URI query parameter `?mode=memory` / `&mode=memory`).
pub fn is_sqlite_memory_url(database_url: &str) -> bool {
    let trimmed = database_url.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains(":memory:") {
        return true;
    }
    if let Some((_, query)) = lower.split_once('?') {
        return query.split('&').any(|param| param.trim() == "mode=memory");
    }
    false
}

/// Extract the filesystem path from a SQLite `DATABASE_URL`, returning `None` for in-memory URLs
/// (`:memory:`, `?mode=memory`, `&mode=memory`). Handles `sqlite://`, `sqlite:`, `file://`, `file:`,
/// and RFC 8089 Windows file URI drive prefixes (`/C:/...` -> `C:/...`).
pub fn resolve_sqlite_file_path(database_url: &str) -> Option<PathBuf> {
    let trimmed = database_url.trim();
    if trimmed.is_empty() || is_sqlite_memory_url(trimmed) {
        return None;
    }

    let without_scheme = trimmed
        .strip_prefix("sqlite://")
        .or_else(|| trimmed.strip_prefix("sqlite:"))
        .unwrap_or(trimmed);

    let (raw_path, _) = without_scheme
        .split_once('?')
        .unwrap_or((without_scheme, ""));

    let mut path_str = if let Some(rest) = raw_path.strip_prefix("file://") {
        if let Some(after_local) = rest.strip_prefix("localhost/") {
            format!("/{after_local}")
        } else {
            rest.to_string()
        }
    } else if let Some(rest) = raw_path.strip_prefix("file:") {
        rest.to_string()
    } else {
        raw_path.to_string()
    };

    path_str = path_str.trim().to_string();
    if path_str.is_empty() || path_str.eq_ignore_ascii_case(":memory:") {
        return None;
    }

    let bytes = path_str.as_bytes();
    if bytes.len() >= 4
        && bytes[0] == b'/'
        && bytes[1].is_ascii_alphabetic()
        && bytes[2] == b':'
        && (bytes[3] == b'/' || bytes[3] == b'\\')
    {
        path_str.remove(0);
    }

    Some(PathBuf::from(path_str))
}

fn write_sqlite_options(database_url: &str) -> Result<SqliteConnectOptions, sqlx::Error> {
    Ok(SqliteConnectOptions::from_str(database_url)?
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5))
        .pragma("temp_store", "MEMORY")
        .pragma("cache_size", "-16000")
        .pragma("journal_size_limit", "67108864"))
}

fn read_sqlite_options(database_url: &str) -> Result<SqliteConnectOptions, sqlx::Error> {
    // Read-only connections skip write-side PRAGMAs (`journal_mode`, `synchronous`) to avoid
    // read-only lock contention or errors when opening connections against WAL databases.
    // Cap per-reader cache to 4MB (8 readers * 4MB = 32MB max) to stay comfortably within container RAM limits.
    Ok(SqliteConnectOptions::from_str(database_url)?
        .create_if_missing(false)
        .read_only(true)
        .busy_timeout(Duration::from_secs(5))
        .pragma("temp_store", "MEMORY")
        .pragma("cache_size", "-4000"))
}

/// Ensure parent directory exists for file-backed SQLite URLs (supports `sqlite://`, `sqlite:`, `file://`, and `sqlite:file:`).
fn ensure_sqlite_parent_dir(database_url: &str) -> Result<(), sqlx::Error> {
    let Some(path) = resolve_sqlite_file_path(database_url) else {
        return Ok(());
    };

    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(sqlx::Error::Io)?;
        }
    }

    Ok(())
}

/// Initialize separate SQLite single-writer (`max=1`) and read-only (`max=8`) connection pools for file-backed DBs
/// (reusing a single connection pool for `:memory:` / `mode=memory` SQLite databases with `idle_timeout` / `max_lifetime` disabled).
pub async fn init_db_pools(database_url: &str) -> Result<(SqlitePool, SqlitePool), sqlx::Error> {
    ensure_sqlite_parent_dir(database_url)?;

    let is_memory = is_sqlite_memory_url(database_url);
    let write_options = write_sqlite_options(database_url)?;
    let mut write_pool_opts = SqlitePoolOptions::new()
        .max_connections(1)
        .acquire_timeout(SQLITE_POOL_ACQUIRE_TIMEOUT);
    if is_memory {
        write_pool_opts = write_pool_opts.idle_timeout(None).max_lifetime(None);
    }
    let write_pool = write_pool_opts.connect_with(write_options).await?;

    run_migrations(&write_pool).await?;

    if is_memory {
        return Ok((write_pool.clone(), write_pool));
    }

    let read_options = read_sqlite_options(database_url)?;
    let read_pool = SqlitePoolOptions::new()
        .max_connections(8)
        .acquire_timeout(SQLITE_POOL_ACQUIRE_TIMEOUT)
        .connect_with(read_options)
        .await?;

    Ok((write_pool, read_pool))
}

/// Initialize the SQLite connection pool, ensure parent directory exists,
/// configure WAL mode, `synchronous = NORMAL`, `temp_store = MEMORY`, `cache_size = -16000`,
/// `journal_size_limit = 67108864`, foreign key enforcement, and run embedded schema migrations idempotently.
pub async fn init_db(database_url: &str) -> Result<SqlitePool, sqlx::Error> {
    let (write_pool, _) = init_db_pools(database_url).await?;
    Ok(write_pool)
}

/// Run SQLite `PRAGMA optimize` to keep query planner statistics fresh (safe on periodic tick & shutdown).
pub async fn optimize_db(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    if pool.is_closed() {
        return Ok(());
    }
    sqlx::query("PRAGMA optimize").execute(pool).await?;
    Ok(())
}

/// Run non-blocking `PRAGMA wal_checkpoint(PASSIVE)` to bound WAL file growth without stalling readers/writers.
pub async fn wal_checkpoint_passive(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    if pool.is_closed() {
        return Ok(());
    }
    sqlx::query("PRAGMA wal_checkpoint(PASSIVE)")
        .execute(pool)
        .await?;
    Ok(())
}

/// Run `PRAGMA wal_checkpoint(TRUNCATE)` during graceful shutdown (after `read_db` is closed)
/// to flush WAL frames into the main DB file and truncate the WAL cleanly.
pub async fn wal_checkpoint_truncate(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    if pool.is_closed() {
        return Ok(());
    }
    sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
        .execute(pool)
        .await?;
    Ok(())
}

/// Real SQLite write-lock probe (`BEGIN IMMEDIATE; ROLLBACK`) verifying the DB is writable
/// without generating WAL write frames or mutating application tables.
pub async fn probe_db_writable(pool: &SqlitePool) -> bool {
    if pool.is_closed() {
        return false;
    }
    match pool.begin_with("BEGIN IMMEDIATE").await {
        Ok(tx) => tx.rollback().await.is_ok(),
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ensure_sqlite_parent_dir_handles_file_prefix() {
        let dir = std::env::temp_dir().join(format!(
            "webdesk-sqlite-file-prefix-{}",
            uuid::Uuid::new_v4()
        ));
        let db_file = dir.join("nested").join("webdesk.db");
        let url = format!("sqlite:file:{}?mode=rwc", db_file.display());
        ensure_sqlite_parent_dir(&url).expect("create parent dir for sqlite:file: URL");
        assert!(db_file.parent().unwrap().is_dir());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
