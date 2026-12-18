# WebDesk Cloud Desktop — Authoritative API & Data Contract

> **版本**：v2.0 契约基线  
> **适用范围**：`backend/` (Rust: Axum 0.8 + Tokio + SQLx 0.8 + SQLite)、`frontend/` (React 19 + TypeScript + Vite + Tailwind CSS v4 + Zustand + dnd-kit) 与 `extension/` (Chrome / Edge / Firefox Manifest V3)  
> **跨端类型与常量真源**：`packages/shared/src/types/`（由 `frontend/src/types/index.ts` 原样重导出）、`packages/shared/constants.json` 与 `packages/shared/src/constants.ts`  
> **预置数据真源**：`docs/presets.json`（全栈唯一预置真源）

---

## 1. 全局约定

### 1.1 基础路径、编码与请求追踪
- 所有 REST API 统一挂载在 `/api/v1` 前缀下；当存在前端 SPA 构建产物（`FRONTEND_DIST_DIR/index.html`）时，未知的 `/api/v1/*` 路径仍由独立 API Fallback 统一返回 JSON `404`（`{ "code": 404, "message": "接口不存在" }`），绝不会误回退为 `index.html`。
- 静态上传文件挂载在 `/uploads/{filename}`，并强制附加沙箱安全响应头：`Content-Security-Policy: default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'` 与 `X-Content-Type-Options: nosniff`；成功响应同时返回 `Cache-Control: private, max-age=31536000, immutable`。
- 主站页面与 API 响应统一附加基线安全响应头（含 `Content-Security-Policy`、`Permissions-Policy`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: strict-origin-when-cross-origin`，以及当 `COOKIE_SECURE=true` 时下发 `Strict-Transport-Security: max-age=31536000; includeSubDomains`）；SPA 静态托管采用分级缓存策略（`index.html` 使用 `Cache-Control: no-cache`，带内容哈希的 `/assets/*` 使用 `Cache-Control: public, max-age=31536000, immutable`）。
- 字符编码统一为 **UTF-8（无 BOM）**；JSON 响应头为 `Content-Type: application/json; charset=utf-8`。
- **请求追踪头（`x-request-id`）**：所有 HTTP 响应统一返回 `x-request-id` 响应头。若客户端请求头携带合法可见 ASCII `x-request-id`（长度 `1..=64`），后端原样复用并回传；否则自动生成 UUIDv4 并打入服务端结构化 `tracing` 日志 span。
- 时间戳统一使用固定宽度 ISO-8601 UTC 字符串（含毫秒，例如 `2026-12-07T09:00:00.000Z`）。
- JSON 字段命名统一使用 **`camelCase`**；SQLite 表列名统一使用 **`snake_case`**。

### 1.2 统一响应信封（Envelope）与请求体限制
除静态文件 `/uploads/*` 与 Prometheus 文本指标端点 `/metrics` 外，所有接口（含参数反序列化失败、缺少 `Content-Type: application/json`、JSON 语法错误、Query 解析失败、`multipart/form-data` 非法请求头及请求体超限）均由后端自定义提取器（`AppJson` / `AppQuery` / `AppBytes` / `AppMultipart`）与 `AppError` 统一返回 JSON 信封，绝不泄露裸纯文本报错或内部数据库堆栈细节。
- 常规 JSON 接口默认请求体上限为 **1MB**；图片上传接口 `POST /api/v1/upload` 请求体上限为 **12MB**（单文件上限 **10MB**）。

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
  "message": "未登录或登录已过期",
  "errorCode": "UNAUTHORIZED"
}
```
- `errorCode`（可选稳定机器语义错误码，定义见 `@webdesk/shared` `API_ERROR_REASON_CODES`）：便于前端双语 i18n 精确映射提示与业务分支处理，常见枚举值包括：
  `BAD_REQUEST`、`VALIDATION_FAILED`、`UNAUTHORIZED`、`INVALID_CREDENTIALS`、`SESSION_REVOKED`、`FORBIDDEN`、`REGISTRATION_DISABLED`、`MAX_USERS_REACHED`、`NOT_FOUND`、`CONFLICT`、`USER_ALREADY_EXISTS`、`CONFIG_VERSION_CONFLICT`、`PAYLOAD_TOO_LARGE`、`QUOTA_EXCEEDED`、`UNPROCESSABLE_ENTITY`、`TOO_MANY_REQUESTS`、`INTERNAL_SERVER_ERROR`、`BAD_GATEWAY`、`SERVICE_UNAVAILABLE`、`DATABASE_BUSY`。

### 1.3 错误码规范
| HTTP Status | `code` | 含义 |
| --- | --- | --- |
| 200 / 201 | `0` | 成功 |
| 400 | `400` | 请求参数格式错误、JSON 语法错误或校验失败 |
| 401 | `401` | 未认证 / Token 无效、已过期或已被吊销 |
| 403 | `403` | 无权限访问该资源（或 SSRF / 安全策略拦截） |
| 404 | `404` | 资源不存在（如未知备份 ID 或未找到城市） |
| 409 | `409` | 资源冲突（用户名/邮箱已存在或乐观锁 `expectedVersion` 版本冲突） |
| 413 | `413` | 请求体或上传文件超出大小限制（JSON > 1MB 或上传文件 > 10MB） |
| 422 | `422` | 语义校验失败（如不支持的文件类型、Magic Bytes 不匹配或不安全 SVG） |
| 429 | `429` | 请求过于频繁（触发登录/注册防爆破或公开/写操作/代理接口滑动窗口限流，响应附带 `Retry-After: 60`） |
| 500 | `500` | 服务器内部错误（客户端统一收到脱敏提示 `"服务器内部错误"`） |
| 502 | `502` | 上游代理服务不可用（客户端统一收到脱敏提示 `"上游服务请求失败，请稍后重试"`） |
| 503 | `503` | 服务降级或数据库忙超时（如 `/api/v1/health` 探测到磁盘/DB 不可写，或 SQLite 连接池/写锁超时并附带 `Retry-After: 5`） |

> **限流作用域说明**：后端内置的分片滑动窗口限流器驻留在单实例进程内存中（适配 WebDesk 单实例 SQLite WAL 架构，零外部 Redis 依赖，重启后窗口清零）。如需多节点/边缘防护或更细粒度 WAF 策略，建议在前端反向代理（Nginx / Caddy / Traefik / Cloudflare）叠加边缘限流。

### 1.4 认证传输方式与 Token 版本吊销机制
支持以下两种方式（后端中间件按顺序优先读取 `Authorization`，若无则读取 Cookie）：
1. **HttpOnly Cookie（Web 主站默认）**：`webdesk_token=<JWT>`，`HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`（`COOKIE_SECURE=true` 时附加 `Secure`）。前端 `fetch` 携带 `credentials: 'include'`。
2. **Bearer Token（浏览器扩展跨源同步默认）**：`Authorization: Bearer <JWT>`。

JWT 使用 **HS256** 签名，Payload 结构包含与 `users.token_version` 绑定的 `ver` 版本号及可选多端会话标识 `sid`：
```json
{
  "sub": "user-uuid",
  "username": "alice",
  "ver": 0,
  "sid": "session-uuid",
  "exp": 1765700000,
  "iat": 1765095200
}
```
- **服务端双层吊销机制（`users.token_version` + `user_sessions`）**：`AuthUser` 中间件每次鉴权时校验 JWT 中的 `ver` 是否严格等于数据库当前 `users.token_version`；若 Token 绑定了会话 `sid`，同时校验该会话记录仍有效且未被吊销（吊销后返回 HTTP `401` 与 `errorCode: "SESSION_REVOKED"`）。
  - **单端/选择性吊销**：用户可通过 `GET /api/v1/auth/sessions` 查看当前账号活跃设备列表，通过 `DELETE /api/v1/auth/sessions/{id}` 踢下线单个设备，或通过 `POST /api/v1/auth/sessions/revoke-others` 保留当前设备并吊销其他全部会话。
  - **全端即时吊销**：当用户执行 **修改密码（`PUT /api/v1/user/password`）**、**自助注销账号（`DELETE /api/v1/user/me`）** 或运维 CLI `--reset-password` 时，后端原子执行 `token_version = token_version + 1` 并清理会话记录，此前签发的所有 Cookie 与 Bearer Token 立即失效。
- **Cookie 状态变更 CSRF 校验**：当写请求通过 `HttpOnly` Cookie 认证（未携带 `Authorization: Bearer`）时，后端校验 `Origin` 头必须命中 `CORS_ORIGINS` / `ALLOWED_EXTENSION_IDS` 白名单，**或满足严格同源条件**（`Origin` 的 host+port 与请求 `Host` 头严格一致，且当请求携带 `Sec-Fetch-Site` 头时其值必须为 `same-origin`）。

### 1.5 环境变量（Backend）
| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 监听地址（只要绑定非回环地址如 `0.0.0.0`，无论 `DEV_MODE` 为何值，均强制触发生产高强度密钥校验） |
| `PORT` | `3000` | 监听端口 |
| `WEBDESK_ENV` | 空 | 运行环境标识；设为 `production` 或 `prod` 时强制校验高强度生产密钥，且**显式阻断同时开启 `DEV_MODE=true`** |
| `DEV_MODE` | `false` | 开发模式开关（**生产必须为 `false`**）；仅 `true` 时放行任意 `http://localhost:*` / `http://127.0.0.1:*` 端口与任意开发态浏览器扩展 ID 跨域请求（注：若 `WEBDESK_ENV=production|prod` 则拒绝启动；若 `HOST` 为非回环地址或 `TRUST_PROXY_HEADERS=true`，仍强制校验生产密钥） |
| `DATABASE_URL` | `sqlite:data/webdesk.db?mode=rwc` | SQLite 数据库连接串（Docker 容器内默认为 `sqlite:/app/data/webdesk.db?mode=rwc`） |
| `UPLOAD_DIR` | `data/uploads` | 上传图片保存目录（Docker 容器内默认为 `/app/data/uploads`；启动期 fail-fast 校验可写性，暂存文件写入同级 `.<basename>_tmp` 目录） |
| `FRONTEND_DIST_DIR` | `../frontend/dist` | 前端构建产物目录（Docker 容器内为 `/app/frontend-dist`；存在 `index.html` 时自动挂载 SPA 静态服务与 History 回退） |
| `PRESETS_PATH` | `../docs/presets.json` | 可选预置种子 JSON 覆盖路径；未设置或磁盘未找到时自动使用编译期 `include_str!` 内嵌的 `docs/presets.json` |
| `JWT_SECRET` | 开发默认值（生产强制校验） | HS256 JWT 签名密钥；非回环 `HOST`、生产模式或 `TRUST_PROXY_HEADERS=true` 时必须为非默认值且长度 **>= 32 字节**（亦支持通过 `JWT_SECRET_FILE` 从 Docker Secrets 文件读取） |
| `JWT_SECRET_FILE` | 空 | 可选 Docker Secrets 密钥文件路径；当 `JWT_SECRET` 未直接设置时自动读取并修剪首尾空白 |
| `JWT_SECRET_PREVIOUS` | 空 | 可选上一代 JWT 密钥（亦支持 `JWT_SECRET_PREVIOUS_FILE`），用于密钥无停机轮换期间继续验签旧会话 Token |
| `JWT_EXPIRES_DAYS` | `30` | Token 有效天数（合法范围 `1..=365`） |
| `COOKIE_SECURE` | `false` | HTTPS 部署时设为 `true`（Docker Compose 默认 `true`；本机或局域网纯 HTTP 测试 Compose 时需设为 `false`） |
| `CORS_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | 允许跨域访问的 Web 来源白名单，同时用于 Cookie 状态变更 CSRF 校验（英文逗号分隔，严禁包含 `*`；严格同源请求会自动放行） |
| `ALLOWED_EXTENSION_IDS` | `gcjapfhfjkajhphodmbapdfgafoodajg` | 生产模式下允许跨域访问的 `chrome-extension://` / `moz-extension://` 扩展 ID 白名单（英文逗号分隔） |
| `ALLOW_REGISTRATION` | `true` | 是否开放新用户注册；设为 `false` 时 `POST /api/v1/auth/register` 返回 HTTP `403`（适合个人私有自托管在建号后关闭注册） |
| `MAX_USERS` | 空（不限制） | 可选最大注册用户数硬上限（**非负整数**，`0` 等效于禁止新用户注册）；达到上限时 `POST /api/v1/auth/register` 返回 HTTP `403` |
| `TRUST_PROXY_HEADERS` | `false` | 是否信任反向代理转发头（`X-Forwarded-For` / `X-Real-IP`）；**必须同时满足 `TRUST_PROXY_HEADERS=true` 且直连 TCP 来源命中 `TRUSTED_PROXIES`** 时才会解析代理头用于客户端 IP 限流（开启时同步触发生产密钥强制校验） |
| `TRUSTED_PROXIES` | `127.0.0.1/32,::1/128` | 受信任的反向代理 IP 或 CIDR 网段白名单（英文逗号分隔，同时支持裸 IP 如 `127.0.0.1,::1` 与 IPv4/IPv6 CIDR 如 `127.0.0.1/32,::1/128,172.16.0.0/12`，配合 `TRUST_PROXY_HEADERS=true` 防止伪造 `X-Forwarded-For` 绕过限流） |
| `MAX_UPLOAD_QUOTA_MB` | `100` | 单用户累计上传文件（壁纸/图标/头像）存储配额上限（单位 MB，默认 100MB；超出返回 HTTP `413`，可通过 `GET /api/v1/uploads` 查询用量并用 `DELETE /api/v1/upload/{id}` 删除旧文件释放配额） |
| `UPLOAD_RATE_LIMIT_PER_MIN` | `20` | 单用户/客户端每分钟调用 `POST /api/v1/upload` 文件上传接口的滑动窗口请求上限（默认 `20`，超限返回 HTTP `429`） |
| `ARGON2_MAX_CONCURRENCY` | `6` | Argon2id 密码哈希与校验全局并发信号量上限（合法范围 `1..=64`，默认 `6`），避免高并发登录/注册请求导致 CPU 与内存抖动 |
| `SHARE_REQUIRE_AUTH` | `false` | 是否要求登录才允许创建 6 位桌面分享短码（`POST /api/v1/share`）；默认 `false` 支持免登录快传，公网私有实例设为 `true` 后未登录创建分享返回 HTTP `401` |
| `DIRECTORY_PROXY_RATE_LIMIT_PER_MIN` | `60` | 单客户端 IP 每分钟调用 `/api/v1/directory/fetch-icon` 与 `/api/v1/directory/check-embed` 站点探测接口的滑动窗口请求上限（超限返回 HTTP `429`） |
| `DIRECTORY_PROXY_REQUIRE_AUTH` | `false` | 是否要求登录后才允许调用 `/api/v1/directory/fetch-icon` 与 `/api/v1/directory/check-embed` 站点探测代理接口；公网私有实例可设为 `true` 阻断匿名探测（未登录返回 HTTP `401`） |
| `DAILY_HOT_API_URL` | 空（未配置） | 可选外置 `DailyHotApi` 实例地址（例如 `http://dailyhot:6688`）；启动时校验，允许 Docker/私网容器通信，仍拦截链路本地/云元数据 IP（`169.254.0.0/16`、`fe80::/10`、`metadata.google.internal`、`0.0.0.0`）；未配置或不可达时自动回退 Rust 原生直连抓取 |
| `RUST_LOG` | `info` | 服务端日志输出级别（`trace \| debug \| info \| warn \| error`，兼容 `tracing_subscriber::EnvFilter` 模块级过滤语法） |
| `LOG_FORMAT` | `text` | 服务端日志输出格式：`text`（默认可读文本）或 `json`（单行结构化 JSON 日志） |
| `METRICS_TOKEN` | 空（关闭） | 可选 Prometheus 文本指标端点鉴权令牌；留空且未配置 `METRICS_TOKEN_FILE` 时 `/metrics` 与 `/api/v1/metrics` 返回 HTTP `404`，生产/严格模式下配置时强制要求长度 **>= 32 字节**；配置后需通过 `Authorization: Bearer <token>` 或 `X-Metrics-Token: <token>` 采集指标（附带鉴权失败按 IP 限流） |
| `METRICS_TOKEN_FILE` | 空 | 可选 Docker Secrets / Kubernetes Secret 挂载的 Prometheus 指标令牌文件路径；当 `METRICS_TOKEN` 未直接设置时自动读取并修剪首尾空白 |

---

## 2. 核心数据模型

完整 TypeScript 定义见 `packages/shared/src/types/`（由 `frontend/src/types/index.ts` 原样重导出）。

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
  | 'clock'
  | 'countdown'
  | 'hotlist'
  | 'quotes';
export type SystemAction =
  | 'settings'
  | 'wallpaper'
  | 'add-icon'
  | 'bookmarks'
  | 'extensions'
  | 'guide'
  | 'json-tool'
  | 'qrcode-tool'
  | 'translate-tool';
export type AppLocale = 'zh-CN' | 'en-US';
export type TranslateEngine = 'google' | 'mymemory' | 'baidu' | 'deepl';
export type TranslateProvider = 'auto' | TranslateEngine;

export interface TileShellStyle {
  opacity?: number;
  borderRadius?: number;
  glass?: boolean;
  bgTint?: string;
  frameless?: boolean;
}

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
  widgetType?: WidgetType;  // 仅 type === 'widget' 时有效（后端使用开放式 Option<String> 无损兼容扩展组件）
  action?: SystemAction;    // 仅 type === 'system' | 'tool' 时有效
  config?: Record<string, unknown>; // 实例级小组件/图标扩展配置槽（前后端 100% 无损往返）
  shell?: TileShellStyle;   // 实例级卡片容器外观覆盖槽
}

export interface DesktopPage {
  id: string;
  name: string;
  items: DesktopItem[];
  pinned?: boolean;         // 是否锁定为首屏常驻主页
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
    preferredTranslateEngine?: TranslateEngine; // 'google' | 'mymemory' | 'baidu' | 'deepl'
    localSearchFirst?: boolean;        // 是否优先展示本地书签/工具混合检索结果
    tabSwitchEngine?: boolean;         // 可选旧版 Tab 切换引擎开关（默认 false 以满足 WCAG 2.1.2 键盘焦点规范）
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
    showGreeting?: boolean;        // 是否显示五时段人文问候语
    greetingName?: string;         // 个性化问候称呼（最长 64 字符）
    showNaturalWeather?: boolean;  // 是否在时钟下方显示跨日自然语言天气摘要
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
    theme: 'light' | 'dark' | 'auto' | 'sunset';
    locale?: AppLocale;                // 界面语言（'zh-CN' | 'en-US'）
    scrollSwitchPage: boolean;
    showPageIndicator: boolean;
    showAdvancedSettings?: boolean;
    potatoMode?: 'auto' | 'on' | 'off'; // 默认 'off'（始终关闭）
    customFontFamily?: string;     // 最长 256 字符
    customFontUrl?: string;        // 最长 2048 字符
    customCss?: string;            // 最长 65536 字符（前端经 cssSafety.ts 消毒注入）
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
  color?: string;            // 便签背景色（随桌面配置同步到云端）
  theme?: 'amber' | 'sky' | 'emerald' | 'rose' | 'slate'; // 便签预设语义主题
  updatedAt: string;
}

export interface PomodoroState {
  focusMinutes: number;      // 默认 25
  shortBreakMinutes: number; // 默认 5
  longBreakMinutes: number;  // 默认 15
  completedCount: number;
  dailyHistory?: Record<string, number>; // 按 YYYY-MM-DD 记录每日完成番茄数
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
  extra?: Record<string, unknown>; // 顶层扩展字段（前后端 100% 无损往返保存）
}
```

---

## 3. REST API 接口规范

### 3.0 存活探针、健康检查与可选 Prometheus 指标
- **`GET /api/v1/livez`**（公开，零磁盘 / SQLite I/O）
  - 轻量进程存活探针，不执行 SQLite 查询或磁盘写入探测，专供 Kubernetes `livenessProbe` 使用（避免瞬时磁盘或数据库锁抖动触发不必要的 Pod 重启循环），进程存活时直接返回 **HTTP `200`**，`{ "code": 0, "data": { "status": "ok" }, "message": "ok" }`。
- **`GET /api/v1/health`**（公开，就绪 / 启动探针）
- 探测 SQLite 读写能力与上传目录写入能力（内部采用 10 秒单飞 TTL 缓存并在隔离暂存目录写入 `.write-probe-*`，防止高频探针引发 IOPS 放大），供 Kubernetes `startupProbe` / `readinessProbe` 与 Docker `HEALTHCHECK` 使用：
  - 当 `dbWritable === true && uploadDirWritable === true` 时返回 **HTTP `200`**，`{ "code": 0, "data": { "status": "ok", ... }, "message": "ok" }`；
  - 当任一探测失败（`!dbWritable || !uploadDirWritable`）时返回 **HTTP `503 Service Unavailable`**，`{ "code": 503, "errorCode": "SERVICE_UNAVAILABLE", "data": { "status": "degraded", ... }, "message": "degraded" }`（内置 `--healthcheck` 探针亦严格要求 HTTP `200` 才判定容器健康）。
- 类型定义（`@webdesk/shared` `HealthData`）：
```ts
export interface HealthData {
  status: string;
  version: string;
  time: string;
  dbWritable?: boolean;
  uploadDirWritable?: boolean;
}
```
- 正常响应 `data`（HTTP `200`）：
```json
{
  "status": "ok",
  "version": "2.0.0",
  "time": "2026-12-09T09:00:00.000Z",
  "dbWritable": true,
  "uploadDirWritable": true
}
```
- **`GET /metrics` / `GET /api/v1/metrics`**（可选，受 `METRICS_TOKEN` / `METRICS_TOKEN_FILE` 门控）：
  - 未配置 `METRICS_TOKEN` 且未配置 `METRICS_TOKEN_FILE` 时直接返回 HTTP `404`；
  - 配置后需携带 `Authorization: Bearer <METRICS_TOKEN>` 或 `X-Metrics-Token: <METRICS_TOKEN>`（不匹配返回 HTTP `401` 且受按 IP 滑动窗口防爆破限流），返回 Prometheus 文本格式的运行指标（含请求分布 `webdesk_http_requests_*`、限流 `webdesk_http_rate_limited_total`、双层缓存命中、SQLite 连接池、异步日志丢弃计数 `webdesk_logs_dropped_total` 等，抓取与告警模板见 [docs/deploy/prometheus/prometheus.yml](deploy/prometheus/prometheus.yml) 与 [docs/deploy/prometheus/alerts.yml](deploy/prometheus/alerts.yml)）。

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
  - `username`：必填，**2~32 字符**（字母/数字/下划线/连字符 `^[A-Za-z0-9_-]{2,32}$`）
  - `email`：可选（可传 `null` 或省略），若提供须合法且全局唯一（最长 128 字符）
  - `password`：必填，6~128 字符
  - `nickname`：可选，默认等于 `username`（最长 64 字符）
- 限流与注册开关保护：
  - 当 `ALLOW_REGISTRATION=false` 时直接返回 HTTP `403`（注册已关闭）；
  - 当配置了 `MAX_USERS` 且现有用户数已达上限时返回 HTTP `403`；
  - 按客户端 IP 进行滑动窗口注册频率限制（60 秒内超过 15 次返回 HTTP `429`）。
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
- 失败返回 HTTP `401`（`用户名或密码错误`）；同一 IP + 账号在 5 分钟滑动窗口内连续失败达 10 次返回 HTTP `429`（登录成功后自动清零失败计数）；单账号成功登录签发亦受每分钟 **20 次**（`AUTH_LOGIN_SUCCESS_PER_MIN`）与单用户最多 **50 个**活跃会话配额（`MAX_ACTIVE_SESSIONS_PER_USER`，超出自动淘汰最旧活跃会话）保护。

#### 3) 退出登录 `POST /api/v1/auth/logout`（公开，可选携带认证凭证）
- 清除 `webdesk_token` Cookie（`Max-Age=0`）。
- 若请求携带有效登录凭证（Cookie 或 Bearer Token）：
  - **携带会话 `sid`（默认多端会话 Token）**：仅将当前设备对应的 `user_sessions` 记录标记 `revoked_at = now` 并失效该 `sid` 内存缓存，不影响该账号在其他设备上的登录状态；
  - **不带 `sid`（历史遗留无会话旧 Token）**：将当前用户 `users.token_version` 原子自增 `+ 1` 并撤销该账号全部活跃会话，使此前签发的全部旧 Token 即时失效。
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
- 校验原密码通过后更新 Argon2id 密码哈希，并原子执行 `users.token_version = token_version + 1` 吊销所有旧会话 Token（客户端需使用新密码重新登录获取新 Token）。
- 响应 `data`：`{ "updated": true }`。

#### 7) 自助注销账号 `DELETE /api/v1/user/me`（需登录）
- 请求体：
```json
{
  "currentPassword": "Password123!"
}
```
- 行为说明：
  - 校验当前登录用户的 `currentPassword`（校验失败返回 HTTP `400`，并纳入认证失败防爆破限流与并发防 TOCTOU 保护）；
  - 校验通过后在数据库事务中删除 `users` 记录（外键 `ON DELETE CASCADE` 自动级联清除 `user_configs`、`config_backups`、`wallpaper_favorites`、`user_sessions`），并将该用户关联的 `uploads` 记录置空 `user_id = NULL`（供后台孤儿上传物理回收任务清理磁盘文件）；
  - 同步清除 `webdesk_token` Cookie 并吊销当前会话缓存，使此前签发的全部 Token 立即失效。
- 响应 `data`：`{ "deleted": true }`。

#### 8) 多端活跃会话管理（需登录）
- **`GET /api/v1/auth/sessions`**：列出当前账号未过期活跃设备会话（按最近活跃时间倒序，默认最多返回 `MAX_SESSIONS_LIST_LIMIT = 100` 条；单账号最多保留 `MAX_ACTIVE_SESSIONS_PER_USER = 50` 个并发活跃会话）。
  - 响应 `data`（`UserSessionsResponse`）：
```json
{
  "items": [
    {
      "id": "session-uuid",
      "deviceLabel": "Chrome · Windows",
      "userAgent": "Mozilla/5.0 ...",
      "ipPrefix": "203.0.113.0/24",
      "createdAt": "2026-12-08T08:00:00.000Z",
      "lastSeenAt": "2026-12-08T09:15:00.000Z",
      "expiresAt": "2026-12-15T08:00:00.000Z",
      "isCurrent": true
    }
  ]
}
```
- **`DELETE /api/v1/auth/sessions/{id}`**：吊销归属于当前用户的指定会话（不可越权删除他人会话；不存在返回 HTTP `404`）。
  - 响应 `data`：`{ "deleted": true, "id": "session-uuid" }`。
- **`POST /api/v1/auth/sessions/revoke-others`**：保留当前会话并批量吊销该账号在其他设备/浏览器上的全部活跃会话。
  - 响应 `data`（`RevokeOtherSessionsResponse`）：`{ "revokedCount": 2 }`。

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

#### 1a) 轻量探测云端版本号 `GET /api/v1/config/version`（需登录，v2.1.0+）
- 仅查询 `user_configs.version` 与 `updated_at`（不反序列化完整配置 JSON），用于多端切回标签页时静默判断是否需要拉取最新云端桌面。
- 响应 `data`：`{ "version": 3, "updatedAt": "2026-12-09T13:00:00Z" }`（无记录时返回 `version: 0`）。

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
- 重置前自动将当前云端配置存为一条 `source = 'pre-reset'` 的安全备份，再将 `config.settings` 恢复为默认值，保留 `pages`、`dock`、`searchEngines`、`widgetData`。
- 响应 `data`：`{ "config": DesktopConfig, "version": 5, "updatedAt": "..." }`。

#### 4) 重置桌面图标为默认 `POST /api/v1/config/reset-icons`（需登录）
- 重置前自动将当前云端配置存为一条 `source = 'pre-reset'` 的安全备份，再将 `config.pages` 和 `config.dock` 恢复为预置默认布局，保留 `settings`、`widgetData` 与自定义搜索引擎。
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
- 请求体（可为空请求体或 JSON）：
```json
{
  "note": "手动备份",
  "source": "manual",
  "config": null
}
```
  - `note`：可选，默认 `"手动备份"`（最长 120 字符）
  - `source`：可选，`'manual' | 'auto'`，默认 `'manual'`
  - `config`：可选；若传入则快照该配置，若省略/`null` 则快照当前云端 `user_configs`（尚无记录时快照默认预置配置）。**创建备份仅向 `config_backups` 插入快照，不会无锁覆写 `user_configs` 或抬升其乐观锁 `version`**，确保不打断前端并发乐观锁保存。
- **分组独立配额**：每用户独立保留最近 **20 条手动备份**（`source = 'manual'`）与最近 **20 条系统/自动安全备份**（`source IN ('auto', 'pre-restore', 'pre-reset')`），自动及重置/恢复前安全快照绝不挤占用户的手动备份。
- 响应 `data`（含快照创建时对应的 `configVersion`）：
```json
{
  "id": "backup-uuid",
  "note": "手动备份",
  "source": "manual",
  "sizeBytes": 12480,
  "createdAt": "2026-12-07T09:15:00Z",
  "configVersion": 3
}
```

#### 2a) 获取单个备份完整详情 `GET /api/v1/backups/{id}`（需登录，v2.1.0+）
- 严格校验 `user_id` 归属；返回备份元信息与完整 `config: DesktopConfig`，供前端恢复前 Diff 对比与本地 JSON 导出。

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

#### 1) 获取导航分类与职业标签 `GET /api/v1/directory/categories`（公开，响应带 `Cache-Control: public, max-age=300`）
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
  "total": 161,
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

#### 4) 抓取网站标题与图标 `GET /api/v1/directory/fetch-icon?url=...`（公开，受 `DIRECTORY_PROXY_REQUIRE_AUTH` 控制）
- 鉴权与限流保护：当 `DIRECTORY_PROXY_REQUIRE_AUTH=true` 时需登录（未登录返回 HTTP `401`）；与 `check-embed` 共享按客户端 IP 的滑动窗口限流（由 `DIRECTORY_PROXY_RATE_LIMIT_PER_MIN` 控制，默认每分钟 **60 次**，超限返回 HTTP `429`）。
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

#### 5) 页内小窗嵌入响应头安全预检 `GET /api/v1/directory/check-embed?url=...`（公开，受 `DIRECTORY_PROXY_REQUIRE_AUTH` 控制）
- 校验合法的 `http://` 或 `https://` URL（空参或非法协议返回 HTTP `400`）。
- 复用防 SSRF `state.icon_http_client` 仅预检目标站点响应头（优先 `HEAD`，遇到 `405`/`501` 自动回退 `GET` 并立即丢弃响应体流，绝不下载大响应体）。
- 解析 `Content-Security-Policy` 中的 `frame-ancestors` 指令与 `X-Frame-Options`（`DENY` / `SAMEORIGIN` / `ALLOW-FROM` 判为不可嵌入）；结果按 `embed:v1:{sha256}` 写入有界进程内存缓存（`TieredCache::memory_only`，成功结果 TTL 24 小时、异常结果 TTL 5 分钟，不落 SQLite 磁盘）。
- 若命中内网/本地地址 SSRF 拦截或目标网站超时不可达，优雅返回 HTTP `200`（`embeddable: false` 及具体 `reason`），绝不抛 `500`。
- 响应 `data`：
```json
{
  "embeddable": false,
  "reason": "目标站点设置了 X-Frame-Options: SAMEORIGIN，仅允许同源页面嵌入"
}
```

---

### 3.5 搜索与翻译代理（Search & Translate）

#### 1) 获取预置搜索引擎 `GET /api/v1/search/engines`（公开）
- 响应 `data`：`{ "engines": SearchEngine[] }`（包含 19 个内置搜索引擎）。

#### 2) 搜索联想建议代理 `GET /api/v1/search/suggest`（公开）
- 限流保护：按客户端单 IP 实行 1 分钟滑动窗口限流（每 IP 每分钟最多 **120 次**，超限返回 HTTP `429`）。
- Query 参数：
  - `q`：必填，搜索关键词
  - `engine`：可选，`'baidu' | 'bing' | 'google'`，默认 `'baidu'`
- 后端代理百度 / 必应 / Google 联想接口（超时 3s，当 Google 不可达时自动静默回退必应联想）；高频按键联想严格保存在有界内存缓存（上限 2048 条，TTL 5 分钟，零 SQLite 磁盘写入）。若上游超时或失败，优雅降级返回空数组 `[]`。
- 响应 `data`：
```json
{
  "query": "rust axum",
  "engine": "baidu",
  "suggestions": ["rust axum 教程", "rust axum sqlx", "rust axum websocket"]
}
```

#### 3) 快捷划词/输入翻译代理 `POST /api/v1/search/translate`（公开）
- 限流保护：按客户端单 IP 实行 1 分钟滑动窗口限流（每 IP 每分钟最多 **60 次**，超限返回 HTTP `429`）。
- 请求体：
```json
{
  "text": "Hello world",
  "from": "auto",
  "to": "zh-CN",
  "provider": "auto"
}
```
  - `text`：必填，非空且长度 <= 5000 字符
  - `from`：默认 `'auto'`
  - `to`：默认自动中英互译（若输入含中日韩字符则译为 `'en'`，否则 `'zh-CN'`）
  - `provider`：请求可选类型 `'auto' | 'google' | 'mymemory'`（默认 `'auto'`）；响应 `data.provider` 返回实际命中的后端翻译提供方类型 `'google' | 'mymemory' | 'fallback'`（前端 `TranslateProvider` 配置联合类型则为 `'auto' | 'google' | 'mymemory' | 'baidu' | 'deepl'`，其中 `'baidu'` / `'deepl'` 用于前端一键直达外部网页翻译偏好）
- **翻译引擎调度与降级策略**：
  - `provider = 'auto' | 'google'` 时优先请求 Google Translate GTX 免费接口，失败自动回退 MyMemory 翻译 API；`provider = 'mymemory'` 时优先请求 MyMemory，失败自动回退 Google GTX（单次超时 5s，结果写入有界进程内存缓存 `TieredCache::memory_only`，TTL 1 小时，不落 SQLite 磁盘）。
  - 若全部在线引擎不可达，返回 `provider: "fallback", fallbackUsed: true` 并始终附带 `baidu` / `google` / `deepl` / `youdao` 外部翻译直达链接；前端搜索栏与快捷翻译小组件同时支持记忆用户偏好的翻译引擎（Google / MyMemory 在线直译，或一键跳转百度翻译 / DeepL 网页）。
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

#### 2) 获取壁纸列表 `GET /api/v1/wallpapers/list?category=curated`（公开，非 `bing` 预置分类带 `Cache-Control: public, max-age=300`）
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
- **`GET /api/v1/wallpapers/favorites`**（支持可选分页参数 `limit` 默认 `1000` / 最大 `1000`、`offset` 默认 `0`）：
  - 响应 `data`（`WallpaperFavoritesResponse`）：
```json
{
  "items": [
    {
      "id": "fav-uuid",
      "wallpaperId": "bing-20261207",
      "type": "image",
      "url": "https://cn.bing.com/th?id=OHR..._UHD.jpg",
      "thumbnail": "https://cn.bing.com/th?id=OHR..._1920x1080.jpg",
      "title": "雪山日出",
      "createdAt": "2026-12-08T09:00:00.000Z"
    }
  ],
  "total": 12,
  "limit": 1000,
  "offset": 0,
  "hasMore": false
}
```
- **`POST /api/v1/wallpapers/favorites`**：
  - 限流与配额约束（与 `packages/shared/constants.json` 严格一致）：
    - 写操作限流：每用户每分钟最多 **60 次**（`WALLPAPER_FAV_WRITE_PER_MIN`）；
    - 单条约束：`wallpaperId` 最长 **128 字符**（`MAX_WALLPAPER_FAVORITE_ID_CHARS`），`data:image/*` 光栅内联图单条不超过 **64KB**（`MAX_WALLPAPER_FAVORITE_DATA_IMAGE_BYTES = 65536`）；
    - 用户总配额：单用户最多收藏 **1000 条**（`MAX_WALLPAPER_FAVORITES_PER_USER`），累计收藏记录总字节数不超过 **4MB**（`MAX_WALLPAPER_FAVORITES_TOTAL_BYTES = 4194304`），超限时返回 HTTP `400` / `413` 与 `errorCode: "QUOTA_EXCEEDED"`。
  - 请求体：`{ "wallpaperId": "bing-20261207", "type": "image", "url": "https://...", "thumbnail": "https://...", "title": "雪山日出" }`
  - 响应 `data`：`WallpaperFavorite`（含 `id`, `wallpaperId`, `type`, `url`, `thumbnail`, `title`, `createdAt`）。
- **`DELETE /api/v1/wallpapers/favorites/{id}`**：
  - 响应 `data`：`{ "deleted": true, "id": "..." }`。

---

### 3.7 文件上传（Uploads）

#### 1) 上传图片 `POST /api/v1/upload`（**需登录**）
- 认证要求：**必须携带有效登录凭证**（未登录返回 HTTP `401`），防止公网匿名存储滥用。
- 限流保护：按已登录用户/客户端实施 1 分钟滑动窗口限流（由 `UPLOAD_RATE_LIMIT_PER_MIN` 控制，默认每分钟 **20 次**，超限返回 HTTP `429`）。
- Content-Type：`multipart/form-data`（通过 `AppMultipart` 统一返回 JSON `ApiErrorBody`，路由级请求体上限 **12MB**）
- 表单字段：
  - `file`：图片文件（必填）
  - `purpose`：可选，`'wallpaper' | 'icon' | 'avatar'`，默认 `'wallpaper'`
- 多层安全校验规则：
  1. **流式读取前预检**：先校验扩展名与声明的 `Content-Type` 是否匹配白名单（`.png`, `.jpg`/`.jpeg`, `.webp`, `.gif`, `.ico`, `.svg`），不合法直接拒绝，不读入内存。
  2. **隔离暂存目录与原子落盘**：流式写入与 `UPLOAD_DIR` 同级的隐藏暂存目录 `.<basename>_tmp`（如 `/app/data/.uploads_tmp`），彻底防止 `ServeDir` 暴露 `.tmp-*` 未校验文件；全部校验通过后执行同文件系统原子 `rename` 落入 `UPLOAD_DIR`。
  3. **流式体积硬限与单用户双重配额**：常规图片单文件最大 **10MB**，`.svg` 图标单文件额外硬限 **256KB**（超出立即中止流式读取并返回 HTTP `413`）；同时按登录用户校验 `uploads` 表累计已用空间不超过 `MAX_UPLOAD_QUOTA_MB`（默认 **100MB**）且累计文件数不超过 **1000 个**（`MAX_UPLOAD_FILES_PER_USER`，超限返回 HTTP `413` 与 `errorCode: "QUOTA_EXCEEDED"`，防止单账号耗尽磁盘或 inode）。
  4. **二进制文件头（Magic Bytes）与 SVG 深度净化**：严格核对 PNG / JPEG / GIF / WebP / ICO 二进制魔数；`.svg` **仅允许 `purpose = 'icon'` 且体积 <= 256KB**，并经过多轮数字/命名 XML 实体解码、`<style>` / `style` 属性 CSS 注释剥离与十六进制转义归一化扫描，拒绝包含 `<script>`、`<foreignObject>`、`<iframe>`、`on*=` 事件属性、外部 `http(s):` / `data:` 引用、`@import`、`image-set()` 或外部 `url()` 等危险内容的 SVG（返回 HTTP `422`）。
- **静态访问与沙箱隔离**：文件重写为 `{uuid}.{ext}` 存入 `UPLOAD_DIR`，通过静态路由 `/uploads/{uuid}.{ext}` 访问（配置内相对资源路径校验仅放行 `/uploads/` 前缀，拒绝 `/api/` 等内部路由）；所有 `/uploads/*` 响应强制携带：
  - `Content-Security-Policy: default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'`
  - `X-Content-Type-Options: nosniff`
  - 成功响应（2xx）同时携带 `Cache-Control: private, max-age=31536000, immutable`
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

#### 2) 查询当前用户已上传文件与配额用量 `GET /api/v1/uploads`（**需登录**）
- 认证要求：必须携带有效登录凭证（未登录返回 HTTP `401`）。
- Query 参数（可选分页）：`limit`（每页条数，默认 `1000`，范围 `1..=1000`）、`offset`（偏移量，默认 `0`）。
- 按 `createdAt DESC` 返回当前登录用户上传的图片记录（`items`）、累计已用字节数（`usedBytes`）、总存储配额上限（`quotaBytes` = `MAX_UPLOAD_QUOTA_MB * 1024 * 1024`）、总记录数（`total`）、当前分页参数（`limit`/`offset`）以及单用户文件数上限（`maxFiles` = `MAX_UPLOAD_FILES_PER_USER` = `1000`）。
- 响应 `data`（`UploadListResponse`）：
```json
{
  "items": [
    {
      "id": "upload-uuid",
      "url": "/uploads/550e8400-e29b-41d4-a716-446655440000.webp",
      "filename": "550e8400-e29b-41d4-a716-446655440000.webp",
      "originalName": "my-wallpaper.webp",
      "mimeType": "image/webp",
      "sizeBytes": 452100,
      "purpose": "wallpaper",
      "createdAt": "2026-12-08T09:00:00Z"
    }
  ],
  "usedBytes": 452100,
  "quotaBytes": 104857600,
  "total": 1,
  "limit": 1000,
  "offset": 0,
  "maxFiles": 1000
}
```

#### 3) 删除已上传文件 `DELETE /api/v1/upload/{id}`（兼容别名 `DELETE /api/v1/uploads/{id}`，**需登录**）
- 认证与归属权校验：必须携带有效登录凭证，且仅允许删除归属于当前用户（`uploads.user_id = auth_user.id`）的上传记录；若文件记录不存在或不属于当前用户，返回 HTTP `404`（或无权访问错误）。
- 清理与配额回收：从 `uploads` 表删除记录，并同步清理磁盘 `UPLOAD_DIR/{filename}` 物理文件（若物理文件已不存在则幂等忽略），立即释放该用户的上传存储配额。
- 响应 `data`：
```json
{
  "deleted": true,
  "id": "upload-uuid"
}
```

---

### 3.8 小组件后端支持（Widgets）

#### 1) 天气查询代理 `GET /api/v1/widgets/weather`（公开）
- Query 参数：
  - `city`：可选，默认 `'北京'`（自动归一化去除 `"市"` / `"自治区"` / `"特别行政区"` 等后缀；未传 `lat`/`lon` 时优先检索内置城市库与 Open-Meteo Geocoding API，若城市不存在返回 HTTP `404`）
  - `lat` & `lon`：可选，经纬度坐标（有效范围 `-90..=90`、`-180..=180`；若仅传坐标未传 `city`，自动调用反向地理编码或匹配内置邻近城市名称）
  - `refresh`：可选布尔值（`true` / `false`，默认 `false`）；传 `refresh=true` 时跳过内存与 SQLite 30 分钟缓存，强制向 Open-Meteo 拉取最新实时天气
- 后端代理 Open-Meteo Forecast API（5 日预报），内存 + SQLite 双层缓存 30 分钟；若上游预报网络不可达则优雅返回带 `isFallback: true` 的兜底天气数据，保证桌面天气卡片始终正常渲染。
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
      "conditionText": "晴间多云",
      "sunrise": "2026-12-07T07:22",
      "sunset": "2026-12-07T16:50"
    }
  ],
  "updatedAt": "2026-12-07T09:00:00Z",
  "isFallback": false
}
```

#### 2) 天气城市搜索与热门候选 `GET /api/v1/widgets/weather/cities`（公开）
- Query 参数：
  - `q`：可选，城市中文名、拼音/英文别名或省/州关键词（如 `长沙`、`dali`、`tokyo`）。
- 检索行为：
  - 当 `q` 为空或省略时，直接返回内置精选的 **12 个热门城市**（北京、上海、广州、深圳、杭州、成都、武汉、西安、南京、苏州、长沙、重庆）。
  - 当 `q` 非空时，融合内置 69 个国内外核心城市别名库与 Open-Meteo Geocoding 双路检索（中文词自动并行查询无后缀与带 `"市"` 后缀变体），过滤山脉/公园/岛屿等非居民点要素，按精确匹配度、行政中心等级与人口加权排序并按经纬度去重，最多返回 **8 条**候选（有界内存缓存 24 小时）。
- 响应 `data`：
```json
{
  "items": [
    {
      "name": "长沙",
      "admin1": "湖南省",
      "country": "中国",
      "lat": 28.2282,
      "lon": 112.9388
    }
  ]
}
```

#### 3) 多源热榜双轨代理 `GET /api/v1/widgets/hot`（公开）
- Query 参数：
  - `source`：可选，默认 `'github'`；支持 8 个内置源：`'github' | 'hackernews' | 'v2ex' | 'bilibili' | 'juejin' | 'sspai' | 'weibo' | 'zhihu'`（非法源返回 HTTP `400`）。
  - `refresh`：可选布尔值（`true` / `false`，默认 `false`）。
- **双轨抓取与多级容灾缓存**：
  1. 若配置了环境变量 `DAILY_HOT_API_URL`（如 `http://localhost:6688`），优先请求 `{DAILY_HOT_API_URL}/{mapped_route}`；
  2. 未配置或请求失败时，自动切换至 Rust 原生各平台公开接口直连抓取（`net_guard` 防 SSRF，6s 超时，最多归一化输出 **30 条**）；
  3. 接入 `mem_cache`（15 分钟）+ SQLite `cache_entries`（`cache_key = "hot:v1:{source}"`，30 分钟）双层缓存；若外部站点临时风控或离线，优先回退返回 SQLite 旧缓存条目，冷启动离线时返回空列表 `items: []`，绝不抛未捕获 `500`。
- 响应 `data`：
```json
{
  "source": "github",
  "sourceName": "GitHub Trending",
  "updatedAt": "2026-12-08T04:00:00Z",
  "items": [
    {
      "id": "123456",
      "title": "tokio-rs/axum",
      "url": "https://github.com/tokio-rs/axum",
      "hot": "★ 20.5k · Rust",
      "desc": "Ergonomic and modular web framework built with Tokio, Tower, and Hyper"
    }
  ]
}
```

#### 4) 每日名言 / 一言代理 `GET /api/v1/widgets/quote`（公开）
- Query 参数：
  - `category`：可选，支持 Hitokoto 分类码（`a`~`l`）或语义别名（`'poetry' | 'philosophy' | 'literature' | 'movie' | 'original' | 'all'`）。
  - `refresh`：可选布尔值（`true` / `false`，默认 `false`）。
- 走防 SSRF `state.http_client` 拉取 `https://v1.hitokoto.cn/`（3s 超时 + 2 分钟内存缓存），并内置 **48 条**精选中文古典诗词、先秦诸子哲思与世界名言静态兜底库，离线或上游超时时 100% 稳定返回。
- 响应 `data`：
```json
{
  "text": "莫听穿林打叶声，何妨吟啸且徐行。",
  "from": "定风波",
  "author": "苏轼"
}
```

#### 5) 自定义 RSS / Atom 订阅代理 `GET /api/v1/widgets/rss`（公开，SSRF 强防护，v2.1.0+）
- Query 参数：`url`（必填，公网 `http(s)://` 订阅源地址）、`limit`（可选，默认 `15`，钳制 `1..=30`）。
- 安全与缓存策略：复用 `net_guard::validate_public_http_url` 与 `icon_http_client`（禁内网/回环/私网 IP 与重定向校验）、单 IP/账号 30 次/分钟限流、最大响应 `512 KB`、10 分钟 L1/L2 分层缓存；纯 Rust 解析 RSS 2.0 (`<item>`) 与 Atom (`<entry>`) 并剥离 HTML 标签，仅输出安全纯文本标题、简介与 `http(s)://` 链接。
- 响应 `data`：`{ "feedUrl": "...", "title": "...", "updatedAt": "...", "items": [{ "id", "title", "url", "publishedAt?", "desc?" }] }`。

---

### 3.9 免登录 6 位短码桌面快传与分享（Quick Share）

- **公开免登录策略与独立表存储**：默认无需携带 JWT（可通过 `SHARE_REQUIRE_AUTH=true` 收紧为登录后创建），存储于独立 SQLite **`shares`** 表（由迁移 `0003_shares_and_indexes` 从 `cache_entries` 拆分而来），自动享受后端每 10 分钟一次的过期清理任务，并配备全局行水位线（最多保留 **10,000** 条分享记录）与全局总字节水位线（如 `128MB`）保护，超出时按 `created_at ASC` 淘汰最旧条目，防止匿名写入撑爆磁盘。
- **限流保护**：
  - 创建短码 `POST /api/v1/share`：按客户端单 IP 实行 1 小时滑动窗口限流（每 IP 每小时最多创建 **10 次**，并叠加全局匿名创建速率上限，超限返回 HTTP `429`）。
  - 读取短码 `GET /api/v1/share/{code}`：按客户端单 IP 实行 1 分钟滑动窗口限流（每 IP 每分钟最多读取 **30 次**，超限返回 HTTP `429`，防短码暴力穷举）。

#### 1) 创建桌面分享短码 `POST /api/v1/share`（公开，受 `SHARE_REQUIRE_AUTH` 控制）
- 请求体：
```json
{
  "config": { "...DesktopConfig..." },
  "ttl": "24h",
  "includeNotesTodos": false
}
```
  - `ttl`：可选，`'15m' | '24h' | '7d'`，默认 `'24h'`（对应 900s / 86400s / 604800s；非法值返回 HTTP `400`）。
  - `includeNotesTodos`：可选布尔值，默认 `false`。
  - **服务端强制隐私剥离与体积校验**：服务端强制清空 `config.searchHistory`、`config.widgetData.weatherCoords` 及非安全 `config.extra` 字段；当 `includeNotesTodos !== true` 时强制清空 `config.widgetData.notes` 与 `config.widgetData.todos`；脱敏序列化后的 JSON 体积必须 **<= 256KB**（超出返回 HTTP `413`）。
  - 生成无歧义 6 位大写短码（32 字符集 `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`，排除 `I/O/0/1`，支持原子防碰撞重试）。
- 响应 `data`：
```json
{
  "code": "K7M9P2",
  "expiresAt": "2026-12-09T05:00:00Z",
  "ttl": "24h"
}
```

#### 2) 拉取分享桌面配置 `GET /api/v1/share/{code}`（公开）
- 限流保护：按客户端单 IP 实行 1 分钟滑动窗口限流（每 IP 每分钟最多 **30 次**，超限返回 HTTP `429`）。
- 路径参数 `code` 大小写不敏感（服务端自动转为大写并校验字符集）。
- 若短码不存在或已过期，返回 HTTP `404`（`{ "code": 404, "message": "分享码不存在或已过期" }`）。
- 响应 `data`（v2.1.0+ 包含可选 `title`、`scope`: `'full' | 'page' | 'theme'` 与 `isOwner`）：
```json
{
  "code": "K7M9P2",
  "config": { "...DesktopConfig..." },
  "expiresAt": "2026-12-09T05:00:00Z",
  "title": "开发效率桌面",
  "scope": "page",
  "isOwner": true
}
```

#### 3) 列出我的有效分享 `GET /api/v1/share/mine`（需登录，v2.1.0+）
- 按 `created_at DESC` 返回当前登录用户尚未过期的分享码摘要（最多 30 条）：`{ "items": [{ "code", "title", "scope", "expiresAt", "createdAt" }] }`。

#### 4) 主动撤销分享码 `DELETE /api/v1/share/{code}`（需登录，v2.1.0+）
- 严格校验 `owner_user_id == auth.user_id`（不存在返回 `404`，他人或匿名创建的短码返回 `403`）；删除成功返回 `{ "deleted": true, "code": "K7M9P2" }`。

---

## 4. SQLite 数据库表结构（DDL）

后端启动时执行 `PRAGMA foreign_keys = ON;`、`PRAGMA journal_mode = WAL;`、`PRAGMA synchronous = NORMAL;`（文件库采用单写连接池 `max_connections(1)` + 独立只读连接池双池并发读架构），并在 `BEGIN IMMEDIATE` 写事务内通过版本化迁移表 `_schema_migrations` 幂等追踪与初始化以下元信息表 + **11 张业务核心表**：
- `0001_init`：初始化基础业务表与基础索引；
- `0002_users_token_version`：向下兼容历史库幂等补齐 `users.token_version` 列；
- `0003_shares_and_indexes`：新增独立 `shares` 表（从 `cache_entries` 幂等迁移历史 `share:v1:%` 记录），补建 `idx_config_backups_user_source_created` 与上传配额覆盖索引 `idx_uploads_user_created_size`；
- `0004_cache_and_index_cleanup`：补建 `idx_cache_entries_updated_at` 与 `idx_shares_created_at` 索引以加速缓存及分享表水位线淘汰，并移除已被 `idx_uploads_user_created_size` 完全覆盖的冗余索引 `idx_uploads_user`；
- `0005_drop_ai_configs`：向下兼容旧库清理已移除的 `ai_user_settings` 与 `user_ai_configs` 表；
- `0006_shares_size_bytes`：为 `shares` 表幂等补齐 `size_bytes` 列、回填既有记录字节长度，并创建覆盖索引 `idx_shares_created_size(created_at, size_bytes)` 消除 128MB 水位线全表扫描；
- `0007_user_sessions`：新增多端独立活跃会话表 `user_sessions` 及活跃会话索引 `idx_user_sessions_user_active(user_id, revoked_at, expires_at)`；
- `0008_session_and_share_indexes`：移除已被 `idx_shares_created_size` 严格覆盖的冗余索引 `idx_shares_created_at`，并为后台定时清理新增 `idx_user_sessions_expires(expires_at)` 与部分索引 `idx_user_sessions_revoked(revoked_at) WHERE revoked_at IS NOT NULL`。

```sql
-- 0. 数据库版本化迁移追踪表（由 db::run_migrations 幂等维护）
CREATE TABLE IF NOT EXISTS _schema_migrations (
    version    TEXT PRIMARY KEY, -- '0001_init' .. '0008_session_and_share_indexes'
    applied_at TEXT NOT NULL     -- RFC3339 / ISO-8601 UTC 应用时间
);

-- 1. 用户表
CREATE TABLE IF NOT EXISTS users (
    id            TEXT PRIMARY KEY,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    email         TEXT UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    nickname      TEXT NOT NULL,
    avatar        TEXT,
    token_version INTEGER NOT NULL DEFAULT 0, -- 改密或已登录登出时自增，即时吊销旧 JWT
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
    source      TEXT NOT NULL DEFAULT 'manual', -- 'manual' | 'auto' | 'pre-restore' | 'pre-reset'
    config_json TEXT NOT NULL,
    size_bytes  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_config_backups_user_created
    ON config_backups(user_id, created_at DESC);
-- 0003_shares_and_indexes: 加速分组备份保留配额裁剪
CREATE INDEX IF NOT EXISTS idx_config_backups_user_source_created
    ON config_backups(user_id, source, created_at DESC);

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
    user_id       TEXT, -- 记录上传的登录用户 ID（账号注销或删除时置空，由后台孤儿清理任务物理回收磁盘文件）
    purpose       TEXT NOT NULL DEFAULT 'wallpaper', -- 'wallpaper' | 'icon' | 'avatar'
    filename      TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL,
    mime_type     TEXT NOT NULL,
    size_bytes    INTEGER NOT NULL,
    created_at    TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
-- 0003_shares_and_indexes: 用户上传列表与配额统计覆盖索引（0004 移除冗余的 idx_uploads_user）
CREATE INDEX IF NOT EXISTS idx_uploads_user_created_size
    ON uploads(user_id, created_at DESC, size_bytes);

-- 9. 通用外部接口与短期数据缓存表（Bing 壁纸、天气、多源热榜；搜索联想、翻译与站点图标/嵌入预检采用 TieredCache::memory_only 仅驻留内存不落库）
CREATE TABLE IF NOT EXISTS cache_entries (
    cache_key  TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cache_entries_expires ON cache_entries(expires_at);
-- 0004_cache_and_index_cleanup: 加速水位线淘汰查询
CREATE INDEX IF NOT EXISTS idx_cache_entries_updated_at ON cache_entries(updated_at);

-- 10. 免登录 6 位短码桌面分享表（0003_shares_and_indexes 新增，0006 补齐 size_bytes，含全局 10,000 行与 128MB 总字节水位线淘汰）
CREATE TABLE IF NOT EXISTS shares (
    code       TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0, -- 0006_shares_size_bytes 新增并回填
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shares_expires ON shares(expires_at);
-- 0006_shares_size_bytes: 覆盖索引加速全局行数与总字节水位线淘汰（0008 移除冗余的 idx_shares_created_at）
CREATE INDEX IF NOT EXISTS idx_shares_created_size ON shares(created_at, size_bytes);

-- 11. 多端独立活跃会话表（0007_user_sessions 新增，支持单端吊销与踢出其他设备）
CREATE TABLE IF NOT EXISTS user_sessions (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL,
    device_label TEXT NOT NULL DEFAULT '',
    user_agent   TEXT NOT NULL DEFAULT '',
    ip_prefix    TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at   TEXT NOT NULL,
    revoked_at   TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
-- 0007_user_sessions: 加速单用户活跃会话查询与配额裁剪
CREATE INDEX IF NOT EXISTS idx_user_sessions_user_active
    ON user_sessions(user_id, revoked_at, expires_at);
-- 0008_session_and_share_indexes: 加速后台过期与已吊销会话定期清理
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires
    ON user_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_user_sessions_revoked
    ON user_sessions(revoked_at)
    WHERE revoked_at IS NOT NULL;
```

---

## 5. 安全与工程约束

1. **生产密钥与模式强制门禁**：`WEBDESK_ENV=production|prod` 下显式阻断 `DEV_MODE=true`；只要满足非回环网卡监听（`HOST` 非 `127.0.0.1` / `::1` / `localhost`）、生产环境或开启 `TRUST_PROXY_HEADERS=true` 任一条件，启动强制校验 `JWT_SECRET` 必须为非默认值且长度 **>= 32 字节**（且已配置的 `METRICS_TOKEN` 长度 **>= 32 字节**），否则拒绝启动。
2. **密码哈希、注册控制与即时会话吊销**：使用 `argon2` crate 的 `Argon2id` 在 `spawn_blocking` 线程池中异步加盐哈希；支持 `ALLOW_REGISTRATION` 与 `MAX_USERS`（非负整数）自托管准入控制及 `DELETE /api/v1/user/me` 自助删号；结合 `users.token_version` 在改密、登出与删号时即时吊销已签发 JWT，并配备分片有界内存防爆破限流。
3. **DNS 解析级 SSRF 防护**：所有出站 HTTP 客户端统一启用 `.no_proxy()` 防环境变量代理绕过 `SafeDnsResolver`；URL 校验剥离 FQDN 尾点并拒绝内嵌用户名/密码凭据；连接前校验全部解析 IP 阻断回环、私网、链路本地、IPv4-mapped IPv6、ORCHID 与云元数据地址，禁用跨源重定向。
4. **上传鉴权、限流、配额回收、魔数/分辨率校验与 CSP 沙箱**：`POST /api/v1/upload` 强制要求登录并受 `UPLOAD_RATE_LIMIT_PER_MIN` 限流保护，双重限制单文件 <= 10MB 与单用户总配额 `MAX_UPLOAD_QUOTA_MB`（支持 `DELETE /api/v1/upload/{id}` 物理清理与配额回收），流式写入隔离 `.<basename>_tmp` 暂存目录，校验二进制 Magic Bytes 与 Fail-Closed 光栅分辨率并深度清洗 SVG（含 CSS 注释剥离与转义归一化），文件名重写为 UUID，静态 `/uploads/*` 强制下发 `Content-Security-Policy: ... sandbox; frame-ancestors 'none'`、`X-Content-Type-Options: nosniff` 与 `Cache-Control: private, max-age=31536000, immutable`；全局路由同时附加 `X-Frame-Options: DENY` 及 HTTPS 模式下的 HSTS（`Strict-Transport-Security`）。
5. **并发写安全、反代可信边界与优雅停机**：仅当显式开启 `TRUST_PROXY_HEADERS=true` **且**直连 TCP 来源命中 `TRUSTED_PROXIES`（支持裸 IP 与 IPv4/IPv6 CIDR 如 `127.0.0.1/32,::1/128,172.16.0.0/12`）时才解析 `X-Forwarded-For` / `X-Real-IP`，杜绝客户端伪造请求头绕过 IP 限流；`PUT /api/v1/config` 采用单语句原子条件更新避免 SQLite 锁升级 `SQLITE_BUSY`；停机时按顺序通知后台清理任务退出并安全关闭只读/写入连接池。
