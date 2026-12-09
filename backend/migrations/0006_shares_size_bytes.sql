-- WebDesk Cloud Desktop - Migration 0006: Add size_bytes column and covering watermark index to shares

ALTER TABLE shares ADD COLUMN size_bytes INTEGER NOT NULL DEFAULT 0;
UPDATE shares SET size_bytes = LENGTH(CAST(value_json AS BLOB)) WHERE size_bytes = 0;
CREATE INDEX IF NOT EXISTS idx_shares_created_size ON shares(created_at, size_bytes);
