import type React from 'react';
import { CheckCircle2, Globe, LayoutGrid, Magnet, Move, RotateCcw } from 'lucide-react';
import {
  alignPageFreeLayoutToGrid,
  resetPageFreeLayoutToGrid,
  switchPageLayoutMode,
} from '@/components/desktop/freeLayoutActions';
import { toast } from '@/components/desktop/ToastContainer';
import { type AppLocale, useI18n } from '@/i18n';
import { useDesktopStore } from '@/store/useDesktopStore';
import { MacSwitch } from '../ModalShell';
import { LayoutAdvancedSection } from './LayoutAdvancedSection';
import { CardGroup, Row } from './SettingsShared';

export const LayoutSettingsPanel: React.FC = () => {
  const { locale, setLocale, t } = useI18n();
  const layout = useDesktopStore((s) => s.settings.layout);
  const pages = useDesktopStore((s) => s.pages);
  const currentPage = useDesktopStore((s) => s.currentPage);
  const updateSettings = useDesktopStore((s) => s.updateSettings);
  const setPageLayoutLocked = useDesktopStore((s) => s.setPageLayoutLocked);
  const showAdvanced = Boolean(layout.showAdvancedSettings);
  const safePageIndex = Math.max(0, Math.min(currentPage, Math.max(0, pages.length - 1)));
  const activePage = pages[safePageIndex];
  const activePageName = activePage?.name || `第 ${safePageIndex + 1} 页`;
  const isPageFree = activePage?.layoutMode === 'free';
  const isPageLocked = Boolean(activePage?.layoutLocked);
  const freeSnapToGrid = layout.freeSnapToGrid !== false;

  const handleSelectLocale = (nextLocale: AppLocale) => {
    setLocale(nextLocale);
    updateSettings({ layout: { locale: nextLocale } });
  };

  return (
    <div className="space-y-4">
      <CardGroup title={t('settings.layout.language')}>
        <Row label={t('settings.layout.language')} desc={t('settings.layout.languageDesc')}>
          <div
            role="radiogroup"
            aria-label={t('settings.layout.language')}
            className="inline-flex items-center gap-1 rounded-xl bg-black/6 dark:bg-white/10 p-1"
          >
            {(
              [
                { id: 'zh-CN', label: t('settings.layout.localeZh') },
                { id: 'en-US', label: t('settings.layout.localeEn') },
              ] as const
            ).map((opt) => {
              const active = locale === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => handleSelectLocale(opt.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                    active
                      ? 'bg-[var(--p-c)] text-white shadow-sm'
                      : 'text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)]'
                  }`}
                >
                  <Globe className="w-3 h-3" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </Row>
      </CardGroup>

      <CardGroup title={t('settings.layout.modeTitle')}>
        <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
          <button
            type="button"
            onClick={() => updateSettings({ layout: { mode: 'widget' } })}
            className={`text-left rounded-xl p-3 border-2 transition-all cursor-pointer ${
              layout.mode === 'widget'
                ? 'border-[var(--p-c)] bg-[var(--p-c)]/8'
                : 'border-[var(--mac-card-border)] bg-white/50 dark:bg-white/5 hover:border-[var(--p-c)]/40'
            }`}
          >
            <div className="h-28 rounded-lg bg-gradient-to-br from-indigo-500/80 via-blue-500/75 to-cyan-400/75 p-3 flex flex-col items-center justify-between mb-2.5 overflow-hidden">
              <div className="text-white/95 text-xs font-semibold tracking-wider">16:42</div>
              <div className="w-24 h-3 rounded-full bg-white/75" />
              <div className="grid grid-cols-5 gap-1.5 w-full max-w-[140px]">
                <div className="col-span-2 h-6 rounded bg-white/45" />
                <div className="h-6 rounded bg-white/60" />
                <div className="h-6 rounded bg-white/60" />
                <div className="h-6 rounded bg-white/60" />
              </div>
              <div className="w-20 h-2.5 rounded-full bg-white/45" />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <div className="text-sm font-semibold text-[var(--mac-text-primary)]">
                  {t('settings.layout.modeWidget')}
                </div>
                <div className="text-[11px] text-[var(--mac-text-secondary)]">
                  {t('settings.layout.modeWidgetDesc')}
                </div>
              </div>
              {layout.mode === 'widget' && (
                <CheckCircle2 className="w-5 h-5 text-[var(--p-c)] shrink-0" />
              )}
            </div>
          </button>

          <button
            type="button"
            onClick={() => updateSettings({ layout: { mode: 'minimal' } })}
            className={`text-left rounded-xl p-3 border-2 transition-all cursor-pointer ${
              layout.mode === 'minimal'
                ? 'border-[var(--p-c)] bg-[var(--p-c)]/8'
                : 'border-[var(--mac-card-border)] bg-white/50 dark:bg-white/5 hover:border-[var(--p-c)]/40'
            }`}
          >
            <div className="h-28 rounded-lg bg-gradient-to-br from-slate-700 via-slate-800 to-indigo-900 p-3 flex flex-col items-center justify-center gap-2 mb-2.5">
              <div className="text-white text-base font-semibold tracking-wider">16:42</div>
              <div className="w-28 h-3.5 rounded-full bg-white/80" />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <div className="text-sm font-semibold text-[var(--mac-text-primary)]">
                  {t('settings.layout.modeMinimal')}
                </div>
                <div className="text-[11px] text-[var(--mac-text-secondary)]">
                  {t('settings.layout.modeMinimalDesc')}
                </div>
              </div>
              {layout.mode === 'minimal' && (
                <CheckCircle2 className="w-5 h-5 text-[var(--p-c)] shrink-0" />
              )}
            </div>
          </button>
        </div>
      </CardGroup>

      {layout.mode !== 'minimal' && activePage && (
        <CardGroup title={t('settings.layout.pageFreeGroup')}>
          <Row
            label={t('settings.layout.pageFreeMode', { name: activePageName })}
            desc={t('settings.layout.pageFreeModeDesc')}
          >
            <div
              role="radiogroup"
              aria-label={t('settings.layout.pageFreeGroup')}
              className="inline-flex items-center gap-1 rounded-xl bg-black/6 p-1 dark:bg-white/10"
            >
              {(
                [
                  { id: 'grid', label: t('settings.layout.pageModeGrid'), Icon: LayoutGrid },
                  { id: 'free', label: t('settings.layout.pageModeFree'), Icon: Move },
                ] as const
              ).map(({ id, label, Icon }) => {
                const active = (isPageFree ? 'free' : 'grid') === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    data-testid={`settings-page-layout-${id}`}
                    onClick={() => {
                      const changed = switchPageLayoutMode(safePageIndex, id);
                      if (changed) {
                        toast.info(
                          id === 'free'
                            ? `「${activePageName}」已切换为自由布局`
                            : `「${activePageName}」已切换为网格布局（自由坐标已保留）`,
                        );
                      }
                    }}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition-all ${
                      active
                        ? 'bg-[var(--p-c)] text-white shadow-sm'
                        : 'text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)]'
                    }`}
                  >
                    <Icon className="h-3 w-3" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </Row>

          <Row
            label={t('settings.layout.freeSnapToGrid')}
            desc={t('settings.layout.freeSnapToGridDesc')}
          >
            <MacSwitch
              checked={freeSnapToGrid}
              onChange={(val) => {
                updateSettings({ layout: { freeSnapToGrid: val } });
                toast.info(
                  val
                    ? '已开启自由布局网格吸附（按住 Alt 可临时微调）'
                    : '已关闭网格吸附，恢复旧版自由磁吸',
                );
              }}
              ariaLabel={t('settings.layout.freeSnapToGrid')}
            />
          </Row>

          {isPageFree && (
            <>
              <Row
                label={t('settings.layout.pageFreeLock')}
                desc={t('settings.layout.pageFreeLockDesc')}
              >
                <MacSwitch
                  checked={isPageLocked}
                  onChange={(val) => {
                    setPageLayoutLocked(safePageIndex, val);
                    toast.info(val ? '已锁定本页自由布局' : '已解锁本页自由布局');
                  }}
                  ariaLabel={t('settings.layout.pageFreeLock')}
                />
              </Row>

              <Row
                label={t('settings.layout.pageFreeAlign')}
                desc={t('settings.layout.pageFreeAlignDesc')}
              >
                <button
                  type="button"
                  data-testid="settings-page-free-align"
                  disabled={activePage.items.length === 0}
                  onClick={() => {
                    const moved = alignPageFreeLayoutToGrid(safePageIndex);
                    if (moved === 0) {
                      toast.info('当前页卡片已全部对齐网格');
                    }
                  }}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-black/12 bg-black/5 px-3 py-1.5 text-xs font-medium text-[var(--mac-text-primary)] transition hover:bg-black/10 disabled:cursor-not-allowed disabled:opacity-45 dark:border-white/15 dark:bg-white/10 dark:hover:bg-white/18"
                >
                  <Magnet className="h-3.5 w-3.5" />
                  <span>{t('settings.layout.pageFreeAlignBtn')}</span>
                </button>
              </Row>

              <Row
                label={t('settings.layout.pageFreeReset')}
                desc={t('settings.layout.pageFreeResetDesc')}
              >
                <button
                  type="button"
                  data-testid="settings-page-free-reset"
                  disabled={activePage.items.length === 0}
                  onClick={() => {
                    resetPageFreeLayoutToGrid(safePageIndex);
                  }}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-black/12 bg-black/5 px-3 py-1.5 text-xs font-medium text-[var(--mac-text-primary)] transition hover:bg-black/10 disabled:cursor-not-allowed disabled:opacity-45 dark:border-white/15 dark:bg-white/10 dark:hover:bg-white/18"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>{t('settings.layout.pageFreeResetBtn')}</span>
                </button>
              </Row>
            </>
          )}
        </CardGroup>
      )}

      <CardGroup title={t('settings.layout.paginationGroup')}>
        <Row
          label={t('settings.layout.scrollSwitchPage')}
          desc={t('settings.layout.scrollSwitchPageDesc')}
        >
          <MacSwitch
            checked={layout.scrollSwitchPage}
            onChange={(val) => updateSettings({ layout: { scrollSwitchPage: val } })}
            ariaLabel={t('settings.layout.scrollSwitchPage')}
          />
        </Row>
        <Row
          label={t('settings.layout.showPageIndicator')}
          desc={t('settings.layout.showPageIndicatorDesc')}
        >
          <MacSwitch
            checked={layout.showPageIndicator}
            onChange={(val) => updateSettings({ layout: { showPageIndicator: val } })}
            ariaLabel={t('settings.layout.showPageIndicator')}
          />
        </Row>
        <Row label={t('settings.layout.showAdvanced')} desc={t('settings.layout.showAdvancedDesc')}>
          <MacSwitch
            checked={showAdvanced}
            onChange={(val) => updateSettings({ layout: { showAdvancedSettings: val } })}
            ariaLabel={t('settings.layout.showAdvanced')}
          />
        </Row>
      </CardGroup>

      <LayoutAdvancedSection />
    </div>
  );
};
