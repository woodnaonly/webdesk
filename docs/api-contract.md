# WebDesk Cloud Desktop — Authoritative API & Data Contract

> **版本**：v1.0  
> **适用范围**：`backend/` (Rust: Axum 0.8 + Tokio + SQLx 0.8 + SQLite) 与 `frontend/` (React 19 + TypeScript + Vite + Tailwind CSS v4 + Zustand + dnd-kit)  
> **前端类型真源**：`frontend/src/types/index.ts`（与本文档 1:1 严格一致）  
> **预置数据真源**：`docs/presets.json`

---

## 1. 全局约定

### 1.1 基础路径与编码
- 所有 REST API 统一挂载在 `/api/v1` 前缀下。
- 静态上传文件挂载在 `/uploads/{filename}`。
- 字符编码统一为 **UTF-8（无 BOM）**；JSON 响应头为 `Content-Type: application/json; charset=utf-8`。
- 时间戳统一使用 ISO-8601 UTC 字符串（例如 `2026-12-07T09:00:00Z`）。
- JSON 字段命名统一使用 **`camelCase`**；SQLite 表列名统一使用 **`snake_case`**。

### 1.2 统一响应信封（Envelope）
除 `POST /api/v1/ai/chat`（当 `stream: true` 时返回 `text/event-stream`）及静态文件 `/uploads/*` 外，所有接口均返回统一 JSON 信封：

**成功响应（HTTP 200 / 201）：**
```json
{
  "code": 0,
  "data": { "...": "..." },
  "message": "ok"
}
```

**错误响应（HTTP 4xx / 5xx）：**
```json
{
  "code": 401,
  "message": "未登录或登录已过期"
}
```

### 1.3 错误码规范
| HTTP Status | `code` | 含义 |
| --- | --- | --- |
| 200 / 201 | `0` | 成功 |
| 400 | `400` | 请求参数格式错误或校验失败 |
| 401 | `401` | 未认证 / Token 无效或过期 |
| 403 | `403` | 无权限访问该资源 |
| 404 | `404` | 资源不存在 |
| 409 | `409` | 资源冲突（用户名/邮箱已存在或版本冲突） |
| 413 | `413` | 上传文件超出大小限制（> 10MB） |
| 422 | `422` | 语义校验失败（如不支持的文件类型） |
| 500 | `500` | 服务器内部错误 |
| 502 | `502` | 上游代理服务不可用（仅用于 AI 代理硬失败） |

### 1.4 认证传输方式
支持以下两种方式（后端中间件按顺序优先读取 `Authorization`，若无则读取 Cookie）：
1. **HttpOnly Cookie（推荐，浏览器默认）**：`webdesk_token=<JWT>`，`HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`。前端 `fetch` 必须携带 `credentials: 'include'`。
2. **Bearer Token（可选）**：`Authorization: Bearer <JWT>`。

JWT 使用 **HS256** 签名，Payload 结构：
```json
{
  "sub": "user-uuid",
  "username": "alice",
  "exp": 1765700000,
  "iat": 1765095200
}
```

### 1.5 环境变量（Backend）
| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 监听地址 |
| `PORT` | `3000` | 监听端口 |
| `DATABASE_URL` | `sqlite://data/webdesk.db?mode=rwc` | SQLite 数据库路径 |
| `UPLOAD_DIR` | `data/uploads` | 上传文件保存目录 |
| `PRESETS_PATH` | `../docs/presets.json` | 预置种子 JSON 路径（找不到时回退到内置默认） |
| `JWT_SECRET` | 开发默认值（生产必须配置） | HS256 JWT 密钥 |
| `JWT_EXPIRES_DAYS` | `7` | Token 有效天数 |
| `AI_ENCRYPTION_KEY` | 开发默认值（生产必须配置） | 用于派生 AES-256-GCM 密钥（SHA-256 -> 32 bytes） |
| `COOKIE_SECURE` | `false` | HTTPS 部署时设为 `true` |
| `CORS_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | 允许的跨域来源列表 |
| `AI_ALLOW_LOCAL_BASE_URL` | `true` | 是否允许 AI 代理请求本机地址（如 Ollama / LM Studio） |

---

## 2. 核心数据模型

完整 TypeScript 定义见 `frontend/src/types/index.ts`。

### 2.1 桌面配置 `DesktopConfig`
```ts
export type ItemType = 'link' | 'folder' | 'widget' | 'system' | 'tool';
export type ItemSize = '1x1' | '2x1' | '1x2' | '2x2' | '4x2';
export type WidgetType =
  | 'weather'
  | 'todo'
  | 'notes'
  | 'pomodoro'
  | 'translate'
  | 'ai'
  | 'clock';
export type SystemAction =
  | 'settings'
  | 'wallpaper'
  | 'add-icon'
  | 'bookmarks'
  | 'guide'
  | 'json-tool'
  | 'qrcode-tool'
  | 'ai-chat'
  | 'translate-tool';

export interface DesktopItem {
  id: string;
  type: ItemType;
  name: string;
  size: ItemSize;
  url?: string;
  icon?: string;
  iconText?: string;
  bgColor?: string;
  description?: string;
  children?: DesktopItem[]; // 仅 type === 'folder' 时有效
  widgetType?: WidgetType;  // 仅 type === 'widget' 时有效
  action?: SystemAction;    // 仅 type === 'system' | 'tool' 时有效
}

export interface DesktopPage {
  id: string;
  name: string;
  items: DesktopItem[];
}

export interface DockItem {
  id: string;
  type: 'link' | 'system' | 'tool';
  name: string;
  url?: string;
  icon?: string;
  iconText?: string;
  bgColor?: string;
  action?: SystemAction;
}

export interface SearchEngine {
  id: string;
  name: string;
  url: string; // 包含 {query} 占位符，例如 https://www.baidu.com/s?wd={query}
  icon?: string;
  enabled: boolean;
  defaultActive?: boolean;
  isCustom?: boolean;
}
```

### 2.2 全量设置 `UserSettings`（覆盖全部 10 大分类）
设置面板 10 个分类：
1. **打开方式** (`openMode`)
2. **搜索栏** (`searchBar`)
3. **Dock** (`dock`)
4. **图标** (`icon`)
5. **时间日期** (`clock`)
6. **主题壁纸** (`wallpaper`)
7. **布局** (`layout`)
8. **备份/恢复**（由 `/api/v1/backups/*` + 本地 JSON 导入导出提供）
9. **重置**（由 `/api/v1/config/reset-settings` 与 `/api/v1/config/reset-icons` 提供）
10. **关于**（版本信息、快捷键与使用说明）

```ts
export interface UserSettings {
  openMode: {
    iconOpenInNewTab: boolean;
    searchOpenInNewTab: boolean;
  };
  searchBar: {
    visible: boolean;
    height: number;          // 36 ~ 60 (px)
    borderRadius: number;    // 0 ~ 30 (px)
    opacity: number;         // 0.1 ~ 1.0
    showHistory: boolean;
    showSuggestions: boolean;
    enableTranslate: boolean;
    autoClearInput: boolean;
    placeholder: string;
  };
  dock: {
    visible: boolean;
    autoHide: boolean;
    iconSize: number;        // 36 ~ 64 (px)
    opacity: number;         // 0.1 ~ 1.0
    showDivider: boolean;
    showLabels: boolean;
  };
  icon: {
    size: number;            // 48 ~ 96 (px)
    borderRadius: number;    // 4 ~ 40 (px)
    opacity: number;         // 0.2 ~ 1.0
    gapX: number;            // 12 ~ 48 (px)
    gapY: number;            // 12 ~ 48 (px)
    showName: boolean;
    nameFontSize: number;    // 11 ~ 16 (px)
    nameColor: string;       // e.g. '#ffffff'
    maxWidth: number;        // 960 ~ 1600 (px)
  };
  clock: {
    visible: boolean;
    format24h: boolean;
    showSeconds: boolean;
    showDate: boolean;
    showWeekday: boolean;
    showLunar: boolean;
    fontSize: number;        // 36 ~ 96 (px)
    fontWeight: number;      // 300 | 400 | 500 | 600 | 700
    color: string;
  };
  wallpaper: {
    type: 'image' | 'solid' | 'gradient' | 'bing';
    value: string;           // 图片 URL / 颜色 hex / CSS linear-gradient(...)
    thumbnail?: string;
    blur: number;            // 0 ~ 30 (px)
    maskOpacity: number;     // 0 ~ 0.8
    autoRotateBing: boolean;
  };
  layout: {
    mode: 'widget' | 'minimal';
    theme: 'light' | 'dark' | 'auto';
    scrollSwitchPage: boolean;
    showPageIndicator: boolean;
  };
}
```

### 2.3 小组件数据 `WidgetData` 与完整 `DesktopConfig`
```ts
export interface TodoItem {
  id: string;
  text: string;
  done: boolean;
  priority?: 'low' | 'medium' | 'high';
  createdAt: string;
}

export interface NoteItem {
  id: string;
  title: string;
  content: string;
  updatedAt: string;
}

export interface PomodoroState {
  focusMinutes: number;      // 默认 25
  shortBreakMinutes: number; // 默认 5
  longBreakMinutes: number;  // 默认 15
  completedCount: number;
}

export interface WidgetData {
  todos: TodoItem[];
  notes: NoteItem[];
  weatherCity: string;       // 默认 '北京'
  weatherCoords?: { lat: number; lon: number };
  pomodoro: PomodoroState;
}

export interface DesktopConfig {
  pages: DesktopPage[];
  dock: DockItem[];
  searchEngines: SearchEngine[];
  activeEngineId: string;
  searchHistory: string[];
  settings: UserSettings;
  favoriteWallpapers: string[];
  widgetData: WidgetData;
}
```

---

## 3. REST API 接口规范

### 3.0 健康检查
- **`GET /api/v1/health`**（公开）
- 响应 `data`:
```json
{
  "status": "ok",
  "version": "0.1.0",
  "time": "2026-12-07T09:00:00Z"
}
```

---

### 3.1 认证与账号（Auth & User）

#### 1) 注册 `POST /api/v1/auth/register`（公开）
- 密码使用 **Argon2id** 加盐哈希存储；成功后自动签发 JWT 并设置 `HttpOnly` Cookie。
- 请求体：
```json
{
  "username": "alice",
  "email": "alice@example.com",
  "password": "Password123!",
  "nickname": "Alice"
}
```
  - `username`：必填，3~32 字符（字母/数字/下划线/连字符）
  - `email`：可选（可传 `null` 或省略），若提供须合法且全局唯一
  - `password`：必填，6~128 字符
  - `nickname`：可选，默认等于 `username`
- 响应 `data`：
```json
{
  "token": "eyJhbGciOiJIUzI1NiIs...",
  "user": {
    "id": "uuid",
    "username": "alice",
    "email": "alice@example.com",
    "nickname": "Alice",
    "avatar": null,
    "createdAt": "2026-12-07T09:00:00Z"
  }
}
```
- 冲突错误：用户名或邮箱已存在返回 HTTP `409`。

#### 2) 登录 `POST /api/v1/auth/login`（公开）
- 支持用户名或邮箱登录；成功后设置 `HttpOnly` Cookie 并返回 `{ token, user }`。
- 请求体：
```json
{
  "account": "alice",
  "password": "Password123!"
}
```
  - `account`：用户名或邮箱
- 响应 `data`：同注册接口 `{ token, user }`。
- 失败返回 HTTP `401`（`用户名或密码错误`）。

#### 3) 退出登录 `POST /api/v1/auth/logout`（公开）
- 清除 `webdesk_token` Cookie（`Max-Age=0`）。
- 响应 `data`：`{ "loggedOut": true }`。

#### 4) 获取当前用户信息 `GET /api/v1/user/me`（需登录）
- 响应 `data`：`UserProfile`。

#### 5) 更新个人资料 `PUT /api/v1/user/profile`（需登录）
- 请求体：
```json
{
  "nickname": "新昵称",
  "email": "new@example.com",
  "avatar": "/uploads/abc.png"
}
```
- 响应 `data`：更新后的 `UserProfile`。

#### 6) 修改密码 `PUT /api/v1/user/password`（需登录）
- 请求体：`{ "currentPassword": "...", "newPassword": "..." }`
- 响应 `data`：`{ "updated": true }`。

#### 游客模式与登录后合并策略（Guest -> User Sync）
- 未登录用户的所有配置保存在 `localStorage['webdesk_guest_config_v1']`，并记录 `localStorage['webdesk_guest_dirty'] = '1'`。
- 登录或注册成功后，前端调用 `GET /api/v1/config`：
  - 若 `isDefault === true`（新用户云端尚无自定义配置）且本地存在未同步修改，前端自动将本地配置 `PUT /api/v1/config` 上传到云端并清除 dirty 标记。
  - 若 `isDefault === false` 且本地存在修改，前端弹出合并选择对话框：**使用云端配置** / **用本地覆盖云端** / **合并本地图标到云端**。

---

### 3.2 用户桌面配置与云同步（Config & Sync）

#### 1) 获取配置 `GET /api/v1/config`（需登录）
- 若用户首次访问尚无记录，后端返回预置默认配置且 `version: 0, isDefault: true`。
- 响应 `data`：
```json
{
  "config": { "...DesktopConfig..." },
  "version": 3,
  "isDefault": false,
  "updatedAt": "2026-12-07T09:10:00Z"
}
```

#### 2) 保存配置 `PUT /api/v1/config`（需登录）
- 请求体：
```json
{
  "config": { "...DesktopConfig..." },
  "expectedVersion": 3
}
```
  - `expectedVersion` 可选；若提供且与数据库当前版本不相等，返回 HTTP `409` 提示版本冲突（省略时直接覆盖保存并自增版本号）。
- 响应 `data`：
```json
{
  "version": 4,
  "updatedAt": "2026-12-07T09:12:00Z"
}
```

#### 3) 重置设置为默认 `POST /api/v1/config/reset-settings`（需登录）
- 仅将 `config.settings` 恢复为默认值，保留 `pages`、`dock`、`searchEngines`、`widgetData`。
- 响应 `data`：`{ "config": DesktopConfig, "version": 5, "updatedAt": "..." }`。

#### 4) 重置桌面图标为默认 `POST /api/v1/config/reset-icons`（需登录）
- 将 `config.pages` 和 `config.dock` 恢复为预置默认布局，保留 `settings`、`widgetData` 与自定义搜索引擎。
- 响应 `data`：`{ "config": DesktopConfig, "version": 6, "updatedAt": "..." }`。

---

### 3.3 云端历史备份（Cloud Backups）

#### 1) 获取备份列表 `GET /api/v1/backups`（需登录）
- 按 `createdAt DESC` 返回当前用户的所有历史备份元数据（不含完整 JSON 以减小体积）。
- 响应 `data`：
```json
{
  "items": [
    {
      "id": "backup-uuid",
      "note": "调整图标前手动备份",
      "source": "manual",
      "sizeBytes": 12480,
      "createdAt": "2026-12-07T09:15:00Z"
    }
  ]
}
```

#### 2) 立即创建云备份 `POST /api/v1/backups`（需登录）
- 请求体：
```json
{
  "note": "手动备份",
  "source": "manual",
  "config": null
}
```
  - `note`：可选，默认 `"手动备份"`
  - `source`：可选，`'manual' | 'auto'`，默认 `'manual'`
  - `config`：可选；若传入则快照该配置（并同步更新 `user_configs`），若省略/null 则直接快照当前云端 `user_configs`。
- 每用户最多保留最近 30 条备份，超出时自动清理最早的记录。
- 响应 `data`：`BackupRecord`（同列表单条结构）。

#### 3) 恢复指定备份 `POST /api/v1/backups/{id}/restore`（需登录）
- 先自动将恢复前的云端配置存为一条 `source = 'pre-restore'` 的安全备份，再将目标备份写入 `user_configs` 并自增版本号。
- 响应 `data`：`{ "config": DesktopConfig, "version": 7, "updatedAt": "..." }`。

#### 4) 删除指定备份 `DELETE /api/v1/backups/{id}`（需登录）
- 仅允许删除属于当前用户的备份。
- 响应 `data`：`{ "deleted": true, "id": "backup-uuid" }`。

#### 5) 获取最近备份时间 `GET /api/v1/backups/latest-time`（需登录）
- 响应 `data`：
```json
{
  "latestBackupAt": "2026-12-07T09:15:00Z",
  "totalBackups": 5
}
```

---

### 3.4 网址导航目录与预置（Directory & Presets）

#### 1) 获取导航分类与职业标签 `GET /api/v1/directory/categories`（公开）
- 返回 17 个一级导航分类 + 6 个职业子标签（推荐、产品经理、运营、设计师、编程、法律人）。
- 响应 `data`：
```json
{
  "categories": [
    { "id": "career", "name": "职业", "icon": "briefcase", "sortOrder": 1 }
  ],
  "roles": [
    { "id": "recommended", "name": "推荐", "sortOrder": 1 },
    { "id": "pm", "name": "产品经理", "sortOrder": 2 }
  ]
}
```

#### 2) 查询导航网站列表 `GET /api/v1/directory/links`（公开）
- Query 参数：
  - `category`：可选，分类 ID（如 `ai`、`tech`、`career`）
  - `role`：可选，职业标签 ID（如 `pm`、`designer`、`dev`）
  - `q`：可选，模糊匹配 `name` / `description` / `url`
  - `page`：可选，默认 `1`
  - `limit`：可选，默认 `40`，最大 `200`
- 响应 `data`：
```json
{
  "items": [
    {
      "id": "link-bilibili",
      "name": "哔哩哔哩",
      "url": "https://www.bilibili.com",
      "description": "国内知名的视频弹幕网站",
      "categoryId": "media",
      "roleTag": null,
      "icon": "https://www.bilibili.com/favicon.ico",
      "bgColor": "#FB7299",
      "iconText": "B站"
    }
  ],
  "total": 148,
  "page": 1,
  "limit": 40
}
```

#### 3) 获取默认预置数据 `GET /api/v1/directory/presets`（公开）
- 供游客模式初始化及重置操作使用。
- 响应 `data`：
```json
{
  "defaultDesktopPages": [],
  "defaultDock": [],
  "searchEngines": [],
  "defaultSettings": {},
  "defaultWidgetData": {}
}
```

#### 4) 抓取网站标题与图标 `GET /api/v1/directory/fetch-icon?url=...`（公开）
- 后端安全校验：仅允许 `http://` 与 `https://`，拒绝内网/回环 IP（`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `::1`, `localhost`）以防 SSRF。
- 请求目标页面（超时 5 秒，最多读取前 512KB HTML），提取 `<title>` 与最佳图标（优先 `apple-touch-icon` -> `shortcut icon` / `icon` -> 回退 `{origin}/favicon.ico`）。
- 即使目标站点超时/拦截，仍返回 HTTP `200`（`code: 0`）并给出基于域名的优雅回退数据。
- 响应 `data`：
```json
{
  "url": "https://github.com",
  "domain": "github.com",
  "title": "GitHub",
  "icon": "https://github.githubassets.com/favicons/favicon.svg",
  "fallbackColor": "#24292F",
  "iconText": "GH",
  "fetched": true
}
```

---

### 3.5 搜索与翻译代理（Search & Translate）

#### 1) 获取预置搜索引擎 `GET /api/v1/search/engines`（公开）
- 响应 `data`：`{ "engines": SearchEngine[] }`（包含 19 个内置搜索引擎）。

#### 2) 搜索联想建议代理 `GET /api/v1/search/suggest`（公开）
- Query 参数：
  - `q`：必填，搜索关键词
  - `engine`：可选，`'baidu' | 'bing' | 'google'`，默认 `'baidu'`
- 后端代理百度 / 必应联想接口（超时 2.5s，结果缓存在 `cache_entries` 10 分钟）；若上游超时或失败，优雅降级返回空数组 `[]`。
- 响应 `data`：
```json
{
  "query": "rust axum",
  "engine": "baidu",
  "suggestions": ["rust axum 教程", "rust axum sqlx", "rust axum websocket"]
}
```

#### 3) 快捷划词/输入翻译代理 `POST /api/v1/search/translate`（公开）
- 请求体：
```json
{
  "text": "Hello world",
  "from": "auto",
  "to": "zh-CN",
  "provider": "auto"
}
```
  - `from`：默认 `'auto'`
  - `to`：默认自动中英互译（若输入含中文则译为 `'en'`，否则 `'zh-CN'`）
  - `provider`：`'auto' | 'google' | 'mymemory'`
- 后端代理免费翻译接口（优先 Google Translate 公共 GTX 接口，失败回退 MyMemory API，超时 5s），结果缓存 1 小时。若全部上游不可达，返回 `fallbackUsed: true` 并附带各翻译网站直达外链。
- 响应 `data`：
```json
{
  "text": "Hello world",
  "translatedText": "你好世界",
  "detectedLang": "en",
  "targetLang": "zh-CN",
  "provider": "google",
  "fallbackUsed": false,
  "externalLinks": {
    "baidu": "https://fanyi.baidu.com/#auto/zh/Hello%20world",
    "google": "https://translate.google.com/?sl=auto&tl=zh-CN&text=Hello%20world",
    "deepl": "https://www.deepl.com/translator#en/zh/Hello%20world",
    "youdao": "https://fanyi.youdao.com/"
  }
}
```

---

### 3.6 壁纸中心（Wallpapers）

#### 1) 获取壁纸分类 `GET /api/v1/wallpapers/categories`（公开）
- 响应 `data`：
```json
{
  "categories": [
    { "id": "bing", "name": "必应每日 4K", "sortOrder": 1 },
    { "id": "curated", "name": "精选推荐", "sortOrder": 2 },
    { "id": "scenery", "name": "风景", "sortOrder": 3 },
    { "id": "minimal", "name": "极简", "sortOrder": 4 },
    { "id": "cyber", "name": "赛博", "sortOrder": 5 },
    { "id": "nature", "name": "自然", "sortOrder": 6 },
    { "id": "solid", "name": "纯色渐变", "sortOrder": 7 }
  ]
}
```

#### 2) 获取壁纸列表 `GET /api/v1/wallpapers/list?category=curated`（公开）
- Query 参数：`category`（默认 `curated`；传 `bing` 时后端代理必应每日壁纸 `HPImageArchive.aspx?format=js&idx=0&n=8&mkt=zh-CN` 并缓存 6 小时，离线时优雅回退精选壁纸；传 `solid` 返回纯色与渐变集合；传 `all` 返回全部预置壁纸）。
- 响应 `data`：
```json
{
  "category": "bing",
  "items": [
    {
      "id": "bing-20261207",
      "category": "bing",
      "type": "image",
      "title": "雪山日出",
      "url": "https://cn.bing.com/th?id=OHR..._UHD.jpg",
      "thumbnail": "https://cn.bing.com/th?id=OHR..._1920x1080.jpg",
      "fallbackColor": "#1e293b",
      "copyright": "© Bing"
    }
  ]
}
```

#### 3) 壁纸收藏（需登录）
- **`GET /api/v1/wallpapers/favorites`**：返回 `{ "items": WallpaperFavorite[] }`。
- **`POST /api/v1/wallpapers/favorites`**：
  - 请求体：`{ "wallpaperId": "bing-20261207", "type": "image", "url": "https://...", "thumbnail": "https://...", "title": "雪山日出" }`
  - 响应 `data`：`WallpaperFavorite`（含 `id`, `wallpaperId`, `type`, `url`, `thumbnail`, `title`, `createdAt`）。
- **`DELETE /api/v1/wallpapers/favorites/{id}`**：
  - 响应 `data`：`{ "deleted": true, "id": "..." }`。

---

### 3.7 文件上传（Uploads）

#### 1) 上传图片 `POST /api/v1/upload`（可选登录）
- Content-Type：`multipart/form-data`
- 表单字段：
  - `file`：图片文件（必填）
  - `purpose`：可选，`'wallpaper' | 'icon' | 'avatar'`，默认 `'wallpaper'`
- 校验规则：
  - 最大大小 **10MB**（超出返回 HTTP `413`）
  - 允许扩展名与 MIME：`image/png` (`.png`), `image/jpeg` (`.jpg`/`.jpeg`), `image/webp` (`.webp`), `image/gif` (`.gif`), `image/x-icon` / `image/vnd.microsoft.icon` (`.ico`), `image/svg+xml` (`.svg`，仅限 `icon` 且需基础安全检查)
- 文件保存为 `data/uploads/{uuid}.{ext}`，通过静态路由 `/uploads/{uuid}.{ext}` 访问。
- 响应 `data`：
```json
{
  "id": "upload-uuid",
  "url": "/uploads/550e8400-e29b-41d4-a716-446655440000.webp",
  "filename": "550e8400-e29b-41d4-a716-446655440000.webp",
  "originalName": "my-wallpaper.webp",
  "mimeType": "image/webp",
  "sizeBytes": 452100,
  "purpose": "wallpaper"
}
```

---

### 3.8 小组件后端支持（Widgets）

#### 1) 天气查询代理 `GET /api/v1/widgets/weather`（公开）
- Query 参数：
  - `city`：可选，默认 `'北京'`（当未提供 `lat`/`lon` 时先调用 Open-Meteo Geocoding API 解析坐标）
  - `lat` & `lon`：可选，经纬度坐标
- 后端代理 Open-Meteo API，缓存 30 分钟；若网络不可达则优雅返回带 `isFallback: true` 的默认天气数据，保证桌面天气卡片始终正常渲染。
- 响应 `data`：
```json
{
  "city": "北京",
  "country": "中国",
  "lat": 39.9042,
  "lon": 116.4074,
  "temperature": 12.5,
  "feelsLike": 10.8,
  "humidity": 42,
  "windSpeed": 11.2,
  "weatherCode": 1,
  "conditionText": "晴间多云",
  "icon": "partly-cloudy",
  "daily": [
    {
      "date": "2026-12-07",
      "tempMax": 14.0,
      "tempMin": 3.0,
      "weatherCode": 1,
      "conditionText": "晴间多云"
    }
  ],
  "updatedAt": "2026-12-07T09:00:00Z",
  "isFallback": false
}
```

---

### 3.9 AI 快捷对话代理与加密云端 Key 同步（AI Assistant）

#### 1) 对话代理 `POST /api/v1/ai/chat`（公开；当 `useCloudKey: true` 时需登录）
- 解决浏览器直连第三方 OpenAI 兼容接口的 CORS 问题；后端**绝不在日志或数据库中记录明文 `apiKey`**。
- 请求体：
```json
{
  "baseUrl": "https://api.openai.com/v1",
  "apiKey": "sk-...",
  "model": "gpt-4o-mini",
  "messages": [
    { "role": "system", "content": "你是一个简洁高效的桌面助手。" },
    { "role": "user", "content": "帮我写一个 Rust Hello World" }
  ],
  "temperature": 0.7,
  "stream": true,
  "useCloudKey": false
}
```
  - 当 `useCloudKey: true` 时：校验用户已登录，从 `ai_user_settings` 读取并 AES-256-GCM 解密 `api_key_encrypted`；若请求中未传 `baseUrl` / `model`，则使用云端保存的 `baseUrl` / `model`。
  - 后端转发至 `{baseUrl.trim_end_matches('/')}/chat/completions`（携带 `Authorization: Bearer {apiKey}`）。
- 响应：
  - 当 `stream: true`（默认）：透传 SSE，响应头 `Content-Type: text/event-stream; charset=utf-8`，`Cache-Control: no-cache`，逐块转发 `data: {...}\n\n` 直至 `data: [DONE]\n\n`。
  - 当 `stream: false`：返回统一信封：
    ```json
    {
      "code": 0,
      "data": {
        "content": "fn main() { println!(\"Hello, world!\"); }",
        "model": "gpt-4o-mini",
        "usage": { "promptTokens": 20, "completionTokens": 15, "totalTokens": 35 }
      },
      "message": "ok"
    }
    ```

#### 2) 获取云端 AI 配置 `GET /api/v1/ai/settings`（需登录）
- 永远不返回明文 `apiKey`，仅返回脱敏掩码 `maskedApiKey`（如 `sk-****a1b2`）。
- 响应 `data`：
```json
{
  "syncEnabled": true,
  "baseUrl": "https://api.openai.com/v1",
  "model": "gpt-4o-mini",
  "hasCloudKey": true,
  "maskedApiKey": "sk-****a1b2",
  "updatedAt": "2026-12-07T09:00:00Z"
}
```

#### 3) 更新/开启云端加密同步 `PUT /api/v1/ai/settings`（需登录）
- 请求体：
```json
{
  "syncEnabled": true,
  "baseUrl": "https://api.openai.com/v1",
  "model": "gpt-4o-mini",
  "apiKey": "sk-xxxx"
}
```
  - 若 `syncEnabled: true` 且提供了非空 `apiKey`：使用服务器 AES-256-GCM 密钥 + 随机 12 字节 nonce 加密后存入 `api_key_encrypted`（Base64）与 `api_key_nonce`（Base64），并保存脱敏显示值 `api_key_masked`。
  - 若 `syncEnabled: true` 且 `apiKey` 省略或为空字符串：保留已存储的加密 Key，仅更新 `baseUrl` 和 `model`。
  - 若 `syncEnabled: false`：清空 `api_key_encrypted`、`api_key_nonce`、`api_key_masked`。
- 响应 `data`：同 `GET /api/v1/ai/settings`。

#### 4) 清除云端 AI 配置与加密 Key `DELETE /api/v1/ai/settings`（需登录）
- 删除当前用户的 `ai_user_settings` 记录。
- 响应 `data`：`{ "deleted": true }`。

---

## 4. SQLite 数据库表结构（DDL）

后端启动时执行 `PRAGMA foreign_keys = ON;`、`PRAGMA journal_mode = WAL;` 并按以下 DDL 自动初始化/迁移 10 张核心表：

```sql
-- 1. 用户表
CREATE TABLE IF NOT EXISTS users (
    id            TEXT PRIMARY KEY,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    email         TEXT UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    nickname      TEXT NOT NULL,
    avatar        TEXT,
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
    user_id       TEXT, -- 可空，支持游客与登录用户上传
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
```

---

## 5. 安全与工程约束

1. **密码哈希**：使用 `argon2` crate 的 `Argon2::default()`（Argon2id）与随机 Salt，禁止明文或弱哈希存储。
2. **AES-256-GCM 加密**：使用 `SHA-256(AI_ENCRYPTION_KEY)` 生成 32 字节密钥，每次写入生成全新 12 字节随机 Nonce。
3. **SSRF 防护**：`GET /api/v1/directory/fetch-icon` 禁止访问私网/本地地址；响应体硬限制 512KB，超时 5s。
4. **上传限制**：`tower-http` `RequestBodyLimitLayer` 与 multipart 读取双重限制单文件 <= 10MB；文件名强制重写为 UUID + 白名单扩展名，杜绝路径穿越。
5. **优雅降级**：天气、搜索建议、翻译、必应壁纸、图标抓取等所有依赖外网的接口在断网或上游超时时必须回退到本地默认值，不得导致前端白屏或崩溃。
