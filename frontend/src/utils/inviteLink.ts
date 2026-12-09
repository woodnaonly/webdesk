/**
 * Invite code normalization & URL query parameter (`?invite=XXXX`) helpers.
 */

export function normalizeInviteCode(raw: string): string {
  return raw.trim().replace(/\s+/g, '').toUpperCase();
}

export function extractInviteCodeFromSearch(search: string): string | null {
  const params = new URLSearchParams(search);
  const raw = params.get('invite');
  if (!raw) return null;
  const normalized = normalizeInviteCode(raw);
  return normalized.length > 0 ? normalized : null;
}

export function stripInviteParamFromCurrentUrl(): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('invite')) return;
    url.searchParams.delete('invite');
    const nextUrl = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState(window.history.state, '', nextUrl);
  } catch {
    // Ignore malformed history/location in non-standard environments
  }
}
