import type React from 'react';
import { useState } from 'react';
import {
  BookOpen,
  Move,
  MousePointerClick,
  Blocks,
  Bot,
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
        title: '10 款开箱即用小组件',
        desc: '内置实时天气、待办清单、快捷便签、番茄专注、快捷翻译、AI 快捷助手、世界时钟、倒数纪念日、全网热榜与每日一言。',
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
    id: 'ai-tools',
    title: 'AI 流式助手与效率工具箱',
    subtitle: '集成 OpenAI 兼容 SSE 流式对话与开发者常用工具',
    icon: Bot,
    badgeBg: 'bg-indigo-500',
    highlights: [
      {
        title: 'AI SSE 实时流式对话',
        desc: '支持自定义任意 OpenAI 兼容 Base URL、Model 与 API Key（如 OpenAI、DeepSeek、Moonshot 等），逐字流式输出。',
      },
      {
        title: '云端 AES 加密密钥同步',
        desc: '登录后可选开启 AI 配置云同步，API Key 经服务端 AES-GCM 加密存储，换电脑无需重新配置。',
      },
      {
        title: '内置开发者小工具',
        desc: '集成 JSON 格式化校验工具与二维码在线生成工具，随手可用无需再开额外网页。',
      },
    ],
    tip: '点击底部 Dock 栏或桌面上的「AI 助手」图标即可随时呼出多会话对话工作台。',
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
    title: '快捷键与极简模式',
    subtitle: '指尖高效直达，沉浸专注无打扰',
    icon: Keyboard,
    badgeBg: 'bg-amber-500',
    highlights: [
      {
        title: '双击时钟 → 极简模式',
        desc: '双击桌面大号时钟区域，瞬间隐藏所有桌面图标，仅保留居中的时间与毛玻璃搜索栏。',
      },
      {
        title: '滚轮 / 方向键翻页',
        desc: '在桌面空白处滚动鼠标滚轮，或按下键盘 ← / → 键即可在多个桌面分页间平滑切换。',
      },
      {
        title: '键盘快速聚焦、退出与救援舱',
        desc: '按 Ctrl/Cmd + K（或非输入状态下按 /）随时聚焦主搜索框；按 Ctrl/Cmd + Shift + ? 呼出紧急救援舱（排查异常与导出备份）；任意时刻按 Esc 关闭当前弹窗、菜单或退出编辑模式。',
      },
    ],
    tip: '点击壁纸库可随时切换必应每日 4K 风景、20 款极简渐变或上传自己的专属高清壁纸。',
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
      className="w-[860px] max-w-[95vw] h-[580px] max-h-[88vh] flex"
    >
      {/* Left Navigation */}
      <aside className="w-[220px] shrink-0 mac-sidebar border-r border-[var(--mac-divider)] flex flex-col">
        <div className="h-12 px-4 border-b border-[var(--mac-divider)] flex items-center gap-2">
          <BookOpen className="w-4 h-4 text-[#1890ff]" />
          <span className="text-sm font-semibold text-[var(--mac-text-primary)]">使用指南</span>
        </div>

        <nav className="flex-1 p-2 space-y-1 overflow-y-auto mac-scrollbar">
          {GUIDE_TOPICS.map((t, idx) => {
            const Icon = t.icon;
            const selected = idx === activeIdx;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveIdx(idx)}
                className={`w-full flex items-center gap-2.5 px-2.5 py-2.5 rounded-lg text-left text-xs font-medium transition-colors cursor-pointer ${
                  selected
                    ? 'bg-[#1890ff] text-white shadow-sm'
                    : 'text-[var(--mac-text-primary)] hover:bg-[var(--mac-sidebar-active)]'
                }`}
              >
                <span
                  className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 ${
                    selected ? 'bg-white/20 text-white' : `${t.badgeBg} text-white`
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                </span>
                <span className="truncate">{t.title}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[var(--mac-divider)] text-[11px] text-[var(--mac-text-secondary)]">
          第 {activeIdx + 1} / {GUIDE_TOPICS.length} 节
        </div>
      </aside>

      {/* Right Content */}
      <div className="flex-1 min-w-0 mac-window-content flex flex-col">
        <header className="h-12 shrink-0 px-5 border-b border-[var(--mac-divider)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span
              className={`w-6 h-6 rounded-md ${topic.badgeBg} text-white flex items-center justify-center`}
            >
              <TopicIcon className="w-3.5 h-3.5" />
            </span>
            <h2 className="text-[15px] font-semibold text-[var(--mac-text-primary)]">
              {topic.title}
            </h2>
          </div>
          <MacCloseButton onClick={onClose} />
        </header>

        <div className="flex-1 overflow-y-auto mac-scrollbar p-5 space-y-4">
          <p className="text-xs text-[var(--mac-text-secondary)]">{topic.subtitle}</p>

          <div className="space-y-3">
            {topic.highlights.map((h) => (
              <div key={h.title} className="bg-mac p-4 flex items-start gap-3">
                <CheckCircle2 className="w-4 h-4 text-[#1890ff] shrink-0 mt-0.5" />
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

          <div className="rounded-xl p-3.5 bg-[#1890ff]/10 border border-[#1890ff]/25 flex items-start gap-2.5">
            <Sparkles className="w-4 h-4 text-[#1890ff] shrink-0 mt-0.5" />
            <div className="text-xs text-[var(--mac-text-primary)] leading-relaxed">
              <span className="font-semibold text-[#1890ff]">小贴士：</span>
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
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-[#1890ff] hover:bg-[#1677ff] text-white transition-colors cursor-pointer"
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
