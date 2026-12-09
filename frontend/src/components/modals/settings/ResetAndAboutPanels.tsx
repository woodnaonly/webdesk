import type React from 'react';
import { useState } from 'react';
import { AlertTriangle, BookOpen, Check, CheckCircle2, Puzzle, Sparkles } from 'lucide-react';
import { useI18n } from '@/i18n';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import { isChromeExtension } from '@/utils/extensionBridge';
import { CardGroup } from './SettingsShared';

declare const __WEBDESK_APP_VERSION__: string | undefined;

const APP_VERSION =
  typeof __WEBDESK_APP_VERSION__ === 'string' && __WEBDESK_APP_VERSION__.trim()
    ? __WEBDESK_APP_VERSION__.trim()
    : '1.0.0';

export const ResetSettingsPanel: React.FC = () => {
  const { t } = useI18n();
  const resetSettings = useDesktopStore((s) => s.resetSettings);
  const resetIcons = useDesktopStore((s) => s.resetIcons);

  const [confirmResetTarget, setConfirmResetTarget] = useState<'settings' | 'icons' | null>(null);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetMessage, setResetMessage] = useState<string | null>(null);

  const handleConfirmReset = async () => {
    if (!confirmResetTarget) return;
    setResetBusy(true);
    try {
      if (confirmResetTarget === 'settings') {
        await resetSettings();
        setResetMessage('外观与布局设置已恢复默认值，您的桌面图标已完整保留。');
      } else {
        await resetIcons();
        setResetMessage('桌面分页与 Dock 图标已恢复为预置默认布局。');
      }
      setConfirmResetTarget(null);
    } finally {
      setResetBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {resetMessage && (
        <div className="px-3.5 py-2.5 rounded-xl text-xs font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 flex items-center gap-2">
          <Check className="w-4 h-4 shrink-0" />
          <span>{resetMessage}</span>
        </div>
      )}

      <CardGroup title="外观与布局重置">
        <div className="p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex-1 min-w-[200px]">
            <div className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
              重置外观与设置
            </div>
            <div className="text-xs text-[var(--mac-text-secondary)] mt-1">
              仅恢复搜索栏、Dock、图标尺寸、时钟、壁纸与主题等设置项为默认值，
              <strong className="text-[var(--mac-text-primary)]">保留所有桌面图标与文件夹</strong>。
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setResetMessage(null);
              setConfirmResetTarget('settings');
            }}
            className="shrink-0 px-3.5 py-1.5 rounded-lg text-xs font-medium border border-amber-500/40 bg-amber-500/12 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 transition-colors cursor-pointer"
          >
            重置设置
          </button>
        </div>
      </CardGroup>

      <CardGroup title="桌面图标重置">
        <div className="p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex-1 min-w-[200px]">
            <div className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
              重置桌面与 Dock 图标
            </div>
            <div className="text-xs text-[var(--mac-text-secondary)] mt-1">
              将桌面分页、文件夹与底部 Dock 恢复为出厂预置布局，保留当前外观偏好与搜索引擎。
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setResetMessage(null);
              setConfirmResetTarget('icons');
            }}
            className="shrink-0 px-3.5 py-1.5 rounded-lg text-xs font-medium border border-red-500/40 bg-red-500/12 text-red-600 dark:text-red-300 hover:bg-red-500/20 transition-colors cursor-pointer"
          >
            重置图标
          </button>
        </div>
      </CardGroup>

      {confirmResetTarget && (
        <div className="rounded-xl p-4 border border-red-500/35 bg-red-500/10 space-y-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="text-sm font-semibold text-red-600 dark:text-red-300">
                {confirmResetTarget === 'settings'
                  ? '确认重置所有外观与偏好设置？'
                  : '确认重置所有桌面与 Dock 图标？'}
              </div>
              <div className="text-xs text-[var(--mac-text-secondary)]">
                {confirmResetTarget === 'settings'
                  ? '您的自定义壁纸、图标大小、字体与自定义 CSS 将恢复为默认值（建议先在「备份与分享」中创建快照）。'
                  : '您手动添加的网站图标、文件夹及排序将被默认布局替换，无法直接撤销。'}
              </div>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={resetBusy}
              onClick={() => setConfirmResetTarget(null)}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] cursor-pointer"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              disabled={resetBusy}
              onClick={() => void handleConfirmReset()}
              className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-red-500 hover:bg-red-600 text-white cursor-pointer disabled:opacity-60"
            >
              {resetBusy
                ? t('auth.sessions.revoking')
                : `${t('common.confirm')}${t('common.reset')}`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export const AboutSettingsPanel: React.FC = () => {
  const { t } = useI18n();
  const openModal = useModalStore((s) => s.openModal);
  const inExtension = isChromeExtension();

  return (
    <div className="space-y-4">
      <div className="bg-mac p-5 flex flex-col sm:flex-row items-start sm:items-center gap-4">
        <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[var(--p-c)] via-indigo-500 to-cyan-400 flex items-center justify-center text-white shadow-md shrink-0">
          <Sparkles className="w-7 h-7" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-bold text-[var(--mac-text-primary)]">WebDesk Cloud</h3>
            <span
              data-testid="app-version-badge"
              title={t('settings.about.version')}
              className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--p-c)]/15 text-[var(--p-c)]"
            >
              v{APP_VERSION}
            </span>
          </div>
          <p className="text-xs text-[var(--mac-text-secondary)] mt-1 leading-relaxed">
            {t('settings.about.subtitle')}
          </p>
        </div>
      </div>

      <CardGroup title="核心特性">
        <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs text-[var(--mac-text-primary)]">
          {[
            '5 档尺寸自由跨区拖拽、建夹与 9 款多实例微件',
            '19 款搜索引擎 + 同屏本地书签/便签/工具混合直达',
            'Iconify 20万+ 在线矢量图标着色与 2x 安全光栅化',
            '6 位短码免登录 Gzip 快传、扫码试玩与 4 套预设画廊',
            '日出日落自动主题 + IndexedDB 0ms 本地高清壁纸缓存',
            '本机字体零权限嗅探 + MV3 合规安全自定义 CSS',
          ].map((feat) => (
            <div key={feat} className="flex items-center gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-[var(--p-c)] shrink-0" />
              <span>{feat}</span>
            </div>
          ))}
        </div>
      </CardGroup>

      <CardGroup title="常用快捷键与交互">
        <div className="divide-y divide-[var(--mac-divider)] text-xs">
          {[
            { key: '单击 / 双击时钟', desc: '单击呼出月历待办浮层；双击切换「极简模式」' },
            { key: '/ · Alt+↑/↓ · Ctrl+[/]', desc: '聚焦主搜索框，正反向循环切换搜索引擎' },
            { key: 'Alt + 1 ~ 9', desc: '秒开当前桌面页前 9 个常用网站磁贴' },
            {
              key: '右键桌面 / 时钟 / 图标',
              desc: '上下文感知菜单（按住 Alt/Ctrl+右键呼出原生菜单）',
            },
            { key: 'Ctrl/Cmd + Shift + ?', desc: '唤起自定义 CSS 紧急自救与原始配置抢救面板' },
          ].map((item) => (
            <div
              key={item.key}
              className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2"
            >
              <span className="text-[var(--mac-text-secondary)]">{item.desc}</span>
              <kbd className="px-2 py-0.5 rounded-md bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] font-mono text-[11px] text-[var(--mac-text-primary)] shrink-0">
                {item.key}
              </kbd>
            </div>
          ))}
        </div>
      </CardGroup>

      <div className="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          onClick={() => openModal('extensions')}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] transition-colors cursor-pointer"
        >
          <Puzzle className="w-3.5 h-3.5 text-emerald-500" />
          {inExtension ? t('topBar.extensionsManage') : t('topBar.extensionsTitle')}
        </button>
        <button
          type="button"
          onClick={() => openModal('guide')}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium bg-[var(--p-c)] hover:brightness-95 text-white transition-all cursor-pointer"
        >
          <BookOpen className="w-3.5 h-3.5" />
          {t('topBar.guide')}
        </button>
      </div>
    </div>
  );
};
