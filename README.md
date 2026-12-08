# WebDesk 云桌面

高还原度的 WebDesk（类 macOS / iPadOS 毛玻璃风格）个人云桌面与浏览器新标签页全栈套件，包含 **Web 主站（React SPA）**、**Chrome / Edge Manifest V3 配套扩展**与 **Rust 高性能云同步后端**。支持多尺寸磁贴与文件夹拖拽布局、**页内小窗速览（Iframe 嵌入安全预检）**、聚合搜索与快捷翻译、17 分类 161 站点网址导航库、必应 4K / 纯色 / 自定义壁纸（含日落主题模式）、10 款桌面小组件（**天气、待办、便签、番茄钟、快捷翻译、AI 助手、世界时钟、倒数纪念日、全网热榜、每日一言**）、内置小工具（JSON 格式化、二维码生成、书签管理、扩展管理）、AI 快捷流式对话代理、**免登录 6 位短码桌面快传分享**以及乐观锁云同步与历史快照恢复。

## 技术栈

- **前端（`frontend/`）**：React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + Zustand + `@dnd-kit` + Lucide Icons（内置 Node 22 原生 `node:test` 单元测试）
- **浏览器扩展（`extension/`）**：Chrome / Edge Manifest V3（共享前端核心组件与唯一预置真源 `docs/presets.json`，遵循 Chrome Web Store 最小权限与按需可选权限规范）
- **后端（`backend/`）**：Rust (Axum 0.8 + Tokio + SQLx 0.8 + SQLite WAL + Argon2id + AES-256-GCM + SSRF Guard)

## 目录结构

```text
webdesk/
├── .github/
│   ├── dependabot.yml          # Cargo / npm workspace / Docker / GitHub Actions 定期依赖安全更新配置
│   └── workflows/
│       ├── ci.yml              # GitHub Actions 全栈质量门禁（Presets + 跨语言常量 + Rustfmt/Clippy/Audit + Lint/Biome + Typecheck + Test + Build + CWS 审计 + Docker 双模式 HEALTHCHECK 冒烟验证）
│       └── release.yml         # Tag 发布工作流（v*.*.* 自动推送 GHCR 多架构镜像并安全保护 latest 标签，上传 Chrome MV3 扩展 ZIP 至 GitHub Release）
├── docs/
│   ├── api-contract.md         # 前后端统一接口契约、安全机制与 SQLite 表结构
│   ├── design-and-presets.md   # 视觉设计令牌、右键菜单规范与预置数据说明
│   ├── privacy-policy.html     # Chrome Web Store 双语隐私政策页面
│   └── presets.json            # 全栈唯一预置数据真源（导航、搜索引擎、默认布局与壁纸）
├── packages/
│   └── shared/                 # @webdesk/shared 跨端共享 API 响应信封契约、存储键名、枚举与配额/限流常量
├── scripts/
│   ├── dev-all.mjs             # Node 22 原生并行拉起后端与前端开发服务（统一前缀日志与优雅信号转发）
│   ├── lint-check.mjs          # Node 22 零外部依赖静态编码（UTF-8 无 BOM / LF）、pnpm catalog 一致性与安全审计脚本
│   ├── check-shared-constants.mjs # 静态校验 packages/shared 与 backend/src 关键跨语言常量一致性脚本
│   ├── backup-sqlite.mjs       # Node 22 原生 node:sqlite 在线一致性热备份、uploads 归档与按天数自动清理脚本
│   ├── restore-sqlite.mjs      # Node 22 零依赖流式解压校验（backup-meta.json + PRAGMA integrity_check）与安全权限基线（0755/0644）恢复脚本
│   ├── sync-boot-presets.mjs   # 从 docs/presets.json 同步/校验前端首屏冷启动预设（--check）脚本
│   └── tests/scripts.test.mjs  # 工程脚本自动化单元测试（node:test）
├── backend/                    # Rust (Axum + SQLx + SQLite) 后端服务
│   ├── Cargo.toml
│   ├── .env.example
│   ├── migrations/
│   ├── src/
│   └── tests/
├── frontend/                   # React 19 + Vite + Tailwind v4 Web 云桌面主站
│   ├── package.json
│   ├── vite.config.ts
│   ├── src/
│   └── tests/                  # Node 22 原生 TypeScript 单元测试套件（纳入 tsc 严格检查）
├── extension/                  # Chrome / Edge Manifest V3 新标签页与快捷收藏扩展
│   ├── public/
│   │   ├── manifest.json
│   │   ├── preload.js
│   │   └── icons/
│   ├── scripts/
│   │   ├── generate-icons.mjs
│   │   ├── verify-manifest.mjs # Chrome Web Store MV3 最小权限、CSP 与产物完整性审计脚本
│   │   └── pack-extension.mjs  # 零依赖打包 Chrome Web Store 提审 ZIP（输出至 extension/release/）
│   ├── store-assets/           # 商店提审宣传图与图标素材
│   ├── src/
│   └── tests/                  # 扩展纯逻辑与消息协议单元测试套件
├── .gitattributes              # 跨平台统一 LF 行尾与二进制资源声明（避免 Windows CRLF 破坏脚本与 lint）
├── .env.example                # Docker Compose 生产部署环境变量模板
├── biome.json                  # Biome 轻量静态分析与 React Hooks 规则配置
├── rust-toolchain.toml         # 锁定 Rust 工具链版本（与 Dockerfile / CI / Release 保持严格一致）
├── Dockerfile                  # 三阶段全栈容器构建（多级依赖缓存 + Debian Slim 非 root 运行）
├── docker-entrypoint.sh        # 容器启动宿主机卷权限自动初始化与 setpriv 降权入口脚本
├── docker-compose.yml          # 单容器全栈公网一键编排（含 init 与日志轮转）
├── pnpm-workspace.yaml         # pnpm Monorepo 工作区与统一 catalog 依赖版本目录
└── package.json                # 根目录统一开发、类型检查、审计、构建与测试脚本
```

---

## 本地开发（Monorepo）

### 环境要求

- **Node.js** >= 22，**pnpm** >= 10（推荐 `pnpm@10.32.1`，支持 Corepack 自动激活）
- **Rust** stable toolchain (`cargo` + `rustc` + `rustfmt` + `clippy`)

### Monorepo 常用统一脚本

在仓库根目录可直接运行以下脚本：

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 一键并行启动 Rust 后端与前端 Vite 开发服务器（带前缀日志与 `Ctrl+C` 信号转发） |
| `pnpm dev:backend` | 启动 Rust 后端开发服务（默认监听 `127.0.0.1:3000`） |
| `pnpm dev:frontend` | 启动前端 Vite 开发服务器（默认 `http://localhost:5173`，自动代理 `/api` 与 `/uploads`） |
| `pnpm dev:extension` | 启动浏览器扩展开发监听构建（`extension build:watch`，实时产出 `extension/dist`） |
| `pnpm sync:presets` | 从 `docs/presets.json` 同步生成前端首屏冷启动预设 `frontend/src/data/bootPresets.ts` |
| `pnpm check:presets` | 校验 `frontend/src/data/bootPresets.ts` 与唯一真源 `docs/presets.json` 是否严格一致 |
| `pnpm check:constants` | 静态比对 `packages/shared/src/index.ts` 与 `backend/src/` 的关键跨语言共享常量是否严格一致 |
| `pnpm check` | **全栈一键总门禁**：顺序执行 `check:presets` → `check:constants` → `fmt:backend` → `lint` → `typecheck` → `test` → `build` → `audit:extension` |
| `pnpm lint` | 一键执行静态编码与依赖审计（`lint:web`）、Biome 检查（`lint:biome`）及后端 Clippy 零警告门禁（`lint:backend`） |
| `pnpm lint:web` | 执行零外部依赖静态检查（UTF-8 无 BOM、`.sh` LF 行尾、pnpm `catalog:` 与 `Cargo.toml` 版本一致性及危险调用审计） |
| `pnpm lint:biome` | 运行 Biome 静态 lint 门禁（含 React Hooks、安全规则与推荐正确性检查） |
| `pnpm typecheck` | 一键执行 `@webdesk/shared`、前端（含 `tests/**/*.ts`）与扩展全量 TypeScript 类型检查 |
| `pnpm typecheck:shared` | 单独执行 `packages/shared` 共享契约包类型检查 |
| `pnpm typecheck:frontend` | 单独执行前端工程与单元测试类型检查（`tsc -b --noEmit`） |
| `pnpm typecheck:extension` | 单独执行浏览器扩展类型检查 |
| `pnpm build:frontend` | 类型检查并构建前端生产静态包（产出 `frontend/dist`） |
| `pnpm build:extension` | 生成扩展图标、类型检查并构建 MV3 扩展包（产出 `extension/dist`） |
| `pnpm build:backend` | 编译 Rust `--release` 生产二进制 |
| `pnpm build` | 顺序构建前端 SPA 与 Chrome 扩展 |
| `pnpm audit:manifest` | 审计源码 `extension/public/manifest.json` 的 MV3 最小权限、CSP 与版本号一致性 |
| `pnpm audit:extension` | 审计构建产物 `extension/dist/manifest.json` 及全部声明静态资源的物理完整性（`--verify-dist`） |
| `pnpm zip:extension` | 将已构建的 `extension/dist` 直接归档为商店提审 ZIP（跳过重复编译，适合 CI/构建后使用） |
| `pnpm pack:extension` | 构建扩展、通过 `audit:extension` 审计并打包商店提审归档至 `extension/release/webdesk-extension-v<version>.zip` |
| `pnpm test:shared` | 运行 `@webdesk/shared` 跨端共享契约、JWT、URL 安全与队列单元测试（`node --experimental-strip-types --test`） |
| `pnpm test:scripts` | 运行根目录运维与工程脚本单元测试（`node --test scripts/tests/scripts.test.mjs`） |
| `pnpm test:frontend` | 运行前端核心纯函数单元测试（`node --experimental-strip-types --test`） |
| `pnpm test:extension` | 运行浏览器扩展逻辑与消息协议单元测试（`node --experimental-strip-types --test`） |
| `pnpm test:backend` | 运行后端全量单元测试与 API 集成测试 |
| `pnpm test` | 一键运行共享包、脚本、前端、扩展与后端全量自动化测试 |
| `pnpm fmt:backend` | 检查 Rust 代码格式（`cargo fmt --all -- --check`） |
| `pnpm lint:backend` | 运行 `cargo clippy --all-targets -- -D warnings` 零警告门禁 |
| `node scripts/backup-sqlite.mjs` | 执行 SQLite WAL 零停机在线一致性热备份、`uploads/` `.tar.gz` 归档及旧备份自动清理（需宿主机 Node.js >= 22，默认保留 `--keep-days=14`，支持 `--keep-standalone-db` / `--help`） |
| `node scripts/restore-sqlite.mjs --archive=<path>` | 校验备份包内 `backup-meta.json` 与 `PRAGMA integrity_check` 并输出安全恢复指引（传 `--apply --force` 可落盘恢复，需宿主机 Node.js >= 22） |

### 分步启动本地联调

1. **启动后端**（本地开发建议在 `backend/.env` 中开启 `DEV_MODE=true`，以放行任意本地端口与开发态未打包扩展 ID 的 CORS 请求）：
   ```powershell
   $env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
   Copy-Item backend\.env.example backend\.env -ErrorAction SilentlyContinue
   pnpm dev:backend
   ```
2. **安装依赖并启动前端**：
   ```powershell
   pnpm install
   pnpm dev:frontend
   ```

---

## Chrome / Edge 浏览器扩展（`extension/`）构建与加载

WebDesk 配套扩展支持接管新标签页（`chrome://newtab`）、工具栏弹窗一键收藏当前网页、网页右键菜单收藏及 `Alt + Shift + W` 快捷键直达，并严格遵循 Chrome Web Store 最小权限规范（零 `tabs` 权限，`bookmarks` 与 `management` 均为按需申请的 `optional_permissions`）。

### 1. 构建、审计并打包扩展产物

```powershell
# 构建 extension/dist 并执行 MV3 清单与产物完整性审计
pnpm build:extension
pnpm audit:extension

# 或一键构建 + 审计 + 生成 Chrome Web Store 提审 ZIP 包
pnpm pack:extension
```

构建完成后，完整的未压缩 Manifest V3 扩展产物位于 `extension/dist/`，商店提审 ZIP 包生成于 `extension/release/webdesk-extension-v<version>.zip`。

### 2. 在浏览器中加载已解压的扩展

1. 在浏览器地址栏打开扩展管理页：
   - **Google Chrome**：`chrome://extensions/`
   - **Microsoft Edge**：`edge://extensions/`
2. 开启右上角（或左侧栏）的 **「开发者模式」** 开关。
3. 点击 **「加载已解压的扩展程序」**（Edge 为「加载解压缩的扩展」）。
4. 选择目录：`extension/dist`。
5. 打开新标签页即可体验 WebDesk 云桌面；右键扩展图标 → **「选项」**（或在弹窗底部点击「服务器设置」）可配置自建 Rust 云同步服务器地址，并可一键复制当前侧载扩展 ID 加入生产后端 `ALLOWED_EXTENSION_IDS` 白名单。

---

## Docker Compose 公网一键部署

仓库根目录提供 BuildKit 缓存优化的多阶段 `Dockerfile`、按需权限自愈的 `docker-entrypoint.sh` 与最小权限加固（`no-new-privileges` + `cap_drop: ALL`）的 `docker-compose.yml`。单个轻量容器即可同时托管 Rust API、SQLite WAL 数据库、受沙箱 CSP 保护的 `/uploads` 静态目录以及前端 SPA 静态资源；启动时按需完成宿主机 `./data` 挂载卷权限初始化并通过 `setpriv` 降权为 `webdesk (1000:1000)` 非特权用户运行。

> **重要部署与调试提示**：
> 1. **同机 Nginx / Caddy 反代防直连绕过**：在同一台宿主机使用 Nginx 或 Caddy 反向代理部署时，强烈建议将 `docker-compose.yml` 中的端口映射修改为 **`"127.0.0.1:${PORT:-3000}:3000"`**（仅绑定宿主机回环网卡），防止外部流量绕过反向代理直连容器 `3000` 端口。
> 2. **本机或内网纯 HTTP（无 HTTPS）首次测试注意事项**：`docker-compose.yml` 面向生产 HTTPS 默认开启 `COOKIE_SECURE=true`。若您在本机 `http://localhost:3000` 或局域网纯 HTTP 环境首次测试 Compose，**必须在 `.env` 中设置 `COOKIE_SECURE=false`**，否则浏览器安全策略不会存储和携带带 `Secure` 属性的登录 Cookie！
> 3. **SQLite WAL 存储卷必须使用本地磁盘**：SQLite WAL 模式依赖 `-shm` 共享内存映射文件协调并发锁状态，宿主机 `./data` 目录**必须位于本地物理磁盘，严禁挂载在 NFS / SMB / CIFS 网络文件系统上**。

### 1. 复制 `.env.example` 并填入生产高强度密钥

在服务器项目根目录基于 `.env.example` 创建 `.env`（**公网或 `WEBDESK_ENV=production` 模式下，后端启动时强制校验非默认高强度密钥，否则拒绝启动**）：

```bash
cp .env.example .env

# 生成两把独立 32 字节（64 位十六进制）高强度随机密钥写入 .env
sed -i "s|^JWT_SECRET=.*|JWT_SECRET=$(openssl rand -hex 32)|" .env
sed -i "s|^AI_ENCRYPTION_KEY=.*|AI_ENCRYPTION_KEY=$(openssl rand -hex 32)|" .env

# 按实际域名与反代拓扑编辑 CORS_ORIGINS / TRUST_PROXY_HEADERS 等配置
vi .env
```

### 2. 构建并启动容器

```bash
docker compose up -d --build
```

- **宿主机目录零权限报错与防软链穿透**：无需手动 `chown 1000:1000 ./data`，容器入口 `docker-entrypoint.sh` 会在启动瞬间自动创建 `/app/data/uploads` 并通过 `find ... -exec chown -h` 安全修正非 `1000:1000` 归属权（不跟随任何符号链接），随后以 `exec setpriv --inh-caps=-all` 彻底切换为非 root 用户 `webdesk` 运行主进程。
- **持久化数据**：SQLite 数据库（`/app/data/webdesk.db`）与用户上传图片（`/app/data/uploads`）统一持久化到宿主机本地磁盘 `./data` 目录。
- **零 `curl` 极简镜像健康检查**：运行时镜像已剔除 `curl` 减小体积与攻击面，容器 `HEALTHCHECK` 直接以非特权 `webdesk` 身份调用后端内置 `/app/webdesk-backend --healthcheck` 自检探针。

### 3. 生产环境核心安全与运行变量说明

| 变量名 | 默认值（容器/生产） | 必填 | 安全与功能说明 |
| --- | --- | --- | --- |
| `HOST` | `0.0.0.0`（本地开发 `127.0.0.1`） | 否 | 监听网卡地址；只要绑定非回环地址即强制触发生产高强度密钥安全校验 |
| `PORT` | `3000` | 否 | 宿主机对外映射端口（容器内部固定监听 `3000`） |
| `MEM_LIMIT` | `512m` | 否 | Docker Compose 容器内存硬上限（如 `512m` / `1g`） |
| `JWT_SECRET` | 无（生产强制校验） | **是** | HS256 JWT 签名密钥。`DEV_MODE=false` 且处于生产/非回环监听时，长度必须 **>= 32 字节**且不得使用开发默认值 |
| `JWT_EXPIRES_DAYS` | `7` | 否 | JWT 登录会话有效天数（合法范围 `1..=365`） |
| `AI_ENCRYPTION_KEY` | 无（生产强制校验） | **是** | 经 SHA-256 派生 32 字节 AES-256-GCM 密钥加密云端 AI API Key，生产环境严禁使用开发默认值 |
| `WEBDESK_ENV` | `production` | 推荐 | 设为 `production` 时强制开启生产密钥安全校验 |
| `DEV_MODE` | `false` | 否 | **生产环境必须保持 `false`**。仅设为 `true` 时才放行任意 `localhost` 端口与任意开发态扩展 ID |
| `COOKIE_SECURE` | `true`（Compose） | 推荐 | HTTPS 公网部署下设为 `true`，为 `webdesk_token` Cookie 附加 `Secure` 属性；**本机或内网纯 HTTP 测试时需设为 `false`** |
| `CORS_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | 推荐 | 严格白名单跨域来源（英文逗号分隔，禁止 `*`），生产环境请配置实际主站 HTTPS 域名 |
| `ALLOWED_EXTENSION_IDS` | `gcjapfhfjkajhphodmbapdfgafoodajg` | 否 | 允许访问后端的 `chrome-extension://` / `moz-extension://` 扩展 ID 白名单（逗号分隔） |
| `TRUST_PROXY_HEADERS` | `false` | 否 | 位于受控 Nginx / Caddy 反代后时设为 `true`；**必须同时开启 `TRUST_PROXY_HEADERS=true` 且直连 TCP 来源命中 `TRUSTED_PROXIES`** 才会解析 `X-Forwarded-For` / `X-Real-IP` |
| `TRUSTED_PROXIES` | `127.0.0.1/32,::1/128` | 否 | 受信任反向代理白名单（逗号分隔，同时支持裸 IP 与 IPv4/IPv6 CIDR 如 `127.0.0.1/32,::1/128,172.16.0.0/12`） |
| `MAX_UPLOAD_QUOTA_MB` | `100` | 否 | 单登录用户累计上传文件存储配额上限（单位 MB，默认 `100`；支持通过 `GET /api/v1/uploads` 查询用量并用 `DELETE /api/v1/upload/{id}` 释放配额） |
| `ARGON2_MAX_CONCURRENCY` | `6` | 否 | Argon2id 密码哈希/校验并发信号量上限（合法范围 `1..=64`，默认 `6`），防止突发登录/注册流量打满 CPU 与内存 |
| `AI_REQUIRE_AUTH_FOR_PROXY` | `true`（生产/Compose；开发默认 `false`） | 推荐 | 开启后 `POST /api/v1/ai/chat` 强制校验已登录会话（未登录返回 HTTP `401`），防止公网匿名滥用 AI 代理额度与并发连接 |
| `AI_CHAT_RATE_LIMIT_PER_MIN` | `30` | 否 | 单客户端 IP 每分钟调用 `POST /api/v1/ai/chat` 对话代理接口的滑动窗口请求上限 |
| `AI_MAX_CONCURRENT_STREAMS` | `32` | 否 | 全局同时活跃的 `POST /api/v1/ai/chat` 流式连接数上限（超限立即返回 HTTP `429`） |
| `DIRECTORY_PROXY_RATE_LIMIT_PER_MIN` | `60` | 否 | 单客户端 IP 每分钟调用 `/api/v1/directory/fetch-icon` 与 `check-embed` 接口的滑动窗口请求上限 |
| `DAILY_HOT_API_URL` | 空（未配置） | 否 | 可选外置 `DailyHotApi` 实例地址；未配置或不可达时自动回退至 Rust 原生多源热榜抓取 |
| `AI_ALLOW_LOCAL_BASE_URL` | `false` | 否 | 默认 `false` 阻断通过 `/api/v1/ai/chat` 探测宿主机内网/回环服务（防 SSRF）；仅本机自托管连接本地 Ollama 时按需开启 |
| `FRONTEND_DIST_DIR` | `/app/frontend-dist` | 否 | 前端构建产物目录（本地直接运行后端默认为 `../frontend/dist`），存在 `index.html` 时自动提供 SPA History 回退 |
| `PRESETS_PATH` | `/app/presets.json` | 否 | 预置数据 JSON 路径（容器内规范为绝对路径 `/app/presets.json`，本地开发默认为 `../docs/presets.json`） |
| `DATABASE_URL` | `sqlite:/app/data/webdesk.db?mode=rwc` | 否 | SQLite 数据库连接串（自动开启 WAL、`synchronous=NORMAL` 与外键约束） |
| `UPLOAD_DIR` | `/app/data/uploads` | 否 | 上传图片存储目录，挂载于 `/uploads` 并强制注入 `Content-Security-Policy: ... sandbox` 与 `nosniff` 响应头 |
| `RUST_LOG` | `info` | 否 | 服务端结构化日志级别（`trace \| debug \| info \| warn \| error`，支持模块级过滤指令） |

### 4. Nginx 反向代理配置要点

在 Nginx 后托管 WebDesk 时，请务必注意 **AI 流式响应关闭缓冲**、**上传接口请求体大小放行** 与 **真实客户端 IP 传递**（同时在 `.env` 中开启 `TRUST_PROXY_HEADERS=true` 并配置 `TRUSTED_PROXIES`）：

```nginx
server {
    listen 443 ssl http2;
    server_name desk.example.com;

    # ssl_certificate / ssl_certificate_key ...

    # 默认常规接口请求体限制
    client_max_body_size 2m;

    # 1. AI 流式对话 SSE 接口：必须关闭代理缓冲以实现逐字实时输出
    location = /api/v1/ai/chat {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_cache off;
        chunked_transfer_encoding on;
        proxy_read_timeout 300s;
    }

    # 2. 图片上传接口：对齐后端 12MB 路由限制（单文件上限 10MB）
    location = /api/v1/upload {
        client_max_body_size 12m;
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # 3. 其余 API、/uploads 静态沙箱与前端 SPA
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

### 5. SQLite WAL 在线热备份说明

后端默认开启 SQLite **WAL（Write-Ahead Logging）** 模式，运行期间增量事务会写入 `webdesk.db-wal`。**切勿在服务运行中仅直接 `cp data/webdesk.db`**（可能导致快照丢失未 checkpoint 的 WAL 数据或出现页面不一致）。

#### 方式一：使用内置零依赖跨平台热备与恢复校验脚本（推荐，Windows / Linux 通用，需宿主机安装 Node.js >= 22）

仓库内置 `scripts/backup-sqlite.mjs`（基于宿主机 **Node.js >= 22** 原生 `node:sqlite` Online Backup API），无需停机即可生成经 `PRAGMA quick_check` 校验的一致性单文件 `.db` 快照、容错流式打包 `uploads/` 为 `.tar.gz` 归档（打包成功后自动清理临时 `.db` 避免双倍磁盘占用，传入 `--keep-standalone-db` 可保留），并自动按 `--keep-days`（默认保留 14 天）清理过期备份；配套 `scripts/restore-sqlite.mjs` 支持校验 `backup-meta.json` 与 `PRAGMA integrity_check` 并安全引导恢复：

```bash
# 查看完整参数说明
node scripts/backup-sqlite.mjs --help

# 一键执行在线热备份（默认输出至 ./backups，自动清理 14 天前的旧备份）
node scripts/backup-sqlite.mjs --db=./data/webdesk.db --out-dir=./backups --keep-days=14

# 只读校验备份包完整性并输出安全恢复指引（停容器 + 清理旧 -wal/-shm）
node scripts/restore-sqlite.mjs --archive=./backups/webdesk-full-YYYYMMDD-HHMMSS.tar.gz
```

#### 方式二：使用宿主机 `sqlite3` CLI 原生 `.backup` 命令

```bash
mkdir -p ./backups
TIMESTAMP=$(date +%Y%m%d-%H%M%S)

# 1. 在线一致性热备 SQLite 数据库（自动协调 WAL 读锁，无需停止容器）
sqlite3 ./data/webdesk.db ".timeout 5000" ".backup './backups/webdesk-${TIMESTAMP}.db'"

# 2. 打包数据库热备快照与上传图片目录
tar -czf "./backups/webdesk-full-${TIMESTAMP}.tar.gz" \
  "./backups/webdesk-${TIMESTAMP}.db" \
  ./data/uploads
```

---

## 文档

- 接口契约、安全机制与数据库设计：[docs/api-contract.md](docs/api-contract.md)
- 视觉规范、右键菜单与预置数据说明：[docs/design-and-presets.md](docs/design-and-presets.md)
- 浏览器扩展构建与使用说明：[extension/README.md](extension/README.md)
