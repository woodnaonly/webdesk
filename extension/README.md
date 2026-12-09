# WebDesk 云桌面 · Chrome / Edge / Firefox 扩展（Manifest V3）

macOS 毛玻璃风格浏览器云桌面配套扩展，无缝复用 `frontend/` 完整桌面体验，并提供以下浏览器原生能力：

- **新标签页接管**：自动将 `chrome://newtab` / `edge://newtab` / `about:newtab` 替换为 WebDesk 云桌面，并在首屏渲染前优先水合 `chrome.storage.local` 配置与会话状态。
- **工具栏快捷收藏弹窗**：基于 `activeTab` 自动识别当前活动标签页标题、网址与图标，一键收藏到指定桌面页面、文件夹或底部 Dock（支持 `1x1` / `2x1` / `2x2` 尺寸与底色选择），并通过 `chrome.runtime.getContexts` 与 `chrome.storage.onChanged` 实时同步已打开的新标签页。
- **网页右键菜单收藏**：在任意网页空白处或链接上右键，直接收藏到 WebDesk 云桌面并在工具栏图标展示状态徽章反馈。
- **快捷键直达**：按下 `Alt + Shift + W` 快速打开 WebDesk 云桌面。
- **按需可选权限（Chrome Web Store 最小权限合规；支持 Chromium Chrome / Edge MV3 ≥ 116，同时提供实验性 Firefox MV3 ≥ 128 构建）**：
  - 默认权限仅保留 `storage`、`contextMenus`、`activeTab`；
  - **浏览器书签直读（`bookmarks`）**与**内置扩展管理（`management`）**均列为 `optional_permissions`，仅在用户在云桌面内点击对应功能时按需弹窗申请；
  - 默认 `host_permissions` 仅包含官方服务端 `https://webdesk.dyos.top/*`；本机开发地址（`http://localhost/*`、`http://127.0.0.1/*`）及自定义自建后端地址均属于 `optional_host_permissions`，在保存或测试连接时按需弹窗授权。
- **在线服务与可选 Rust 云同步**：默认连接官方服务端 `https://webdesk.dyos.top`（支持在扩展设置页切换为自建 Rust 服务器，切换不同域名时自动清理旧登录会话以隔离凭证），提供天气、全网热榜、每日一言、搜索联想、图标解析、页内小窗预检、翻译、6 位短码桌面分享及登录后的 `Authorization: Bearer` 云同步。

---

## 目录结构

```text
extension/
├── public/
│   ├── manifest.json            # Strict Manifest V3 清单（含显式 CSP 基线）
│   └── icons/                   # 16 / 32 / 48 / 128 PNG 图标
├── scripts/
│   ├── generate-icons.mjs       # 纯 Node.js PNG 图标生成脚本（基于原生 zlib.crc32，零外部依赖）
│   ├── verify-manifest.mjs      # MV3 最小权限、CSP、版本号与构建产物完整性审计脚本
│   ├── build-firefox.mjs        # Firefox MV3 产物转换脚本（从 dist/ 生成 dist-firefox/）
│   └── pack-extension.mjs       # 跨平台零依赖 Chrome Web Store ZIP 打包脚本（输出至 extension/release/）
├── src/
│   ├── background/
│   │   ├── handlers.ts          # 可单测的 Service Worker 事件处理器
│   │   └── service-worker.ts    # 右键菜单、图标徽章反馈与快捷键 Service Worker 入口
│   ├── newtab/
│   │   └── main.tsx             # 首屏 Storage 水合 + 挂载 ../frontend/src/App.tsx
│   ├── options/
│   │   ├── main.tsx
│   │   └── OptionsApp.tsx       # 后端服务器地址（复用 useServerEndpointForm）、Origin ID/UUID 复制与权限管理
│   ├── popup/
│   │   ├── main.tsx
│   │   └── PopupApp.tsx         # 360px 毛玻璃快捷收藏弹窗（零 tabs 权限、离线短路与双主题适配）
│   ├── preload/
│   │   ├── core.ts              # 复用 @webdesk/shared 的首屏预加载核心逻辑
│   │   └── main.ts              # 构建期编译为零依赖同步 IIFE（dist/preload.js）的入口
│   ├── shared/
│   │   ├── extensionUx.ts       # 防重复新标签页、徽章自愈、右键菜单签名与跨浏览器 Origin 识别
│   │   ├── formValidation.ts    # 弹窗/设置页表单纯校验逻辑
│   │   └── urlUtils.ts          # 扩展侧图标校验与链接标题派生（复用 @webdesk/shared）
│   ├── styles/
│   │   ├── extension.css        # Popup / Options 语义化明暗双主题样式令牌
│   │   └── newtab.css
│   └── vite-env.d.ts
├── store-assets/                # 商店提审图标、截图与宣传横幅素材
├── tests/
│   ├── extensionLogic.test.ts   # 扩展存储隔离、权限校验、preload 与队列合并单测（node:test）
│   ├── formsAndScripts.test.ts  # 表单校验、verify-manifest / pack-extension / build-firefox 单测
│   └── serviceWorkerHandlers.test.ts # Service Worker 右键菜单/徽章/快捷键事件处理器单测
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
| `pnpm build:extension` | 生成扩展图标、类型检查并构建 `extension/dist`（含同步 IIFE `dist/preload.js`） |
| `pnpm --dir extension build:firefox` | 基于 `extension/dist` 生成 Firefox MV3 产物目录 `extension/dist-firefox`（实验性支持 Firefox ≥ 128） |
| `pnpm audit:extension` | 审计构建产物 `extension/dist` 的 `manifest.json` 及全部引用静态资源完整性 |
| `pnpm --dir extension audit:firefox` | 审计 Firefox MV3 构建产物 `extension/dist-firefox` 的 `gecko` 配置、`background.scripts` 静态导入图及全部静态资源 |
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

### Firefox MV3 构建与加载状态（实验性支持，Firefox ≥ 128）

WebDesk 扩展现已提供 Firefox MV3 构建流水线（`pnpm --dir extension build && pnpm --dir extension build:firefox`），产物输出至 `extension/dist-firefox/`：

- 自动将 `background.service_worker` 转换为 Firefox MV3 支持的 `background.scripts`（保留 `type: "module"`），移除 `minimum_chrome_version`，并注入 `browser_specific_settings.gecko`（`id: webdesk@dyos.top`，`strict_min_version: 128.0`）。
- 临时调试可在 Firefox 打开 `about:debugging#/runtime/this-firefox` → **「临时载入附加组件…」**，选择 `extension/dist-firefox/manifest.json`。
- **关于 Firefox CORS 白名单（重要差异）**：Chrome / Edge 使用固定的 32 位扩展 ID 作为 `chrome-extension://<id>`；而 Firefox 会为每个浏览器配置文件随机生成独立的内部 UUID 作为 `Origin: moz-extension://<uuid>`（与固定附加组件 ID `webdesk@dyos.top` 不同）。自建生产后端（`DEV_MODE=false`）时，请直接在 Firefox 扩展设置页点击 **「一键复制 Origin UUID」** 并加入服务端 `ALLOWED_EXTENSION_IDS`。
- 快捷键自定义入口：Firefox 用户请前往 `about:addons` → 右上角齿轮 → **「管理扩展快捷键」**。

### 侧载开发扩展对接生产自建后端（`ALLOWED_EXTENSION_IDS`）

- **本地开发后端（`DEV_MODE=true`）**：自动放行任意 `chrome-extension://<id>` / `moz-extension://<id>` 跨域请求，无需手动配置扩展 ID。
- **生产自建后端（`DEV_MODE=false`）**：未上架商店的本地侧载 Chrome / Edge 扩展会根据本机加载路径派生出唯一 32 位扩展 ID；Firefox 扩展则按配置文件分配唯一 Origin UUID。若需连接生产模式后端：
  1. 打开扩展 **「选项」** 页面，一键复制当前显示的 **扩展 ID**（Chrome/Edge）或 **Firefox Origin UUID**（Firefox）；
  2. 将该值追加到服务端 `.env` 的 `ALLOWED_EXTENSION_IDS` 环境变量中（多个值用英文逗号分隔）：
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
