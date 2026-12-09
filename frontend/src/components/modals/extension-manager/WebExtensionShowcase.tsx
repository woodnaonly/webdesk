import type React from 'react';
import {
  Bookmark,
  Check,
  Copy,
  Download,
  ExternalLink,
  LayoutDashboard,
  MousePointerClick,
  Puzzle,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';

const DEV_EXTENSION_RELATIVE_DIR = 'extension/dist';

const FEATURES = [
  {
    icon: LayoutDashboard,
    title: '新标签页接管',
    desc: '每次新建浏览器标签页即享 macOS 毛玻璃云桌面、快捷搜索与实时小组件。',
    accent: 'bg-blue-500/15 text-blue-600 dark:text-blue-400',
  },
  {
    icon: Sparkles,
    title: '一键收藏网页弹窗',
    desc: '点击工具栏图标，自动识别当前网页标题与图标，自由存入指定分页、文件夹或 Dock。',
    accent: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400',
  },
  {
    icon: MousePointerClick,
    title: '浏览器右键收藏',
    desc: '在任意网页空白处或超链接上右键，一秒直达云桌面，无需切换页面。',
    accent: 'bg-violet-500/15 text-violet-600 dark:text-violet-400',
  },
  {
    icon: Puzzle,
    title: '按需授权扩展管理',
    desc: '遵循最小权限原则，按需授权后可在云桌面内搜索、启用/禁用或卸载浏览器扩展。',
    accent: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  },
  {
    icon: Bookmark,
    title: 'Chrome 书签按需直读',
    desc: '免去手动导出 .html 文件，授权后直接读取浏览器书签栏目录并批量导入桌面。',
    accent: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  },
] as const;

export interface WebExtensionShowcaseProps {
  storeUrl: string | null;
  zipUrl: string | null;
  isDev: boolean;
}

export const WebExtensionShowcase: React.FC<WebExtensionShowcaseProps> = ({
  storeUrl,
  zipUrl,
  isDev,
}) => {
  const { copied: copiedDevDir, copy: copyDevDir } = useCopyToClipboard(1800);

  return (
    <div className="flex-1 overflow-y-auto mac-scrollbar p-5 space-y-5">
      {/* Hero Banner */}
      <div className="rounded-2xl p-5 bg-gradient-to-br from-[var(--p-c)]/16 via-indigo-500/12 to-emerald-500/12 border border-[var(--p-c)]/25 flex flex-col sm:flex-row items-start sm:items-center gap-4">
        <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[var(--p-c)] to-indigo-600 text-white flex items-center justify-center shadow-lg shrink-0">
          <Puzzle className="w-7 h-7" />
        </div>
        <div className="flex-1 space-y-2">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-base font-bold text-[var(--mac-text-primary)]">
              WebDesk 配套 Chrome 扩展（Manifest V3）
            </h3>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--p-c)] text-white">
              最小权限安全架构
            </span>
          </div>
          <p className="text-xs text-[var(--mac-text-secondary)] leading-relaxed">
            当前正在普通网页模式运行。受浏览器安全沙箱限制，接管新标签页、管理浏览器扩展与直读书签需通过配套插件完成。安装后可无缝同步您的云端桌面数据。
          </p>
          {(storeUrl || zipUrl) && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {storeUrl && (
                <a
                  href={storeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--p-c)] hover:brightness-95 text-white shadow-sm transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  前往 Chrome 应用商店安装
                </a>
              )}
              {zipUrl && (
                <a
                  href={zipUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  下载离线扩展包 (.zip)
                </a>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Unlocked Features Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {FEATURES.map((f) => {
          const Icon = f.icon;
          return (
            <div key={f.title} className="bg-mac p-3.5 space-y-2">
              <div className="flex items-center gap-2.5">
                <div
                  className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${f.accent}`}
                >
                  <Icon className="w-4 h-4" />
                </div>
                <div className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
                  {f.title}
                </div>
              </div>
              <p className="text-[11px] text-[var(--mac-text-secondary)] leading-relaxed">
                {f.desc}
              </p>
            </div>
          );
        })}
      </div>

      {/* Store / Unpacked Install Guide */}
      <div className="bg-mac p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[var(--p-c)]" />
            <h4 className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
              如何安装 WebDesk 浏览器扩展
            </h4>
          </div>
          <span className="text-[11px] text-[var(--mac-text-secondary)]">
            支持 Chrome / Edge / Brave / Arc 等 Chromium 浏览器
          </span>
        </div>

        <ol className="space-y-2.5 text-xs text-[var(--mac-text-primary)]">
          <li className="flex items-start gap-2.5">
            <span className="w-5 h-5 rounded-full bg-[var(--p-c)] text-white text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
              1
            </span>
            <div className="leading-relaxed">
              {storeUrl ? (
                <>
                  推荐直接通过{' '}
                  <a
                    href={storeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[var(--p-c)] font-medium hover:underline"
                  >
                    Chrome 应用商店官方页面
                  </a>{' '}
                  一键添加至浏览器；或获取官方离线扩展包并解压到本地文件夹。
                </>
              ) : (
                <>
                  在 Chrome 应用商店搜索 <strong>WebDesk 云桌面</strong>{' '}
                  一键安装；若使用离线发行包，请先将扩展压缩包解压到本地目录。
                </>
              )}
            </div>
          </li>
          <li className="flex items-start gap-2.5">
            <span className="w-5 h-5 rounded-full bg-[var(--p-c)] text-white text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
              2
            </span>
            <div className="leading-relaxed">
              若采用离线包手动安装，在浏览器地址栏打开{' '}
              <code className="px-1.5 py-0.5 rounded bg-black/8 dark:bg-white/12 font-mono text-[11px]">
                chrome://extensions
              </code>{' '}
              （Edge 为{' '}
              <code className="px-1.5 py-0.5 rounded bg-black/8 dark:bg-white/12 font-mono text-[11px]">
                edge://extensions
              </code>
              ），开启右上角「开发者模式」。
            </div>
          </li>
          <li className="flex items-start gap-2.5">
            <span className="w-5 h-5 rounded-full bg-[var(--p-c)] text-white text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
              3
            </span>
            <div className="flex-1 min-w-0 space-y-2">
              <div className="leading-relaxed">
                点击「加载已解压的扩展程序」，选择解压后的扩展目录即可完成安装。
              </div>
              {isDev && (
                <div className="flex items-center gap-2 p-2 rounded-lg bg-white/75 dark:bg-black/25 border border-[var(--mac-card-border)]">
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 font-medium shrink-0">
                    本地开发构建目录
                  </span>
                  <code className="flex-1 min-w-0 truncate font-mono text-[11px] text-[var(--mac-text-primary)]">
                    {DEV_EXTENSION_RELATIVE_DIR}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copyDevDir(DEV_EXTENSION_RELATIVE_DIR)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-[var(--p-c)] hover:brightness-95 text-white shrink-0 cursor-pointer transition-colors"
                  >
                    {copiedDevDir ? (
                      <>
                        <Check className="w-3 h-3" />
                        已复制
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        复制相对路径
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          </li>
        </ol>
      </div>
    </div>
  );
};
