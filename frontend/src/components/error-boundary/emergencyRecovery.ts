import {
  EXTENSION_STORAGE_KEYS,
  IDB_ASSETS_DB_NAME,
  SESSION_PRIVACY_EXACT_KEYS,
  SESSION_PRIVACY_PREFIXES,
  WEB_STORAGE_KEYS,
} from '@webdesk/shared';
import {
  BOUND_USER_ID_STORAGE_KEY,
  CLOUD_DIRTY_USER_PREFIX,
  GUEST_CONFIG_STORAGE_KEY,
  USER_CONFIG_STORAGE_PREFIX,
  getConfigStorageKeyForUser,
  readPersistedBoundUserId,
} from '../../utils/accountStorage.ts';

const EMERGENCY_CLEAR_KEYS = [
  GUEST_CONFIG_STORAGE_KEY,
  BOUND_USER_ID_STORAGE_KEY,
  WEB_STORAGE_KEYS.CONFIG_META,
  WEB_STORAGE_KEYS.GUEST_DIRTY,
  WEB_STORAGE_KEYS.CLOUD_DIRTY,
  ...SESSION_PRIVACY_EXACT_KEYS,
  'webdesk_note_colors_v1',
  'webdesk_last_bing_rotate_date',
  WEB_STORAGE_KEYS.POTATO_DETECT,
  'webdesk_custom_css',
] as const;

function shouldPurgeEmergencyKey(key: string): boolean {
  if (SESSION_PRIVACY_PREFIXES.some((prefix) => key.startsWith(prefix))) {
    return true;
  }
  if ((SESSION_PRIVACY_EXACT_KEYS as readonly string[]).includes(key)) {
    return true;
  }
  return (
    key.startsWith(USER_CONFIG_STORAGE_PREFIX) ||
    key.startsWith(CLOUD_DIRTY_USER_PREFIX) ||
    key.startsWith(EXTENSION_STORAGE_KEYS.PENDING_ADD_PREFIX) ||
    key.startsWith('webdesk_custom_css')
  );
}

function triggerAsyncIdbAssetsDelete(): void {
  try {
    if (typeof indexedDB !== 'undefined' && typeof indexedDB.deleteDatabase === 'function') {
      indexedDB.deleteDatabase(IDB_ASSETS_DB_NAME);
    }
  } catch {
    // ignore IndexedDB delete errors during emergency recovery
  }
}

export function downloadEmergencyBackup(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const activeConfigKey = getConfigStorageKeyForUser(readPersistedBoundUserId());
    const rawConfig =
      window.localStorage.getItem(activeConfigKey) ??
      window.localStorage.getItem(GUEST_CONFIG_STORAGE_KEY);
    let payloadText: string;

    if (rawConfig) {
      try {
        const parsed: unknown = JSON.parse(rawConfig);
        payloadText = JSON.stringify(parsed, null, 2);
      } catch {
        payloadText = JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            note: 'Raw localStorage emergency dump (JSON parse fallback)',
            rawDesktopConfig: rawConfig,
          },
          null,
          2,
        );
      }
    } else {
      const snapshot: Record<string, string | null> = {};
      for (const key of EMERGENCY_CLEAR_KEYS) {
        snapshot[key] = window.localStorage.getItem(key);
      }
      payloadText = JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          localStorageSnapshot: snapshot,
        },
        null,
        2,
      );
    }

    const blob = new Blob([payloadText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().slice(0, 10);
    const link = document.createElement('a');
    link.href = url;
    link.download = `webdesk-emergency-backup-${stamp}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

export function clearLocalCacheAndReload(): void {
  if (typeof window === 'undefined') return;
  const scopedKeysToRemove: string[] = [];
  try {
    if (typeof document !== 'undefined') {
      document.getElementById('webdesk-custom-css')?.remove();
    }
    for (const key of EMERGENCY_CLEAR_KEYS) {
      window.localStorage.removeItem(key);
    }
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && shouldPurgeEmergencyKey(k)) {
        scopedKeysToRemove.push(k);
      }
    }
    for (const k of scopedKeysToRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // ignore storage errors
  }

  // Trigger asynchronous IndexedDB asset database cleanup (wallpapers & cached icons)
  triggerAsyncIdbAssetsDelete();

  try {
    const chromeCandidate = (
      globalThis as unknown as {
        chrome?: {
          storage?: {
            local?: {
              get?: (
                keys: null,
                cb?: (items: Record<string, unknown>) => void,
              ) => Promise<Record<string, unknown>> | undefined;
              remove?: (keys: string[], cb?: () => void) => Promise<void> | undefined;
            };
          };
        };
      }
    ).chrome;

    const removeFn = chromeCandidate?.storage?.local?.remove;
    if (typeof removeFn === 'function') {
      let reloaded = false;
      const finishReload = () => {
        if (reloaded) return;
        reloaded = true;
        window.location.reload();
      };

      const safetyTimer = window.setTimeout(finishReload, 300);
      const baseRemoveKeys = Array.from(
        new Set<string>([
          ...EMERGENCY_CLEAR_KEYS,
          ...scopedKeysToRemove,
          EXTENSION_STORAGE_KEYS.META,
          EXTENSION_STORAGE_KEYS.PENDING_ADDS,
        ]),
      );

      const invokeRemove = (keys: string[]) => {
        try {
          const maybePromise = chromeCandidate?.storage?.local?.remove?.(keys, () => {
            window.clearTimeout(safetyTimer);
            finishReload();
          });
          if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
            (maybePromise as Promise<void>).then(
              () => {
                window.clearTimeout(safetyTimer);
                finishReload();
              },
              () => {
                window.clearTimeout(safetyTimer);
                finishReload();
              },
            );
          }
        } catch {
          window.clearTimeout(safetyTimer);
          finishReload();
        }
      };

      const getFn = chromeCandidate?.storage?.local?.get;
      if (typeof getFn === 'function') {
        try {
          const handleItems = (items?: Record<string, unknown>) => {
            const extraKeys =
              items && typeof items === 'object'
                ? Object.keys(items).filter((k) => shouldPurgeEmergencyKey(k))
                : [];
            invokeRemove(Array.from(new Set([...baseRemoveKeys, ...extraKeys])));
          };
          const maybeGet = chromeCandidate?.storage?.local?.get?.(null, handleItems);
          if (
            maybeGet &&
            typeof (maybeGet as Promise<Record<string, unknown>>).then === 'function'
          ) {
            (maybeGet as Promise<Record<string, unknown>>).then(handleItems, () =>
              invokeRemove(baseRemoveKeys),
            );
          }
          return;
        } catch {
          // fall back to direct remove
        }
      }

      invokeRemove(baseRemoveKeys);
      return;
    }
  } catch {
    // fall through to reload
  }

  window.location.reload();
}
