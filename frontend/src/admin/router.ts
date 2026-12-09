import { useCallback, useEffect, useState } from 'react';

export const ADMIN_ROUTES = [
  'overview',
  'users',
  'sessions',
  'invites',
  'content',
  'storage',
  'system',
  'audit',
] as const;

export type AdminRouteId = (typeof ADMIN_ROUTES)[number];

const ADMIN_ROUTE_SET = new Set<string>(ADMIN_ROUTES);

export interface AdminLocationState {
  route: AdminRouteId;
  search: string;
}

export function isAdminRouteId(value: string): value is AdminRouteId {
  return ADMIN_ROUTE_SET.has(value);
}

/**
 * Resolve a browser pathname under `/admin` (or `/admin.html`) into a canonical `AdminRouteId`.
 * Unknown segments safely fall back to `'overview'`.
 */
export function parseAdminRoute(pathname: string): AdminRouteId {
  const cleaned = pathname.split(/[?#]/, 1)[0]?.trim() ?? '';
  if (
    !cleaned ||
    cleaned === '/' ||
    cleaned === '/admin' ||
    cleaned === '/admin/' ||
    cleaned === '/admin.html'
  ) {
    return 'overview';
  }
  const stripped = cleaned.startsWith('/admin/')
    ? cleaned.slice('/admin/'.length)
    : cleaned.replace(/^\/+/, '');
  const firstSegment = stripped.split('/', 1)[0]?.toLowerCase() ?? '';
  return isAdminRouteId(firstSegment) ? firstSegment : 'overview';
}

export function buildAdminPath(
  route: AdminRouteId,
  query?: Record<string, string | undefined>,
): string {
  const base = route === 'overview' ? '/admin' : `/admin/${route}`;
  if (!query) return base;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== '') {
      params.set(k, v);
    }
  }
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

function readWindowLocationState(): AdminLocationState {
  if (typeof window === 'undefined') {
    return { route: 'overview', search: '' };
  }
  return {
    route: parseAdminRoute(window.location.pathname),
    search: window.location.search ?? '',
  };
}

export function useAdminRoute(): {
  route: AdminRouteId;
  search: string;
  searchParams: URLSearchParams;
  navigate: (nextRoute: AdminRouteId, query?: Record<string, string | undefined>) => void;
} {
  const [loc, setLoc] = useState<AdminLocationState>(readWindowLocationState);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      setLoc(readWindowLocationState());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback(
    (nextRoute: AdminRouteId, query?: Record<string, string | undefined>) => {
      const targetUrl = buildAdminPath(nextRoute, query);
      const qIdx = targetUrl.indexOf('?');
      const nextSearch = qIdx >= 0 ? targetUrl.slice(qIdx) : '';
      if (typeof window !== 'undefined' && typeof window.history?.pushState === 'function') {
        const currentUrl = `${window.location.pathname}${window.location.search}`;
        if (currentUrl !== targetUrl) {
          window.history.pushState({ adminRoute: nextRoute }, '', targetUrl);
        }
      }
      setLoc({ route: nextRoute, search: nextSearch });
    },
    [],
  );

  return {
    route: loc.route,
    search: loc.search,
    searchParams: new URLSearchParams(loc.search),
    navigate,
  };
}
