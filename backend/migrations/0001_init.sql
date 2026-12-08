-- WebDesk Cloud Desktop - Initial SQLite Schema (10 core tables)

-- 1. 用户表
CREATE TABLE IF NOT EXISTS users (
    id            TEXT PRIMARY KEY,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    email         TEXT UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    nickname      TEXT NOT NULL,
    avatar        TEXT,
    token_version INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);

-- 2. 用户桌面配置表（每用户一行）
CREATE TABLE IF NOT EXISTS user_configs (
    user_id     TEXT PRIMARY KEY,
    config_json TEXT NOT NULL,
    version     INTEGER NOT NULL DEFAULT 1,
    updated_at  TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 3. 云端配置历史备份表
CREATE TABLE IF NOT EXISTS config_backups (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    note        TEXT NOT NULL DEFAULT '手动备份',
    source      TEXT NOT NULL DEFAULT 'manual', -- 'manual' | 'auto' | 'pre-restore'
    config_json TEXT NOT NULL,
    size_bytes  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_config_backups_user_created
    ON config_backups(user_id, created_at DESC);

-- 4. 导航分类表（17 一级分类 + 6 职业子标签）
CREATE TABLE IF NOT EXISTS directory_categories (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    kind       TEXT NOT NULL DEFAULT 'category', -- 'category' | 'role'
    icon       TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0
);

-- 5. 导航网址目录表
CREATE TABLE IF NOT EXISTS directory_links (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    url         TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    category_id TEXT NOT NULL,
    role_tag    TEXT,
    icon        TEXT,
    bg_color    TEXT,
    icon_text   TEXT,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (category_id) REFERENCES directory_categories(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_directory_links_category ON directory_links(category_id);
CREATE INDEX IF NOT EXISTS idx_directory_links_role ON directory_links(role_tag);

-- 6. 壁纸库表（纯色、渐变、精选风景）
CREATE TABLE IF NOT EXISTS wallpapers (
    id             TEXT PRIMARY KEY,
    category       TEXT NOT NULL, -- 'curated' | 'scenery' | 'minimal' | 'cyber' | 'nature' | 'solid'
    type           TEXT NOT NULL, -- 'image' | 'solid' | 'gradient'
    title          TEXT NOT NULL,
    url            TEXT NOT NULL, -- 图片 URL 或 CSS 颜色/渐变值
    thumbnail      TEXT,
    fallback_color TEXT,
    copyright      TEXT,
    sort_order     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_wallpapers_category ON wallpapers(category, sort_order);

-- 7. 用户壁纸收藏表
CREATE TABLE IF NOT EXISTS wallpaper_favorites (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL,
    wallpaper_id TEXT,
    type         TEXT NOT NULL, -- 'image' | 'solid' | 'gradient' | 'bing'
    url          TEXT NOT NULL,
    thumbnail    TEXT,
    title        TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(user_id, url)
);
CREATE INDEX IF NOT EXISTS idx_wallpaper_favorites_user
    ON wallpaper_favorites(user_id, created_at DESC);

-- 8. 上传文件记录表
CREATE TABLE IF NOT EXISTS uploads (
    id            TEXT PRIMARY KEY,
    user_id       TEXT, -- 归属登录用户 ID（上传接口强制鉴权；用户删除时置空以便后续清理）
    purpose       TEXT NOT NULL DEFAULT 'wallpaper', -- 'wallpaper' | 'icon' | 'avatar'
    filename      TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL,
    mime_type     TEXT NOT NULL,
    size_bytes    INTEGER NOT NULL,
    created_at    TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_uploads_user ON uploads(user_id, created_at DESC);

-- 9. AI 助手云端设置与加密 Key 表
CREATE TABLE IF NOT EXISTS ai_user_settings (
    user_id           TEXT PRIMARY KEY,
    sync_enabled      INTEGER NOT NULL DEFAULT 0, -- 0 | 1
    base_url          TEXT NOT NULL DEFAULT 'https://api.openai.com/v1',
    model             TEXT NOT NULL DEFAULT 'gpt-4o-mini',
    api_key_encrypted TEXT, -- Base64(AES-256-GCM ciphertext)
    api_key_nonce     TEXT, -- Base64(12-byte random nonce)
    api_key_masked    TEXT, -- 例如 sk-****a1b2
    updated_at        TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 10. 通用外部接口缓存表（Bing 壁纸、天气、搜索建议、翻译）
CREATE TABLE IF NOT EXISTS cache_entries (
    cache_key  TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cache_entries_expires ON cache_entries(expires_at);
