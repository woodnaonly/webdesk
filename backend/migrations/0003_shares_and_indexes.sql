-- WebDesk Cloud Desktop - Migration 0003: Dedicated shares table & performance indexes

-- 1. Dedicated table for anonymous desktop snapshot sharing (replacing `share:v1:%` rows in `cache_entries`)
CREATE TABLE IF NOT EXISTS shares (
    code       TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shares_expires ON shares(expires_at);

-- Migrate any existing share entries from `cache_entries` idempotently
INSERT OR IGNORE INTO shares (code, value_json, expires_at, created_at, updated_at)
SELECT SUBSTR(cache_key, 10), value_json, expires_at, updated_at, updated_at
FROM cache_entries
WHERE cache_key LIKE 'share:v1:%';

DELETE FROM cache_entries WHERE cache_key LIKE 'share:v1:%';

-- 2. Composite index for group-aware backup pruning (`WHERE user_id = ? AND source = ? ORDER BY created_at DESC`)
CREATE INDEX IF NOT EXISTS idx_config_backups_user_source_created
    ON config_backups(user_id, source, created_at DESC);

-- 3. Covering index for user upload quota aggregation & listing
CREATE INDEX IF NOT EXISTS idx_uploads_user_created_size
    ON uploads(user_id, created_at DESC, size_bytes);
