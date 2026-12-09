-- WebDesk Cloud Desktop - Migration 0009: Admin RBAC, Audit Logs & Dynamic System Settings

-- 1. User RBAC role & account disable columns (added idempotently via Rust migration runner)
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin'));
ALTER TABLE users ADD COLUMN disabled_at TEXT;
ALTER TABLE users ADD COLUMN disabled_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_users_role_disabled
    ON users(role, disabled_at);

-- 2. Admin operation audit logs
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

-- 3. Dynamic runtime system settings & seed initialization markers
CREATE TABLE IF NOT EXISTS system_settings (
    key        TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_by TEXT,
    updated_at TEXT NOT NULL
);
