# WebDesk 云桌面

高还原度的 WebDesk（类 macOS / iPadOS 毛玻璃风格）个人云桌面与浏览器新标签页全栈套件，包含 **Web 主站（React SPA）**、**Chrome / Edge Manifest V3 配套扩展**与 **Rust 高性能云同步后端**。支持多尺寸磁贴与文件夹拖拽布局、聚合搜索与快捷翻译、17 分类网址导航库、必应 4K / 纯色 / 自定义壁纸、天气 / 待办 / 便签 / 番茄钟小组件、内置小工具（JSON 格式化、二维码生成、书签管理、扩展管理）、AI 快捷对话代理以及乐观锁云同步与历史快照恢复。

## 技术栈

- **前端（`frontend/`）**：React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + Zustand + `@dnd-kit` + Lucide Icons（内置 Node 22 原生 `node:test` 单元测试）
- **浏览器扩展（`extension/`）**：Chrome / Edge Manifest V3（共享前端核心组件与唯一预置真源 `docs/presets.json`，遵循 Chrome Web Store 最小权限与按需可选权限规范）
- **后端（`backend/`）**：Rust (Axum 0.8 + Tokio + SQLx 0.8 + SQLite WAL + Argon2id + AES-256-GCM + SSRF Guard)

## 目录结构

```text
webdesk/
├── .github/workflows/ci.yml    # GitHub Actions 全栈质量门禁（Clippy + Test + Build + CWS 权限校验）
├── docs/
│   ├── api-contract.md         # 前后端统一接口契约、安全机制与 SQLite 表结构
│   ├── design-and-presets.md   # 视觉设计令牌、右键菜单规范与预置数据说明
│   ├── privacy-policy.html     # Chrome Web Store 隐私政策页面
│   └── presets.json            # 全栈唯一预置数据真源（导航、搜索引擎、默认布局与壁纸）
├── backend/                    # Rust (Axum + SQLx + SQLite) 后端服务
│   ├── Cargo.toml
│   ├── .env.example
│   ├── migrations/
│   └── src/
├── frontend/                   # React 19 + Vite + Tailwind v4 Web 云桌面主站
│   ├── package.json
│   ├── vite.config.ts
│   ├── src/
│   └── tests/                  # Node 22 原生 TypeScript 单元测试套件
├── extension/                  # Chrome / Edge Manifest V3 新标签页与快捷收藏扩展
│   ├── public/manifest.json
│   ├── scripts/generate-icons.mjs
│   ├── store-assets/           # 商店提审宣传图与图标素材
│   └── src/
├── Dockerfile                  # 三阶段全栈容器构建（Node 22 -> Rust 1 -> Debian Slim 非 root）
├── docker-compose.yml          # 单容器全栈公网一键编排
├── pnpm-workspace.yaml         # pnpm Monorepo 工作区定义
└── package.json                # 根目录统一开发、构建与测试脚本
```

---

## 本地开发（Monorepo）

### 环境要求

- **Node.js** >= 22，**pnpm** >= 10
- **Rust** stable toolchain (`cargo` + `rustc` + `clippy`)

### Monorepo 常用统一脚本

在仓库根目录可直接运行以下脚本：

| 命令 | 说明 |
| --- | --- |
| `pnpm dev:backend` | 启动 Rust 后端开发服务（默认监听 `127.0.0.1:3000`） |
| `pnpm dev:frontend` | 启动前端 Vite 开发服务器（默认 `http://localhost:5173`，自动代理 `/api` 与 `/uploads`） |
| `pnpm dev:extension` | 启动浏览器扩展开发监听构建 |
| `pnpm build:frontend` | 类型检查并构建前端生产静态包（产出 `frontend/dist`） |
| `pnpm build:extension` | 生成扩展图标、类型检查并构建 MV3 扩展包（产出 `extension/dist`） |
| `pnpm build:backend` | 编译 Rust `--release` 生产二进制 |
| `pnpm build` | 顺序构建前端 SPA 与 Chrome 扩展 |
| `pnpm test:frontend` | 运行前端核心纯函数单元测试（`node --experimental-strip-types --test`） |
| `pnpm test:backend` | 运行后端全量单元测试与 API 集成测试 |
| `pnpm test` | 一键运行前后端全量自动化测试 |
| `pnpm lint:backend` | 运行 `cargo clippy --all-targets -- -D warnings` 零警告门禁 |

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

### 1. 构建扩展产物

```powershell
pnpm build:extension
```

构建完成后，完整的 Manifest V3 扩展产物位于 `extension/dist/`。

### 2. 在浏览器中加载已解压的扩展

1. 在浏览器地址栏打开扩展管理页：
   - **Google Chrome**：`chrome://extensions/`
   - **Microsoft Edge**：`edge://extensions/`
2. 开启右上角（或左侧栏）的 **「开发者模式」** 开关。
3. 点击 **「加载已解压的扩展程序」**（Edge 为「加载解压缩的扩展」）。
4. 选择目录：`extension/dist`。
5. 打开新标签页即可体验 WebDesk 云桌面；右键扩展图标 → **「选项」**（或在弹窗底部点击「服务器设置」）可配置自建 Rust 云同步服务器地址。

---

## Docker Compose 公网一键部署

仓库根目录提供多阶段 `Dockerfile` 与 `docker-compose.yml`，单个轻量非 root 容器即可同时托管 Rust API、SQLite WAL 数据库、受沙箱 CSP 保护的 `/uploads` 静态目录以及前端 SPA 静态资源。

### 1. 生成生产高强度密钥并配置 `.env`

在服务器项目根目录创建 `.env`（**公网或 `WEBDESK_ENV=production` 模式下，后端启动时强制校验非默认高强度密钥，否则拒绝启动**）：

```bash
mkdir -p data

cat > .env <<EOF
PORT=3000
# 必填：至少 32 字节随机高强度 JWT 签名密钥（可用 openssl rand -hex 32 生成）
JWT_SECRET=$(openssl rand -hex 32)
# 必填：高强度 AI API Key 云端加密主密钥（可用 openssl rand -hex 32 生成）
AI_ENCRYPTION_KEY=$(openssl rand -hex 32)

# HTTPS 反向代理后部署保持 true；纯 HTTP 内网测试可临时设为 false
COOKIE_SECURE=true
# 允许跨域访问的前端域名（多个以英文逗号分隔）
CORS_ORIGINS=https://desk.example.com
# 允许跨域访问的浏览器扩展 ID 白名单（多个以英文逗号分隔）
ALLOWED_EXTENSION_IDS=gcjapfhfjkajhphodmbapdfgafoodajg
EOF
```

### 2. 构建并启动容器

```bash
docker compose up -d --build
```

- **持久化数据**：SQLite 数据库（`/app/data/webdesk.db`）与用户上传图片（`/app/data/uploads`）统一持久化到宿主机 `./data` 目录。
- **健康检查**：容器内置 `HEALTHCHECK` 定期探测 `http://127.0.0.1:3000/api/v1/health`。

### 生产环境核心安全与运行变量说明

| 变量名 | 默认值（容器/生产） | 必填 | 安全与功能说明 |
| --- | --- | --- | --- |
| `JWT_SECRET` | 无（生产强制校验） | **是** | HS256 JWT 签名密钥。`DEV_MODE=false` 且处于生产/非回环监听时，长度必须 **>= 32 字节**且不得使用开发默认值 |
| `AI_ENCRYPTION_KEY` | 无（生产强制校验） | **是** | 经 SHA-256 派生 32 字节 AES-256-GCM 密钥加密云端 AI API Key，生产环境严禁使用开发默认值 |
| `WEBDESK_ENV` | `production` | 推荐 | 设为 `production` 时强制开启生产密钥安全校验 |
| `DEV_MODE` | `false` | 否 | **生产环境必须保持 `false`**。仅设为 `true` 时才放行任意 `localhost` 端口与任意开发态扩展 ID |
| `COOKIE_SECURE` | `true`（Compose） | 推荐 | HTTPS 公网部署下设为 `true`，为 `webdesk_token` Cookie 附加 `Secure` 属性 |
| `CORS_ORIGINS` | `http://localhost:3000` | 推荐 | 严格白名单跨域来源（英文逗号分隔），生产环境请配置实际主站 HTTPS 域名 |
| `ALLOWED_EXTENSION_IDS` | `gcjapfhfjkajhphodmbapdfgafoodajg` | 否 | 允许访问后端的 `chrome-extension://` / `moz-extension://` 扩展 ID 白名单（逗号分隔） |
| `AI_ALLOW_LOCAL_BASE_URL` | `false` | 否 | 默认 `false` 阻断通过 `/api/v1/ai/chat` 探测宿主机内网/回环服务（防 SSRF）；仅本机自托管连接本地 Ollama 时按需开启 |
| `FRONTEND_DIST_DIR` | `/app/frontend-dist` | 否 | 前端构建产物目录（本地直接运行后端默认为 `../frontend/dist`），存在 `index.html` 时自动提供 SPA History 回退 |
| `DATABASE_URL` | `sqlite:/app/data/webdesk.db?mode=rwc` | 否 | SQLite 数据库连接串（自动开启 WAL、`synchronous=NORMAL` 与外键约束） |
| `UPLOAD_DIR` | `/app/data/uploads` | 否 | 上传图片存储目录，挂载于 `/uploads` 并强制注入 `Content-Security-Policy: ... sandbox` 与 `nosniff` 响应头 |

---

## 文档

- 接口契约、安全机制与数据库设计：[docs/api-contract.md](docs/api-contract.md)
- 视觉规范、右键菜单与预置数据说明：[docs/design-and-presets.md](docs/design-and-presets.md)
- 浏览器扩展构建与使用说明：[extension/README.md](extension/README.md)
