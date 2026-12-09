import type React from 'react';
import { useState } from 'react';
import {
  BookOpen,
  Move,
  MousePointerClick,
  Blocks,
  Wrench,
  Bookmark,
  Keyboard,
  ArrowRight,
  CheckCircle2,
  Sparkles,
} from 'lucide-react';
import { useModalStore, type ModalId } from '@/store/useModalStore';
import { MacCloseButton, ModalShell } from './ModalShell';

interface GuideTopic {
  id: string;
  title: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
  badgeBg: string;
  highlights: Array<{ title: string; desc: string }>;
  tip: string;
  cta?: { label: string; modal: Exclude<ModalId, null> };
}

const GUIDE_TOPICS: GuideTopic[] = [
  {
    id: 'drag',
    title: '拖拽排序与合并文件夹',
    subtitle: '像整理 iPad / macOS 启动台一样自由排布桌面图标',
    icon: Move,
    badgeBg: 'bg-blue-500',
    highlights: [
      {
        title: '自由拖拽重排',
        desc: '按住任意桌面图标或小组件拖动，即可实时调整在网格中的顺序。',
      },
      {
        title: '悬停自动合并文件夹',
        desc: '将一个网站图标拖到另一个图标上方并停留片刻，看到白色边框高亮后松手，即可自动创建或加入文件夹。',
      },
      {
        title: '文件夹展开与释放',
        desc: '点击文件夹弹出毛玻璃大窗，顶部可直接点击重命名；右键文件夹可一键「释放文件夹」将子图标恢复到桌面。',
      },
    ],
    tip: '文件夹本身同样支持 1x1 / 2x1 / 1x2 / 2x2 / 4x2 多种大尺寸展示，大尺寸下会以宫格预览更多子图标。',
    cta: { label: '去添加图标与网站', modal: 'addIcon' },
  },
  {
    id: 'context-tiles',
    title: '右键菜单与多尺寸磁贴',
    subtitle: '丰富的右键上下文操作，打造高颜值不规则磁贴桌面',
    icon: MousePointerClick,
    badgeBg: 'bg-violet-500',
    highlights: [
      {
        title: '桌面空白处右键',
        desc: '快速添加新图标、新建文件夹、新建分页、更换壁纸、一键切换极简模式或打开系统设置。',
      },
      {
        title: '图标与文件夹右键',
        desc: '支持新标签页打开、快速编辑名称/图标/配色、切换 5 种布局尺寸、固定到 Dock 栏或删除。',
      },
      {
        title: '5 种精致磁贴尺寸',
        desc: '支持 1×1、2×1、1×2、2×2 与 4×2 跨行跨列排布，自动采用密集流网格算法消除空隙。',
      },
    ],
    tip: '可以在「系统设置 → 图标」中微调图标边长、圆角、透明度与行列间距，实时生效。',
    cta: { label: '打开系统设置', modal: 'settings' },
  },
  {
    id: 'widgets',
    title: '桌面小组件与灵动 Dock',
    subtitle: '把日常高频效率工具直接放上新标签页',
    icon: Blocks,
    badgeBg: 'bg-emerald-500',
    highlights: [
      {
        title: '9 款开箱即用小组件',
        desc: '内置实时天气、待办清单、快捷便签、番茄专注、快捷翻译、世界时钟、倒数纪念日、全网热榜与每日一言。',
      },
      {
        title: '自适应多尺寸布局',
        desc: '小组件可在 2×1 / 2×2 / 4×2 等不同尺寸间切换，自动展示精简或完整信息视图。',
      },
      {
        title: 'macOS 风格底部 Dock',
        desc: '常用网站与系统工具常驻底部，支持悬停放大动效、自动隐藏、分隔线与图标尺寸调节。',
      },
    ],
    tip: '登录后，您的待办事项、便签内容与关注城市都会随桌面配置自动加密同步到云端。',
    cta: { label: '浏览桌面小组件', modal: 'addIcon' },
  },
  {
    id: 'dev-tools',
    title: '效率工具箱与多语翻译',
    subtitle: '开箱即用的离线开发者工具与搜索栏快捷翻译',
    icon: Wrench,
    badgeBg: 'bg-indigo-500',
    highlights: [
      {
        title: 'JSON 格式化与树形校验',
        desc: '本地零上传解析 JSON，支持语法高亮、可折叠树形视图、压缩、转义与一键复制。',
      },
      {
        title: '离线高清二维码生成',
        desc: '自定义前景色、背景色与容错等级，实时生成高清二维码并支持一键复制图片或下载 PNG。',
      },
      {
        title: '搜索栏多语对照翻译',
        desc: '在搜索栏一键切换快捷翻译模式，聚合 Google / DeepL / 百度 / MyMemory 实时互译。',
      },
    ],
    tip: '点击顶部工具图标或通过搜索栏输入工具名，即可随时直达内置效率工具。',
  },
  {
    id: 'bookmarks-backup',
    title: '书签迁移与云端多版本备份',
    subtitle: '兼容主流浏览器书签，数据安全掌握在自己手中',
    icon: Bookmark,
    badgeBg: 'bg-cyan-600',
    highlights: [
      {
        title: '一键导入浏览器 HTML 书签',
        desc: '直接拖入 Chrome / Edge / Firefox 导出的书签 .html 文件，自动识别目录并转为桌面文件夹。',
      },
      {
        title: '标准书签与 JSON 随时导出',
        desc: '既可导出通用 HTML 书签迁回浏览器，也可导出完整 JSON 配置文件离线留存。',
      },
      {
        title: '云端 30 份历史快照回滚',
        desc: '登录后支持随时打备注快照，恢复任意历史版本前系统还会自动生成保护备份，安心折腾。',
      },
    ],
    tip: '访客模式下所有修改自动保存在本地浏览器；后续登录时支持智能合并本地与云端图标。',
    cta: { label: '打开书签导入导出', modal: 'bookmarks' },
  },
  {
    id: 'shortcuts',
    title: '命令中心与快捷键大全',
    subtitle: '指尖高效直达，沉浸专注无打扰',
    icon: Keyboard,
    badgeBg: 'bg-amber-500',
    highlights: [
      {
        title: '搜索栏 > 命令面板 / 数学计算 / Bang 前缀',
        desc: '在搜索框输入 > 唤起命令面板（支持 >todo / >note 快速新建、切换主题与跳转分页）；输入四则运算或单位换算（如 (128+64)*2.5、100px to rem）实时出值并回车复制；输入 g / b / bi / gh / zh 加空格直切搜索引擎。',
      },
      {
        title: 'Ctrl/Cmd + Z 全局撤销 & Alt + 1~9 / Ctrl + Enter 直达',
        desc: '误删分页、图标、文件夹、Dock 项或待办便签后，按 Ctrl/Cmd + Z 即可多步撤销恢复；按住 Alt + 数字键 1~9 闪现角标秒开当前页前 9 项；搜索下拉选中本地项按 Ctrl + Enter 立即定位高亮。',
      },
      {
        title: '双击时钟极简 · 单击日期日历 · 文件夹中键全开',
        desc: '双击时钟区域切换极简模式，单击日期弹出农历日历与待办联动；中键或 Ctrl+单击文件夹可在后台一次打开夹内全部网址；按 Ctrl/Cmd + K 或 / 聚焦搜索，Ctrl/Cmd + Shift + ? 呼出紧急救援舱，← / → 翻页，Esc 逐层退出。',
      },
    ],
    tip: '长按任意图标或右键进入「编辑模式」后，可多选图标批量移动、合并文件夹或一键按名称/类型排序，还能在底部页码点直接拖拽重排分页顺序。',
    cta: { label: '探索壁纸库', modal: 'wallpaper' },
  },
];

export interface GuideModalProps {
  open: boolean;
  onClose: () => void;
}

export const GuideModal: React.FC<GuideModalProps> = ({ open, onClose }) => {
  const openModal = useModalStore((s) => s.openModal);
  const [activeIdx, setActiveIdx] = useState(0);

  const topic = GUIDE_TOPICS[activeIdx] ?? GUIDE_TOPICS[0];
  const TopicIcon = topic.icon;

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      ariaLabel="使用指南"
      className="w-[860px] max-w-[95vw] h-[580px] max-h-[88vh] flex flex-col sm:flex-row"
    >
      {/* Responsive Navigation: Horizontal Capsule Strip on Mobile / Left Sidebar on Desktop */}
      <aside className="w-full sm:w-[220px] shrink-0 mac-sidebar border-b sm:border-b-0 sm:border-r border-[var(--mac-divider)] flex flex-col">
        <div className="h-11 sm:h-12 px-4 border-b border-[var(--mac-divider)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <BookOpen className="w-4 h-4 text-[var(--p-c)] shrink-0" />
            <span className="text-sm font-semibold text-[var(--mac-text-primary)] truncate">
              使用指南
            </span>
          </div>
          <div className="sm:hidden shrink-0">
            <MacCloseButton onClick={onClose} />
          </div>
        </div>

        <nav className="flex sm:flex-col sm:flex-1 overflow-x-auto sm:overflow-x-hidden sm:overflow-y-auto mac-scrollbar px-2.5 py-2 sm:p-2 gap-1.5 sm:gap-0 sm:space-y-1">
          {GUIDE_TOPICS.map((t, idx) => {
            const Icon = t.icon;
            const selected = idx === activeIdx;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveIdx(idx)}
                className={`shrink-0 sm:w-full flex items-center gap-2 sm:gap-2.5 px-3 py-1.5 sm:px-2.5 sm:py-2.5 rounded-full sm:rounded-lg text-left text-xs font-medium transition-colors cursor-pointer ${
                  selected
                    ? 'bg-[var(--p-c)] text-white shadow-sm'
                    : 'bg-black/5 dark:bg-white/8 sm:bg-transparent sm:dark:bg-transparent text-[var(--mac-text-primary)] hover:bg-[var(--mac-sidebar-active)]'
                }`}
              >
                <span
                  className={`w-5 h-5 sm:w-6 sm:h-6 rounded-full sm:rounded-md flex items-center justify-center shrink-0 ${
                    selected ? 'bg-white/20 text-white' : `${t.badgeBg} text-white`
                  }`}
                >
                  <Icon className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                </span>
                <span className="whitespace-nowrap sm:truncate">{t.title}</span>
              </button>
            );
          })}
        </nav>

        <div className="hidden sm:block p-3 border-t border-[var(--mac-divider)] text-[11px] text-[var(--mac-text-secondary)]">
          第 {activeIdx + 1} / {GUIDE_TOPICS.length} 节
        </div>
      </aside>

      {/* Right Content */}
      <div className="flex-1 min-w-0 min-h-0 mac-window-content flex flex-col">
        <header className="h-11 sm:h-12 shrink-0 px-4 sm:px-5 border-b border-[var(--mac-divider)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-6 h-6 rounded-md ${topic.badgeBg} text-white flex items-center justify-center shrink-0`}
            >
              <TopicIcon className="w-3.5 h-3.5" />
            </span>
            <h2 className="text-sm sm:text-[15px] font-semibold text-[var(--mac-text-primary)] truncate">
              {topic.title}
            </h2>
          </div>
          <div className="hidden sm:block shrink-0">
            <MacCloseButton onClick={onClose} />
          </div>
        </header>

        <div className="flex-1 overflow-y-auto mac-scrollbar p-5 space-y-4">
          <p className="text-xs text-[var(--mac-text-secondary)]">{topic.subtitle}</p>

          <div className="space-y-3">
            {topic.highlights.map((h) => (
              <div key={h.title} className="bg-mac p-4 flex items-start gap-3">
                <CheckCircle2 className="w-4 h-4 text-[var(--p-c)] shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
                    {h.title}
                  </div>
                  <div className="text-xs text-[var(--mac-text-secondary)] leading-relaxed">
                    {h.desc}
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="rounded-xl p-3.5 bg-[var(--p-c)]/10 border border-[var(--p-c)]/25 flex items-start gap-2.5">
            <Sparkles className="w-4 h-4 text-[var(--p-c)] shrink-0 mt-0.5" />
            <div className="text-xs text-[var(--mac-text-primary)] leading-relaxed">
              <span className="font-semibold text-[var(--p-c)]">小贴士：</span>
              {topic.tip}
            </div>
          </div>
        </div>

        {/* Bottom Step Bar */}
        <footer className="px-5 py-3 border-t border-[var(--mac-divider)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={activeIdx === 0}
              onClick={() => setActiveIdx((i) => Math.max(0, i - 1))}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white/75 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] disabled:opacity-40 cursor-pointer"
            >
              上一节
            </button>
            <button
              type="button"
              disabled={activeIdx === GUIDE_TOPICS.length - 1}
              onClick={() => setActiveIdx((i) => Math.min(GUIDE_TOPICS.length - 1, i + 1))}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white/75 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] disabled:opacity-40 cursor-pointer"
            >
              下一节
            </button>
          </div>

          <div className="flex items-center gap-2">
            {topic.cta && (
              <button
                type="button"
                onClick={() => {
                  if (topic.cta) {
                    openModal(
                      topic.cta.modal,
                      topic.id === 'widgets' ? { addIconTab: 'widgets' } : undefined,
                    );
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-[var(--p-c)] hover:brightness-95 text-white transition-colors cursor-pointer"
              >
                {topic.cta.label}
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-black/8 dark:bg-white/10 text-[var(--mac-text-primary)] hover:opacity-90 cursor-pointer"
            >
              我知道了
            </button>
          </div>
        </footer>
      </div>
    </ModalShell>
  );
};
