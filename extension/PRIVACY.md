# WebDesk 浏览器扩展隐私政策 / Privacy Policy

> 适用范围：WebDesk 云桌面浏览器扩展（Chrome / Edge MV3 ≥ 116、Firefox MV3 ≥ 140.0）  
> Applies to: WebDesk Cloud Desktop Browser Extension (Chrome / Edge MV3 ≥ 116, Firefox MV3 ≥ 140.0)

---

## 简体中文

### 1. 本地优先架构与网络请求分层披露

WebDesk 云桌面遵循**本地优先（Local-First）**、**按需请求（On-Demand Networking）**与**最小权限（Least-Privilege）**原则，将「默认本地数据」与「按需在线服务」严格分层：

- **默认本地存储（不上传个人数据）**：在未主动登录云同步账号时，您的桌面图标、分页布局、待办、便签、主题偏好与本地壁纸/图标缓存均仅保存在浏览器本地存储（`localStorage`、`IndexedDB` 与 `chrome.storage.local`）中，不会上传至任何服务器。
- **按需在线小组件与辅助服务请求**：当用户主动启用或触发在线功能时——包括**天气查询**（发送城市名或经纬度至所选后端以获取天气与日出日落时间）、**搜索联想**（仅在搜索框输入且开启联想开关时发送当前搜索词）、**全网热榜 / 每日一言 / Bing 与精选壁纸**、**站点图标解析**、**快捷翻译**、**页内小窗预检**及**6 位短码分享**——扩展会向用户配置的 WebDesk 后端（默认官方服务 `https://webdesk.dyos.top`，可在扩展设置页替换为私有自建 Rust 后端）发起按需外部请求。上述在线功能均不附加账号 Cookie 追踪，用户可在桌面设置中关闭搜索联想、移除在线小组件或切换为纯本地/私有自建服务器。
- **零广告与零第三方分析**：本扩展不包含任何广告 SDK、行为追踪像素、崩溃遥测或数据经纪集成，绝不出售、出租或共享用户数据。
- **禁止远程执行代码**：扩展严格遵守 Manifest V3 `script-src 'self'` 内容安全策略，所有执行脚本均随扩展包本地打包审核，不从远程加载或执行任何外部脚本。

### 2. 权限声明与最小用途

#### 2.1 常驻权限（`permissions`）

| 权限 | 最小用途说明 |
| --- | --- |
| `storage` | 在扩展本地存储（`chrome.storage.local`）与内存级会话存储（`chrome.storage.session`）中保存用户选择的后端地址、语言偏好、快捷收藏待同步队列、桌面分页元数据以及登录后的会话凭证。 |
| `contextMenus` | 在网页空白处、超链接及选中文字上提供中英双语右键快捷菜单，方便用户一键将网页/链接收藏到指定桌面分页、文件夹或底部 Dock，或将选中文字剪藏为桌面便签/待办。 |
| `activeTab` | 仅在用户主动点击工具栏扩展图标打开弹窗时，读取当前活动标签页的标题、URL 与站点图标，用于预填快捷收藏表单；扩展不会在后台持续监听或收集浏览历史。 |

#### 2.2 按需可选权限（`optional_permissions`）

以下敏感权限在安装时不申请，仅在用户主动点击对应功能时弹窗征求授权，且可随时在扩展设置页一键撤销：

| 权限 | 触发场景与用途说明 |
| --- | --- |
| `bookmarks` | 仅当用户在云桌面内打开「书签导入」并点击读取浏览器书签时申请，用于读取本地书签树供用户挑选导入至云桌面。导入后的书签仅保留在本地，除非用户主动开启云同步。 |
| `management` | 仅当用户在云桌面内打开「扩展管理」面板时申请，用于列出、启用/停用、打开设置页或卸载浏览器中已安装的其他扩展；相关扩展列表仅在本地实时渲染，绝不上传至服务器。 |
| `tabs` | 仅当用户在工具栏弹窗中主动切换到「收纳本窗标签页」并点击授权按钮时按需申请，严格用于一次性读取当前浏览器窗口内已打开的 `http(s)://` 标签页标题、网址与图标，勾选后一键保存为桌面文件夹；不会在后台持续监听标签页或收集浏览历史，且可随时在扩展设置页一键撤销。 |

#### 2.3 域名访问权限（`host_permissions` / `optional_host_permissions`）

| 权限 | 最小用途说明 |
| --- | --- |
| `host_permissions`: `https://webdesk.dyos.top/*` | 默认内置的官方后端服务地址，用于向按需启用的在线小组件/服务（天气、搜索联想、热榜、图标解析、翻译、壁纸目录、6 位短码分享）及用户主动登录后的云同步接口发起请求。在 Firefox MV3 中用户可随时在扩展设置页或浏览器权限面板管理/重新授权该域名。 |
| `optional_host_permissions`: `https://*/*`, `http://*/*` | 仅当用户在设置页主动填写自定义自建后端（或本机开发地址如 `http://localhost:3000`）并点击「测试连接」或「保存」时，按精确域名粒度申请单域名权限。测试连接的临时权限会在测试完成后自动回收；切换服务器或恢复默认时会自动回收旧域名权限，且可在设置页随时手动撤销。 |

### 3. 可选云同步与数据流向

- **完全可选与支持自建**：用户可选择仅使用纯本地模式，或连接官方服务器（`https://webdesk.dyos.top`），亦可部署开源 Rust 后端连接至私有服务器。
- **同步的数据范围**：仅当用户主动注册/登录后，桌面配置 JSON（图标、分页、小组件、外观偏好及历史快照）和主动上传的自定义壁纸/图标才会经由 `Authorization: Bearer` 加密通道同步至用户所选后端。
- **会话隐私保护模式**：扩展设置页提供「关闭浏览器后自动退出（`session` 模式）」开关。开启后，JWT 登录凭证仅存于内存级 `chrome.storage.session`，浏览器关闭或退出登录后自动彻底清除账号级本地缓存、壁纸缩略图与 IndexedDB 资产缓存，适合公用或共享设备。
- **数据删除与退出**：您可随时在扩展设置页一键清除本地登录凭证并撤销远端会话，或在云桌面账号设置中导出/删除全部云端数据。

### 4. Firefox AMO 数据收集权限声明对照（Firefox ≥ 140.0）

依据 Mozilla AMO Manifest V3 `browser_specific_settings.gecko.data_collection_permissions` 规范（要求 Firefox `strict_min_version >= 140.0`）：

- `required`: `["none"]`（基础本地桌面功能无需强制收集任何个人数据）
- `optional`: `["authenticationInfo", "bookmarksInfo"]`（仅在用户主动启用账号云同步或选择导入并同步书签时，按用户明确操作发送至用户配置的后端服务器；扩展运行时在支持 `permissions.contains({ data_collection })` 的 Firefox 140+ 环境中支持检测对应授权状态并平滑降级兼容）

---

## English

### 1. Local-First Architecture & Layered Network Disclosure

WebDesk Cloud Desktop follows **Local-First**, **On-Demand Networking**, and **Least-Privilege** principles, clearly separating local desktop storage from optional online features:

- **Local-First Storage by Default**: Without signing in to cloud sync, all desktop shortcuts, pages, to-dos, notes, theme preferences, and cached wallpapers/icons stay strictly on your device (`localStorage`, `IndexedDB`, and `chrome.storage.local`). No personal identity data is collected by default.
- **On-Demand Online Widgets & Helper Requests**: Only when optional online features are enabled or explicitly invoked by the user—including **Weather** (city name or coordinates to fetch forecast and sunrise/sunset times), **Search Suggestions** (current search query when suggestion lookup is enabled), **Hotlist feeds / Quotes / Bing & curated wallpapers**, **Website Favicon resolution**, **Quick Translate**, **Embed preview check**, and **6-digit share codes**—the extension sends on-demand requests to your configured WebDesk backend (`https://webdesk.dyos.top` by default, or your own self-hosted Rust server configured in Options). These requests do not attach tracking cookies; users may disable search suggestions, remove online widgets, or point the extension to a self-hosted server at any time.
- **No Ads, Analytics, or Data Brokers**: The extension includes zero advertising SDKs, analytics trackers, telemetry beacons, or third-party data sharing. We never sell or monetize user data.
- **No Remotely Hosted Code**: Under strict Manifest V3 `script-src 'self'` CSP, all executable JavaScript is bundled locally within the reviewed extension package.

### 2. Permissions & Minimal Purpose

#### 2.1 Resident Permissions (`permissions`)

| Permission | Purpose |
| --- | --- |
| `storage` | Persists server endpoint preference, UI locale, pending quick-bookmark queue, mirrored desktop page structure, and (when signed in) session credentials in `chrome.storage.local` / `chrome.storage.session`. |
| `contextMenus` | Provides bilingual right-click context menu entries on pages, links, and text selections for one-click bookmarking into a desktop page, folder, or Dock, or clipping selected text to Notes/To-Dos. |
| `activeTab` | Reads the current active tab's title, URL, and favicon solely when the user explicitly clicks the toolbar popup icon to pre-fill the bookmark form. Browsing history is never monitored in the background. |

#### 2.2 On-Demand Optional Permissions (`optional_permissions`)

Not requested at install time; requested only upon explicit user action and revocable at any time from the Extension Options page:

| Permission | Trigger & Purpose |
| --- | --- |
| `bookmarks` | Requested only when the user opens the Bookmark Import modal to read the native browser bookmark tree for selective import into the desktop. |
| `management` | Requested only when the user opens the built-in Extension Manager panel to view, toggle, configure, or uninstall other browser extensions locally. Extension lists are never uploaded. |
| `tabs` | Requested strictly on demand only when the user explicitly opens the "Save Window Tabs" tab in the toolbar popup and clicks Grant. Used exclusively to read titles, URLs, and favicons of `http(s)://` tabs in the current window for one-click saving into a desktop folder. Never monitors tabs in the background and can be revoked anytime in Extension Options. |

#### 2.3 Host Permissions (`host_permissions` / `optional_host_permissions`)

| Permission | Purpose |
| --- | --- |
| `host_permissions`: `https://webdesk.dyos.top/*` | Default official backend endpoint for optional on-demand online widgets/services (weather, search suggestions, hotlists, favicon resolution, translation, wallpaper catalog, 6-digit share codes) and opt-in cloud sync. In Firefox MV3, if revoked by the user, Options prompts for re-authorization when testing, saving, or restoring the default server. |
| `optional_host_permissions`: `https://*/*`, `http://*/*` | Requested per-origin only when the user configures a self-hosted or local development backend URL. Temporary permissions granted for "Test Connection" are automatically revoked immediately after testing; custom origins are revoked on server switch or via the Options page. |

### 3. Optional Cloud Sync & Data Flow

- **Opt-In & Self-Hostable**: You may stay fully offline/local, connect to the official server (`https://webdesk.dyos.top`), or self-host the open-source Rust backend on your own infrastructure.
- **Data Transmitted When Signed In**: Only when you explicitly sign in are your desktop configuration JSON (shortcuts, layouts, widget states, appearance preferences) and explicitly uploaded wallpapers/icons synchronized to your configured backend using `Authorization: Bearer` tokens.
- **Session-Only Privacy Mode**: Enabling "Auto-logout on browser close" in Options stores JWT tokens exclusively in in-memory `chrome.storage.session` and purges account-scoped `localStorage` caches, wallpaper posters, and IndexedDB asset caches upon browser close or sign-out.
- **User Control & Deletion**: You can revoke remote sessions and clear local credentials from the Options page at any time, or export/delete your account data directly inside WebDesk settings.

### 4. Firefox AMO `data_collection_permissions` Mapping (Firefox ≥ 140.0)

In accordance with Mozilla AMO Manifest V3 requirements (`browser_specific_settings.gecko.strict_min_version >= 140.0`):

- `required`: `["none"]` (no personal data collection is required to use WebDesk)
- `optional`: `["authenticationInfo", "bookmarksInfo"]` (applies only when the user explicitly signs in to cloud sync or imports bookmarks into a synced desktop; runtime helper checks `permissions.contains({ data_collection })` on Firefox 140+ with graceful fallback on other browsers)
