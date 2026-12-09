-- WebDesk Cloud Desktop - Migration 0011: Registration Invite Codes

CREATE TABLE IF NOT EXISTS invite_codes (
    id                  TEXT PRIMARY KEY,
    code                TEXT NOT NULL UNIQUE,
    note                TEXT,
    created_by_user_id  TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_by_username TEXT NOT NULL,
    used_by_user_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
    used_by_username    TEXT,
    used_at             TEXT,
    expires_at          TEXT,
    revoked_at          TEXT,
    revoked_by_username TEXT,
    created_at          TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_invite_codes_created
    ON invite_codes(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invite_codes_used_at
    ON invite_codes(used_at);
CREATE INDEX IF NOT EXISTS idx_invite_codes_expires_at
    ON invite_codes(expires_at);
CREATE INDEX IF NOT EXISTS idx_invite_codes_used_by_user
    ON invite_codes(used_by_user_id);
