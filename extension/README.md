# WebDesk 云桌面 · Chrome 扩展（Manifest V3）

macOS 毛玻璃风格浏览器云桌面配套扩展，无缝复用 `frontend/` 完整桌面体验，并提供以下浏览器原生能力：

- **新标签页接管**：自动将 `chrome://newtab` 替换为 WebDesk 云桌面，并在首屏渲染前优先水合 `chrome.storage.local` 配置与会话状态。
- **工具栏快捷收藏弹窗**：基于 `activeTab` 自动识别当前活动标签页标题、网址与图标，一键收藏到指定桌面页面、文件夹或底部 Dock（支持 `1x1` / `2x1` / `2x2` 尺寸与底色选择），并通过 `chrome.runtime.getContexts` 与 `chrome.storage.onChanged` 实时同步已打开的新标签页。
- **网页右键菜单收藏**：在任意网页空白处或链接上右键，直接收藏到 WebDesk 云桌面并在工具栏图标展示状态徽章反馈。
- **快捷键直达**：按下 `Alt + Shift + W` 快速打开 WebDesk 云桌面。
- **按需可选权限（Chrome Web Store 最小权限合规）**：
  - 默认权限仅保留 `storage`、`unlimitedStorage`、`contextMenus`、`activeTab`；
  - **Chrome 书签直读（`bookmarks`）**与**内置扩展管理（`management`）**均列为 `optional_permissions`，仅在用户在云桌面内点击对应功能时按需弹窗申请；
  - 默认 `host_permissions` 仅包含官方服务端 `https://webdesk.dyos.top/*` 与本机开发地址 `http://127.0.0.1/*`、`http://localhost/*`；自定义非默认后端地址通过 `optional_host_permissions` 在保存或测试时按需弹窗授权。
- **在线服务与可选 Rust 云同步**：默认连接官方服务端 `https://webdesk.dyos.top`（支持在扩展设置页切换为自建 Rust 服务器，切换不同域名时自动清理旧登录会话以隔离凭证），提供天气、搜索联想、图标解析、翻译、AI 代理及登录后的 `Authorization: Bearer` 云同步。

---

## 目录结构

```text
extension/
├── public/
│   ├── manifest.json          # Strict Manifest V3 清单
│   └── icons/                 # 16 / 32 / 48 / 128 PNG 图标
├── scripts/
│   └── generate-icons.mjs     # 纯 Node.js PNG 图标生成脚本（零原生依赖）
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
│   │   └── OptionsApp.tsx     # 后端服务器地址、按需域名授权与账号状态设置页
│   └── styles/
│       ├── extension.css
│       └── newtab.css
├── newtab.html
├── popup.html
├── options.html
├── package.json
├── tsconfig.json
└── vite.config.ts
```

---

## 构建步骤

在 Windows PowerShell 中执行：

```powershell
Set-Location C:\UGit\Web\webdesk\extension
pnpm install
pnpm run typecheck
pnpm run build
```

构建完成后，扩展产物位于：

```text
C:\UGit\Web\webdesk\extension\dist
```

---

## 在 Chrome / Edge 中加载已解压的扩展程序

1. 打开浏览器地址栏，访问：
   - **Chrome**：`chrome://extensions/`
   - **Edge**：`edge://extensions/`
2. 打开右上角（或左侧栏）的 **「开发者模式」** 开关。
3. 点击 **「加载已解压的扩展程序」**（Edge 为「加载解压缩的扩展」）。
4. 选择构建产物目录：`C:\UGit\Web\webdesk\extension\dist`。
5. 加载完成后：
   - 打开一个新标签页即可体验 **WebDesk 云桌面**；
   - 点击工具栏拼图图标将 **WebDesk 云桌面** 固定到工具栏，随时一键收藏网页；
   - 如需修改 Rust 后端服务地址，可右键扩展图标 → **「选项」**，或在弹窗底部点击 **「服务器设置」**。

---

## 常见问题

- **云同步提示后端离线或自定义服务器无法保存？**
  扩展默认连接线上服务端 `https://webdesk.dyos.top`。若切换为本机（`http://127.0.0.1:3000`）或自建服务器，请确认后端已启动；填写非默认第三方域名并点击「保存」时，请在浏览器的域名访问权限弹窗中点击「允许」。
- **为什么书签导入或扩展管理会弹出浏览器权限申请？**
  为符合 Chrome Web Store 最小权限审核规范，`bookmarks` 与 `management` 为按需可选权限，仅在你首次点击对应功能时申请一次。
- **修改代码后如何更新扩展？**
  重新运行 `pnpm run build`，然后在 `chrome://extensions/` 中点击 **WebDesk 云桌面** 卡片上的刷新按钮即可。
