/**
 * Zero-DOM, dependency-injectable MV3 Service Worker event handlers.
 * Keeps `service-worker.ts` thin while enabling deterministic unit testing of:
 * - context menu bookmarking (page & link targets, selection text, favicon fallback)
 * - non-HTTP(S) / invalid URL interception with error feedback
 * - bilingual (zh-CN / en-US) context menus with locale-aware signature dedup
 * - concurrent rebuild serialization, strict sequential child ordering per parent,
 *   partial-failure menu preservation, and cold-wakeup / lifecycle dedup
 * - storage.onChanged pending-queue badge synchronization & feedback timer cancellation
 * - `FLUSH_CLOUD_SYNC` runtime message relay with fail-closed sender check, live storage token
 *   lookup, 1MB cap, 12s timeout protection, and `{ ok, status, version, updatedAt }` response
 */
import {
  ACTION_FEEDBACK_BADGE_DURATION_MS,
  ACTION_FEEDBACK_BADGE_STALE_MS,
  chromeStorageLocalGet,
  chromeStorageLocalGetDetailed,
  chromeStorageSessionGetDetailed,
  clearActionFeedbackBadgeTimestamp,
  getActionFeedbackBadgeTimestamp,
  getChromeGlobal,
  isChromeStorageSessionAvailable,
  readActionBadgeTextSafe,
  recordActionFeedbackBadgeTimestamp,
  setActionBadgeSafe,
} from '@webdesk/shared/chrome';
import {
  API_BASE_PATH,
  type AppLocale,
  DEFAULT_OFFICIAL_SERVER_URL,
  EXTENSION_RUNTIME_MESSAGES,
  EXTENSION_STORAGE_KEYS,
  isApiSuccessEnvelope,
  normalizeAppLocale,
  normalizeExtensionAuthStorageMode,
  normalizeExtensionContextMenuEnabled,
  QUOTA_LIMITS,
} from '@webdesk/shared/contracts';
import { pickFallbackColor } from '@webdesk/shared/palette';
import {
  enqueuePendingBookmark,
  type PendingExtensionBookmark,
} from '@webdesk/shared/pending-queue';
import { normalizeServerBaseUrl } from '@webdesk/shared/url';
import {
  buildContextMenuDefinitions,
  type ContextMenuItemDefinition,
  clearPersistedContextMenuSignature,
  computeContextMenuPagesSignature,
  extractValidMetaPages,
  getPersistedContextMenuSignature,
  parseContextMenuClickTarget,
  setPersistedContextMenuSignature,
} from '../shared/swContextMenus.ts';
import {
  createExtensionBookmarkId,
  openOrFocusWebDeskTab,
  syncPendingQueueActionBadge,
} from '../shared/tabFocus.ts';
import {
  deriveLinkFallbackTitle,
  extractWebHostname,
  sanitizeBookmarkFaviconUrl,
  validateAndNormalizeWebUrl,
} from '../shared/urlUtils.ts';

export const COMMAND_OPEN_WEBDESK = 'open-webdesk';
export const SW_FLUSH_TIMEOUT_MS = 12_000;
export { ACTION_FEEDBACK_BADGE_DURATION_MS, EXTENSION_RUNTIME_MESSAGES };

const MAX_SW_FLUSH_BODY_BYTES = QUOTA_LIMITS.JSON_BODY_LIMIT_BYTES;

export interface SwContextMenuClickInfo {
  menuItemId: string | number;
  linkUrl?: string;
  pageUrl?: string;
  selectionText?: string;
}

export interface SwContextMenuTab {
  url?: string;
  title?: string;
  favIconUrl?: string;
}

export interface SwStorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}

export interface SwRuntimeMessageSender {
  id?: string;
  url?: string;
  origin?: string;
}

export interface FlushCloudSyncPayload {
  url?: unknown;
  headers?: unknown;
  body?: unknown;
  token?: unknown;
}

export interface FlushCloudSyncMessage extends FlushCloudSyncPayload {
  type: typeof EXTENSION_RUNTIME_MESSAGES.FLUSH_CLOUD_SYNC;
  payload?: FlushCloudSyncPayload;
}

export interface FlushCloudSyncOutcome {
  ok: boolean;
  status?: number;
  version?: number;
  updatedAt?: string;
  reason?:
    | 'ignored'
    | 'unauthorized-sender'
    | 'unauthorized'
    | 'invalid-url'
    | 'origin-mismatch'
    | 'invalid-path'
    | 'invalid-body'
    | 'fetch-unavailable'
    | 'http-error'
    | 'timeout'
    | 'network-error';
}

export interface SwFetchResponseLike {
  ok: boolean;
  status: number;
  json?: () => Promise<unknown>;
}

export type SwFetchLike = (
  input: string,
  init: {
    method: 'PUT';
    headers: Record<string, string>;
    body: string;
    credentials: 'omit';
    signal?: AbortSignal;
  },
) => Promise<SwFetchResponseLike>;

export interface ServiceWorkerControllerDeps {
  setBadgeFeedback?: (text: string, color: string) => void;
  readBadgeText?: () => Promise<string | null>;
  recordFeedbackTimestamp?: (tsMs: number) => Promise<void> | void;
  getFeedbackTimestamp?: () => Promise<number | null>;
  clearFeedbackTimestamp?: () => Promise<void> | void;
  removeAllContextMenus?: () => Promise<void>;
  createContextMenuItem?: (def: ContextMenuItemDefinition) => Promise<boolean> | Promise<void>;
  hasContextMenusCreate?: () => boolean;
  readStoredMeta?: () => Promise<unknown>;
  readStoredLocale?: () => Promise<AppLocale | string | null | undefined>;
  readStoredContextMenuEnabled?: () => Promise<unknown>;
  readStoredServerUrl?: () => Promise<string>;
  readStoredAuthToken?: () => Promise<string | null>;
  getRuntimeId?: () => string | null;
  fetchFn?: SwFetchLike;
  flushTimeoutMs?: number;
  getPersistedMenuSignature?: () => Promise<string | null>;
  setPersistedMenuSignature?: (sig: string) => Promise<void>;
  clearPersistedMenuSignature?: () => Promise<void>;
  enqueueBookmark?: (entry: PendingExtensionBookmark) => Promise<void>;
  syncPendingBadge?: () => Promise<unknown>;
  openOrFocusWebDesk?: () => Promise<unknown>;
  createBookmarkId?: () => string;
  now?: () => number;
  scheduleTimeout?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cancelTimeout?: (id: ReturnType<typeof setTimeout>) => void;
}

export interface ContextMenuClickOutcome {
  ok: boolean;
  reason?: 'ignored' | 'invalid-url' | 'empty-selection' | 'storage-error';
  entry?: PendingExtensionBookmark;
}

export interface ContextMenuRebuildOutcome {
  rebuilt: boolean;
  signature: string;
  itemCount: number;
}

export interface StorageChangedOutcome {
  ignored: boolean;
  rebuiltMenu: boolean;
  syncedBadge: boolean;
  clearedFeedbackTimer: boolean;
}

interface RebuildContextMenuInternalOptions {
  explicitLocale?: AppLocale;
  explicitEnabled?: boolean;
  respectWakeupRebuild?: boolean;
}

export function isFlushCloudSyncMessage(message: unknown): message is FlushCloudSyncMessage {
  return (
    Boolean(message) &&
    typeof message === 'object' &&
    !Array.isArray(message) &&
    (message as { type?: unknown }).type === EXTENSION_RUNTIME_MESSAGES.FLUSH_CLOUD_SYNC
  );
}

function defaultSetBadgeFeedback(text: string, color: string): void {
  setActionBadgeSafe(text, color);
}

export function isIgnorableDuplicateMenuError(message: string | undefined): boolean {
  return typeof message === 'string' && /(?:duplicate\s+id|already\s+exists)/i.test(message);
}

export function defaultCreateContextMenuItem(def: ContextMenuItemDefinition): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.contextMenus?.create) {
      resolve(false);
      return;
    }
    try {
      chrome.contextMenus.create(
        {
          id: def.id,
          parentId: def.parentId,
          title: def.title,
          type: def.type,
          contexts: def.contexts,
        },
        () => {
          const lastErr = chrome.runtime?.lastError;
          if (!lastErr) {
            resolve(true);
            return;
          }
          // Treat duplicate-id races as ignorable while surfacing real creation failures
          resolve(isIgnorableDuplicateMenuError(lastErr.message));
        },
      );
    } catch {
      resolve(false);
    }
  });
}

function defaultRemoveAllContextMenus(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.contextMenus?.removeAll) {
      resolve();
      return;
    }
    try {
      chrome.contextMenus.removeAll(() => {
        void chrome.runtime?.lastError;
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

async function defaultReadStoredLocale(): Promise<AppLocale> {
  const stored = await chromeStorageLocalGet([EXTENSION_STORAGE_KEYS.LOCALE]);
  const raw = stored[EXTENSION_STORAGE_KEYS.LOCALE];
  if (typeof raw === 'string' && raw.trim()) {
    return normalizeAppLocale(raw);
  }
  try {
    const api = getChromeGlobal<{ i18n?: { getUILanguage?: () => string } }>();
    const uiLang = api?.i18n?.getUILanguage?.();
    if (typeof uiLang === 'string' && uiLang.trim()) {
      return normalizeAppLocale(uiLang);
    }
  } catch {
    // Ignore i18n API errors
  }
  return 'zh-CN';
}

function sanitizeBearerToken(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let clean = raw.trim();
  if (!clean || /[\r\n]/.test(clean)) return null;
  if (/^Bearer\s+/i.test(clean)) {
    clean = clean.replace(/^Bearer\s+/i, '').trim();
  }
  return clean && !/[\r\n]/.test(clean) ? clean : null;
}

function extractFallbackMessageToken(rawHeaders: unknown, rawToken: unknown): string | null {
  const directToken = sanitizeBearerToken(rawToken);
  if (directToken) return directToken;

  if (rawHeaders && typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)) {
    for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) {
      if (k.trim().toLowerCase() === 'authorization') {
        const headerToken = sanitizeBearerToken(v);
        if (headerToken) return headerToken;
      }
    }
  }
  return null;
}

function buildSafeSyncHeaders(rawHeaders: unknown, authToken: string): Record<string, string> {
  const safeHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${authToken}`,
  };

  if (rawHeaders && typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)) {
    for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) {
      if (typeof v !== 'string') continue;
      const cleanVal = v.trim();
      if (!cleanVal || /[\r\n]/.test(cleanVal)) continue;
      if (k.trim().toLowerCase() === 'content-type') {
        safeHeaders['Content-Type'] = cleanVal;
      }
    }
  }

  return safeHeaders;
}

async function readAuthoritativeChromeAuthToken(): Promise<{
  authoritative: boolean;
  token: string | null;
}> {
  const api = getChromeGlobal();
  if (!api?.storage?.local?.get) {
    return { authoritative: false, token: null };
  }

  const localRes = await chromeStorageLocalGetDetailed([
    EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE,
    EXTENSION_STORAGE_KEYS.AUTH_TOKEN,
  ]);
  if (localRes.hasError) {
    return { authoritative: false, token: null };
  }

  const mode = normalizeExtensionAuthStorageMode(
    localRes.data[EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE],
  );
  if (mode === 'session') {
    if (!isChromeStorageSessionAvailable()) {
      return { authoritative: true, token: null };
    }
    const sessionRes = await chromeStorageSessionGetDetailed([EXTENSION_STORAGE_KEYS.AUTH_TOKEN]);
    if (sessionRes.hasError) {
      return { authoritative: false, token: null };
    }
    return {
      authoritative: true,
      token: sanitizeBearerToken(sessionRes.data[EXTENSION_STORAGE_KEYS.AUTH_TOKEN]),
    };
  }

  return {
    authoritative: true,
    token: sanitizeBearerToken(localRes.data[EXTENSION_STORAGE_KEYS.AUTH_TOKEN]),
  };
}

function serializeFlushBody(rawBody: unknown): string | null {
  if (typeof rawBody === 'string') {
    if (!rawBody.trim()) return null;
    const byteLength =
      typeof TextEncoder !== 'undefined'
        ? new TextEncoder().encode(rawBody).length
        : rawBody.length * 2;
    return byteLength <= MAX_SW_FLUSH_BODY_BYTES ? rawBody : null;
  }
  if (rawBody && typeof rawBody === 'object') {
    try {
      const serialized = JSON.stringify(rawBody);
      if (!serialized) return null;
      const byteLength =
        typeof TextEncoder !== 'undefined'
          ? new TextEncoder().encode(serialized).length
          : serialized.length * 2;
      return byteLength <= MAX_SW_FLUSH_BODY_BYTES ? serialized : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function createServiceWorkerController(deps: ServiceWorkerControllerDeps = {}) {
  const setBadgeFeedback = deps.setBadgeFeedback ?? defaultSetBadgeFeedback;
  const readBadgeText = deps.readBadgeText ?? readActionBadgeTextSafe;
  const recordFeedbackTimestamp =
    deps.recordFeedbackTimestamp ?? recordActionFeedbackBadgeTimestamp;
  const getFeedbackTimestamp = deps.getFeedbackTimestamp ?? getActionFeedbackBadgeTimestamp;
  const clearFeedbackTimestamp = deps.clearFeedbackTimestamp ?? clearActionFeedbackBadgeTimestamp;
  const removeAllContextMenus = deps.removeAllContextMenus ?? defaultRemoveAllContextMenus;
  const createContextMenuItem = deps.createContextMenuItem ?? defaultCreateContextMenuItem;
  const hasContextMenusCreate =
    deps.hasContextMenusCreate ??
    (() => typeof chrome !== 'undefined' && typeof chrome.contextMenus?.create === 'function');
  const readStoredMeta =
    deps.readStoredMeta ??
    (async () => {
      const stored = await chromeStorageLocalGet([EXTENSION_STORAGE_KEYS.META]);
      return stored[EXTENSION_STORAGE_KEYS.META];
    });
  const readStoredLocale = deps.readStoredLocale ?? defaultReadStoredLocale;
  const readStoredContextMenuEnabled =
    deps.readStoredContextMenuEnabled ??
    (async () => {
      const stored = await chromeStorageLocalGet([EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED]);
      return normalizeExtensionContextMenuEnabled(
        stored[EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED],
      );
    });
  const readStoredServerUrl =
    deps.readStoredServerUrl ??
    (async () => {
      const stored = await chromeStorageLocalGet([EXTENSION_STORAGE_KEYS.SERVER_URL]);
      const raw = stored[EXTENSION_STORAGE_KEYS.SERVER_URL];
      const normalized = typeof raw === 'string' ? normalizeServerBaseUrl(raw) : '';
      return normalized || DEFAULT_OFFICIAL_SERVER_URL;
    });
  const getRuntimeId =
    deps.getRuntimeId ??
    (() =>
      typeof chrome !== 'undefined' && typeof chrome.runtime?.id === 'string'
        ? chrome.runtime.id
        : null);
  const fetchFn: SwFetchLike | null =
    deps.fetchFn ?? (typeof fetch === 'function' ? (input, init) => fetch(input, init) : null);
  const flushTimeoutMs = deps.flushTimeoutMs ?? SW_FLUSH_TIMEOUT_MS;
  const getPersistedMenuSignature =
    deps.getPersistedMenuSignature ?? getPersistedContextMenuSignature;
  const setPersistedMenuSignature =
    deps.setPersistedMenuSignature ?? setPersistedContextMenuSignature;
  const clearPersistedMenuSignature =
    deps.clearPersistedMenuSignature ?? clearPersistedContextMenuSignature;
  const enqueueBookmark =
    deps.enqueueBookmark ??
    ((entry: PendingExtensionBookmark) =>
      enqueuePendingBookmark(entry, QUOTA_LIMITS.MAX_PENDING_BOOKMARKS));
  const syncPendingBadge = deps.syncPendingBadge ?? syncPendingQueueActionBadge;
  const openOrFocusWebDesk = deps.openOrFocusWebDesk ?? openOrFocusWebDeskTab;
  const createBookmarkId = deps.createBookmarkId ?? createExtensionBookmarkId;
  const now = deps.now ?? (() => Date.now());
  const scheduleTimeout = deps.scheduleTimeout ?? ((cb, ms) => setTimeout(cb, ms));
  const cancelTimeout = deps.cancelTimeout ?? ((id) => clearTimeout(id));

  let badgeClearTimer: ReturnType<typeof setTimeout> | null = null;
  let activeFeedbackKind: 'success' | 'error' | null = null;
  let lastAppliedMenuSignature: string | null = null;
  let lifecycleInitSeen = false;
  let wakeupRebuiltSignature: string | null = null;
  let menuRebuildChain: Promise<ContextMenuRebuildOutcome> = Promise.resolve({
    rebuilt: false,
    signature: '',
    itemCount: 0,
  });

  function notifyActionFeedback(ok: boolean): void {
    try {
      setBadgeFeedback(ok ? '✓' : '!', ok ? '#10B981' : '#EF4444');
      activeFeedbackKind = ok ? 'success' : 'error';
      void Promise.resolve(recordFeedbackTimestamp(now())).catch(() => {});
      if (badgeClearTimer !== null) {
        cancelTimeout(badgeClearTimer);
      }
      badgeClearTimer = scheduleTimeout(() => {
        badgeClearTimer = null;
        activeFeedbackKind = null;
        void Promise.resolve(clearFeedbackTimestamp()).catch(() => {});
        void syncPendingBadge();
      }, ACTION_FEEDBACK_BADGE_DURATION_MS);
    } catch {
      // Ignore action badge errors
    }
  }

  async function createSingleMenuItemSafe(def: ContextMenuItemDefinition): Promise<boolean> {
    try {
      const outcome = await createContextMenuItem(def);
      return outcome !== false;
    } catch {
      return false;
    }
  }

  function rebuildContextMenusFromMetaInternal(
    rawMeta: unknown,
    force = false,
    options?: RebuildContextMenuInternalOptions,
  ): Promise<ContextMenuRebuildOutcome> {
    const nextTask = async (): Promise<ContextMenuRebuildOutcome> => {
      if (!hasContextMenusCreate()) {
        return { rebuilt: false, signature: '', itemCount: 0 };
      }

      const enabled =
        options?.explicitEnabled !== undefined
          ? normalizeExtensionContextMenuEnabled(options.explicitEnabled)
          : normalizeExtensionContextMenuEnabled(await readStoredContextMenuEnabled());
      const resolvedLocale = enabled
        ? options?.explicitLocale
          ? normalizeAppLocale(options.explicitLocale)
          : normalizeAppLocale(await readStoredLocale())
        : 'zh-CN';
      const pages = enabled ? extractValidMetaPages(rawMeta, resolvedLocale) : [];
      const signature = computeContextMenuPagesSignature(pages, resolvedLocale, enabled);

      if (
        options?.respectWakeupRebuild &&
        wakeupRebuiltSignature !== null &&
        wakeupRebuiltSignature === signature &&
        lastAppliedMenuSignature === signature
      ) {
        return { rebuilt: false, signature, itemCount: 0 };
      }

      if (!force) {
        if (lastAppliedMenuSignature === null) {
          lastAppliedMenuSignature = await getPersistedMenuSignature();
        }
        if (signature === lastAppliedMenuSignature) {
          return { rebuilt: false, signature, itemCount: 0 };
        }
      }

      await removeAllContextMenus();
      if (!enabled) {
        lastAppliedMenuSignature = signature;
        await setPersistedMenuSignature(signature);
        return { rebuilt: true, signature, itemCount: 0 };
      }
      const definitions = buildContextMenuDefinitions(pages, resolvedLocale);

      let allSucceeded = true;
      let createdCount = 0;

      // Phase 1: create top-level roots in deterministic declaration order.
      const rootItems = definitions.filter((def) => !def.parentId);
      const succeededIds = new Set<string>();
      const processedIds = new Set<string>();

      for (const rootDef of rootItems) {
        const ok = await createSingleMenuItemSafe(rootDef);
        processedIds.add(rootDef.id);
        if (ok) {
          createdCount += 1;
          succeededIds.add(rootDef.id);
        } else {
          allSucceeded = false;
        }
      }

      // Phase 2+: create nested children wave-by-wave (supports both 2-level page/Dock submenus
      // and 3-level page -> folder submenus) strictly sequentially within each parent to guarantee
      // deterministic display ordering across Chrome, Edge, and Firefox, while running disjoint
      // parent groups concurrently.
      let remaining = definitions.filter((def) => Boolean(def.parentId));
      while (remaining.length > 0) {
        const currentWave: ContextMenuItemDefinition[] = [];
        const nextRemaining: ContextMenuItemDefinition[] = [];
        for (const def of remaining) {
          if (def.parentId && processedIds.has(def.parentId)) {
            currentWave.push(def);
          } else {
            nextRemaining.push(def);
          }
        }

        if (currentWave.length === 0) {
          allSucceeded = false;
          break;
        }

        const childrenByParent = new Map<string, ContextMenuItemDefinition[]>();
        for (const def of currentWave) {
          if (!def.parentId) continue;
          const group = childrenByParent.get(def.parentId);
          if (group) {
            group.push(def);
          } else {
            childrenByParent.set(def.parentId, [def]);
          }
        }

        const parentEntries = Array.from(childrenByParent.entries());
        const groupOutcomes = await Promise.all(
          parentEntries.map(async ([parentId, children]) => {
            if (!succeededIds.has(parentId)) {
              for (const childDef of children) {
                processedIds.add(childDef.id);
              }
              return { groupAllOk: false, groupCreated: 0 };
            }
            let groupAllOk = true;
            let groupCreated = 0;
            for (const childDef of children) {
              const ok = await createSingleMenuItemSafe(childDef);
              processedIds.add(childDef.id);
              if (ok) {
                groupCreated += 1;
                succeededIds.add(childDef.id);
              } else {
                groupAllOk = false;
              }
            }
            return { groupAllOk, groupCreated };
          }),
        );

        for (const outcome of groupOutcomes) {
          createdCount += outcome.groupCreated;
          if (!outcome.groupAllOk) {
            allSucceeded = false;
          }
        }

        remaining = nextRemaining;
      }

      if (!allSucceeded) {
        // Degrade gracefully: keep already-created menus intact instead of wiping everything
        // with removeAllContextMenus(), and clear persisted signature so next wakeup self-heals.
        lastAppliedMenuSignature = null;
        wakeupRebuiltSignature = null;
        await clearPersistedMenuSignature();
        return { rebuilt: false, signature, itemCount: createdCount };
      }

      lastAppliedMenuSignature = signature;
      await setPersistedMenuSignature(signature);
      return { rebuilt: true, signature, itemCount: definitions.length };
    };

    const nextPromise = menuRebuildChain.then(nextTask, nextTask);
    menuRebuildChain = nextPromise;
    return nextPromise;
  }

  function rebuildContextMenusFromMeta(
    rawMeta: unknown,
    force = false,
    explicitLocale?: AppLocale,
    explicitEnabled?: boolean,
  ): Promise<ContextMenuRebuildOutcome> {
    return rebuildContextMenusFromMetaInternal(rawMeta, force, {
      explicitLocale,
      explicitEnabled,
    });
  }

  async function refreshContextMenusFromStorage(
    force = false,
    options?: RebuildContextMenuInternalOptions,
  ): Promise<ContextMenuRebuildOutcome> {
    const rawMeta = await readStoredMeta();
    return rebuildContextMenusFromMetaInternal(rawMeta, force, options);
  }

  async function ensureContextMenusOnWakeup(): Promise<ContextMenuRebuildOutcome | null> {
    if (lifecycleInitSeen) {
      return null;
    }
    const persisted = await getPersistedMenuSignature();
    if (persisted !== null) {
      lastAppliedMenuSignature = persisted;
      return null;
    }
    if (lifecycleInitSeen) {
      return null;
    }
    const outcome = await refreshContextMenusFromStorage(false);
    if (outcome.rebuilt) {
      wakeupRebuiltSignature = outcome.signature;
    }
    return outcome;
  }

  async function handleLifecycleInit(): Promise<void> {
    lifecycleInitSeen = true;
    await Promise.all([
      Promise.resolve(syncPendingBadge()).catch(() => undefined),
      refreshContextMenusFromStorage(true, { respectWakeupRebuild: true }).catch(() => undefined),
    ]);
  }

  async function handleStorageChanged(
    changes: Record<string, SwStorageChange>,
    areaName: string,
  ): Promise<StorageChangedOutcome> {
    if (areaName !== 'local') {
      return {
        ignored: true,
        rebuiltMenu: false,
        syncedBadge: false,
        clearedFeedbackTimer: false,
      };
    }

    let rebuiltMenu = false;
    const metaChanged = EXTENSION_STORAGE_KEYS.META in changes;
    const localeChanged = EXTENSION_STORAGE_KEYS.LOCALE in changes;
    const contextMenuEnabledChanged = EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED in changes;
    if (metaChanged || localeChanged || contextMenuEnabledChanged) {
      const explicitEnabled = contextMenuEnabledChanged
        ? normalizeExtensionContextMenuEnabled(
            changes[EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED]?.newValue,
          )
        : undefined;
      const nextMeta =
        explicitEnabled === false
          ? undefined
          : metaChanged
            ? changes[EXTENSION_STORAGE_KEYS.META]?.newValue
            : await readStoredMeta();
      const rawLocale = localeChanged
        ? changes[EXTENSION_STORAGE_KEYS.LOCALE]?.newValue
        : undefined;
      const explicitLocale =
        typeof rawLocale === 'string' && rawLocale.trim()
          ? normalizeAppLocale(rawLocale)
          : undefined;
      const rebuildRes = await rebuildContextMenusFromMeta(
        nextMeta,
        false,
        explicitLocale,
        explicitEnabled,
      );
      rebuiltMenu = rebuildRes.rebuilt;
    }

    const pendingPrefix = EXTENSION_STORAGE_KEYS.PENDING_ADD_PREFIX;
    let hasPendingMutation = false;
    let hasPendingRemoval = false;

    for (const [key, change] of Object.entries(changes)) {
      if (key.startsWith(pendingPrefix) || key === EXTENSION_STORAGE_KEYS.PENDING_ADDS) {
        hasPendingMutation = true;
        if (change?.newValue === undefined) {
          hasPendingRemoval = true;
        }
      }
    }

    let syncedBadge = false;
    let clearedFeedbackTimer = false;
    if (hasPendingMutation) {
      const hasActiveSuccessFeedbackTimer =
        badgeClearTimer !== null && activeFeedbackKind === 'success';
      if (hasPendingRemoval && badgeClearTimer !== null && !hasActiveSuccessFeedbackTimer) {
        cancelTimeout(badgeClearTimer);
        badgeClearTimer = null;
        activeFeedbackKind = null;
        clearedFeedbackTimer = true;
        void Promise.resolve(clearFeedbackTimestamp()).catch(() => {});
      }
      if (badgeClearTimer === null) {
        let preserveActiveSuccessBadge = false;
        if (hasPendingRemoval) {
          const [currentBadge, feedbackTs] = await Promise.all([
            Promise.resolve(readBadgeText()).catch(() => null),
            Promise.resolve(getFeedbackTimestamp()).catch(() => null),
          ]);
          if (currentBadge === '✓' && feedbackTs !== null) {
            const ageMs = now() - feedbackTs;
            if (ageMs >= 0 && ageMs < ACTION_FEEDBACK_BADGE_STALE_MS) {
              preserveActiveSuccessBadge = true;
            }
          }
        }
        if (!preserveActiveSuccessBadge) {
          await syncPendingBadge();
          syncedBadge = true;
        }
      }
    }

    return {
      ignored: false,
      rebuiltMenu,
      syncedBadge,
      clearedFeedbackTimer,
    };
  }

  async function handleContextMenuClick(
    info: SwContextMenuClickInfo,
    tab?: SwContextMenuTab,
  ): Promise<ContextMenuClickOutcome> {
    const actionTarget = parseContextMenuClickTarget(info.menuItemId);
    if (!actionTarget) {
      return { ok: false, reason: 'ignored' };
    }

    if (actionTarget.source === 'selection') {
      const selectionText = info.selectionText?.trim() ?? '';
      if (!selectionText) {
        notifyActionFeedback(false);
        return { ok: false, reason: 'empty-selection' };
      }

      const rawPageUrl = (info.pageUrl || tab?.url || '').trim();
      const validPageUrl = /^https?:\/\//i.test(rawPageUrl)
        ? (validateAndNormalizeWebUrl(rawPageUrl) ?? '')
        : '';
      const pageTitle = tab?.title?.trim() || '';
      const clippedContent = selectionText.slice(0, 10_000);

      const entry: PendingExtensionBookmark =
        actionTarget.targetType === 'todo'
          ? {
              id: createBookmarkId(),
              title: selectionText.slice(0, 120),
              url: validPageUrl,
              targetType: 'todo',
              content: clippedContent,
              createdAt: now(),
            }
          : {
              id: createBookmarkId(),
              title: (pageTitle || '网页剪藏').slice(0, 120),
              url: validPageUrl,
              targetType: 'note',
              content: clippedContent,
              createdAt: now(),
            };

      try {
        await enqueueBookmark(entry);
        notifyActionFeedback(true);
        return { ok: true, entry };
      } catch {
        notifyActionFeedback(false);
        return { ok: false, reason: 'storage-error', entry };
      }
    }

    const isLinkAction = actionTarget.source === 'link';
    const rawUrl = (isLinkAction ? info.linkUrl : info.pageUrl || tab?.url) ?? '';
    const validUrl = validateAndNormalizeWebUrl(rawUrl);

    if (!validUrl || !/^https?:\/\//i.test(rawUrl.trim())) {
      notifyActionFeedback(false);
      return { ok: false, reason: 'invalid-url' };
    }

    const hostname = extractWebHostname(validUrl);
    const selectedText = info.selectionText?.trim();
    const title = isLinkAction
      ? selectedText || deriveLinkFallbackTitle(validUrl)
      : selectedText || tab?.title?.trim() || hostname;

    const icon = sanitizeBookmarkFaviconUrl(!isLinkAction ? tab?.favIconUrl : undefined, validUrl);

    const entry: PendingExtensionBookmark = {
      id: createBookmarkId(),
      title,
      url: validUrl,
      icon: icon || undefined,
      bgColor: pickFallbackColor(title + validUrl),
      size: '1x1',
      targetType: actionTarget.targetType,
      targetPageId: actionTarget.targetPageId,
      targetFolderId: actionTarget.targetFolderId,
      createdAt: now(),
    };

    try {
      await enqueueBookmark(entry);
      notifyActionFeedback(true);
      return { ok: true, entry };
    } catch {
      notifyActionFeedback(false);
      return { ok: false, reason: 'storage-error', entry };
    }
  }

  async function handleCommand(command: string): Promise<boolean> {
    if (command !== COMMAND_OPEN_WEBDESK) {
      return false;
    }
    await openOrFocusWebDesk();
    return true;
  }

  async function resolveLiveFlushAuthToken(
    rawHeaders: unknown,
    rawToken: unknown,
  ): Promise<string | null> {
    if (deps.readStoredAuthToken) {
      return sanitizeBearerToken(await deps.readStoredAuthToken());
    }

    const storageAuth = await readAuthoritativeChromeAuthToken();
    if (storageAuth.authoritative) {
      return storageAuth.token;
    }

    // Only fall back to message payload token when chrome.storage is unavailable or transiently failed.
    return extractFallbackMessageToken(rawHeaders, rawToken);
  }

  /**
   * Relay final cloud config sync (`PUT /api/v1/config`) on behalf of a closing New Tab when the
   * payload exceeds the browser 64KB `fetch(..., { keepalive: true })` limit.
   * Strictly validates:
   * - Fail-closed sender identity (`ownRuntimeId && sender?.id === ownRuntimeId`)
   * - Target URL uses `http:` / `https:` with no embedded credentials, exact configured origin,
   *   and `{basePath}/api/v1/config` route
   * - Body size does not exceed backend `QUOTA_LIMITS.JSON_BODY_LIMIT_BYTES` (1MB)
   * - Authoritative live auth token from `chrome.storage` (never sends unauthenticated bare PUT)
   * - Bounded by 12s `AbortController` timeout and returns `{ ok, status, version, updatedAt }`
   */
  async function handleFlushCloudSyncMessage(
    message: unknown,
    sender?: SwRuntimeMessageSender,
  ): Promise<FlushCloudSyncOutcome> {
    if (!isFlushCloudSyncMessage(message)) {
      return { ok: false, reason: 'ignored' };
    }

    const ownRuntimeId = getRuntimeId();
    if (!ownRuntimeId || sender?.id !== ownRuntimeId) {
      return { ok: false, reason: 'unauthorized-sender' };
    }

    const source: FlushCloudSyncPayload =
      message.payload && typeof message.payload === 'object' ? message.payload : message;

    const rawUrl = typeof source.url === 'string' ? source.url.trim() : '';
    if (!rawUrl) {
      return { ok: false, reason: 'invalid-url' };
    }

    let targetUrl: URL;
    try {
      targetUrl = new URL(rawUrl);
    } catch {
      return { ok: false, reason: 'invalid-url' };
    }

    if (
      (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') ||
      targetUrl.username ||
      targetUrl.password
    ) {
      return { ok: false, reason: 'invalid-url' };
    }

    const storedServerRaw = await readStoredServerUrl();
    const configuredServer = normalizeServerBaseUrl(storedServerRaw) || DEFAULT_OFFICIAL_SERVER_URL;
    let configuredUrl: URL;
    try {
      configuredUrl = new URL(configuredServer);
    } catch {
      return { ok: false, reason: 'origin-mismatch' };
    }

    if (targetUrl.origin.toLowerCase() !== configuredUrl.origin.toLowerCase()) {
      return { ok: false, reason: 'origin-mismatch' };
    }

    const expectedBasePath = configuredUrl.pathname.replace(/\/+$/, '');
    const expectedPath = `${expectedBasePath}${API_BASE_PATH}/config`;
    const actualPath = targetUrl.pathname.replace(/\/+$/, '');
    if (actualPath !== expectedPath) {
      return { ok: false, reason: 'invalid-path' };
    }

    const serializedBody = serializeFlushBody(source.body);
    if (!serializedBody) {
      return { ok: false, reason: 'invalid-body' };
    }

    const activeToken = await resolveLiveFlushAuthToken(source.headers, source.token);
    if (!activeToken) {
      return { ok: false, reason: 'unauthorized' };
    }

    if (!fetchFn) {
      return { ok: false, reason: 'fetch-unavailable' };
    }

    const safeHeaders = buildSafeSyncHeaders(source.headers, activeToken);
    const abortController = typeof AbortController === 'function' ? new AbortController() : null;
    let timedOut = false;
    const timeoutId =
      abortController !== null
        ? scheduleTimeout(() => {
            timedOut = true;
            abortController.abort();
          }, flushTimeoutMs)
        : null;

    try {
      const response = await fetchFn(targetUrl.toString(), {
        method: 'PUT',
        headers: safeHeaders,
        body: serializedBody,
        credentials: 'omit',
        ...(abortController ? { signal: abortController.signal } : {}),
      });
      if (!response.ok) {
        return { ok: false, status: response.status, reason: 'http-error' };
      }

      let version: number | undefined;
      let updatedAt: string | undefined;
      if (typeof response.json === 'function') {
        try {
          const payload: unknown = await response.json();
          if (
            isApiSuccessEnvelope<{ version?: unknown; updatedAt?: unknown }>(payload) &&
            payload.data &&
            typeof payload.data === 'object'
          ) {
            if (typeof payload.data.version === 'number' && Number.isFinite(payload.data.version)) {
              version = payload.data.version;
            }
            if (typeof payload.data.updatedAt === 'string' && payload.data.updatedAt.trim()) {
              updatedAt = payload.data.updatedAt;
            }
          }
        } catch {
          // Tolerate non-JSON or empty 2xx response bodies
        }
      }

      return {
        ok: true,
        status: response.status,
        ...(version !== undefined ? { version } : {}),
        ...(updatedAt !== undefined ? { updatedAt } : {}),
      };
    } catch (err) {
      const isAbortErr =
        timedOut ||
        (Boolean(err) &&
          typeof err === 'object' &&
          ((err as { name?: unknown }).name === 'AbortError' ||
            (err as { name?: unknown }).name === 'TimeoutError'));
      return { ok: false, reason: isAbortErr ? 'timeout' : 'network-error' };
    } finally {
      if (timeoutId !== null) {
        cancelTimeout(timeoutId);
      }
    }
  }

  function hasActiveFeedbackTimer(): boolean {
    return badgeClearTimer !== null;
  }

  function dispose(): void {
    if (badgeClearTimer !== null) {
      cancelTimeout(badgeClearTimer);
      badgeClearTimer = null;
    }
    activeFeedbackKind = null;
  }

  return {
    notifyActionFeedback,
    rebuildContextMenusFromMeta,
    refreshContextMenusFromStorage,
    ensureContextMenusOnWakeup,
    handleLifecycleInit,
    handleStorageChanged,
    handleContextMenuClick,
    handleCommand,
    handleFlushCloudSyncMessage,
    hasActiveFeedbackTimer,
    dispose,
  };
}
