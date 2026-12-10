import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Cloud,
  CloudOff,
  Loader2,
  LayoutGrid,
  Minimize2,
  Check,
  User,
  Puzzle,
  Eye,
  EyeOff,
  MoreHorizontal,
  Plus,
  Image as ImageIcon,
  Settings,
  Shield,
} from 'lucide-react';
import { useI18n } from '@/i18n';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import { isChromeExtension, resolveAssetUrl } from '@/utils/extensionBridge';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { toast } from './ToastContainer';

/**
 * Determine whether the Chromium companion extension entry is relevant for the current browser.
 * Hidden on mobile/tablet browsers and non-Chromium desktop browsers (e.g. Safari, Firefox)
 * unless already running inside the extension runtime.
 */
export function shouldShowExtensionEntry(options?: {
  userAgent?: string;
  extensionRuntime?: boolean;
}): boolean {
  const inExtension = options?.extensionRuntime ?? isChromeExtension();
  if (inExtension) return true;

  const ua =
    options?.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '');
  if (!ua) return false;

  const isMobileUa = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS|MicroMessenger/i.test(ua);
  if (isMobileUa) return false;

  return /(?:Chrome|Chromium|Edg|OPR|Vivaldi|Brave)\/\d/i.test(ua);
}

export const TopBar: React.FC = () => {
  const { t, locale } = useI18n();
  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const syncStatus = useDesktopStore((s) => s.syncStatus);
  const isPreviewMode = useDesktopStore((s) => s.isPreviewMode);
  const syncError = useDesktopStore((s) => s.syncError);
  const lastSyncedAt = useDesktopStore((s) => s.lastSyncedAt);
  const syncNow = useDesktopStore((s) => s.syncNow);
  const layoutMode = useDesktopStore((s) => s.settings.layout.mode);
  const showIconName = useDesktopStore((s) => s.settings.icon.showName);
  const toggleLayoutMode = useDesktopStore((s) => s.toggleLayoutMode);
  const updateSettings = useDesktopStore((s) => s.updateSettings);

  const openModal = useModalStore((s) => s.openModal);

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const mobileMenuRef = useRef<HTMLDivElement | null>(null);
  const mobileMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mobileMenuListRef = useRef<HTMLDivElement | null>(null);

  const showExtensionsButton = useMemo(() => shouldShowExtensionEntry(), []);
  const showAdminEntry = isAuthenticated && user?.role === 'admin' && !isChromeExtension();

  useEffect(() => {
    if (!mobileMenuOpen) return;

    const rafId = window.requestAnimationFrame(() => {
      const firstItem = mobileMenuListRef.current?.querySelector<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)',
      );
      firstItem?.focus();
    });

    const onPointerDown = (e: PointerEvent) => {
      if (mobileMenuRef.current && !mobileMenuRef.current.contains(e.target as Node)) {
        setMobileMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMobileMenuOpen(false);
        mobileMenuTriggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(rafId);
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [mobileMenuOpen]);

  const handleMobileMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setMobileMenuOpen(false);
      mobileMenuTriggerRef.current?.focus();
      return;
    }

    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') {
      return;
    }

    const menuEl = mobileMenuListRef.current;
    if (!menuEl) return;
    const items = Array.from(
      menuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'),
    );
    if (items.length === 0) return;

    e.preventDefault();
    e.stopPropagation();

    const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
    let nextIdx = 0;
    if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = items.length - 1;
    } else if (e.key === 'ArrowDown') {
      nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length;
    } else {
      nextIdx = currentIdx <= 0 ? items.length - 1 : currentIdx - 1;
    }

    items[nextIdx]?.focus();
  };

  const handleManualSync = async () => {
    if (!isAuthenticated) {
      openModal('auth');
      return;
    }
    await syncNow();
    const latestStatus = useDesktopStore.getState().syncStatus;
    if (latestStatus === 'synced') {
      toast.success(t('topBar.toastSynced'));
    } else if (latestStatus === 'error') {
      toast.error(useDesktopStore.getState().syncError || t('topBar.toastSyncFailed'));
    }
  };

  const handleToggleMode = () => {
    const nextIsMinimal = layoutMode === 'widget';
    toggleLayoutMode();
    toast.info(nextIsMinimal ? t('topBar.toastMinimalMode') : t('topBar.toastWidgetMode'));
  };

  const handleToggleIconName = () => {
    const next = !showIconName;
    updateSettings({ icon: { showName: next } });
    toast.info(next ? t('topBar.toastShowIconName') : t('topBar.toastHideIconName'));
  };

  const avatarLetter = (user?.nickname || user?.username || 'U').slice(0, 1).toUpperCase();

  const syncTitle =
    syncStatus === 'syncing'
      ? t('topBar.syncing')
      : syncStatus === 'offline'
        ? t('topBar.syncOffline')
        : syncStatus === 'error'
          ? `${t('topBar.syncError')}${syncError ? `: ${syncError}` : ''}`
          : lastSyncedAt
            ? `${t('topBar.synced')} (${new Date(lastSyncedAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })})`
            : t('topBar.syncClickNow');

  return (
    <header
      data-system-keepout="topbar"
      className={`fixed right-2.5 z-40 flex max-w-[calc(100vw-1.25rem)] items-center gap-1.5 transition-all select-none sm:right-3.5 sm:gap-2 ${
        isPreviewMode ? 'top-[76px] lg:top-3' : 'top-3'
      }`}
    >
      {/* Cloud Sync Indicator Badge (when logged in) */}
      {isAuthenticated && (
        <button
          type="button"
          data-desktop-topbar-pill={
            syncStatus === 'error' || syncStatus === 'offline' ? undefined : '1'
          }
          onClick={() => void handleManualSync()}
          title={syncTitle}
          aria-label={syncTitle}
          className={`flex h-8 items-center gap-1.5 rounded-full border px-2 text-xs font-medium backdrop-blur-md transition-all duration-150 sm:px-2.5 ${
            syncStatus === 'error'
              ? 'border-rose-400/40 bg-rose-500/25 text-rose-100 hover:bg-rose-500/35'
              : syncStatus === 'offline'
                ? 'border-amber-400/40 bg-amber-500/25 text-amber-100 hover:bg-amber-500/35'
                : 'border-white/25 bg-black/22 text-white/90 hover:bg-black/35'
          }`}
        >
          {syncStatus === 'syncing' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-300" />
          ) : syncStatus === 'offline' ? (
            <CloudOff className="h-3.5 w-3.5 text-amber-300" />
          ) : syncStatus === 'error' ? (
            <CloudOff className="h-3.5 w-3.5 text-rose-300" />
          ) : syncStatus === 'synced' ? (
            <span className="relative flex items-center">
              <Cloud className="h-3.5 w-3.5 text-emerald-300" />
              <Check className="absolute -right-1 -bottom-0.5 h-2.5 w-2.5 rounded-full bg-emerald-500 text-white" />
            </span>
          ) : (
            <Cloud className="h-3.5 w-3.5 text-white/80" />
          )}
          <span className="hidden sm:inline">
            {syncStatus === 'syncing'
              ? t('topBar.syncingShort')
              : syncStatus === 'offline'
                ? t('topBar.syncOfflineShort')
                : syncStatus === 'error'
                  ? t('topBar.syncErrorShort')
                  : t('topBar.cloudSyncShort')}
          </span>
        </button>
      )}

      {/* Admin Console Entry (visible only for admin role in Web mode; zero admin bundle coupling) */}
      {showAdminEntry && (
        <a
          href="/admin"
          data-desktop-topbar-pill="1"
          title={t('topBar.adminConsoleTitle')}
          aria-label={t('topBar.adminConsoleTitle')}
          className="hidden h-8 items-center gap-1.5 rounded-full border border-white/25 bg-black/22 px-3 text-xs font-medium text-white/95 backdrop-blur-md transition-all duration-150 hover:bg-black/38 active:scale-95 sm:flex"
        >
          <Shield className="h-3.5 w-3.5 text-amber-300" />
          <span className="hidden md:inline">{t('topBar.adminConsole')}</span>
        </a>
      )}

      {/* Chrome Extensions Manager Button (Chromium desktop only, hidden on < 640px narrow viewports) */}
      {showExtensionsButton && (
        <button
          type="button"
          data-desktop-topbar-pill="1"
          onClick={() => openModal('extensions')}
          title={t('topBar.extensionsTitle')}
          aria-label={t('topBar.extensionsManage')}
          className="hidden h-8 items-center gap-1.5 rounded-full border border-white/25 bg-black/22 px-3 text-xs font-medium text-white/95 backdrop-blur-md transition-all duration-150 hover:bg-black/38 active:scale-95 sm:flex"
        >
          <Puzzle className="h-3.5 w-3.5 text-emerald-300" />
          <span className="hidden sm:inline">{t('topBar.extensions')}</span>
        </button>
      )}

      {/* Quick Toggle for Desktop Icon Names (desktop >= 640px; folded into More menu on narrow screens) */}
      {layoutMode === 'widget' && (
        <button
          type="button"
          data-desktop-topbar-pill="1"
          onClick={handleToggleIconName}
          aria-pressed={showIconName}
          aria-label={showIconName ? t('topBar.hideIconName') : t('topBar.showIconName')}
          title={showIconName ? t('topBar.hideIconName') : t('topBar.showIconName')}
          className={`hidden h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium backdrop-blur-md transition-all duration-150 active:scale-95 sm:flex ${
            showIconName
              ? 'border-white/35 bg-white/20 text-white hover:bg-white/30'
              : 'border-white/25 bg-black/22 text-white/95 hover:bg-black/38'
          }`}
        >
          {showIconName ? (
            <Eye className="h-3.5 w-3.5 text-sky-300" />
          ) : (
            <EyeOff className="h-3.5 w-3.5 text-white/75" />
          )}
          <span className="hidden md:inline">{t('topBar.iconNameShort')}</span>
        </button>
      )}

      {/* Layout Mode Toggle (desktop >= 640px; folded into More menu on narrow screens) */}
      <button
        type="button"
        data-desktop-topbar-pill="1"
        onClick={handleToggleMode}
        aria-label={layoutMode === 'widget' ? t('topBar.minimalMode') : t('topBar.widgetMode')}
        title={layoutMode === 'widget' ? t('topBar.minimalMode') : t('topBar.widgetMode')}
        className="hidden h-8 items-center gap-1.5 rounded-full border border-white/25 bg-black/22 px-3 text-xs font-medium text-white/95 backdrop-blur-md transition-all duration-150 hover:bg-black/38 active:scale-95 sm:flex"
      >
        {layoutMode === 'widget' ? (
          <>
            <Minimize2 className="h-3.5 w-3.5 text-white/85" />
            <span className="hidden md:inline">{t('topBar.minimalShort')}</span>
          </>
        ) : (
          <>
            <LayoutGrid className="h-3.5 w-3.5 text-sky-300" />
            <span className="hidden md:inline">{t('topBar.widgetShort')}</span>
          </>
        )}
      </button>

      {/* Narrow-screen (< 640px) compact secondary actions menu */}
      <div ref={mobileMenuRef} className="relative sm:hidden">
        <button
          ref={mobileMenuTriggerRef}
          type="button"
          data-desktop-topbar-pill="1"
          onClick={() => setMobileMenuOpen((prev) => !prev)}
          aria-haspopup="menu"
          aria-expanded={mobileMenuOpen}
          aria-label={t('topBar.moreActions')}
          title={t('topBar.moreActions')}
          className="flex h-8 items-center justify-center rounded-full border border-white/25 bg-black/22 px-2 text-xs font-medium text-white/95 backdrop-blur-md transition-all duration-150 hover:bg-black/38 active:scale-95"
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </button>

        {mobileMenuOpen && (
          <div
            ref={mobileMenuListRef}
            role="menu"
            aria-label={t('topBar.moreActions')}
            onKeyDown={handleMobileMenuKeyDown}
            className="glass-context-menu absolute top-10 right-0 z-50 min-w-[148px] rounded-xl p-1.5 text-xs shadow-xl"
          >
            {layoutMode === 'widget' && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  handleToggleIconName();
                  setMobileMenuOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/8 dark:hover:bg-white/12"
              >
                {showIconName ? (
                  <Eye className="h-3.5 w-3.5 text-sky-500 dark:text-sky-300" />
                ) : (
                  <EyeOff className="h-3.5 w-3.5 opacity-75" />
                )}
                <span>
                  {showIconName ? t('topBar.hideIconNameShort') : t('topBar.showIconNameShort')}
                </span>
              </button>
            )}

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                handleToggleMode();
                setMobileMenuOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/8 dark:hover:bg-white/12"
            >
              {layoutMode === 'widget' ? (
                <>
                  <Minimize2 className="h-3.5 w-3.5 opacity-85" />
                  <span>{t('topBar.minimalMode')}</span>
                </>
              ) : (
                <>
                  <LayoutGrid className="h-3.5 w-3.5 text-sky-500 dark:text-sky-300" />
                  <span>{t('topBar.widgetMode')}</span>
                </>
              )}
            </button>

            {showAdminEntry && (
              <a
                href="/admin"
                role="menuitem"
                onClick={() => setMobileMenuOpen(false)}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/8 dark:hover:bg-white/12"
              >
                <Shield className="h-3.5 w-3.5 text-amber-500 dark:text-amber-300" />
                <span>{t('topBar.adminConsole')}</span>
              </a>
            )}

            {showExtensionsButton && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  openModal('extensions');
                  setMobileMenuOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/8 dark:hover:bg-white/12"
              >
                <Puzzle className="h-3.5 w-3.5 text-emerald-500 dark:text-emerald-300" />
                <span>{t('topBar.extensionsManage')}</span>
              </button>
            )}

            <div className="my-1 border-t border-black/10 dark:border-white/12" />

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                openModal('addIcon');
                setMobileMenuOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/8 dark:hover:bg-white/12"
            >
              <Plus className="h-3.5 w-3.5 text-sky-500 dark:text-sky-300" />
              <span>{t('topBar.addIcon')}</span>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                openModal('wallpaper');
                setMobileMenuOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/8 dark:hover:bg-white/12"
            >
              <ImageIcon className="h-3.5 w-3.5 text-pink-500 dark:text-pink-300" />
              <span>{t('topBar.wallpaper')}</span>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                openModal('settings');
                setMobileMenuOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/8 dark:hover:bg-white/12"
            >
              <Settings className="h-3.5 w-3.5 text-slate-500 dark:text-slate-300" />
              <span>{t('topBar.settings')}</span>
            </button>
          </div>
        )}
      </div>

      {/* Signature Accent Login Button OR User Avatar Chip */}
      {isAuthenticated && user ? (
        <button
          type="button"
          data-desktop-topbar-pill="1"
          onClick={() => openModal('auth')}
          title={`${user.nickname || user.username} — ${t('topBar.accountCenter')}`}
          aria-label={`${user.nickname || user.username} — ${t('topBar.accountCenter')}`}
          className="flex h-8 items-center gap-1.5 rounded-full border border-white/30 bg-white/22 py-0.5 pr-1 pl-1 text-xs font-medium text-white shadow-sm backdrop-blur-md transition-all duration-150 hover:bg-white/32 active:scale-95 sm:gap-2 sm:pr-3"
        >
          {user.avatar && sanitizeHttpUrl(resolveAssetUrl(user.avatar), true) ? (
            <img
              src={sanitizeHttpUrl(resolveAssetUrl(user.avatar), true)}
              alt={user.nickname || user.username}
              className="h-6 w-6 rounded-full object-cover"
            />
          ) : (
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--p-c)] text-[11px] font-semibold text-white shadow-inner">
              {avatarLetter}
            </span>
          )}
          <span className="hidden max-w-[96px] truncate sm:inline">
            {user.nickname || user.username}
          </span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => openModal('auth')}
          className="flex h-8 items-center gap-1.5 rounded-full bg-[var(--p-c)] px-3 text-xs font-medium text-white shadow-[0_2px_10px_color-mix(in_srgb,var(--p-c)_42%,transparent)] transition-all duration-150 hover:brightness-95 active:scale-95 sm:px-4"
        >
          <User className="h-3.5 w-3.5" />
          <span>{t('topBar.account')}</span>
        </button>
      )}
    </header>
  );
};
