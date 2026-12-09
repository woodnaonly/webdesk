import type React from 'react';
import { useState } from 'react';
import {
  Activity,
  ArrowLeft,
  FolderKanban,
  Globe,
  HardDrive,
  Laptop,
  LogOut,
  Menu,
  Monitor,
  Moon,
  ScrollText,
  Settings,
  Shield,
  Sun,
  Ticket,
  Users,
  X,
} from 'lucide-react';
import { sanitizeHttpUrl } from '@webdesk/shared';
import { type AdminI18nKey, useAdminI18n } from '../i18n/index.ts';
import type { AdminRouteId } from '../router.ts';
import { useAdminAuthStore } from '../store/useAdminAuthStore.ts';
import { useAdminThemeStore } from '../store/useAdminThemeStore.ts';

interface NavItemDef {
  id: AdminRouteId;
  labelKey: AdminI18nKey;
  descKey: AdminI18nKey;
  icon: React.ComponentType<{ className?: string }>;
  badgeBg: string;
}

interface NavGroupDef {
  groupKey: AdminI18nKey;
  items: readonly NavItemDef[];
}

const NAV_GROUPS: readonly NavGroupDef[] = [
  {
    groupKey: 'nav.group.monitor',
    items: [
      {
        id: 'overview',
        labelKey: 'nav.overview',
        descKey: 'nav.overviewDesc',
        icon: Activity,
        badgeBg: 'bg-sky-500',
      },
    ],
  },
  {
    groupKey: 'nav.group.identity',
    items: [
      {
        id: 'users',
        labelKey: 'nav.users',
        descKey: 'nav.usersDesc',
        icon: Users,
        badgeBg: 'bg-indigo-500',
      },
      {
        id: 'sessions',
        labelKey: 'nav.sessions',
        descKey: 'nav.sessionsDesc',
        icon: Laptop,
        badgeBg: 'bg-emerald-500',
      },
      {
        id: 'invites',
        labelKey: 'nav.invites',
        descKey: 'nav.invitesDesc',
        icon: Ticket,
        badgeBg: 'bg-rose-500',
      },
    ],
  },
  {
    groupKey: 'nav.group.content',
    items: [
      {
        id: 'content',
        labelKey: 'nav.content',
        descKey: 'nav.contentDesc',
        icon: FolderKanban,
        badgeBg: 'bg-violet-500',
      },
      {
        id: 'storage',
        labelKey: 'nav.storage',
        descKey: 'nav.storageDesc',
        icon: HardDrive,
        badgeBg: 'bg-amber-500',
      },
    ],
  },
  {
    groupKey: 'nav.group.ops',
    items: [
      {
        id: 'system',
        labelKey: 'nav.system',
        descKey: 'nav.systemDesc',
        icon: Settings,
        badgeBg: 'bg-cyan-600',
      },
      {
        id: 'audit',
        labelKey: 'nav.audit',
        descKey: 'nav.auditDesc',
        icon: ScrollText,
        badgeBg: 'bg-slate-500',
      },
    ],
  },
];

const ALL_NAV_ITEMS: readonly NavItemDef[] = NAV_GROUPS.flatMap((g) => g.items);

export interface AdminLayoutProps {
  route: AdminRouteId;
  onNavigate: (route: AdminRouteId) => void;
  children: React.ReactNode;
}

export const AdminLayout: React.FC<AdminLayoutProps> = ({ route, onNavigate, children }) => {
  const { t, locale, setLocale } = useAdminI18n();
  const user = useAdminAuthStore((s) => s.user);
  const serverVersion = useAdminAuthStore((s) => s.serverVersion);
  const logout = useAdminAuthStore((s) => s.logout);
  const theme = useAdminThemeStore((s) => s.theme);
  const cycleTheme = useAdminThemeStore((s) => s.cycleTheme);

  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const activeNav = ALL_NAV_ITEMS.find((item) => item.id === route) ?? ALL_NAV_ITEMS[0];
  const ThemeIcon = theme === 'dark' ? Moon : theme === 'light' ? Sun : Monitor;
  const safeAvatar = user?.avatar ? sanitizeHttpUrl(user.avatar, true) : '';

  const renderSidebarContent = () => (
    <div className="flex flex-col h-full">
      {/* Brand Header */}
      <div className="px-4 py-3.5 border-b border-[var(--mac-divider)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-[var(--p-c)] to-indigo-500 text-white flex items-center justify-center shrink-0 shadow-sm">
            <Shield className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-[13px] font-bold tracking-tight text-[var(--mac-text-primary)] truncate">
              {t('app.brand')} Admin
            </div>
            <div className="text-[10px] text-[var(--mac-text-secondary)] truncate">
              {serverVersion ? `v${serverVersion}` : t('app.subtitle')}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          aria-label={t('app.closeNav')}
          className="lg:hidden p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Admin Identity Chip */}
      {user && (
        <div className="px-3 py-2.5 border-b border-[var(--mac-divider)]">
          <div className="flex items-center gap-2.5 rounded-xl bg-black/[0.03] dark:bg-white/[0.05] px-2.5 py-2">
            {safeAvatar ? (
              <img
                src={safeAvatar}
                alt={user.nickname || user.username}
                className="w-8 h-8 rounded-full object-cover border border-white/40 shrink-0"
              />
            ) : (
              <div className="w-8 h-8 rounded-full bg-gradient-to-br from-[var(--p-c)] to-indigo-500 text-white flex items-center justify-center text-xs font-bold shrink-0">
                {(user.nickname || user.username).slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-[var(--mac-text-primary)] truncate">
                {user.nickname || user.username}
              </div>
              <div className="text-[10px] text-[var(--mac-text-secondary)] truncate">
                @{user.username} · {t('users.role.admin')}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Grouped Navigation */}
      <nav
        aria-label={t('app.subtitle')}
        className="flex-1 overflow-y-auto mac-scrollbar p-2.5 space-y-4"
      >
        {NAV_GROUPS.map((group) => (
          <div key={group.groupKey} className="space-y-1">
            <div className="px-2.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--mac-text-secondary)]">
              {t(group.groupKey)}
            </div>
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const selected = route === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={selected ? 'page' : undefined}
                    onClick={() => {
                      onNavigate(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] font-medium transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[var(--p-c)] text-white shadow-sm'
                        : 'text-[var(--mac-text-primary)] hover:bg-[var(--mac-sidebar-active)]'
                    }`}
                  >
                    <span
                      className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 ${
                        selected ? 'bg-white/20 text-white' : `${item.badgeBg} text-white`
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                    </span>
                    <span className="truncate">{t(item.labelKey)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Bottom Footer Actions */}
      <div className="p-2.5 border-t border-[var(--mac-divider)] space-y-1">
        <a
          href="/"
          className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-medium text-[var(--mac-text-primary)] hover:bg-[var(--mac-sidebar-active)] transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5 text-[var(--mac-text-secondary)]" />
          <span>{t('app.backToDesktop')}</span>
        </a>
        <button
          type="button"
          onClick={() => void logout()}
          className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>{t('app.logout')}</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="h-screen supports-[height:100dvh]:h-dvh w-screen flex overflow-hidden admin-surface-bg">
      {/* Desktop Fixed Sidebar */}
      <aside className="hidden lg:flex w-[240px] shrink-0 mac-sidebar border-r border-[var(--mac-divider)] flex-col">
        {renderSidebarContent()}
      </aside>

      {/* Mobile Slide-Over Sidebar */}
      {mobileNavOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 flex bg-black/40 backdrop-blur-[2px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setMobileNavOpen(false);
          }}
        >
          <aside className="w-[260px] max-w-[82vw] h-full mac-sidebar border-r border-[var(--mac-divider)] shadow-2xl">
            {renderSidebarContent()}
          </aside>
        </div>
      )}

      {/* Main Content Column */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
        {/* Top Header */}
        <header className="h-14 shrink-0 px-4 sm:px-6 border-b border-[var(--mac-divider)] flex items-center justify-between gap-3 bg-[var(--mac-window-content-bg)]/90 backdrop-blur-md">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label={t('app.openNav')}
              className="lg:hidden p-1.5 rounded-lg border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] text-[var(--mac-text-primary)] cursor-pointer shrink-0"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-[15px] font-bold tracking-tight text-[var(--mac-text-primary)] truncate">
                {t(activeNav.labelKey)}
              </h1>
              <p className="hidden sm:block text-[11px] text-[var(--mac-text-secondary)] truncate">
                {t(activeNav.descKey)}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setLocale(locale === 'zh-CN' ? 'en-US' : 'zh-CN')}
              aria-label={t('app.locale.switchAria')}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--mac-text-primary)] hover:border-[var(--p-c)]/50 transition-colors cursor-pointer"
            >
              <Globe className="w-3.5 h-3.5 text-[var(--mac-text-secondary)]" />
              <span>{locale === 'zh-CN' ? 'EN' : '中文'}</span>
            </button>
            <button
              type="button"
              onClick={cycleTheme}
              aria-label={t('app.theme.switchAria')}
              title={t(`app.theme.${theme}`)}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--mac-text-primary)] hover:border-[var(--p-c)]/50 transition-colors cursor-pointer"
            >
              <ThemeIcon className="w-3.5 h-3.5 text-[var(--mac-text-secondary)]" />
              <span className="hidden sm:inline">{t(`app.theme.${theme}`)}</span>
            </button>
          </div>
        </header>

        {/* Scrollable Stage */}
        <main className="flex-1 min-h-0 overflow-y-auto mac-scrollbar p-4 sm:p-6">
          <div className="max-w-7xl mx-auto space-y-5">{children}</div>
        </main>
      </div>
    </div>
  );
};
