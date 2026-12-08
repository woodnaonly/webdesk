-- WebDesk Cloud Desktop - Migration 0004: Cache/share watermark indexes & redundant index cleanup

-- 1. Support indexed `ORDER BY updated_at ASC` watermark eviction on `cache_entries`
CREATE INDEX IF NOT EXISTS idx_cache_entries_updated_at
    ON cache_entries(updated_at);

-- 2. Support indexed `ORDER BY created_at ASC` global watermark eviction on `shares`
CREATE INDEX IF NOT EXISTS idx_shares_created_at
    ON shares(created_at);

-- 3. Drop redundant `idx_uploads_user` (strictly covered by `idx_uploads_user_created_size(user_id, created_at DESC, size_bytes)`)
DROP INDEX IF EXISTS idx_uploads_user;
