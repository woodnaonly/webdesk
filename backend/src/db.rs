use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    str::FromStr,
    time::{Duration, SystemTime},
};

use chrono::{DateTime, Duration as ChronoDuration, SecondsFormat, Utc};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
    Row, Sqlite, SqlitePool, Transaction,
};

const INIT_MIGRATION_SQL: &str = include_str!("../migrations/0001_init.sql");
const SHARES_AND_INDEXES_MIGRATION_SQL: &str =
    include_str!("../migrations/0003_shares_and_indexes.sql");
const CACHE_AND_INDEX_CLEANUP_MIGRATION_SQL: &str =
    include_str!("../migrations/0004_cache_and_index_cleanup.sql");
const DROP_AI_CONFIGS_MIGRATION_SQL: &str = include_str!("../migrations/0005_drop_ai_configs.sql");
pub const MIGRATION_0001_INIT: &str = "0001_init";
pub const MIGRATION_0002_USERS_TOKEN_VERSION: &str = "0002_users_token_version";
pub const MIGRATION_0003_SHARES_AND_INDEXES: &str = "0003_shares_and_indexes";
pub const MIGRATION_0004_CACHE_AND_INDEX_CLEANUP: &str = "0004_cache_and_index_cleanup";
pub const MIGRATION_0005_DROP_AI_CONFIGS: &str = "0005_drop_ai_configs";

/// Maximum total rows retained in `cache_entries` after periodic cleanup (watermark protection).
pub const MAX_CACHE_ENTRIES_ROWS: i64 = 10_000;
/// Maximum total rows retained in `shares` (global watermark protection).
pub const MAX_SHARES_ROWS: i64 = 10_000;
/// Maximum total serialized JSON bytes retained in `shares` (128 MB global byte watermark).
pub const MAX_SHARES_TOTAL_BYTES: i64 = 128 * 1024 * 1024;

/// Format a UTC timestamp as fixed-width RFC 3339 with millisecond precision (`YYYY-MM-DDTHH:MM:SS.mmmZ`)
/// so lexicographical SQLite `TEXT` comparisons (`<=`, `>`, `ORDER BY`) are always exact and unambiguous.
pub fn format_utc_rfc3339(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// Return current UTC time formatted as fixed-width RFC 3339 milliseconds (`Z`).
pub fn utc_now_rfc3339() -> String {
    format_utc_rfc3339(Utc::now())
}

fn write_sqlite_options(database_url: &str) -> Result<SqliteConnectOptions, sqlx::Error> {
    Ok(SqliteConnectOptions::from_str(database_url)?
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5))
        .pragma("temp_store", "MEMORY")
        .pragma("cache_size", "-16000"))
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

/// Default connection-pool acquire timeout for SQLite pools (avoids 30s default stall).
pub const SQLITE_POOL_ACQUIRE_TIMEOUT: Duration = Duration::from_secs(8);

/// Initialize separate SQLite single-writer (`max=1`) and read-only (`max=8`) connection pools for file-backed DBs
/// (reusing a single connection pool for `:memory:` SQLite databases with `idle_timeout` / `max_lifetime` disabled).
pub async fn init_db_pools(database_url: &str) -> Result<(SqlitePool, SqlitePool), sqlx::Error> {
    ensure_sqlite_parent_dir(database_url)?;

    let is_memory = database_url.contains(":memory:");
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

/// Initialize the SQLite connection pool, ensure parent directory exists,
/// configure WAL mode, `synchronous = NORMAL`, `temp_store = MEMORY`, `cache_size = -16000`,
/// foreign key enforcement, and run embedded schema migrations idempotently.
pub async fn init_db(database_url: &str) -> Result<SqlitePool, sqlx::Error> {
    let (write_pool, _) = init_db_pools(database_url).await?;
    Ok(write_pool)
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

    if !applied.contains(MIGRATION_0003_SHARES_AND_INDEXES) {
        sqlx::raw_sql(SHARES_AND_INDEXES_MIGRATION_SQL)
            .execute(&mut *tx)
            .await?;
        record_migration_tx(&mut tx, MIGRATION_0003_SHARES_AND_INDEXES).await?;
    }

    if !applied.contains(MIGRATION_0004_CACHE_AND_INDEX_CLEANUP) {
        sqlx::raw_sql(CACHE_AND_INDEX_CLEANUP_MIGRATION_SQL)
            .execute(&mut *tx)
            .await?;
        record_migration_tx(&mut tx, MIGRATION_0004_CACHE_AND_INDEX_CLEANUP).await?;
    }

    if !applied.contains(MIGRATION_0005_DROP_AI_CONFIGS) {
        sqlx::raw_sql(DROP_AI_CONFIGS_MIGRATION_SQL)
            .execute(&mut *tx)
            .await?;
        record_migration_tx(&mut tx, MIGRATION_0005_DROP_AI_CONFIGS).await?;
    }

    tx.commit().await?;
    Ok(())
}

async fn record_migration_tx(
    tx: &mut Transaction<'_, Sqlite>,
    version: &str,
) -> Result<(), sqlx::Error> {
    let applied_at = utc_now_rfc3339();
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

pub const STALE_CACHE_RETENTION_SECS: i64 = 86_400; // Keep expired upstream API caches for 24h for stale-if-error disaster recovery

/// Purge expired entries from SQLite `cache_entries` and `shares`, plus enforce
/// `MAX_CACHE_ENTRIES_ROWS` total-row watermark protection on `cache_entries`.
pub async fn purge_expired_cache(pool: &SqlitePool) -> Result<u64, sqlx::Error> {
    purge_expired_cache_with_watermark(pool, MAX_CACHE_ENTRIES_ROWS).await
}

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

/// Enforce a global total-bytes watermark on `shares.value_json`, evicting oldest rows
/// (`created_at ASC, rowid ASC`) in bounded batches until total bytes <= `max_total_bytes`.
pub async fn enforce_shares_byte_watermark(
    pool: &SqlitePool,
    max_total_bytes: i64,
) -> Result<u64, sqlx::Error> {
    if max_total_bytes <= 0 {
        return Ok(0);
    }
    let mut total_bytes: i64 =
        sqlx::query_scalar("SELECT COALESCE(SUM(LENGTH(CAST(value_json AS BLOB))), 0) FROM shares")
            .fetch_one(pool)
            .await?;
    if total_bytes <= max_total_bytes {
        return Ok(0);
    }

    let mut removed_total = 0u64;
    while total_bytes > max_total_bytes {
        let oldest: Vec<(String, i64)> = sqlx::query_as(
            r#"
            SELECT code, LENGTH(CAST(value_json AS BLOB)) AS byte_len
            FROM shares
            ORDER BY created_at ASC, rowid ASC
            LIMIT 100
            "#,
        )
        .fetch_all(pool)
        .await?;
        if oldest.is_empty() {
            break;
        }

        let mut to_delete: Vec<String> = Vec::new();
        for (code, byte_len) in oldest {
            to_delete.push(code);
            total_bytes = total_bytes.saturating_sub(byte_len);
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
        let res = qb.build().execute(pool).await?;
        removed_total = removed_total.saturating_add(res.rows_affected());
        if res.rows_affected() == 0 {
            break;
        }
    }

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

/// Maximum age for stale `.tmp-*` upload staging files before periodic cleanup deletes them.
pub const ORPHAN_TMP_MAX_AGE: Duration = Duration::from_secs(3600);

/// Sibling staging directory outside `upload_dir` so `ServeDir` never exposes `.tmp-*` files
/// while remaining on the same filesystem/volume for atomic `rename`.
pub fn upload_temp_dir(upload_dir: &Path) -> PathBuf {
    let dir_name = upload_dir
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .unwrap_or("uploads");
    let tmp_name = format!(".{dir_name}_tmp");
    match upload_dir.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join(tmp_name),
        _ => PathBuf::from(tmp_name),
    }
}

/// Remove orphaned `.tmp-*` staging files in `dir` whose last modification time is older than `max_age`.
pub async fn cleanup_stale_tmp_files(dir: &Path, max_age: Duration) -> u64 {
    let mut entries = match tokio::fs::read_dir(dir).await {
        Ok(entries) => entries,
        Err(err) => {
            if err.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(
                    error = %err,
                    dir = %dir.display(),
                    "Failed to scan directory for stale .tmp-* upload files"
                );
            }
            return 0;
        }
    };

    let now = SystemTime::now();
    let mut removed = 0u64;

    loop {
        let entry = match entries.next_entry().await {
            Ok(Some(e)) => e,
            Ok(None) => break,
            Err(err) => {
                tracing::warn!(
                    error = %err,
                    dir = %dir.display(),
                    "Failed to read directory entry while cleaning stale .tmp-* files"
                );
                break;
            }
        };

        let file_name = entry.file_name();
        let Some(name_str) = file_name.to_str() else {
            continue;
        };
        if !name_str.starts_with(".tmp-") && !name_str.starts_with(".write-probe-") {
            continue;
        }

        let path = entry.path();
        let meta = match entry.metadata().await {
            Ok(m) => m,
            Err(_) => continue,
        };
        if !meta.is_file() {
            continue;
        }

        let is_stale = if max_age.is_zero() {
            true
        } else {
            meta.modified()
                .ok()
                .and_then(|m| now.duration_since(m).ok())
                .is_some_and(|age| age >= max_age)
        };

        if !is_stale {
            continue;
        }

        match tokio::fs::remove_file(&path).await {
            Ok(()) => {
                removed = removed.saturating_add(1);
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => {
                tracing::warn!(
                    error = %err,
                    path = %path.display(),
                    "Failed to remove stale .tmp-* upload file"
                );
            }
        }
    }

    removed
}

/// Reconcile physical files inside `upload_dir` whose modification time is older than `max_age`
/// against `uploads.filename` in SQLite, removing unreferenced physical orphan files safely.
pub async fn cleanup_unreferenced_upload_files(
    pool: &SqlitePool,
    upload_dir: &Path,
    max_age: Duration,
) -> Result<u64, sqlx::Error> {
    let mut entries = match tokio::fs::read_dir(upload_dir).await {
        Ok(entries) => entries,
        Err(err) => {
            if err.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(
                    error = %err,
                    dir = %upload_dir.display(),
                    "Failed to scan upload_dir for physical orphan reconciliation"
                );
            }
            return Ok(0);
        }
    };

    let now = SystemTime::now();
    let mut candidates: Vec<(String, PathBuf)> = Vec::new();

    loop {
        let entry = match entries.next_entry().await {
            Ok(Some(e)) => e,
            Ok(None) => break,
            Err(err) => {
                tracing::warn!(
                    error = %err,
                    dir = %upload_dir.display(),
                    "Failed to read upload_dir entry during physical orphan reconciliation"
                );
                break;
            }
        };

        let file_name = entry.file_name();
        let Some(name_str) = file_name.to_str() else {
            continue;
        };
        // Dot-prefixed staging/probe files are handled by `cleanup_stale_tmp_files`
        if name_str.starts_with('.') {
            continue;
        }

        let meta = match entry.metadata().await {
            Ok(m) => m,
            Err(_) => continue,
        };
        if !meta.is_file() {
            continue;
        }

        let is_old_enough = if max_age.is_zero() {
            true
        } else {
            meta.modified()
                .ok()
                .and_then(|m| now.duration_since(m).ok())
                .is_some_and(|age| age >= max_age)
        };
        if !is_old_enough {
            continue;
        }

        candidates.push((name_str.to_string(), entry.path()));
    }

    if candidates.is_empty() {
        return Ok(0);
    }

    let mut removed = 0u64;
    for chunk in candidates.chunks(100) {
        let mut qb: sqlx::QueryBuilder<Sqlite> =
            sqlx::QueryBuilder::new("SELECT filename FROM uploads WHERE filename IN (");
        let mut separated = qb.separated(", ");
        for (name, _) in chunk {
            separated.push_bind(name);
        }
        separated.push_unseparated(")");

        let existing_names: HashSet<String> = qb
            .build_query_scalar::<String>()
            .fetch_all(pool)
            .await?
            .into_iter()
            .collect();

        for (name, path) in chunk {
            if existing_names.contains(name) {
                continue;
            }
            match tokio::fs::remove_file(path).await {
                Ok(()) => {
                    removed = removed.saturating_add(1);
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(err) => {
                    tracing::warn!(
                        error = %err,
                        path = %path.display(),
                        "Failed to remove unreferenced physical orphan upload file"
                    );
                }
            }
        }
    }

    Ok(removed)
}

/// Reclaim orphaned `uploads` rows (`user_id IS NULL`, e.g. after user deletion)
/// along with their physical files on disk, remove stale `.tmp-*` staging files (> 1h),
/// and reconcile physical files in `upload_dir` (> 1h old) that have no matching `uploads.filename` row.
pub async fn cleanup_orphan_uploads(
    pool: &SqlitePool,
    upload_dir: &Path,
) -> Result<u64, sqlx::Error> {
    let orphans: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, filename FROM uploads WHERE user_id IS NULL ORDER BY created_at ASC LIMIT 100",
    )
    .fetch_all(pool)
    .await?;

    let mut unlinked_ids = Vec::with_capacity(orphans.len());
    for (id, filename) in orphans {
        let mut can_delete_row = true;
        if let Some(safe_name) = Path::new(&filename).file_name() {
            let file_path = upload_dir.join(safe_name);
            if let Err(err) = tokio::fs::remove_file(&file_path).await {
                if err.kind() != std::io::ErrorKind::NotFound {
                    tracing::warn!(
                        error = %err,
                        upload_id = %id,
                        path = %file_path.display(),
                        "Failed to remove orphaned physical upload file; will retry next cycle"
                    );
                    can_delete_row = false;
                }
            }
        }
        if can_delete_row {
            unlinked_ids.push(id);
        }
    }

    let mut reclaimed = 0u64;
    if !unlinked_ids.is_empty() {
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
        for id in &unlinked_ids {
            let res = sqlx::query("DELETE FROM uploads WHERE id = ?1 AND user_id IS NULL")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            reclaimed = reclaimed.saturating_add(res.rows_affected());
        }
        tx.commit().await?;
    }

    // Also reclaim stale `.tmp-*` staging files (> 1h) from both the sibling temp dir and legacy upload_dir
    let tmp_dir = upload_temp_dir(upload_dir);
    reclaimed =
        reclaimed.saturating_add(cleanup_stale_tmp_files(&tmp_dir, ORPHAN_TMP_MAX_AGE).await);
    reclaimed =
        reclaimed.saturating_add(cleanup_stale_tmp_files(upload_dir, ORPHAN_TMP_MAX_AGE).await);

    // Reconcile physical files older than 1h in `upload_dir` missing from `uploads.filename`
    let unreferenced =
        cleanup_unreferenced_upload_files(pool, upload_dir, ORPHAN_TMP_MAX_AGE).await?;
    reclaimed = reclaimed.saturating_add(unreferenced);

    Ok(reclaimed)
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
                'cache_entries', 'shares'
            )",
        )
        .fetch_one(&pool)
        .await
        .expect("query tables");
        assert_eq!(count, 10);

        let dropped_ai_tables: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('ai_user_settings', 'user_ai_configs')",
        )
        .fetch_one(&pool)
        .await
        .expect("query dropped ai tables");
        assert_eq!(dropped_ai_tables, 0);

        // Verify `_schema_migrations` records applied versions and preserves `applied_at` on re-run
        let migrations_first = list_applied_migrations(&pool)
            .await
            .expect("list migrations");
        assert_eq!(migrations_first.len(), 5);
        assert_eq!(migrations_first[0].0, MIGRATION_0001_INIT);
        assert_eq!(migrations_first[1].0, MIGRATION_0002_USERS_TOKEN_VERSION);
        assert_eq!(migrations_first[2].0, MIGRATION_0003_SHARES_AND_INDEXES);
        assert_eq!(
            migrations_first[3].0,
            MIGRATION_0004_CACHE_AND_INDEX_CLEANUP
        );
        assert_eq!(migrations_first[4].0, MIGRATION_0005_DROP_AI_CONFIGS);

        // Verify migration 0004 created `idx_cache_entries_updated_at` and dropped redundant `idx_uploads_user`
        let has_cache_updated_idx: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_cache_entries_updated_at'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has_cache_updated_idx, 1);

        let has_redundant_uploads_idx: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_uploads_user'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has_redundant_uploads_idx, 0);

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
        assert_eq!(applied.len(), 5);
        assert_eq!(applied[0].0, MIGRATION_0001_INIT);
        assert_eq!(applied[1].0, MIGRATION_0002_USERS_TOKEN_VERSION);
        assert_eq!(applied[2].0, MIGRATION_0003_SHARES_AND_INDEXES);
        assert_eq!(applied[3].0, MIGRATION_0004_CACHE_AND_INDEX_CLEANUP);
        assert_eq!(applied[4].0, MIGRATION_0005_DROP_AI_CONFIGS);
    }

    #[tokio::test]
    async fn test_shares_byte_watermark_evicts_oldest_entries() {
        let pool = init_db("sqlite::memory:").await.unwrap();
        let now = Utc::now();
        let expires = format_utc_rfc3339(now + ChronoDuration::hours(24));
        let payload = "x".repeat(100);

        for idx in 0..5 {
            let created = format_utc_rfc3339(now + ChronoDuration::seconds(idx));
            sqlx::query(
                "INSERT INTO shares (code, value_json, expires_at, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
            )
            .bind(format!("CODE0{idx}"))
            .bind(&payload)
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
            "INSERT INTO shares (code, value_json, expires_at, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
        )
        .bind("ABC234")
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

    #[tokio::test]
    async fn test_upload_temp_dir_isolation_and_cleanup_stale_tmp_files() {
        let root =
            std::env::temp_dir().join(format!("webdesk-db-tmp-cleanup-{}", uuid::Uuid::new_v4()));
        let upload_dir = root.join("uploads");
        let tmp_dir = upload_temp_dir(&upload_dir);

        assert_ne!(tmp_dir, upload_dir);
        assert!(
            !tmp_dir.starts_with(&upload_dir),
            "temp upload dir must reside outside ServeDir upload_dir"
        );

        std::fs::create_dir_all(&tmp_dir).unwrap();
        let stale_tmp = tmp_dir.join(".tmp-stale.png");
        let keep_normal = tmp_dir.join("normal.png");
        std::fs::write(&stale_tmp, b"tmp").unwrap();
        std::fs::write(&keep_normal, b"keep").unwrap();

        // With 1-hour threshold, newly created `.tmp-*` is preserved
        assert_eq!(
            cleanup_stale_tmp_files(&tmp_dir, ORPHAN_TMP_MAX_AGE).await,
            0
        );
        assert!(stale_tmp.exists());

        // With zero threshold, `.tmp-*` is removed while non-`.tmp-*` file is untouched
        assert_eq!(cleanup_stale_tmp_files(&tmp_dir, Duration::ZERO).await, 1);
        assert!(!stale_tmp.exists());
        assert!(keep_normal.exists());

        let _ = std::fs::remove_dir_all(&root);
    }
}
