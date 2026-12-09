# WebDesk 云桌面 — 视觉设计规范与预置数据说明

> **文档定位**：WebDesk 云桌面独立设计系统（Design System）、交互几何规范与全栈预置数据真源说明  
> **对齐契约**：`docs/api-contract.md` & `frontend/src/types/index.ts`  
> **预置数据真源**：`docs/presets.json`  
> **设计风格**：桌面级毛玻璃云工作台（Frosted Glass + 类 macOS 系统设置面板 + 灵动 Dock 栏）

---

## 1. 全局设计令牌（Design Tokens）

### 1.1 CSS 自定义变量（`:root`）与布局宽度基线
与 `frontend/src/index.css` 1:1 严格对齐的标准设计令牌（浅色基线、深色覆写与暖琥珀日落主题覆写）：

```css
:root {
  /* 主题与交互色 */
  --p-c: #1890ff;                      /* 主品牌蓝（按钮/高亮/选中态；日落模式覆写为 #d97706 / #f59e0b） */

  /* 毛玻璃与透明层（浅色模式） */
  --glass-modal-bg: rgba(255, 255, 255, 0.62);
  --glass-folder-bg: rgba(255, 255, 255, 0.3);
  --dock-bg-rgb: 255, 255, 255;        /* Dock 动态透明度基底 RGB（深色 24, 24, 27；日落 255, 244, 230 / 36, 24, 18） */
  --dock-border-alpha: 0.22;           /* Dock 边框透明度（深色 0.14；日落 0.28 / 0.2） */
  --glass-search-suggest-bg: rgba(255, 255, 255, 0.68);
  --glass-widget-bg: rgba(255, 255, 255, 0.22);
  --glass-widget-border: rgba(255, 255, 255, 0.22);

  /* 系统设置窗口材质（浅色模式） */
  --mac-window-content-bg: #eeeeec;    /* 设置/添加图标/壁纸右侧主内容区底色 */
  --mac-card-bg: #e6e6e3;              /* .bg-mac 设置分组卡片底色 */
  --mac-card-border: #d9d9d6;          /* .bg-mac 卡片 1px 描边 */
  --mac-form-bg: #f5f5f6;              /* 自定义图标与弹窗表单底色 */
  --mac-sidebar-active: rgba(255, 255, 255, 0.75); /* 侧边栏选中态底色 */
  --mac-text-primary: #1f2937;
  --mac-text-secondary: #6b7280;
  --mac-divider: rgba(0, 0, 0, 0.08);

  /* 动态壁纸、搜索景深与分页指示器变量（默认值与 presets.json 一致，运行时由 store 同步） */
  --bg-filter: 4px;                    /* 壁纸默认模糊半径 4px（范围 0px ~ 30px） */
  --bg-mask: 0.16;                     /* 壁纸默认遮罩暗度 0.16（范围 0 ~ 0.8） */
  --search-focus-blur: 0px;            /* 搜索框聚焦景深附加模糊半径（聚焦时抬升至 10px，.potato 模式禁用） */
  --search-focus-mask: 0;              /* 搜索框聚焦景深附加暗度遮罩（聚焦时抬升至 0.12，.potato 模式禁用） */
  --dots-bottom: 86px;                 /* 分页圆点距底部默认高度（dock.iconSize 50 + 36 = 86px） */
  /* --custom-font-family: 运行时由 layout.customFontFamily 注入的自定义字体栈覆盖变量 */
}
```

- **核心容器宽度基线**（对应布局组件与 `defaultSettings` 默认值）：
  - **桌面图标网格最大宽度**（`settings.icon.maxWidth` / `--desktop-grid-max-width` 语义基线）：默认 **`1350px`**（可调区间 `960px ~ 1600px`，绑定于 `DesktopGrid` 容器 `maxWidth`）。
  - **顶部聚合搜索栏最大宽度**（`SearchBar` / `--search-max-width` 语义基线）：默认 **`600px`**（`w-[92vw] max-w-[600px]`）。

### 1.2 色彩系统（Color Palette）

| 用途 | Hex / RGBA | 说明 |
| --- | --- | --- |
| 主强调色 | `#1890FF` / `#2874F5` / `#3B82F6` | 按钮、滑块、选中胶囊、布局尺寸高亮 |
| 窗口红灯（关闭） | `#FF5F56` | 类 macOS 右上角 16×16 圆形关闭钮（悬停显现 `#333` × 图标） |
| 窗口绿灯（缩放） | `#53C12F` | 类 macOS 16×16 圆形缩放钮（可选） |
| 危险/删除色 | `#EF4444` / `#DC2626` | 退出登录、删除确认、滚动条悬停 `#F1404B` |
| 桌面图标默认文字色 | `#FFFFFF` | 搭配细微文字阴影 `0 1px 3px rgba(0,0,0,0.45)` 确保浅壁纸可读 |
| 搜索栏正文文字 | `#030303` | 高对比度黑色输入文字 |
| 联想/菜单正文 | `rgba(0, 0, 0, 0.8)` | 浅色毛玻璃浮层内的主文字 |
| 卡片副标题/说明 | `#6C757D` / `#6B7280` | 网站导航卡片单行简介 `10px~12px` |
| 图标回退色板（10色） | `#F97316`, `#EF4444`, `#F59E0B`, `#EAB308`, `#84CC16`, `#22C55E`, `#3B82F6`, `#6366F1`, `#EC4899`, `#F43F5E` | 共享色板 `ICON_FALLBACK_COLORS`（高饱和 500 色系），图标加载失败时按 ID 哈希取色 |
| 文字/时钟快捷色板（8色） | `#FFFFFF`, `#AAAAAA`, `#525252`, `#DC2626`, `#F97316`, `#A16207`, `#16A34A`, `#0EA5E9` | 桌面文字与主时钟快捷配色组，附带自定义取色器 |
| 自定义图标预设底色（8色 + 透明） | `rgb(20,236,243)`, `#4D4DFF`, `#F04006`, `#A93400`, `#3AAB75`, `#00CAFC`, `#F0DC82`, `#F57918`, `transparent` | 自定义图标编辑器快捷底色预设球 |

### 1.3 多主题模式（Theme: `light` / `dark` / `auto` / `sunset`）
WebDesk 支持 `settings.layout.theme = 'light' | 'dark' | 'auto' | 'sunset'` 四档视觉主题（并均适配 `.potato` 低性能软件渲染覆写）：
- **浅色模式（`light`）**：窗口左侧侧边栏 `rgba(255,255,255,0.62)` + `blur(20px)`，右侧主面板 `#EEEEEC`，卡片 `#E6E6E3` + `1px solid #D9D9D6`，表单 `#F5F5F6`，文字 `#1F2937` / `#6B7280`。
- **深色模式（`dark`，`html.dark, [data-theme="dark"]`）**：窗口左侧侧边栏 `rgba(28,28,30,0.76)` + `blur(20px)`，右侧主面板 `#1C1C1E`，卡片 `rgba(44,44,46,0.92)` + `1px solid rgba(255,255,255,0.1)`，表单 `#2C2C2E`，文字 `#F3F4F6` / `#9CA3AF`；Dock / 文件夹 / 搜索联想切为深色玻璃（`--dock-bg-rgb: 24, 24, 27`，`--glass-widget-bg: rgba(20, 24, 38, 0.48)`）并启用 `color-scheme: dark`。
- **跟随系统（`auto`）**：实时监听系统 `prefers-color-scheme: dark` 媒体查询，在浅色与深色材质间无感自动切换。
- **日落模式（`sunset`）**：始终挂载 `data-theme="sunset"` 并结合天文/季节日出日落时间（`resolveSunsetIsDark()`）自动联动 `html.dark` 在暖金日间与深琥珀暮夜双态间平滑过渡：
  - **日间暖金（`[data-theme="sunset"]`）**：主强调色 `--p-c: #d97706`，窗口与卡片采用暖奶油米金材质（`--mac-window-content-bg: #faf3ea`、`--mac-card-bg: #f3e8da`、`--mac-card-border: #e5d4be`、`--mac-form-bg: #fffaf3`、`--mac-text-primary: #3b2416`、`--mac-text-secondary: #856046`），搭配暖琥珀玻璃浮层（`--glass-modal-bg: rgba(255, 248, 238, 0.72)`、`--dock-bg-rgb: 255, 244, 230`、`--glass-widget-border: rgba(253, 186, 116, 0.32)`）。
  - **日落后深琥珀（`html.dark[data-theme="sunset"]`）**：主强调色 `--p-c: #f59e0b`，窗口与卡片切换为深焙棕褐暖暗材质（`--mac-window-content-bg: #1e1612`、`--mac-card-bg: rgba(46, 33, 26, 0.94)`、`--mac-card-border: rgba(251, 191, 36, 0.16)`、`--mac-form-bg: #2c1f18`、`--mac-text-primary: #fef3e7`、`--mac-text-secondary: #cbb29a`），搭配暗琥珀玻璃与暖金描边（`--glass-modal-bg: rgba(38, 26, 20, 0.8)`、`--dock-bg-rgb: 36, 24, 18`、`--glass-widget-border: rgba(251, 191, 36, 0.22)`）。
  - **省电模式兼容**：在低性能设备 `.potato` 模式下，`html.potato[data-theme="sunset"]` 与 `html.dark.potato[data-theme="sunset"]` 自动提升玻璃底色不透明度并关闭高耗能滤镜。

---

## 2. 毛玻璃材质层级（Glassmorphism Tokens）

WebDesk 视觉层次的核心在于**按功能层级区分表面透明度与模糊半径**：

| 元素 | 背景色 | `backdrop-filter` | 圆角 | 边框 / 阴影 |
| --- | --- | --- | --- | --- |
| **壁纸模糊与遮罩层** `.wallpaper-blur` + `.wallpaper-mask` | `rgba(0, 0, 0, var(--bg-mask))` | GPU 静态缓存 `filter: blur(var(--bg-filter))` | `0` | 全屏 `absolute inset-0`（避免全屏 `backdrop-filter` 重绘开销） |
| **搜索栏本体** | `rgba(255, 255, 255, opacity)`（默认 `0.8`，悬停升至 `0.9`） | `blur(18px)` | `borderRadius`（默认 `24px` / 胶囊） | `0 0 10px 3px rgba(0,0,0,0.1)` |
| **搜索联想 / 引擎切换浮层** | `rgba(255, 255, 255, 0.68)`（深色 `rgba(28,28,32,0.78)`） | `blur(15px)` | `20px` | `0 8px 32px rgba(0,0,0,0.14)` |
| **桌面文件夹缩略瓷砖** | `rgba(255, 255, 255, 0.3)` | `blur(4px)` (`backdrop-blur-sm`) | `icon.borderRadius`（默认 `16px`） | 悬停 `0 0 15px rgba(0,0,0,0.3)` |
| **文件夹展开大弹窗** | `rgba(255, 255, 255, 0.3)` | `blur(14px)` | `20px` | 宽 `820px`，顶部浮动可编辑透明标题输入框（`24px` 白色居中） |
| **桌面小组件卡片（Weather/Todo/Notes/AI/Pomodoro/Translate）** | `rgba(255, 255, 255, 0.22)` ~ `rgba(20, 24, 38, 0.48)` | `blur(16px)` | `icon.borderRadius`（默认 `16px`） | `1px solid rgba(255,255,255,0.22)` + `0 8px 24px rgba(0,0,0,0.18)` |
| **底部 Dock 栏** | `rgba(255, 255, 255, 0.4)` | `blur(12px)` | `16px` | `1px solid rgba(255,255,255,0.18)` + `0 0 14px 0 rgba(0,0,0,0.25)` |
| **Dock 悬停 Tooltip** | `rgba(238, 229, 230, 0.78)` | `blur(20px)` | `10px` | 文字 `#333` |
| **右键上下文菜单** `.glass-context-menu` | `rgba(255, 255, 255, 0.78)`（深色 `rgba(30,30,34,0.86)`） | `blur(20px)` | `12px` | `width: 212px; padding: 8px; animation: wd-scale-in 0.1s both` |
| **系统设置 / 壁纸库 / 备份弹窗** | 左侧栏 `rgba(255,255,255,0.6)` + 右侧 `#EEEEEC` | `blur(20px)` | `10px`~`12px` | `0 20px 60px rgba(0,0,0,0.28)` |
| **添加图标 / 工具大弹窗** | 左侧栏 `rgba(255,255,255,0.6)` + 右侧 `#EEEEEC` | `blur(40px)` | `10px`~`12px` | 宽 `1124px`（高 `657px`） |
| **壁纸实时调节浮条** | `rgba(255, 255, 255, 0.8)` | `blur(12px)` | `8px` | 宽 `400px`，底部 `bottom: 16px` 居中，入场 `backInUp` |

---

## 3. 核心布局几何与计算公式

### 3.1 页面整体垂直层次
```text
┌─────────────────────────────────────────────────────────────────────────┐
│ (Fixed Top-Right: top 12px, right 12px, z-50)  [同步状态] [用户头像/登录] │
│                                                                         │
│                     16:42   (62px, #fff, 双击切换极简/组件模式)            │
│                 12月7日  星期一  农历十月廿八  (14px, opacity 0.8)          │
│                                                                         │
│          ┌─────────────────────────────────────────────────┐            │
│          │ [引擎▾]  请输入搜索内容...                  [×] [🔍] │  (max 600px)│
│          └─────────────────────────────────────────────────┘            │
│                                                                         │
│    ┌─────── 桌面多页网格区 (max-width: icon.maxWidth, 居中, px 5%) ──────┐ │
│    │  grid-auto-flow: dense; justify-content: center;                  │ │
│    │  height: calc(100vh - 221px); overflow-y: auto (隐藏滚动条)         │ │
│    │  支持 1x1 / 2x1 / 1x2 / 2x2 / 4x2 跨行跨列磁贴 + 拖拽排序/合文件夹   │ │
│    └───────────────────────────────────────────────────────────────────┘ │
│                                                                         │
│                                 ● ○                                     │
│                         (分页指示器 bottom: --dots-bottom)                │
│                                                                         │
│                ┌───────────────────────────────────────┐                │
│                │ [B站] [微博] [界面] [36氪] [笔记] [翻译] │ [AI] [⚙] │     │
│                └───────────────────────────────────────┘                │
│                     (Fixed Bottom Dock: bottom 8px)                     │
└─────────────────────────────────────────────────────────────────────────┘
```

### 3.2 极简模式（`layout.mode === 'minimal'`）
- 隐藏桌面图标网格区与分页指示器（Dock 仍可按设置显示或自动隐藏）。
- 时钟 + 搜索栏外层容器切换为垂直居中：`h-[100vh] -mt-[12vh] flex flex-col justify-center items-center`。
- **交互捷径**：双击时钟区域即可在 `widget`（组件模式）与 `minimal`（极简模式）间一键切换。

### 3.3 多尺寸瓷贴（Multi-Size Grid）精确像素公式
设基础图标边长 `S = settings.icon.size`（默认 `64px`），列间距 `GX = settings.icon.gapX`（默认 `32px`），行间距 `GY = settings.icon.gapY`（默认 `38px`）。
对于尺寸为 `W x H`（`1x1 | 2x1 | 1x2 | 2x2 | 4x2`）的任意磁贴：
- CSS Grid 跨度：`grid-column: span W; grid-row: span H;`
- 瓷贴主体容器宽高：
  $$\text{width} = S \times W + GX \times (W - 1)$$
  $$\text{height} = S \times H + GY \times (H - 1)$$
- 下方标题标签：
  - `font-size: settings.icon.nameFontSize`（默认 `12px`），`margin-top: 4px`，单行省略 `text-overflow: ellipsis; white-space: nowrap`。
  - 宽度可适当放宽 `width: tileWidth + Math.min(GX, 24)` 并居中偏移，防止 4~5 个汉字被过早截断。
- **网格容器 CSS**：
  ```css
  display: grid;
  grid-auto-flow: dense;
  justify-content: center;
  grid-template-columns: repeat(auto-fill, 64px); /* 动态绑定 icon.size */
  grid-auto-rows: 64px;                           /* 动态绑定 icon.size */
  column-gap: 32px;                               /* 动态绑定 icon.gapX */
  row-gap: 38px;                                  /* 动态绑定 icon.gapY */
  max-width: 1350px;                              /* 动态绑定 icon.maxWidth */
  margin: 0 auto;
  padding: 16px 5% 120px;
  ```

### 3.4 文件夹缩略宫格布局规则（按尺寸自适应）
| 文件夹尺寸 | 内部缩略网格 | 最大预览图标数 | 内边距 / 间距 |
| --- | --- | --- | --- |
| `1x1` | `3 × 3` (`grid-cols-3 grid-rows-3`) | 9 | `p-1.5` / `gap-1` |
| `2x1` | `3 × 1` (`grid-cols-3 grid-rows-1`) | 3 | `p-2.5` / `gap-2` |
| `1x2` | `1 × 3` (`grid-cols-1 grid-rows-3`) | 3 | `p-2.5` / `gap-2` |
| `2x2` | `3 × 3` (`grid-cols-3 grid-rows-3`) | 9 | `p-3` / `gap-2` |
| `4x2` | `4 × 2` (`grid-cols-4 grid-rows-2`) | 8 | `p-4` / `gap-3` |

子缩略图标圆角为 `Math.max(4, Math.round(icon.borderRadius / 2))` px。

### 3.5 Dock 栏几何公式
- 固定于屏幕底部水平居中：`position: fixed; left: 50%; transform: translateX(-50%); bottom: 8px; z-index: 30;`
- 容器高度：`dock.iconSize + 16` px（上下各 `8px` 内边距），横向 `gap: 14px`，左右 `padding: 8px 12px`。
- 当 `dock.showDivider === true` 时，在普通网站链接与系统/工具图标（如 AI 助手、设置）之间渲染一条 `1px × 60%` 的半透明竖线 `rgba(255,255,255,0.35)`。
- 图标悬停交互：轻微上浮 + 放大（`hover:-translate-y-1 hover:scale-110 transition-transform duration-150`），上方弹出毛玻璃 Tooltip（若 `dock.showLabels === false` 则仅悬停显示；若 `true` 则常驻微型标签）。
- 当 `dock.autoHide === true` 时：Dock 默认向下收起隐藏（保留底部 `6px` 透明触发热区），鼠标移至屏幕底部时 `translateY(0)` 顺滑滑出。
- 分页圆点位置：`--dots-bottom = dock.visible && !dock.autoHide ? dock.iconSize + 36 : 24` px。

### 3.6 弹窗标准尺寸（Modal Dimensions）
| 弹窗 | 宽度 | 高度 | 布局结构 |
| --- | --- | --- | --- |
| **系统设置弹窗** | `924px`（移动端 `95vw`） | `657px`（`max-h-[88vh]`） | 左侧 `200px` 账号卡 + 10 项菜单；右侧 `#EEEEEC` 滚动配置区 + 右上角红点关闭 |
| **添加图标 / 导航市场弹窗** | `1124px`（移动端 `95vw`） | `657px`（`max-h-[88vh]`） | 左侧 `200px` 搜索框 + 3 大 Tab（网址导航 / 小组件 / 自定义图标）；右侧 17 分类胶囊 + 职业子标签 + 3~4 列网站卡片网格 |
| **壁纸库弹窗** | `1000px`（移动端 `95vw`） | `600px`（`max-h-[86vh]`） | 左侧 `200px` 分类列表 + 底部「参数设置」入口；右侧 3~4 列缩略图网格 + 收藏/应用/原图浮层 |
| **文件夹展开弹窗** | `820px`（移动端 `92vw`） | 自适应（`min-h-[280px]`） | 顶部透明可编辑名称 + 毛玻璃内网格（支持直接拖出到桌面或内部重排） |
| **搜索引擎管理弹窗** | `800px` | `500px` | 上方 2 列 19 引擎复选卡片 + 下方自定义搜索引擎表单 |
| **云端备份管理弹窗** | `640px` | `520px` | 顶部备注输入 +「立即备份」+ 导出/导入 JSON；下方历史快照列表（恢复/删除） |
| **AI 助手 / 工具箱弹窗** | `900px` ~ `1040px` | `640px`（`max-h-[88vh]`） | 毛玻璃工作台（支持 AI 流式对话、JSON 格式化、二维码生成、书签管理、使用指南） |

---

## 4. 字体、排版与动效规范

### 4.1 字体栈（Typography）
```css
font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text",
  "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", Roboto,
  "Helvetica Neue", Arial, sans-serif;
```
- **数字时钟**：`font-variant-numeric: tabular-nums; line-height: 1.05; letter-spacing: -0.02em;`（避免秒数跳动造成横向抖动）。
- **日期/星期/农历行**：`14px`，`opacity: 0.85`，与大时钟保持 `-4px` ~ `2px` 紧凑间距。
- **磁贴名称**：默认 `12px`，`text-shadow: 0 1px 2px rgba(0, 0, 0, 0.45)`。
- **导航卡片标题 / 描述**：标题 `14px font-medium`，简介 `11px~12px text-[#6c757d] line-clamp-1`。

### 4.2 动效与过渡曲线（Motion）
- **通用微交互**：`transition: all 150ms cubic-bezier(0.4, 0, 0.2, 1)`（图标悬停、按钮切换）。
- **搜索栏悬停提亮 / 联想列表项缩进**：`transition-duration: 200ms`，联想项 `hover:pl-[30px]`（从 `22px` 平滑右移至 `30px`）+ `hover:bg-white/30`。
- **导航卡片悬停**：`hover:-translate-y-[3px] hover:shadow-md duration-200`。
- **右键菜单展开**：`@keyframes wd-scale-in { 0% { opacity: 0; transform: scale(0.92); } 100% { opacity: 1; transform: scale(1); } }`，持续 `100ms`，`transform-origin: 0% 0%`。
- **翻页切换**：`300ms ease-out` 横向平滑滑动（支持鼠标滚轮、键盘左右键、触控滑动、点击底部分页圆点）。
- **拖拽排序**：`dnd-kit` 平滑位移过渡 `150ms`；将一个图标拖拽悬停在另一个图标上超过 `650ms` 时显示白色 `3px` 边框提示可合并为文件夹，松手即合并。
- **自定义细滚动条**：宽/高 `5px`，圆角 `9999px`，滑块 `rgba(130, 130, 130, 0.5)`，悬停 `#F1404B`；桌面网格容器隐藏滚动条（`.desktop-scrollbar`）。
- **低动效无障碍适配**：遵循系统 `@media (prefers-reduced-motion: reduce)`，在减少动态效果模式下禁用非必要位移动画。

---

## 5. 全量 10 大设置分类与默认值对照表

以下设置字段与 `docs/api-contract.md` 的 `UserSettings` 接口以及 `docs/presets.json` 中的 `defaultSettings` 1:1 严格对齐：

### 5.1 打开方式（`openMode`）
| 设置项 | 字段 | 控件 | 默认值 |
| --- | --- | --- | --- |
| 新标签页打开图标 | `openMode.iconOpenInNewTab` | Switch | `true` |
| 新标签页打开搜索结果 | `openMode.searchOpenInNewTab` | Switch | `true` |

### 5.2 搜索栏（`searchBar`）
| 设置项 | 字段 | 控件与范围 | 默认值 |
| --- | --- | --- | --- |
| 显示搜索栏 | `searchBar.visible` | Switch | `true` |
| 搜索栏高度 | `searchBar.height` | Slider `36 ~ 60` px | `46` |
| 搜索栏圆角 | `searchBar.borderRadius` | Slider `0 ~ 30` px（24px 即全胶囊） | `24` |
| 搜索栏透明度 | `searchBar.opacity` | Slider `0.1 ~ 1.0`，步长 `0.05` | `0.8` |
| 显示搜索历史 | `searchBar.showHistory` | Switch | `true` |
| 显示搜索联想 | `searchBar.showSuggestions` | Switch | `true` |
| 开启快捷翻译 | `searchBar.enableTranslate` | Switch | `true` |
| 搜索后清空输入 | `searchBar.autoClearInput` | Switch | `false` |
| 占位提示语 | `searchBar.placeholder` | Input | `"请输入搜索内容"` |
| 偏好翻译引擎 | `searchBar.preferredTranslateEngine` | Select（`'auto' \| 'google' \| 'mymemory' \| 'baidu' \| 'deepl'`，可选扩展字段） | `'auto'`（省略） |
| 优先本地书签/工具检索 | `searchBar.localSearchFirst` | Switch（可选扩展字段） | `false`（省略） |

### 5.3 Dock 栏（`dock`）
| 设置项 | 字段 | 控件与范围 | 默认值 |
| --- | --- | --- | --- |
| 显示 Dock | `dock.visible` | Switch | `true` |
| 自动隐藏 | `dock.autoHide` | Switch | `false` |
| 图标尺寸 | `dock.iconSize` | Slider `36 ~ 64` px | `50` |
| 背景透明度 | `dock.opacity` | Slider `0.1 ~ 1.0`，步长 `0.05` | `0.4` |
| 显示功能分隔线 | `dock.showDivider` | Switch | `true` |
| 常驻显示图标名称 | `dock.showLabels` | Switch | `false` |

### 5.4 图标与网格（`icon`）
| 设置项 | 字段 | 控件与范围 | 默认值 |
| --- | --- | --- | --- |
| 快捷圆角预设 | 方形（`12px`）/ 标准（`16px`）/ 圆形（`32px`） | 快捷卡片按钮 | 标准 `16` |
| 图标大小 | `icon.size` | Slider `48 ~ 96` px | `64` |
| 图标圆角 | `icon.borderRadius` | Slider `4 ~ 40` px | `16` |
| 图标透明度 | `icon.opacity` | Slider `0.2 ~ 1.0`，步长 `0.05` | `1.0` |
| 列间距 | `icon.gapX` | Slider `12 ~ 48` px | `32` |
| 行间距 | `icon.gapY` | Slider `12 ~ 48` px | `38` |
| 显示图标名称 | `icon.showName` | Switch | `true` |
| 名称字号 | `icon.nameFontSize` | Slider `11 ~ 16` px | `12` |
| 名称颜色 | `icon.nameColor` | 8 色快捷点 + 取色器 | `"#ffffff"` |
| 图标区最大宽度 | `icon.maxWidth` | Slider `960 ~ 1600` px | `1350` |

### 5.5 时间日期（`clock`）
| 设置项 | 字段 | 控件与范围 | 默认值 |
| --- | --- | --- | --- |
| 显示时间 | `clock.visible` | Switch | `true` |
| 24 小时制 | `clock.format24h` | 胶囊切换按钮「24」 | `true` |
| 显示秒 | `clock.showSeconds` | 胶囊切换按钮「秒」 | `false` |
| 显示月日 | `clock.showDate` | 胶囊切换按钮「月日」 | `true` |
| 显示星期 | `clock.showWeekday` | 胶囊切换按钮「周」 | `true` |
| 显示农历 | `clock.showLunar` | 胶囊切换按钮「农历」 | `true` |
| 时钟字号 | `clock.fontSize` | Slider `36 ~ 96` px | `62` |
| 字体粗细 | `clock.fontWeight` | 300 / 400 / 500 / 600 / 700 | `500` |
| 时钟颜色 | `clock.color` | 8 色快捷点 + 取色器 | `"#ffffff"` |
| 显示五时段人文问候语 | `clock.showGreeting` | Switch（可选扩展字段） | `false`（省略） |
| 个性化问候称呼 | `clock.greetingName` | Input（最长 64 字符，可选扩展字段） | `""`（省略） |
| 显示自然语言天气摘要 | `clock.showNaturalWeather` | Switch（可选扩展字段） | `false`（省略） |

### 5.6 主题壁纸（`wallpaper`）
| 设置项 | 字段 | 控件与范围 | 默认值 |
| --- | --- | --- | --- |
| 壁纸类型 | `wallpaper.type` | `'image' \| 'solid' \| 'gradient' \| 'bing'` | `'image'` |
| 壁纸值 | `wallpaper.value` | 图片 URL / Hex / CSS 渐变（默认内置风景图与优雅渐变兜底） | 见 `presets.json` |
| 模糊程度 | `wallpaper.blur` | Slider `0 ~ 30` px | `4` |
| 遮罩暗度 | `wallpaper.maskOpacity` | Slider `0 ~ 0.8`，步长 `0.02` | `0.16` |
| 自动切换必应每日壁纸 | `wallpaper.autoRotateBing` | Switch | `false` |

### 5.7 布局（`layout`）
| 设置项 | 字段 | 控件与范围 | 默认值 |
| --- | --- | --- | --- |
| 桌面模式 | `layout.mode` | 示意图卡片：`widget`（组件模式）/ `minimal`（极简模式） | `'widget'` |
| 界面主题 | `layout.theme` | 分段选择：`light` / `dark` / `auto` / `sunset` | `'light'` |
| 滚轮切换分页 | `layout.scrollSwitchPage` | Switch | `true` |
| 显示底部分页指示器 | `layout.showPageIndicator` | Switch | `true` |
| 显示高级设置选项 | `layout.showAdvancedSettings` | Switch（可选扩展字段） | `false`（省略） |
| 低性能设备省电模式 | `layout.potatoMode` | 分段选择：`'auto' \| 'on' \| 'off'`（可选扩展字段） | `'auto'`（省略） |
| 自定义全局字体族 | `layout.customFontFamily` | Input（最长 256 字符，绑定 `--custom-font-family`，可选扩展字段） | `""`（省略） |
| 自定义字体 CSS 链接 | `layout.customFontUrl` | Input（最长 2048 字符，可选扩展字段） | `""`（省略） |
| 自定义样式 CSS | `layout.customCss` | Textarea（最长 65536 字符，经 `cssSafety.ts` 消毒注入，可选扩展字段） | `""`（省略） |

### 5.8 备份 / 恢复
- 展示**上次云端备份时间**（`GET /api/v1/backups/latest-time`）。
- 操作按钮：**立即云端备份**（支持填写备注，不无锁修改云端乐观锁版本）、**管理历史备份**（手动备份与自动/恢复前/重置前安全备份独立保留各自最近 20 条快照）、**导出本地 JSON 文件**、**从本地 JSON 文件导入恢复**（导入时自动执行 URL 安全协议清洗）。

### 5.9 重置
- **重置设置**：仅恢复 `settings` 为默认值，保留桌面图标、文件夹、Dock 与小组件数据（需二次确认，执行前自动创建 `pre-reset` 安全快照）。
- **重置图标**：恢复 `pages` 与 `dock` 为预置默认桌面，保留个性化设置与自定义搜索引擎（需二次确认，执行前自动创建 `pre-reset` 安全快照）。

### 5.10 关于
- 展示 WebDesk 版本号、技术栈说明、快捷键速查表（如双击时钟切极简模式、右键空白处/图标呼出上下文菜单、滚轮翻页、`/` 聚焦搜索框、`Esc` 关闭弹窗）与使用指南入口。

---

## 6. 桌面与元素右键菜单规范

与 `frontend/src/components/desktop/ContextMenu.tsx` 1:1 对齐的全场景上下文右键菜单规范（`|` 表示分组分隔线，`▸` 表示二级子菜单或展开面板）：

| 触发区域 | 菜单项与交互能力（按分组顺序） |
| --- | --- |
| **桌面空白处** | `添加新图标`、`添加小组件`、`新建文件夹`、`新建分页` \| `更换壁纸`、`切换极简模式 / 切换组件模式`、`隐藏图标名称 / 显示图标名称` \| `书签管理`、`扩展管理`、`分享当前桌面`（生成 6 位免登录快传短码） \| `设置` |
| **桌面网站磁贴（`link`）** | `在新标签页打开`、`页内小窗速览`（调用 `/api/v1/directory/check-embed` 预检响应头，支持页内浮动小窗浏览或拦截时一键转新标签页）、`编辑`（含外观/容器样式微调） \| `布局`（`1x1` / `2x1` / `1x2` / `2x2` / `4x2` 5 档胶囊网格） \| `固定到 Dock`、`移动到分页 ▸`（跨页移动子菜单：列出全部目标分页并支持直接移入新建分页）、`删除`（触发限时 Toast「撤销」恢复） |
| **桌面系统/工具磁贴（`system` / `tool`）** | `打开`、`编辑` \| `布局`（`1x1` / `2x1` / `1x2` / `2x2` / `4x2`） \| `固定到 Dock`、`移动到分页 ▸`（跨页移动子菜单）、`删除`（支持限时「撤销」） |
| **桌面文件夹（`folder`）** | `打开`、`重命名` \| `布局`（`1x1` / `2x1` / `1x2` / `2x2` / `4x2`） \| `移动到分页 ▸`（跨页移动子菜单）、`释放文件夹`（将子项平铺展开回当前桌面页）、`删除`（支持限时 Toast「撤销」一键恢复整个文件夹及全部子图标） |
| **文件夹弹窗内子图标** | `在新标签页打开` & `页内小窗速览`（`link`）/ `打开`（`system` / `tool`）、`编辑`、`移出到桌面`、`固定到 Dock` \| `删除` |
| **底部 Dock 图标** | `在新标签页打开` & `页内小窗速览`（`link`）/ `打开`（`system` / `tool`）、`编辑`（原位切换为内联快速编辑表单，修改名称与网址并保持原排序位置） \| `移回桌面当前页`（或复制到桌面）、`从 Dock 移除`（Dock 内不展示多尺寸布局切换） |
| **桌面小组件（`widget`）** | 小组件专属操作（如刷新数据 / 切换城市或榜单源 / 编辑组件配置与卡片外壳透明度） \| `布局`（`1x1` / `2x1` / `1x2` / `2x2` / `4x2` 5 档尺寸切换） \| `移动到分页 ▸`（跨页移动子菜单）、`删除`（支持限时「撤销」） |
| **顶部主时钟区域** | `切换 24 小时制 / 12 小时制`、`显示秒数 / 隐藏秒数`、`显示农历 / 隐藏农历`、`显示问候语 / 隐藏问候语`、`切换极简模式 / 切换组件模式` \| `时间日期设置`（直达系统设置「时间日期」分类） |
| **顶部聚合搜索栏** | `切换搜索引擎 ▸` / `管理搜索引擎`、`开启/关闭搜索联想`、`开启/关闭快捷翻译`、`清空搜索历史` \| `搜索栏设置`（直达系统设置「搜索栏」分类） |
| **底部分页圆点（分页指示器）** | `重命名分页`、`设为常驻主页 / 取消常驻锁定`（`pinned`）、`在此后新建分页`、`左移 / 右移分页顺序` \| `删除该分页`（至少保留 1 个桌面分页，删除后支持撤销保护） |

---

## 7. `docs/presets.json` 唯一真源数据结构说明

`docs/presets.json` 为严格 UTF-8（无 BOM）JSON，是**全栈唯一的预置数据真源**：
- **Rust 后端**：编译期通过 `include_str!` 内嵌兜底（容器镜像运行时零额外磁盘拷贝即可直接使用），本地开发或自定义覆盖时可按 `PRESETS_PATH`（默认 `../docs/presets.json`）幂等灌入 SQLite（`directory_categories`、`directory_links`、`wallpapers`）及驱动 `GET /api/v1/directory/presets` 与 `GET /api/v1/search/engines`；
- **Web 前端与 Chrome 扩展**：首屏冷启动默认布局（`frontend/src/data/bootPresets.ts`）由 `node scripts/sync-boot-presets.mjs` 从 `docs/presets.json` 同步生成与 `--check` 校验，剥离沉重的 161 条网址库与壁纸画廊以消除首屏阻塞预加载；打开「添加图标」或「壁纸中心」时再按需动态导入 `docs/presets.json`（构建时拆分为独立的 `presets-data` chunk，消除多端手工重复维护）。

顶层键如下：

| 顶层字段 | 说明 | 数量/内容 |
| --- | --- | --- |
| `searchEngines` | 全部 19 个内置搜索引擎（含 `{query}` 占位符） | 19 条（百度、Google、必应默认启用） |
| `categories` | 17 个一级网址导航分类（`职业` 节点同时含 `roles` 引用） | 17 条 |
| `roles` | 6 个职业子分类标签（推荐、产品经理、运营、设计师、编程、法律人） | 6 条 |
| `directoryLinks` | 精选真实中英文常用网站，覆盖全 17 分类与 6 职业标签 | 161 条 |
| `defaultDesktopPages` | 默认 2 个桌面分页（第 1 页标准工作台布局 + 第 2 页效率小组件工作台） | 2 页（含 7 文件夹、多尺寸小组件、系统工具及常用网站） |
| `defaultDock` | 默认底部 Dock 固定快捷方式 | 8 项 |
| `defaultSettings` | 与 `UserSettings` 1:1 对齐的默认配置对象 | 全 7 组结构化配置 |
| `defaultWidgetData` | 待办/便签/天气/番茄钟初始示例数据 | 开箱即用 |
| `solidWallpapers` | 精选极简纯色与柔和渐变壁纸 | 20 条 |
| `curatedWallpapers` | 精选高清风景/极简/赛博/自然壁纸（含可靠图源与纯色/渐变兜底） | 16 条 |
