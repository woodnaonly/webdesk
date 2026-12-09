use std::collections::HashSet;

use sqlx::{Row, Sqlite, SqlitePool, Transaction};

use super::utc_now_rfc3339;

const INIT_MIGRATION_SQL: &str = include_str!("../../migrations/0001_init.sql");
const SHARES_AND_INDEXES_MIGRATION_SQL: &str =
    include_str!("../../migrations/0003_shares_and_indexes.sql");
const CACHE_AND_INDEX_CLEANUP_MIGRATION_SQL: &str =
    include_str!("../../migrations/0004_cache_and_index_cleanup.sql");
const DROP_AI_CONFIGS_MIGRATION_SQL: &str =
    include_str!("../../migrations/0005_drop_ai_configs.sql");
const SHARES_SIZE_BYTES_MIGRATION_SQL: &str =
    include_str!("../../migrations/0006_shares_size_bytes.sql");
const USER_SESSIONS_MIGRATION_SQL: &str = include_str!("../../migrations/0007_user_sessions.sql");
const SESSION_AND_SHARE_INDEXES_MIGRATION_SQL: &str =
    include_str!("../../migrations/0008_session_and_share_indexes.sql");
const ADMIN_RBAC_AND_AUDIT_MIGRATION_SQL: &str =
    include_str!("../../migrations/0009_admin_rbac_and_audit.sql");
const SHARE_METADATA_MIGRATION_SQL: &str = include_str!("../../migrations/0010_share_metadata.sql");
const INVITE_CODES_MIGRATION_SQL: &str = include_str!("../../migrations/0011_invite_codes.sql");

pub const MIGRATION_0001_INIT: &str = "0001_init";
pub const MIGRATION_0002_USERS_TOKEN_VERSION: &str = "0002_users_token_version";
pub const MIGRATION_0003_SHARES_AND_INDEXES: &str = "0003_shares_and_indexes";
pub const MIGRATION_0004_CACHE_AND_INDEX_CLEANUP: &str = "0004_cache_and_index_cleanup";
pub const MIGRATION_0005_DROP_AI_CONFIGS: &str = "0005_drop_ai_configs";
pub const MIGRATION_0006_SHARES_SIZE_BYTES: &str = "0006_shares_size_bytes";
pub const MIGRATION_0007_USER_SESSIONS: &str = "0007_user_sessions";
pub const MIGRATION_0008_SESSION_AND_SHARE_INDEXES: &str = "0008_session_and_share_indexes";
pub const MIGRATION_0009_ADMIN_RBAC_AND_AUDIT: &str = "0009_admin_rbac_and_audit";
pub const MIGRATION_0010_SHARE_METADATA: &str = "0010_share_metadata";
pub const MIGRATION_0011_INVITE_CODES: &str = "0011_invite_codes";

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

    if !applied.contains(MIGRATION_0006_SHARES_SIZE_BYTES) {
        ensure_shares_size_bytes_tx(&mut tx).await?;
        record_migration_tx(&mut tx, MIGRATION_0006_SHARES_SIZE_BYTES).await?;
    }

    if !applied.contains(MIGRATION_0007_USER_SESSIONS) {
        sqlx::raw_sql(USER_SESSIONS_MIGRATION_SQL)
            .execute(&mut *tx)
            .await?;
        record_migration_tx(&mut tx, MIGRATION_0007_USER_SESSIONS).await?;
    }

    if !applied.contains(MIGRATION_0008_SESSION_AND_SHARE_INDEXES) {
        sqlx::raw_sql(SESSION_AND_SHARE_INDEXES_MIGRATION_SQL)
            .execute(&mut *tx)
            .await?;
        record_migration_tx(&mut tx, MIGRATION_0008_SESSION_AND_SHARE_INDEXES).await?;
    }

    if !applied.contains(MIGRATION_0009_ADMIN_RBAC_AND_AUDIT) {
        ensure_admin_rbac_and_audit_tx(&mut tx).await?;
        record_migration_tx(&mut tx, MIGRATION_0009_ADMIN_RBAC_AND_AUDIT).await?;
    }

    if !applied.contains(MIGRATION_0010_SHARE_METADATA) {
        ensure_share_metadata_tx(&mut tx).await?;
        record_migration_tx(&mut tx, MIGRATION_0010_SHARE_METADATA).await?;
    }

    if !applied.contains(MIGRATION_0011_INVITE_CODES) {
        sqlx::raw_sql(INVITE_CODES_MIGRATION_SQL)
            .execute(&mut *tx)
            .await?;
        record_migration_tx(&mut tx, MIGRATION_0011_INVITE_CODES).await?;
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

/// Idempotently add `shares.size_bytes`, backfill existing rows, and create `idx_shares_created_size`.
async fn ensure_shares_size_bytes_tx(tx: &mut Transaction<'_, Sqlite>) -> Result<(), sqlx::Error> {
    let rows = sqlx::query("PRAGMA table_info(shares)")
        .fetch_all(&mut **tx)
        .await?;

    let has_size_bytes = rows.iter().any(|row| {
        row.try_get::<String, _>("name")
            .map(|name| name.eq_ignore_ascii_case("size_bytes"))
            .unwrap_or(false)
    });

    if !has_size_bytes {
        sqlx::raw_sql(SHARES_SIZE_BYTES_MIGRATION_SQL)
            .execute(&mut **tx)
            .await?;
    } else {
        sqlx::query(
            "UPDATE shares SET size_bytes = LENGTH(CAST(value_json AS BLOB)) WHERE size_bytes = 0",
        )
        .execute(&mut **tx)
        .await?;
        sqlx::query(
            "CREATE INDEX IF NOT EXISTS idx_shares_created_size ON shares(created_at, size_bytes)",
        )
        .execute(&mut **tx)
        .await?;
    }

    Ok(())
}

/// Idempotently add admin RBAC columns (`users.role`, `users.disabled_at`, `users.disabled_reason`),
/// `admin_audit_logs`, and `system_settings`.
async fn ensure_admin_rbac_and_audit_tx(
    tx: &mut Transaction<'_, Sqlite>,
) -> Result<(), sqlx::Error> {
    let rows = sqlx::query("PRAGMA table_info(users)")
        .fetch_all(&mut **tx)
        .await?;

    let has_col = |target: &str| {
        rows.iter().any(|row| {
            row.try_get::<String, _>("name")
                .map(|name| name.eq_ignore_ascii_case(target))
                .unwrap_or(false)
        })
    };

    let has_role = has_col("role");
    let has_disabled_at = has_col("disabled_at");
    let has_disabled_reason = has_col("disabled_reason");

    if !has_role && !has_disabled_at && !has_disabled_reason {
        sqlx::raw_sql(ADMIN_RBAC_AND_AUDIT_MIGRATION_SQL)
            .execute(&mut **tx)
            .await?;
        return Ok(());
    }

    if !has_role {
        sqlx::query(
            "ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin'))",
        )
        .execute(&mut **tx)
        .await?;
    }
    if !has_disabled_at {
        sqlx::query("ALTER TABLE users ADD COLUMN disabled_at TEXT")
            .execute(&mut **tx)
            .await?;
    }
    if !has_disabled_reason {
        sqlx::query("ALTER TABLE users ADD COLUMN disabled_reason TEXT")
            .execute(&mut **tx)
            .await?;
    }

    sqlx::raw_sql(
        r#"
        CREATE INDEX IF NOT EXISTS idx_users_role_disabled
            ON users(role, disabled_at);
        CREATE TABLE IF NOT EXISTS admin_audit_logs (
            id             TEXT PRIMARY KEY,
            actor_user_id  TEXT NOT NULL,
            actor_username TEXT NOT NULL,
            action         TEXT NOT NULL,
            target_type    TEXT NOT NULL,
            target_id      TEXT NOT NULL DEFAULT '',
            detail_json    TEXT NOT NULL DEFAULT '{}',
            client_ip      TEXT NOT NULL DEFAULT '',
            request_id     TEXT NOT NULL DEFAULT '',
            created_at     TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created
            ON admin_audit_logs(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_actor_created
            ON admin_audit_logs(actor_user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_action_created
            ON admin_audit_logs(action, created_at DESC);
        CREATE TABLE IF NOT EXISTS system_settings (
            key        TEXT PRIMARY KEY,
            value_json TEXT NOT NULL,
            updated_by TEXT,
            updated_at TEXT NOT NULL
        );
        "#,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

/// Idempotently add share metadata columns (`shares.owner_user_id`, `shares.title`, `shares.scope`)
/// and index `idx_shares_owner_created`.
async fn ensure_share_metadata_tx(tx: &mut Transaction<'_, Sqlite>) -> Result<(), sqlx::Error> {
    let rows = sqlx::query("PRAGMA table_info(shares)")
        .fetch_all(&mut **tx)
        .await?;

    let has_col = |target: &str| {
        rows.iter().any(|row| {
            row.try_get::<String, _>("name")
                .map(|name| name.eq_ignore_ascii_case(target))
                .unwrap_or(false)
        })
    };

    let has_owner = has_col("owner_user_id");
    let has_title = has_col("title");
    let has_scope = has_col("scope");

    if !has_owner && !has_title && !has_scope {
        sqlx::raw_sql(SHARE_METADATA_MIGRATION_SQL)
            .execute(&mut **tx)
            .await?;
        return Ok(());
    }

    if !has_owner {
        sqlx::query("ALTER TABLE shares ADD COLUMN owner_user_id TEXT")
            .execute(&mut **tx)
            .await?;
    }
    if !has_title {
        sqlx::query("ALTER TABLE shares ADD COLUMN title TEXT")
            .execute(&mut **tx)
            .await?;
    }
    if !has_scope {
        sqlx::query("ALTER TABLE shares ADD COLUMN scope TEXT NOT NULL DEFAULT 'full'")
            .execute(&mut **tx)
            .await?;
    }

    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_shares_owner_created ON shares(owner_user_id, created_at DESC)",
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use sqlx::sqlite::SqlitePoolOptions;

    use super::*;
    use crate::db::{cache_get, cache_set, init_db, purge_expired_cache};

    #[tokio::test]
    async fn test_init_in_memory_db_and_tables() {
        let pool = init_db("sqlite::memory:").await.expect("init memory db");
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN (
                'users', 'user_configs', 'config_backups', 'directory_categories',
                'directory_links', 'wallpapers', 'wallpaper_favorites', 'uploads',
                'cache_entries', 'shares', 'user_sessions',
                'admin_audit_logs', 'system_settings', 'invite_codes'
            )",
        )
        .fetch_one(&pool)
        .await
        .expect("query tables");
        assert_eq!(count, 14);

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
        assert_eq!(migrations_first.len(), 11);
        assert_eq!(migrations_first[0].0, MIGRATION_0001_INIT);
        assert_eq!(migrations_first[1].0, MIGRATION_0002_USERS_TOKEN_VERSION);
        assert_eq!(migrations_first[2].0, MIGRATION_0003_SHARES_AND_INDEXES);
        assert_eq!(
            migrations_first[3].0,
            MIGRATION_0004_CACHE_AND_INDEX_CLEANUP
        );
        assert_eq!(migrations_first[4].0, MIGRATION_0005_DROP_AI_CONFIGS);
        assert_eq!(migrations_first[5].0, MIGRATION_0006_SHARES_SIZE_BYTES);
        assert_eq!(migrations_first[6].0, MIGRATION_0007_USER_SESSIONS);
        assert_eq!(
            migrations_first[7].0,
            MIGRATION_0008_SESSION_AND_SHARE_INDEXES
        );
        assert_eq!(migrations_first[8].0, MIGRATION_0009_ADMIN_RBAC_AND_AUDIT);
        assert_eq!(migrations_first[9].0, MIGRATION_0010_SHARE_METADATA);
        assert_eq!(migrations_first[10].0, MIGRATION_0011_INVITE_CODES);

        // Verify migration 0004, 0006, 0007, 0008, 0009, 0010, 0011 indexes
        for expected_idx in [
            "idx_cache_entries_updated_at",
            "idx_shares_created_size",
            "idx_user_sessions_user_active",
            "idx_user_sessions_expires",
            "idx_user_sessions_revoked",
            "idx_users_role_disabled",
            "idx_admin_audit_logs_created",
            "idx_admin_audit_logs_actor_created",
            "idx_admin_audit_logs_action_created",
            "idx_shares_owner_created",
            "idx_invite_codes_created",
            "idx_invite_codes_used_at",
            "idx_invite_codes_expires_at",
            "idx_invite_codes_used_by_user",
        ] {
            let exists: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
            )
            .bind(expected_idx)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(exists, 1, "missing expected index {expected_idx}");
        }

        for dropped_idx in ["idx_uploads_user", "idx_shares_created_at"] {
            let exists: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
            )
            .bind(dropped_idx)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(exists, 0, "redundant index {dropped_idx} should be dropped");
        }

        // Idempotent second migration call
        run_migrations(&pool).await.expect("second migration");
        let migrations_second = list_applied_migrations(&pool)
            .await
            .expect("list migrations after re-run");
        assert_eq!(migrations_first, migrations_second);

        // Verify PRAGMA synchronous = NORMAL (1) and journal_size_limit = 67108864
        let sync_mode: i64 = sqlx::query_scalar("PRAGMA synchronous")
            .fetch_one(&pool)
            .await
            .expect("query synchronous");
        assert_eq!(sync_mode, 1);

        let journal_limit: i64 = sqlx::query_scalar("PRAGMA journal_size_limit")
            .fetch_one(&pool)
            .await
            .expect("query journal_size_limit");
        assert_eq!(journal_limit, 67_108_864);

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
    async fn test_legacy_users_table_alter_adds_token_version_and_backfills_shares_size_bytes() {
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
        // Legacy pre-0006 `shares` table without `size_bytes` containing a multi-byte UTF-8 JSON row
        sqlx::query(
            r#"
            CREATE TABLE shares (
                code       TEXT PRIMARY KEY,
                value_json TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            "#,
        )
        .execute(&pool)
        .await
        .unwrap();
        let legacy_json = r#"{"name":"中文桌面"}"#;
        sqlx::query(
            "INSERT INTO shares (code, value_json, expires_at, created_at, updated_at) VALUES ('LEG123', ?1, '2099-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
        )
        .bind(legacy_json)
        .execute(&pool)
        .await
        .unwrap();

        run_migrations(&pool)
            .await
            .expect("migrate legacy users & shares tables");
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
        for col in ["role", "disabled_at", "disabled_reason"] {
            assert!(
                rows.iter().any(|r| {
                    r.try_get::<String, _>("name")
                        .map(|n| n == col)
                        .unwrap_or(false)
                }),
                "missing expected column users.{col}"
            );
        }

        let backfilled_size: i64 =
            sqlx::query_scalar("SELECT size_bytes FROM shares WHERE code = 'LEG123'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(backfilled_size, legacy_json.len() as i64);

        let share_meta: (Option<String>, Option<String>, String) =
            sqlx::query_as("SELECT owner_user_id, title, scope FROM shares WHERE code = 'LEG123'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(share_meta, (None, None, "full".to_string()));

        let applied = list_applied_migrations(&pool).await.unwrap();
        assert_eq!(applied.len(), 11);
        assert_eq!(applied[0].0, MIGRATION_0001_INIT);
        assert_eq!(applied[1].0, MIGRATION_0002_USERS_TOKEN_VERSION);
        assert_eq!(applied[2].0, MIGRATION_0003_SHARES_AND_INDEXES);
        assert_eq!(applied[3].0, MIGRATION_0004_CACHE_AND_INDEX_CLEANUP);
        assert_eq!(applied[4].0, MIGRATION_0005_DROP_AI_CONFIGS);
        assert_eq!(applied[5].0, MIGRATION_0006_SHARES_SIZE_BYTES);
        assert_eq!(applied[6].0, MIGRATION_0007_USER_SESSIONS);
        assert_eq!(applied[7].0, MIGRATION_0008_SESSION_AND_SHARE_INDEXES);
        assert_eq!(applied[8].0, MIGRATION_0009_ADMIN_RBAC_AND_AUDIT);
        assert_eq!(applied[9].0, MIGRATION_0010_SHARE_METADATA);
        assert_eq!(applied[10].0, MIGRATION_0011_INVITE_CODES);
    }
}
