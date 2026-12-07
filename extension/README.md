# WebDesk 云桌面 · Chrome 扩展（Manifest V3）

macOS 毛玻璃风格浏览器云桌面配套扩展，无缝复用 `frontend/` 完整桌面体验，并提供以下浏览器原生能力：

- **新标签页接管**：自动将 `chrome://newtab` 替换为 WebDesk 云桌面。
- **工具栏快捷收藏弹窗**：自动识别当前标签页标题、网址与图标，一键收藏到指定桌面页面、文件夹或底部 Dock（支持 `1x1` / `2x1` / `2x2` 尺寸与底色选择）。
- **网页右键菜单收藏**：在任意网页空白处或链接上右键，直接收藏到 WebDesk 云桌面并弹出桌面通知。
- **快捷键直达**：按下 `Alt + Shift + W` 快速打开 WebDesk 云桌面。
- **Chrome 书签直读 & 扩展管理**：在云桌面内直接读取浏览器书签树、一键启停或卸载已安装扩展。
- **Rust 后端云同步**：支持配置后端服务地址（默认 `http://127.0.0.1:3000`），实时健康检测并使用 `Authorization: Bearer` 自动云同步。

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
│   │   └── service-worker.ts  # 右键菜单、通知与快捷键 Service Worker
│   ├── newtab/
│   │   └── main.tsx           # 复用 ../frontend/src/App.tsx
│   ├── popup/
│   │   ├── main.tsx
│   │   └── PopupApp.tsx       # 360px 毛玻璃快捷收藏弹窗
│   ├── options/
│   │   ├── main.tsx
│   │   └── OptionsApp.tsx     # Rust 后端服务器地址与账号状态设置页
│   └── styles/
│       └── extension.css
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

- **云同步提示后端离线？**
  请确认 WebDesk Rust 后端已在 `http://127.0.0.1:3000` 启动，或在扩展「服务器设置」页修改为你的实际后端地址并点击「测试连接」。
- **修改代码后如何更新扩展？**
  重新运行 `pnpm run build`，然后在 `chrome://extensions/` 中点击 **WebDesk 云桌面** 卡片上的刷新按钮即可。
