-- WebDesk Cloud Desktop - Migration 0008: Session cleanup indexes & redundant share index removal

-- 1. Drop redundant `idx_shares_created_at` (strictly covered by `idx_shares_created_size(created_at, size_bytes)`)
DROP INDEX IF EXISTS idx_shares_created_at;

-- 2. Support indexed cleanup of expired `user_sessions` rows (`WHERE expires_at <= ?`)
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires
    ON user_sessions(expires_at);

-- 3. Partial index for indexed cleanup of revoked `user_sessions` rows (`WHERE revoked_at IS NOT NULL AND revoked_at <= ?`)
CREATE INDEX IF NOT EXISTS idx_user_sessions_revoked
    ON user_sessions(revoked_at)
    WHERE revoked_at IS NOT NULL;
