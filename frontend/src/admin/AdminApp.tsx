import type React from 'react';
import { Suspense, useEffect } from 'react';
import { Loader2 } from 'lucide-react';
import { ToastContainer } from '@/components/desktop/ToastContainer';
import { lazyWithRetry } from '@/components/error-boundary/ModalErrorBoundary';
import { AdminErrorBoundary } from './components/AdminErrorBoundary.tsx';
import { AdminLayout } from './components/AdminLayout.tsx';
import { AdminLoginPage } from './components/AdminLoginPage.tsx';
import { useAdminI18n } from './i18n/index.ts';
import { type AdminRouteId, useAdminRoute } from './router.ts';
import { useAdminAuthStore, wireAdminSessionHandlers } from './store/useAdminAuthStore.ts';
import { subscribeAdminThemeSystemChanges } from './store/useAdminThemeStore.ts';

const OverviewPage = lazyWithRetry(() =>
  import('./pages/OverviewPage.tsx').then((m) => ({ default: m.OverviewPage })),
);
const UsersPage = lazyWithRetry(() =>
  import('./pages/UsersPage.tsx').then((m) => ({ default: m.UsersPage })),
);
const SessionsPage = lazyWithRetry(() =>
  import('./pages/SessionsPage.tsx').then((m) => ({ default: m.SessionsPage })),
);
const InvitesPage = lazyWithRetry(() =>
  import('./pages/InvitesPage.tsx').then((m) => ({ default: m.InvitesPage })),
);
const ContentPage = lazyWithRetry(() =>
  import('./pages/ContentPage.tsx').then((m) => ({ default: m.ContentPage })),
);
const StoragePage = lazyWithRetry(() =>
  import('./pages/StoragePage.tsx').then((m) => ({ default: m.StoragePage })),
);
const SystemPage = lazyWithRetry(() =>
  import('./pages/SystemPage.tsx').then((m) => ({ default: m.SystemPage })),
);
const AuditLogPage = lazyWithRetry(() =>
  import('./pages/AuditLogPage.tsx').then((m) => ({ default: m.AuditLogPage })),
);

const PageFallback: React.FC = () => {
  const { t } = useAdminI18n();
  return (
    <div className="admin-card p-12 flex items-center justify-center gap-2 text-xs text-[var(--mac-text-secondary)]">
      <Loader2 className="w-4 h-4 animate-spin text-[var(--p-c)]" />
      <span>{t('app.loading')}</span>
    </div>
  );
};

export const AdminApp: React.FC = () => {
  const status = useAdminAuthStore((s) => s.status);
  const { route, searchParams, navigate } = useAdminRoute();

  useEffect(() => {
    wireAdminSessionHandlers();
    void useAdminAuthStore.getState().checkAuth();
    return subscribeAdminThemeSystemChanges();
  }, []);

  const handleNavigate = (nextRoute: AdminRouteId, query?: Record<string, string | undefined>) => {
    navigate(nextRoute, query);
  };

  const renderPage = () => {
    switch (route) {
      case 'overview':
        return <OverviewPage onNavigate={handleNavigate} />;
      case 'users':
        return (
          <UsersPage
            initialQuery={searchParams.get('q') ?? ''}
            onInspectSessions={(userId) => handleNavigate('sessions', { userId })}
          />
        );
      case 'sessions':
        return <SessionsPage initialUserId={searchParams.get('userId') ?? ''} />;
      case 'invites':
        return <InvitesPage onNavigate={handleNavigate} />;
      case 'content':
        return <ContentPage />;
      case 'storage':
        return <StoragePage />;
      case 'system':
        return <SystemPage onNavigate={handleNavigate} />;
      case 'audit':
        return <AuditLogPage />;
      default:
        return <OverviewPage onNavigate={handleNavigate} />;
    }
  };

  return (
    <AdminErrorBoundary>
      {status === 'authenticated' ? (
        <AdminLayout route={route} onNavigate={(next) => handleNavigate(next)}>
          <Suspense fallback={<PageFallback />}>{renderPage()}</Suspense>
        </AdminLayout>
      ) : (
        <AdminLoginPage />
      )}
      <ToastContainer />
    </AdminErrorBoundary>
  );
};

export default AdminApp;
