/**
 * Action Badge Sync & Timestamp-Guarded Transient Feedback Self-Heal.
 */

import { EXTENSION_STORAGE_KEYS } from '../constants.ts';
import {
  chromeStorageSessionGetDetailed,
  chromeStorageSessionRemoveAsync,
  chromeStorageSessionSetAsync,
  isChromeStorageSessionAvailable,
} from './storage.ts';
import { callChromeSafe, getChromeGlobal } from './types.ts';

export const PENDING_BADGE_BG_COLOR = '#3B82F6' as const;
export const ACTION_FEEDBACK_BADGE_DURATION_MS = 2500 as const;
export const ACTION_FEEDBACK_BADGE_STALE_MS = 3500 as const;

const TRANSIENT_FEEDBACK_BADGE_TEXTS = new Set(['✓', '!']);

export function formatPendingBadgeText(pendingCount: number): string {
  if (!Number.isFinite(pendingCount) || pendingCount <= 0) return '';
  return pendingCount > 99 ? '99+' : String(Math.floor(pendingCount));
}

export function isTransientFeedbackBadgeText(text: string | null | undefined): boolean {
  return typeof text === 'string' && TRANSIENT_FEEDBACK_BADGE_TEXTS.has(text);
}

export function readActionBadgeTextSafe(): Promise<string | null> {
  const api = getChromeGlobal();
  const actionApi = api?.action;
  const getFn = actionApi?.getBadgeText;
  if (typeof getFn !== 'function') return Promise.resolve(null);

  return callChromeSafe<string | null>(
    (cb) =>
      getFn.call(actionApi, {}, (text) => {
        cb(typeof text === 'string' ? text : '');
      }),
    null,
  ).then((text) => (typeof text === 'string' ? text : null));
}

export function setActionBadgeSafe(text: string, bgColor?: string): void {
  const api = getChromeGlobal();
  const actionApi = api?.action;
  if (!actionApi?.setBadgeText) return;

  try {
    if (bgColor && typeof actionApi.setBadgeBackgroundColor === 'function') {
      void callChromeSafe<void>(
        (cb) => actionApi.setBadgeBackgroundColor?.({ color: bgColor }, () => cb(undefined)),
        undefined,
      );
    }
    void callChromeSafe<void>(
      (cb) => actionApi.setBadgeText?.({ text }, () => cb(undefined)),
      undefined,
    );
  } catch {
    // Ignore action badge errors
  }
}

export async function recordActionFeedbackBadgeTimestamp(
  nowMs: number = Date.now(),
): Promise<void> {
  if (!isChromeStorageSessionAvailable()) return;
  const safeTs = Number.isFinite(nowMs) ? nowMs : Date.now();
  await chromeStorageSessionSetAsync({
    [EXTENSION_STORAGE_KEYS.FEEDBACK_BADGE_TS]: safeTs,
  }).catch(() => {});
}

export async function getActionFeedbackBadgeTimestamp(): Promise<number | null> {
  if (!isChromeStorageSessionAvailable()) return null;
  const res = await chromeStorageSessionGetDetailed([EXTENSION_STORAGE_KEYS.FEEDBACK_BADGE_TS]);
  if (res.hasError) return null;
  const raw = res.data[EXTENSION_STORAGE_KEYS.FEEDBACK_BADGE_TS];
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

export async function clearActionFeedbackBadgeTimestamp(): Promise<void> {
  if (!isChromeStorageSessionAvailable()) return;
  await chromeStorageSessionRemoveAsync(EXTENSION_STORAGE_KEYS.FEEDBACK_BADGE_TS).catch(() => {});
}

export interface ActionBadgeSyncResult {
  pendingCount: number;
  hasActiveTab: boolean;
  badgeText: string;
}

/**
 * Synchronize the browser toolbar badge given a known pending bookmark count and
 * whether an active WebDesk New Tab is open. Never clears a positive count unless
 * an active New Tab is open to consume it live.
 */
export function syncActionBadgeForCount(
  pendingCount: number,
  hasActiveTab = false,
): ActionBadgeSyncResult {
  const safeCount =
    Number.isFinite(pendingCount) && pendingCount > 0 ? Math.floor(pendingCount) : 0;
  if (safeCount <= 0) {
    setActionBadgeSafe('');
    return { pendingCount: 0, hasActiveTab: false, badgeText: '' };
  }
  if (hasActiveTab) {
    setActionBadgeSafe('');
    return { pendingCount: safeCount, hasActiveTab: true, badgeText: '' };
  }
  const badgeText = formatPendingBadgeText(safeCount);
  setActionBadgeSafe(badgeText, PENDING_BADGE_BG_COLOR);
  return { pendingCount: safeCount, hasActiveTab: false, badgeText };
}

export interface HealActionFeedbackBadgeOptions {
  getPendingCount: () => Promise<number>;
  hasActiveTab?: boolean | (() => Promise<boolean>);
  hasActiveFeedbackTimer?: () => boolean;
  now?: () => number;
  staleAfterMs?: number;
}

/**
 * Self-heal stale `'✓'` or `'!'` temporary action feedback badges left behind if the
 * MV3 Service Worker was suspended before the clear timer fired.
 *
 * Race protection:
 * 1. If `hasActiveFeedbackTimer()` is true, skips healing immediately.
 * 2. Reads `chrome.storage.session[webdesk_feedback_badge_ts]`; if a valid timestamp is
 *    newer than `staleAfterMs` (default 3500ms), preserves the active transient feedback.
 * 3. Only when expired (or no timestamp is recorded) clears the timestamp and reconciles
 *    the badge with the actual pending bookmark count (never clearing `remaining > 0`).
 */
export async function healStaleActionFeedbackBadgeCore(
  options: HealActionFeedbackBadgeOptions,
): Promise<boolean> {
  if (options.hasActiveFeedbackTimer?.()) {
    return false;
  }

  const currentBadge = await readActionBadgeTextSafe();
  if (!isTransientFeedbackBadgeText(currentBadge)) {
    return false;
  }

  if (options.hasActiveFeedbackTimer?.()) {
    return false;
  }

  const staleAfterMs =
    typeof options.staleAfterMs === 'number' && Number.isFinite(options.staleAfterMs)
      ? Math.max(0, options.staleAfterMs)
      : ACTION_FEEDBACK_BADGE_STALE_MS;
  const nowMs = options.now ? options.now() : Date.now();
  const feedbackTs = await getActionFeedbackBadgeTimestamp();

  if (feedbackTs !== null) {
    const ageMs = nowMs - feedbackTs;
    if (ageMs >= 0 && ageMs < staleAfterMs) {
      return false;
    }
  }

  // Re-check timer after async session read in case contextMenus.onClicked fired mid-flight
  if (options.hasActiveFeedbackTimer?.()) {
    return false;
  }

  await clearActionFeedbackBadgeTimestamp();
  const pendingCount = await options.getPendingCount();
  const activeTab =
    typeof options.hasActiveTab === 'function'
      ? await options.hasActiveTab()
      : Boolean(options.hasActiveTab);

  syncActionBadgeForCount(pendingCount, activeTab);
  return true;
}
