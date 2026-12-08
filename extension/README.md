# WebDesk 云桌面 · Chrome / Edge 扩展（Manifest V3）

macOS 毛玻璃风格浏览器云桌面配套扩展，无缝复用 `frontend/` 完整桌面体验，并提供以下浏览器原生能力：

- **新标签页接管**：自动将 `chrome://newtab` 替换为 WebDesk 云桌面，并在首屏渲染前优先水合 `chrome.storage.local` 配置与会话状态。
- **工具栏快捷收藏弹窗**：基于 `activeTab` 自动识别当前活动标签页标题、网址与图标，一键收藏到指定桌面页面、文件夹或底部 Dock（支持 `1x1` / `2x1` / `2x2` 尺寸与底色选择），并通过 `chrome.runtime.getContexts` 与 `chrome.storage.onChanged` 实时同步已打开的新标签页。
- **网页右键菜单收藏**：在任意网页空白处或链接上右键，直接收藏到 WebDesk 云桌面并在工具栏图标展示状态徽章反馈。
- **快捷键直达**：按下 `Alt + Shift + W` 快速打开 WebDesk 云桌面。
- **按需可选权限（Chrome Web Store 最小权限合规，目标平台为 Chromium Chrome / Edge MV3，要求版本 ≥ 116）**：
  - 默认权限仅保留 `storage`、`contextMenus`、`activeTab`；
  - **Chrome 书签直读（`bookmarks`）**与**内置扩展管理（`management`）**均列为 `optional_permissions`，仅在用户在云桌面内点击对应功能时按需弹窗申请；
  - 默认 `host_permissions` 仅包含官方服务端 `https://webdesk.dyos.top/*`；本机开发地址（`http://localhost/*`、`http://127.0.0.1/*`）及自定义自建后端地址均属于 `optional_host_permissions`，在保存或测试连接时按需弹窗授权。
- **在线服务与可选 Rust 云同步**：默认连接官方服务端 `https://webdesk.dyos.top`（支持在扩展设置页切换为自建 Rust 服务器，切换不同域名时自动清理旧登录会话以隔离凭证），提供天气、全网热榜、每日一言、搜索联想、图标解析、页内小窗预检、翻译、AI 代理、6 位短码桌面分享及登录后的 `Authorization: Bearer` 云同步。

---

## 目录结构

```text
extension/
├── public/
│   ├── manifest.json          # Strict Manifest V3 清单
│   ├── preload.js             # 新标签页首屏防白屏闪屏（FOUC）外置预加载脚本（严格遵循无内联 CSP）
│   └── icons/                 # 16 / 32 / 48 / 128 PNG 图标
├── scripts/
│   ├── generate-icons.mjs     # 纯 Node.js PNG 图标生成脚本（基于原生 zlib.crc32，零外部依赖）
│   ├── verify-manifest.mjs    # MV3 最小权限、CSP、版本号与构建产物完整性审计脚本
│   └── pack-extension.mjs     # 跨平台零依赖 Chrome Web Store ZIP 打包脚本（输出至 extension/release/）
├── src/
│   ├── background/
│   │   └── service-worker.ts  # 右键菜单、图标徽章反馈与快捷键 Service Worker
│   ├── newtab/
│   │   └── main.tsx           # 首屏 Storage 水合 + 挂载 ../frontend/src/App.tsx
│   ├── popup/
│   │   ├── main.tsx
│   │   └── PopupApp.tsx       # 360px 毛玻璃快捷收藏弹窗（零 tabs 权限）
│   ├── options/
│   │   ├── main.tsx
│   │   └── OptionsApp.tsx     # 后端服务器地址、扩展 ID 复制、按需域名授权与账号状态设置页
│   └── styles/
│       ├── extension.css
│       └── newtab.css
├── tests/
│   └── extensionLogic.test.ts # 扩展存储隔离、权限校验与队列合并逻辑单元测试（node:test）
├── newtab.html
├── popup.html
├── options.html
├── package.json
├── tsconfig.json
└── vite.config.ts
```

---

## 常用脚本与合规审计命令

在仓库根目录可直接执行以下命令：

| 命令 | 说明 |
| --- | --- |
| `pnpm dev:extension` | 启动浏览器扩展开发监听构建 |
| `pnpm typecheck:extension` | 执行扩展 TypeScript 严格类型检查 |
| `pnpm test:extension` | 运行 `extension/tests/**/*.test.ts` 扩展单元测试 |
| `pnpm audit:manifest` | 审计源码 `extension/public/manifest.json` 的 MV3 最小权限、CSP 与版本一致性 |
| `pnpm build:extension` | 生成扩展图标、类型检查并构建 `extension/dist` |
| `pnpm audit:extension` | 审计构建产物 `extension/dist` 的 `manifest.json` 及全部引用静态资源完整性 |
| `pnpm pack:extension` | 构建扩展、执行 `audit:extension` 并打包提审归档至 `extension/release/webdesk-extension-v<version>.zip` |
| `pnpm check` | 运行 Monorepo 全栈总门禁（Rust 格式/Clippy/测试 + 前端与扩展 Lint/类型检查/单测/构建/MV3 审计） |
| `node scripts/backup-sqlite.mjs` | 自建配套 Rust 云同步服务端时，执行 SQLite WAL 在线热备与 `uploads/` 归档（支持 `--keep-days=14` 与 `--help`） |

### 快速构建与打包步骤

```bash
pnpm install
pnpm test:extension
pnpm pack:extension
```

构建完成后：
- 未压缩开发加载目录：`extension/dist`
- Chrome Web Store 提审 ZIP 包：`extension/release/webdesk-extension-v<version>.zip`

---

## 在 Chrome / Edge 中加载已解压的扩展程序

1. 打开浏览器地址栏，访问：
   - **Chrome**：`chrome://extensions/`
   - **Edge**：`edge://extensions/`
2. 打开右上角（或左侧栏）的 **「开发者模式」** 开关。
3. 点击 **「加载已解压的扩展程序」**（Edge 为「加载解压缩的扩展」）。
4. 选择构建产物目录：仓库下的 `extension/dist`。
5. 加载完成后：
   - 打开一个新标签页即可体验 **WebDesk 云桌面**；
   - 点击工具栏拼图图标将 **WebDesk 云桌面** 固定到工具栏，随时一键收藏网页；
   - 如需修改 Rust 后端服务地址，可右键扩展图标 → **「选项」**，或在弹窗底部点击 **「服务器设置」**。

### 侧载开发扩展对接生产自建后端（`ALLOWED_EXTENSION_IDS`）

- **本地开发后端（`DEV_MODE=true`）**：自动放行任意 `chrome-extension://<id>` / `moz-extension://<id>` 跨域请求，无需手动配置扩展 ID。
- **生产自建后端（`DEV_MODE=false`）**：未上架商店的本地侧载扩展会根据本机加载路径派生出唯一 32 位扩展 ID。若需将侧载扩展连接至生产模式后端：
  1. 打开扩展 **「选项」** 页面（或浏览器 `chrome://extensions/` 卡片），复制当前扩展的 **扩展 ID**（例如 `abcdefghijklmnopabcdefghijklmnop`）；
  2. 将该 ID 追加到服务端 `.env` 的 `ALLOWED_EXTENSION_IDS` 环境变量中（多个 ID 用英文逗号分隔）：
     ```env
     ALLOWED_EXTENSION_IDS=gcjapfhfjkajhphodmbapdfgafoodajg,abcdefghijklmnopabcdefghijklmnop
     ```
  3. 重启后端容器（`docker compose up -d`）使 CORS 白名单生效。

---

## 常见问题

- **云同步提示后端离线、CORS 拦截或自定义服务器无法保存？**
  扩展默认连接线上服务端 `https://webdesk.dyos.top`。若切换为本机（`http://127.0.0.1:3000`）或自建服务器，请确认后端已启动且生产后端已将当前扩展 ID 加入 `ALLOWED_EXTENSION_IDS`；填写非默认第三方域名并点击「保存」时，请在浏览器的域名访问权限弹窗中点击「允许」。
- **为什么书签导入或扩展管理会弹出浏览器权限申请？**
  为符合 Chrome Web Store 最小权限审核规范，`bookmarks` 与 `management` 为按需可选权限，仅在你首次点击对应功能时申请一次。
- **修改代码后如何更新扩展？**
  在仓库根目录重新运行 `pnpm build:extension`，然后在 `chrome://extensions/` 中点击 **WebDesk 云桌面** 卡片上的刷新按钮即可。
