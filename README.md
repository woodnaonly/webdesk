# WebDesk 云桌面

高还原度的 WebDesk（类 macOS / iPadOS 毛玻璃风格）个人云桌面与新标签页应用，支持多尺寸磁贴与文件夹拖拽布局、聚合搜索与划词翻译、17 分类网址导航库、必应 4K / 纯色 / 自定义壁纸、天气 / 待办 / 便签 / 番茄钟小组件、内置小工具（JSON 格式化、二维码生成、书签管理）、AI 快捷对话代理以及账号云同步与历史备份恢复。

## 技术栈

- **前端**：React 19 + TypeScript + Vite + Tailwind CSS v4 + Zustand + `@dnd-kit` + Lucide Icons
- **后端**：Rust (Axum 0.8 + Tokio + SQLx 0.8 + SQLite)

## 目录结构

```text
webdesk/
├── docs/
│   ├── api-contract.md         # 前后端统一接口契约与 SQLite 表结构
│   ├── design-and-presets.md   # 视觉设计规范与默认配置说明
│   └── presets.json            # 预置导航、搜索引擎、桌面布局与壁纸数据
├── backend/                    # Rust (Axum + SQLx + SQLite) 后端服务
│   ├── Cargo.toml
│   ├── .env.example
│   └── src/
└── frontend/                   # React 19 + Vite + Tailwind v4 前端应用
    ├── package.json
    ├── vite.config.ts
    └── src/
```

## 本地开发

### 环境要求

- Node.js >= 22, pnpm >= 10
- Rust toolchain (Cargo + rustc)

### 启动后端（默认端口 `3000`）

```powershell
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
cd backend
cargo run
```

### 启动前端（默认端口 `5173`，自动代理 `/api` 与 `/uploads` 到 `127.0.0.1:3000`）

```powershell
cd frontend
pnpm install
pnpm dev
```

## 文档

- 接口契约与数据库设计：[docs/api-contract.md](docs/api-contract.md)
- 视觉规范与预置数据说明：[docs/design-and-presets.md](docs/design-and-presets.md)
