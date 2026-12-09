# WebDesk 云桌面 · Chrome / Edge / Firefox 扩展（Manifest V3）

macOS 毛玻璃风格浏览器云桌面配套扩展，无缝复用 `frontend/` 完整桌面体验，并提供以下浏览器原生能力：

- **新标签页接管与零闪黑冷启动**：自动将 `chrome://newtab` / `edge://newtab` / `about:newtab` 替换为 WebDesk 云桌面；同步 IIFE `preload.js` 在首帧前按主题与安全校验的缩略底图渲染背景，消除浅色/深色首屏闪黑；主入口在下载 App 分片前先设置 `__WEBDESK_DEFER_STORE_INIT__` 并在 `chrome.storage` 水合完成后再恢复 store，彻底消除冷启动竞态。
- **工具栏快捷收藏弹窗（中英双语）**：基于 `activeTab` 自动识别当前活动标签页标题、网址与图标，一键收藏到指定桌面页面、文件夹或底部 Dock（支持 `1x1` / `2x1` / `2x2` 尺寸与底色选择），并通过 `chrome.runtime.getContexts` 与 `chrome.storage.onChanged` 实时同步已打开的新标签页。
- **网页右键菜单收藏与大配置代发同步**：在任意网页空白处或链接上右键，直接收藏到 WebDesk 云桌面并在工具栏图标展示状态徽章反馈；同级子菜单采用并发重建以缩短空白窗口；当 New Tab 关闭且待同步配置 ≥ 60KB 超出 `keepalive` 限制时，由 Service Worker 经同源校验后代发最终 `PUT /api/v1/config`。
- **快捷键直达**：按下 `Alt + Shift + W` 快速打开或聚焦 WebDesk 云桌面。
- **按需可选权限与商店合规（Chrome / Edge MV3 ≥ 116 & Firefox MV3 ≥ 140）**：
  - 清单已完整接入 `_locales/zh_CN` 与 `_locales/en` 国际化词条，并提供分层透明披露的中英双语隐私政策 [PRIVACY.md](./PRIVACY.md)（清晰区分默认本地存储与天气/搜索联想/热榜等按需在线小组件请求）；
  - 默认权限仅保留 `storage`、`contextMenus`、`activeTab`；
  - **浏览器书签直读（`bookmarks`）**与**浏览器扩展管理（`management`）**均列为 `optional_permissions`，仅在用户在云桌面内点击对应功能时按需弹窗申请，并可在扩展设置页随时一键撤销；
  - 默认 `host_permissions` 仅包含官方服务端 `https://webdesk.dyos.top/*`；本机开发地址（`http://localhost/*`、`http://127.0.0.1/*`）及自定义自建后端地址均属于 `optional_host_permissions`，在保存或测试连接时按需弹窗授权；
  - Firefox 构建声明 `strict_min_version: "140.0"` 并自动注入 AMO 合规的 `browser_specific_settings.gecko.data_collection_permissions`（运行时兼容检查 `permissions.contains({ data_collection })`）。
- **本地优先与按需在线服务 / 可选 Rust 云同步**：默认桌面布局、便签、待办与壁纸缓存均保存在本地；仅在用户启用或触发天气、全网热榜、每日一言、搜索联想、图标解析、页内小窗预检、翻译、6 位短码分享或主动登录云同步时，才向配置的后端（默认官方服务端 `https://webdesk.dyos.top`，支持在扩展设置页切换为私有自建 Rust 服务器；切换不同域名时自动清理旧登录会话、隐私缓存与旧域名权限）按需发起请求。

---

## 目录结构

```text
extension/
├── public/
│   ├── _locales/
│   │   ├── zh_CN/messages.json  # 简体中文商店清单词条（default_locale）
│   │   └── en/messages.json     # 英文商店清单词条
│   ├── manifest.json            # Strict Manifest V3 清单（白名单 CSP + i18n 占位符）
│   └── icons/                   # 16 / 32 / 48 / 128 PNG 图标
├── scripts/
│   ├── generate-icons.mjs       # 纯 Node.js PNG 图标生成脚本（基于原生 zlib.crc32，零外部依赖）
│   ├── verify-manifest.mjs      # MV3 最小权限、CSP、_locales、AMO 声明、远程代码与构建产物审计脚本
│   ├── build-firefox.mjs        # Firefox MV3 产物转换脚本（从 dist/ 生成 dist-firefox/）
│   └── pack-extension.mjs       # 跨平台零依赖确定性 ZIP 打包脚本（支持 Chrome / Firefox）
├── src/
│   ├── background/
│   │   ├── handlers.ts          # 可单测的 Service Worker 事件处理器（含并发菜单与同源同步代发）
│   │   └── service-worker.ts    # 右键菜单、图标徽章反馈、快捷键与运行时消息 Service Worker 入口
│   ├── newtab/
│   │   ├── bootstrap.ts         # 零竞态 New Tab 启动编排器（延迟 Store 初始化 + 250ms 超时兜底）
│   │   └── main.tsx             # 首屏 Storage 水合 + 挂载 ../frontend/src/App.tsx
│   ├── options/
│   │   ├── main.tsx
│   │   ├── useOptionsServerForm.ts # 独立于 frontend/src 的 Options 后端配置状态机
│   │   └── OptionsApp.tsx       # 中英双语设置页：后端地址、会话隐私模式、Origin ID/UUID 与权限管理
│   ├── popup/
│   │   ├── main.tsx
│   │   └── PopupApp.tsx         # 360px 毛玻璃中英双语快捷收藏弹窗（零 tabs 权限、离线短路与双主题适配）
│   ├── preload/
│   │   ├── core.ts              # 首屏预加载、主题/缩略底图预渲染与全量隐私缓存/IDB 清理
│   │   └── main.ts              # 构建期编译为零依赖同步 IIFE（dist/preload.js）的入口
│   ├── shared/
│   │   ├── authInspect.ts       # Popup / Options 专用 JWT 过期预检与跨浏览器 Origin 识别
│   │   ├── extensionRuntime.ts  # 独立扩展运行时封装（权限、Firefox 数据权限检测、会话模式、切服清理）
│   │   ├── extensionUx.ts       # 兼容重导出桶（汇总 tabFocus / swContextMenus / popupHealthCache / authInspect）
│   │   ├── formValidation.ts    # 弹窗表单纯校验逻辑（支持中英双语）
│   │   ├── i18n.ts              # Popup / Options 轻量中英双语与跨页语言双向同步
│   │   ├── popupHealthCache.ts  # Popup / Options 45s/5s 后端健康探测会话缓存
│   │   ├── swContextMenus.ts    # SW 轻量双语右键菜单定义、签名去重与点击目标解析
│   │   ├── tabFocus.ts          # SW / 页面共用跨窗口查页（免 tabs 权限）与徽章自愈核心
│   │   ├── themeSync.ts         # Popup / Options 同步 WebDesk light / dark / sunset 主题偏好
│   │   └── urlUtils.ts          # 扩展侧图标校验与链接标题派生（复用 @webdesk/shared）
│   ├── styles/
│   │   ├── extension.css        # Popup / Options 语义化明暗双主题样式令牌
│   │   └── newtab.css           # New Tab 首屏主题变量防闪黑样式
│   └── vite-env.d.ts
├── store-assets/                # 商店提审图标、截图与宣传横幅素材
├── tests/
│   ├── extensionLogic.test.ts   # 存储隔离、权限校验、preload 隐私与首屏主题、newtab 启动单测
│   ├── formsAndScripts.test.ts  # 表单校验、verify-manifest / pack-extension / build-firefox 单测
│   ├── serviceWorkerHandlers.test.ts # Service Worker 右键菜单、徽章、快捷键与 FLUSH_CLOUD_SYNC 单测
│   └── dom/
│       ├── setup.ts             # Vitest + happy-dom 测试环境初始化
│       ├── PopupApp.test.tsx    # Popup 弹窗交互、竞态保护与双语切换 DOM 测试
│       └── OptionsApp.test.tsx  # Options 设置页交互、隐私模式、权限撤销与双语切换 DOM 测试
├── PRIVACY.md                   # 中英双语扩展隐私政策（供 Chrome Web Store / Firefox AMO 审核）
├── newtab.html
├── popup.html
├── options.html
├── package.json
├── tsconfig.json
├── vite.config.ts
└── vitest.config.ts
```

---

## 常用脚本与合规审计命令

在仓库根目录可直接执行以下命令：

| 命令 | 说明 |
| --- | --- |
| `pnpm dev:extension` | 启动浏览器扩展开发监听构建 |
| `pnpm typecheck:extension` | 执行扩展 TypeScript 严格类型检查 |
| `pnpm test:extension` | 运行扩展 Node 单元测试（`tests/*.test.ts`）与 Vitest DOM 测试（`tests/dom/*.test.tsx`） |
| `pnpm audit:manifest` | 审计源码 `extension/public/manifest.json` 的 MV3 最小权限、白名单 CSP、`_locales` 与版本一致性 |
| `pnpm build:extension` | 生成扩展图标、类型检查并构建 `extension/dist`（含同步 IIFE `dist/preload.js`） |
| `pnpm build:firefox` | 基于 `extension/dist` 生成 Firefox MV3 产物目录 `extension/dist-firefox`（支持 Firefox ≥ 140.0） |
| `pnpm audit:extension` | 审计构建产物 `extension/dist` 的清单、静态资源完整性与 `assets/*.js` 静态远程代码安全检查 |
| `pnpm audit:firefox` | 审计 Firefox MV3 构建产物 `extension/dist-firefox` 的 `gecko` 与 `data_collection_permissions`、`_locales` 及全部静态资源 |
| `pnpm pack:extension` | 构建 Chrome/Edge 扩展、执行 `audit:extension` 并打包至 `extension/release/webdesk-extension-v<version>.zip` |
| `pnpm pack:firefox`（或 `pnpm --dir extension pack:firefox`） | 构建并转换 Firefox MV3 产物、执行 `audit:firefox` 并打包至 `extension/release/webdesk-extension-firefox-v<version>.zip` |
| `pnpm check` | 运行 Monorepo 全栈总门禁（Rust 格式/Clippy/测试 + 前端与扩展 Lint/类型检查/单测/构建/MV3 审计） |

### 快速构建与打包步骤

```bash
pnpm install
pnpm test:extension
pnpm pack:extension
# 如需同时生成 Firefox AMO 提审包：
pnpm --dir extension pack:firefox
```

构建完成后：
- Chrome / Edge 未压缩开发加载目录：`extension/dist`
- Firefox 未压缩开发加载目录：`extension/dist-firefox`
- Chrome Web Store 提审 ZIP 包：`extension/release/webdesk-extension-v<version>.zip`
- Firefox AMO 提审 ZIP 包：`extension/release/webdesk-extension-firefox-v<version>.zip`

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
   - 如需修改 Rust 后端服务地址、切换中英文或管理权限，可右键扩展图标 → **「选项」**，或在弹窗底部点击 **「服务器设置」**。

### Firefox MV3 构建与加载状态（支持 Firefox ≥ 140.0）

WebDesk 扩展提供完整的 Firefox MV3 构建、审计与打包流水线（`pnpm build:extension && pnpm build:firefox && pnpm audit:firefox`），产物输出至 `extension/dist-firefox/`：

- 自动将 `background.service_worker` 转换为 Firefox MV3 支持的 `background.scripts`（保留 `type: "module"`），移除 `minimum_chrome_version`，并注入 `browser_specific_settings.gecko`（`id: webdesk@dyos.top`，`strict_min_version: 140.0`，`data_collection_permissions: { required: ["none"], optional: ["authenticationInfo", "bookmarksInfo"] }`）。
- 临时调试可在 Firefox 打开 `about:debugging#/runtime/this-firefox` → **「临时载入附加组件…」**，选择 `extension/dist-firefox/manifest.json`。
- **关于 Firefox CORS 白名单（重要差异）**：Chromium 浏览器使用固定的 32 位扩展 ID 作为 `chrome-extension://<id>`；而 Firefox 会为每个浏览器配置文件随机生成独立的内部 UUID 作为 `Origin: moz-extension://<uuid>`（与固定附加组件 ID `webdesk@dyos.top` 不同）。自建生产后端（`DEV_MODE=false`）时，请直接在 Firefox 扩展设置页点击 **「一键复制 Origin UUID」** 并加入服务端 `ALLOWED_EXTENSION_IDS`。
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
  为符合 Chrome Web Store 与 Firefox AMO 最小权限审核规范，`bookmarks` 与 `management` 为按需可选权限，仅在你首次点击对应功能时申请一次；详情请参阅 [PRIVACY.md](./PRIVACY.md)。
- **修改代码后如何更新扩展？**
  在仓库根目录重新运行 `pnpm build:extension`（Firefox 同步运行 `pnpm build:firefox`），然后在浏览器扩展管理页刷新扩展即可。
