/**
 * Module-level document.title coordinator for PomodoroWidget instances.
 * Captures the real initial `document.title` before the first timer claims it,
 * prevents multiple Pomodoro widget cards from clobbering each other's title,
 * and restores the original title once the last running instance releases it.
 */
let originalDocumentTitle: string | null = null;
const activeTitleClaims = new Map<string, string>();

function getLatestClaimedTitle(): string | null {
  let latest: string | null = null;
  for (const title of activeTitleClaims.values()) {
    latest = title;
  }
  return latest;
}

export function claimPomodoroDocumentTitle(instanceId: string, prefixText: string): void {
  if (typeof document === 'undefined') return;
  if (originalDocumentTitle === null) {
    originalDocumentTitle = document.title;
  }
  const baseTitle = originalDocumentTitle || 'WebDesk';
  const nextTitle = `${prefixText} | ${baseTitle}`;
  activeTitleClaims.set(instanceId, nextTitle);
  if (document.title !== nextTitle) {
    document.title = nextTitle;
  }
}

export function releasePomodoroDocumentTitle(instanceId: string): void {
  if (typeof document === 'undefined') return;
  if (!activeTitleClaims.has(instanceId)) return;
  activeTitleClaims.delete(instanceId);

  const fallbackClaim = getLatestClaimedTitle();
  if (fallbackClaim !== null) {
    if (document.title !== fallbackClaim) {
      document.title = fallbackClaim;
    }
    return;
  }

  if (originalDocumentTitle !== null) {
    if (document.title !== originalDocumentTitle) {
      document.title = originalDocumentTitle;
    }
    originalDocumentTitle = null;
  }
}
