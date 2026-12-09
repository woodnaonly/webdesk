-- WebDesk Cloud Desktop - Migration 0010: Share Ownership, Title & Scope Metadata

ALTER TABLE shares ADD COLUMN owner_user_id TEXT;
ALTER TABLE shares ADD COLUMN title TEXT;
ALTER TABLE shares ADD COLUMN scope TEXT NOT NULL DEFAULT 'full';

CREATE INDEX IF NOT EXISTS idx_shares_owner_created
    ON shares(owner_user_id, created_at DESC);
