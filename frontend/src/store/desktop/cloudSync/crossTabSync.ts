import { bumpApiSessionEpoch } from '../../../api/client.ts';
import type {
  DesktopConfig,
  DesktopItem,
  DesktopPage,
  DockItem,
  NoteItem,
  TodoItem,
} from '../../../types/index.ts';
import {
  BOUND_USER_ID_STORAGE_KEY,
  getConfigMetaStorageKeyForUser,
  getConfigStorageKeyForUser,
  normalizeBoundUserId,
  readAccountScopedConfigMeta,
  type BoundUserId,
  type StorageLike,
} from '../../../utils/accountStorage.ts';
import { createId } from '../../../utils/layout.ts';
import { mergeWithDefaults } from '../configSanitizer.ts';
import {
  bumpMutationSequence,
  cancelCloudSyncDebounce,
  cancelCloudSyncReconnect,
  cancelPendingLocalPersistence,
  flushLocalPersistence,
  isCloudConfigDirty,
  isGuestConfigDirty,
  markSequenceSyncedToCurrent,
  saveLocalConfig,
  setCloudDirtyFlag,
} from './localPersistence.ts';
import {
  CLOUD_SYNC_DEBOUNCE_MS,
  cloudSyncRuntime,
  isBrowserOffline,
  isSameBoundUser,
  isWebCookieOrSessionAuthenticated,
} from './runtimeState.ts';

export const AUTH_SYNC_BROADCAST_CHANNEL = 'webdesk_auth_sync_v1';

export interface CrossTabStorageEventLike {
  key: string | null;
  newValue: string | null;
  storageArea?: StorageLike | null;
}

interface AuthBroadcastPayload {
  type: 'bound-user-change';
  boundUserId: BoundUserId | null;
}

function canonicalUrl(rawUrl?: string): string {
  if (!rawUrl) return '';
  return rawUrl.trim().replace(/\/+$/, '').toLowerCase();
}

function normalizeTextKey(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

function stableJson(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableJson(entry)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(record[k])}`).join(',')}}`;
}

function parseTimestampMs(raw?: string): number {
  if (!raw) return Number.NaN;
  return Date.parse(raw);
}

function collectTopLevelKeys(pages: readonly DesktopPage[]) {
  const ids = new Set<string>();
  const urls = new Set<string>();
  const actions = new Set<string>();
  const folderNames = new Set<string>();
  const widgetSigs = new Set<string>();

  const walk = (items: readonly DesktopItem[], isTopLevel: boolean) => {
    for (const item of items) {
      ids.add(item.id);
      const urlKey = canonicalUrl(item.url);
      if (urlKey) urls.add(urlKey);
      if (isTopLevel && item.action) actions.add(item.action);
      if (item.type === 'folder') {
        const folderKey = item.name.trim().toLowerCase();
        if (folderKey) folderNames.add(folderKey);
        if (item.children?.length) walk(item.children, false);
      } else if (isTopLevel && item.type === 'widget' && item.widgetType) {
        widgetSigs.add(`${item.widgetType}:${stableJson(item.config)}`);
      }
    }
  };

  for (const page of pages) {
    ids.add(page.id);
    walk(page.items, true);
  }

  return { ids, urls, actions, folderNames, widgetSigs };
}

function mergePendingDraftIntoIncoming(
  localDraft: DesktopConfig,
  incoming: DesktopConfig,
  baseConfig: DesktopConfig | null,
): { merged: DesktopConfig; preservedLocalDraft: boolean } {
  let preservedLocalDraft = false;

  const incomingKeys = collectTopLevelKeys(incoming.pages);
  const baseKeys = baseConfig ? collectTopLevelKeys(baseConfig.pages) : null;

  const usedIds = new Set(incomingKeys.ids);
  for (const dockItem of incoming.dock) {
    usedIds.add(dockItem.id);
  }
  const ensureId = (preferredId: string, prefix: string): string => {
    if (preferredId && !usedIds.has(preferredId)) {
      usedIds.add(preferredId);
      return preferredId;
    }
    const fresh = createId(prefix);
    usedIds.add(fresh);
    return fresh;
  };

  const cloneItem = (item: DesktopItem): DesktopItem => ({
    ...item,
    children: item.children ? item.children.map(cloneItem) : undefined,
  });

  const mergedPages: DesktopPage[] =
    incoming.pages.length > 0
      ? incoming.pages.map((p) => ({
          ...p,
          items: p.items.map(cloneItem),
        }))
      : [{ id: ensureId('page-1', 'page'), name: '主页', items: [] }];

  // 1. Rescue newly added local desktop items (links, folders, widgets, system/tool actions)
  const extraTopItems: DesktopItem[] = [];
  for (const localPage of localDraft.pages) {
    for (const item of localPage.items) {
      if (item.type === 'link' && item.url) {
        const urlKey = canonicalUrl(item.url);
        if (!urlKey || incomingKeys.urls.has(urlKey)) continue;
        if (baseKeys?.urls.has(urlKey)) continue;
        incomingKeys.urls.add(urlKey);
        extraTopItems.push({ ...cloneItem(item), id: ensureId(item.id, 'link') });
        preservedLocalDraft = true;
      } else if (item.type === 'widget' && item.widgetType) {
        const sig = `${item.widgetType}:${stableJson(item.config)}`;
        if (incomingKeys.ids.has(item.id) || incomingKeys.widgetSigs.has(sig)) continue;
        if (baseKeys && (baseKeys.ids.has(item.id) || baseKeys.widgetSigs.has(sig))) continue;
        incomingKeys.widgetSigs.add(sig);
        extraTopItems.push({ ...cloneItem(item), id: ensureId(item.id, 'widget') });
        preservedLocalDraft = true;
      } else if ((item.type === 'system' || item.type === 'tool') && item.action) {
        if (incomingKeys.actions.has(item.action)) continue;
        if (baseKeys?.actions.has(item.action)) continue;
        incomingKeys.actions.add(item.action);
        extraTopItems.push({ ...cloneItem(item), id: ensureId(item.id, item.type) });
        preservedLocalDraft = true;
      } else if (item.type === 'folder') {
        const folderKey = item.name.trim().toLowerCase();
        if (!folderKey) continue;
        if (incomingKeys.folderNames.has(folderKey)) {
          // Rescue new children inside an existing matching folder
          const targetFolder = mergedPages
            .flatMap((p) => p.items)
            .find((it) => it.type === 'folder' && it.name.trim().toLowerCase() === folderKey);
          if (targetFolder && item.children?.length) {
            const targetChildren = targetFolder.children ? [...targetFolder.children] : [];
            for (const child of item.children) {
              const childUrl = canonicalUrl(child.url);
              if (childUrl && !incomingKeys.urls.has(childUrl)) {
                if (baseKeys?.urls.has(childUrl)) continue;
                incomingKeys.urls.add(childUrl);
                targetChildren.push({ ...cloneItem(child), id: ensureId(child.id, child.type) });
                preservedLocalDraft = true;
              }
            }
            targetFolder.children = targetChildren;
          }
          continue;
        }
        if (baseKeys?.folderNames.has(folderKey)) continue;
        incomingKeys.folderNames.add(folderKey);
        extraTopItems.push({ ...cloneItem(item), id: ensureId(item.id, 'folder') });
        preservedLocalDraft = true;
      }
    }
  }

  if (extraTopItems.length > 0) {
    mergedPages[0] = {
      ...mergedPages[0],
      items: [...mergedPages[0].items, ...extraTopItems],
    };
  }

  // 2. Rescue newly added local dock items
  const incomingDockIds = new Set(incoming.dock.map((d) => d.id));
  const incomingDockUrls = new Set(incoming.dock.map((d) => canonicalUrl(d.url)).filter(Boolean));
  const incomingDockActions = new Set(
    incoming.dock.map((d) => d.action).filter((a): a is NonNullable<typeof a> => Boolean(a)),
  );
  const baseDockIds = baseConfig ? new Set(baseConfig.dock.map((d) => d.id)) : null;
  const baseDockUrls = baseConfig
    ? new Set(baseConfig.dock.map((d) => canonicalUrl(d.url)).filter(Boolean))
    : null;
  const baseDockActions = baseConfig
    ? new Set(
        baseConfig.dock.map((d) => d.action).filter((a): a is NonNullable<typeof a> => Boolean(a)),
      )
    : null;

  const extraDock: DockItem[] = [];
  for (const dockItem of localDraft.dock) {
    const urlKey = canonicalUrl(dockItem.url);
    if (incomingDockIds.has(dockItem.id)) continue;
    if (urlKey && incomingDockUrls.has(urlKey)) continue;
    if (dockItem.action && incomingDockActions.has(dockItem.action)) continue;

    if (
      baseDockIds &&
      (baseDockIds.has(dockItem.id) ||
        (urlKey !== '' && Boolean(baseDockUrls?.has(urlKey))) ||
        (dockItem.action !== undefined && Boolean(baseDockActions?.has(dockItem.action))))
    ) {
      continue;
    }

    if (urlKey) incomingDockUrls.add(urlKey);
    if (dockItem.action) incomingDockActions.add(dockItem.action);
    extraDock.push({ ...dockItem, id: ensureId(dockItem.id, 'dock') });
    preservedLocalDraft = true;
  }
  const mergedDock = extraDock.length > 0 ? [...incoming.dock, ...extraDock] : incoming.dock;

  // 3. Rescue local todos (union by id + normalized text, plus local edits to existing todos)
  const incomingTodos = Array.isArray(incoming.widgetData?.todos) ? incoming.widgetData.todos : [];
  const localTodos = Array.isArray(localDraft.widgetData?.todos) ? localDraft.widgetData.todos : [];
  const baseTodos = Array.isArray(baseConfig?.widgetData?.todos)
    ? baseConfig.widgetData.todos
    : null;
  const baseTodoById = baseTodos ? new Map(baseTodos.map((t) => [t.id, t])) : null;
  const baseTodoTexts = baseTodos ? new Set(baseTodos.map((t) => normalizeTextKey(t.text))) : null;

  const mergedTodos: TodoItem[] = incomingTodos.map((t) => ({ ...t }));
  const todoIndexById = new Map(mergedTodos.map((t, idx) => [t.id, idx]));
  const seenTodoTexts = new Set(mergedTodos.map((t) => normalizeTextKey(t.text)).filter(Boolean));

  for (const localTodo of localTodos) {
    const textKey = normalizeTextKey(localTodo.text);
    const existingIdx = todoIndexById.get(localTodo.id);
    if (existingIdx !== undefined) {
      if (baseTodoById) {
        const baseTodo = baseTodoById.get(localTodo.id);
        const incomingTodo = mergedTodos[existingIdx];
        const localChanged = !baseTodo || stableJson(localTodo) !== stableJson(baseTodo);
        const incomingUnchanged = Boolean(
          baseTodo && stableJson(incomingTodo) === stableJson(baseTodo),
        );
        if (localChanged && incomingUnchanged) {
          mergedTodos[existingIdx] = { ...localTodo };
          preservedLocalDraft = true;
        }
      }
      continue;
    }

    if (textKey && seenTodoTexts.has(textKey)) continue;
    if (
      baseTodoById &&
      (baseTodoById.has(localTodo.id) || (textKey && baseTodoTexts?.has(textKey)))
    ) {
      continue;
    }

    todoIndexById.set(localTodo.id, mergedTodos.length);
    if (textKey) seenTodoTexts.add(textKey);
    mergedTodos.push({ ...localTodo });
    preservedLocalDraft = true;
  }

  // 4. Rescue local notes (merge by id keeping newer updatedAt or unconflicted local draft edits; append new notes)
  const incomingNotes = Array.isArray(incoming.widgetData?.notes) ? incoming.widgetData.notes : [];
  const localNotes = Array.isArray(localDraft.widgetData?.notes) ? localDraft.widgetData.notes : [];
  const baseNotes = Array.isArray(baseConfig?.widgetData?.notes)
    ? baseConfig.widgetData.notes
    : null;
  const baseNoteById = baseNotes ? new Map(baseNotes.map((n) => [n.id, n])) : null;

  const mergedNotes: NoteItem[] = incomingNotes.map((n) => ({ ...n }));
  const noteIndexById = new Map(mergedNotes.map((n, idx) => [n.id, idx]));

  for (const localNote of localNotes) {
    const existingIdx = noteIndexById.get(localNote.id);
    if (existingIdx !== undefined) {
      const incomingNote = mergedNotes[existingIdx];
      if (stableJson(localNote) === stableJson(incomingNote)) continue;

      const localTs = parseTimestampMs(localNote.updatedAt);
      const incomingTs = parseTimestampMs(incomingNote.updatedAt);
      const localIsNewer =
        Number.isFinite(localTs) && (!Number.isFinite(incomingTs) || localTs > incomingTs);

      const baseNote = baseNoteById?.get(localNote.id);
      const incomingUnchangedFromBase = Boolean(
        baseNote && stableJson(incomingNote) === stableJson(baseNote),
      );
      const localChangedFromBase = Boolean(
        baseNote && stableJson(localNote) !== stableJson(baseNote),
      );

      if (localIsNewer || (localChangedFromBase && incomingUnchangedFromBase)) {
        mergedNotes[existingIdx] = { ...localNote };
        preservedLocalDraft = true;
      }
      continue;
    }

    if (baseNoteById?.has(localNote.id)) {
      continue;
    }

    noteIndexById.set(localNote.id, mergedNotes.length);
    mergedNotes.push({ ...localNote });
    preservedLocalDraft = true;
  }

  if (!preservedLocalDraft) {
    return { merged: incoming, preservedLocalDraft: false };
  }

  return {
    merged: {
      ...incoming,
      pages: mergedPages,
      dock: mergedDock,
      widgetData: {
        ...incoming.widgetData,
        todos: mergedTodos,
        notes: mergedNotes,
      },
    },
    preservedLocalDraft: true,
  };
}

/**
 * Broadcast an account change (`userId` or `null` on logout) to sibling browser tabs via BroadcastChannel
 * as a fast companion to the `webdesk_bound_user_id` localStorage `storage` event.
 */
export function broadcastAuthAccountChange(boundUserId: BoundUserId | null): void {
  const normalized = normalizeBoundUserId(boundUserId);
  try {
    if (cloudSyncRuntime.authBroadcastChannel) {
      cloudSyncRuntime.authBroadcastChannel.postMessage({
        type: 'bound-user-change',
        boundUserId: normalized,
      } satisfies AuthBroadcastPayload);
      return;
    }
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(AUTH_SYNC_BROADCAST_CHANNEL);
      ch.postMessage({
        type: 'bound-user-change',
        boundUserId: normalized,
      } satisfies AuthBroadcastPayload);
      ch.close();
    }
  } catch {
    // Ignore environments without BroadcastChannel or closed channel errors
  }
}

export function handleCrossTabBoundUserChange(nextBoundUserId: BoundUserId | null): boolean {
  const { storeBridge } = cloudSyncRuntime;
  if (!storeBridge) return false;

  const state = storeBridge.getState();
  const prevBoundUserId = state.boundUserId;
  const normalizedNext = normalizeBoundUserId(nextBoundUserId);

  if (isSameBoundUser(prevBoundUserId, normalizedNext)) {
    // Even if boundUserId already reads null, ensure an authenticated/cloud-syncing tab still logs out
    if (
      normalizedNext !== null ||
      (!state.cloudSyncEnabled && !isWebCookieOrSessionAuthenticated())
    ) {
      return false;
    }
  }

  // Immediately invalidate in-flight API requests and freeze all pending cloud sync timers
  // so Account A's in-memory desktop can NEVER overwrite Account B's cloud config via Account B's cookie.
  bumpApiSessionEpoch();
  cancelCloudSyncDebounce();
  cancelCloudSyncReconnect();

  if (normalizedNext === null) {
    cancelPendingLocalPersistence();
    markSequenceSyncedToCurrent();
    storeBridge.setState({
      cloudSyncEnabled: false,
      syncStatus: 'idle',
      syncError: null,
    });

    if (cloudSyncRuntime.crossTabBoundUserChangeHandler) {
      cloudSyncRuntime.crossTabBoundUserChangeHandler(null, prevBoundUserId);
    } else if (state.resetAfterLogout) {
      state.resetAfterLogout();
    } else {
      storeBridge.setState({
        boundUserId: null,
        cloudSyncEnabled: false,
        syncStatus: 'idle',
        syncError: null,
      });
    }
    return true;
  }

  // Another tab logged in or switched to a different account:
  // Safely flush any pending keystrokes to the outgoing scope before freezing cloudSyncEnabled: false.
  if (prevBoundUserId !== null && cloudSyncRuntime.hasPendingLocalPersist && !state.isPreviewMode) {
    flushLocalPersistence();
  }
  storeBridge.setState({
    cloudSyncEnabled: false,
    syncStatus: 'idle',
    syncError: null,
  });

  if (cloudSyncRuntime.crossTabBoundUserChangeHandler) {
    cloudSyncRuntime.crossTabBoundUserChangeHandler(normalizedNext, prevBoundUserId);
  }
  return true;
}

export function bindAuthBroadcastChannel(): void {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
  if (cloudSyncRuntime.authBroadcastChannel) return;
  try {
    const channel = new BroadcastChannel(AUTH_SYNC_BROADCAST_CHANNEL);
    // In Node.js test environments, unref the channel so it never keeps worker event loops alive
    const maybeNodeChannel = channel as unknown as { unref?: () => void };
    if (typeof maybeNodeChannel.unref === 'function') {
      maybeNodeChannel.unref();
    }
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const payload = event.data as Partial<AuthBroadcastPayload> | null;
      if (!payload || typeof payload !== 'object' || payload.type !== 'bound-user-change') {
        return;
      }
      handleCrossTabBoundUserChange(normalizeBoundUserId(payload.boundUserId ?? null));
    };
    cloudSyncRuntime.authBroadcastChannel = channel;
  } catch {
    // Ignore restricted environments where BroadcastChannel throws
  }
}

export function unbindAuthBroadcastChannel(): void {
  if (cloudSyncRuntime.authBroadcastChannel) {
    try {
      cloudSyncRuntime.authBroadcastChannel.close();
    } catch {
      // ignore
    }
    cloudSyncRuntime.authBroadcastChannel = null;
  }
}

/**
 * Synchronize in-memory desktop state when another same-origin browser tab updates
 * the active account (`webdesk_bound_user_id`), its `localStorage` config, or `configVersion` sync metadata.
 * Strictly suppresses re-persisting to `localStorage` and never schedules `PUT /config` loops
 * unless rescuing genuine unsaved local draft changes.
 */
export function handleCrossTabStorageEvent(event: CrossTabStorageEventLike): boolean {
  const { storeBridge, lastWrittenSerializedByKey } = cloudSyncRuntime;
  if (!storeBridge || !event?.key) return false;
  if (
    event.storageArea &&
    typeof window !== 'undefined' &&
    window.localStorage &&
    event.storageArea !== window.localStorage
  ) {
    return false;
  }

  if (event.key === BOUND_USER_ID_STORAGE_KEY) {
    const nextBoundUserId = normalizeBoundUserId(event.newValue);
    return handleCrossTabBoundUserChange(nextBoundUserId);
  }

  const state = storeBridge.getState();
  if (state.isPreviewMode) return false;

  const expectedConfigKey = getConfigStorageKeyForUser(state.boundUserId);
  const expectedMetaKey = getConfigMetaStorageKeyForUser(state.boundUserId);

  if (event.key === expectedConfigKey) {
    if (typeof event.newValue !== 'string' || !event.newValue.trim()) {
      return false;
    }

    // Loopback guard 1: exact match against the payload most recently serialized by this tab
    if (lastWrittenSerializedByKey.get(expectedConfigKey) === event.newValue) {
      return false;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(event.newValue);
    } catch {
      return false;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return false;
    }

    const hadPendingLocalPersist = cloudSyncRuntime.hasPendingLocalPersist;

    // Loopback guard 2: if this tab has no pending timer and its current serialized snapshot is identical
    if (!hadPendingLocalPersist) {
      try {
        if (JSON.stringify(state.getDesktopConfig()) === event.newValue) {
          lastWrittenSerializedByKey.set(expectedConfigKey, event.newValue);
          return false;
        }
      } catch {
        // Proceed with sanitization if stringify fails
      }
    }

    const sanitized = mergeWithDefaults(parsed as Partial<DesktopConfig>);
    const storedMeta = readAccountScopedConfigMeta(state.boundUserId);
    const nextVersion =
      storedMeta && storedMeta.configVersion > 0
        ? Math.max(state.configVersion, storedMeta.configVersion)
        : state.configVersion;
    const nextSyncedAt = storedMeta?.lastSyncedAt ?? state.lastSyncedAt;

    // When this tab has pending debounced local edits, perform a lossless draft merge
    // instead of unconditionally discarding the user's unsaved keystrokes/items.
    if (hadPendingLocalPersist) {
      const localDraft = state.getDesktopConfig();
      let baseConfig: DesktopConfig | null = null;
      const baseSerialized = lastWrittenSerializedByKey.get(expectedConfigKey);
      if (baseSerialized) {
        try {
          const parsedBase: unknown = JSON.parse(baseSerialized);
          if (parsedBase && typeof parsedBase === 'object' && !Array.isArray(parsedBase)) {
            baseConfig = mergeWithDefaults(parsedBase as Partial<DesktopConfig>);
          }
        } catch {
          baseConfig = null;
        }
      }

      const { merged, preservedLocalDraft } = mergePendingDraftIntoIncoming(
        localDraft,
        sanitized,
        baseConfig,
      );

      cancelPendingLocalPersistence();
      cancelCloudSyncDebounce();
      cancelCloudSyncReconnect();

      if (preservedLocalDraft) {
        const markGuestDirty = state.boundUserId === null && !state.cloudSyncEnabled;
        saveLocalConfig(merged, state.boundUserId, markGuestDirty);
        bumpMutationSequence();
        if (state.boundUserId !== null) {
          setCloudDirtyFlag(state.boundUserId);
        }

        if (state.applyCrossTabConfig) {
          state.applyCrossTabConfig(merged, {
            configVersion: nextVersion,
            lastSyncedAt: nextSyncedAt,
            preserveDirty: true,
          });
        } else {
          storeBridge.setState({
            configVersion: nextVersion,
            lastSyncedAt: nextSyncedAt,
            isDirty: true,
          });
        }

        if (state.cloudSyncEnabled && !isBrowserOffline()) {
          cloudSyncRuntime.syncDebounceTimer = setTimeout(() => {
            cloudSyncRuntime.syncDebounceTimer = null;
            void cloudSyncRuntime.storeBridge?.getState().syncNow();
          }, CLOUD_SYNC_DEBOUNCE_MS);
        }
        return true;
      }

      // No unique local draft changes to rescue: adopt incoming cleanly without writeback
      lastWrittenSerializedByKey.set(expectedConfigKey, event.newValue);
      markSequenceSyncedToCurrent();
      if (state.applyCrossTabConfig) {
        state.applyCrossTabConfig(sanitized, {
          configVersion: nextVersion,
          lastSyncedAt: nextSyncedAt,
        });
      } else {
        storeBridge.setState({
          configVersion: nextVersion,
          lastSyncedAt: nextSyncedAt,
        });
      }
      return true;
    }

    // Confirmed genuine external write from another browser tab (no local pending draft):
    // Record incoming serialized string, cancel any stale pending local/cloud timers on this tab
    // so this tab will NOT silently overwrite the other tab's newer edits 250ms/800ms later.
    lastWrittenSerializedByKey.set(expectedConfigKey, event.newValue);
    cancelPendingLocalPersistence();
    cancelCloudSyncDebounce();
    cancelCloudSyncReconnect();
    markSequenceSyncedToCurrent();

    if (state.applyCrossTabConfig) {
      state.applyCrossTabConfig(sanitized, {
        configVersion: nextVersion,
        lastSyncedAt: nextSyncedAt,
      });
    } else {
      storeBridge.setState({
        configVersion: nextVersion,
        lastSyncedAt: nextSyncedAt,
      });
    }
    return true;
  }

  if (event.key === expectedMetaKey) {
    if (
      typeof event.newValue !== 'string' ||
      !event.newValue.trim() ||
      cloudSyncRuntime.hasPendingLocalPersist
    ) {
      return false;
    }
    const storedMeta = readAccountScopedConfigMeta(state.boundUserId);
    if (!storedMeta || storedMeta.configVersion < state.configVersion) {
      return false;
    }
    const stillDirty =
      state.boundUserId !== null ? isCloudConfigDirty(state.boundUserId) : isGuestConfigDirty();
    if (!stillDirty) {
      markSequenceSyncedToCurrent();
    }
    storeBridge.setState({
      configVersion: storedMeta.configVersion,
      lastSyncedAt: storedMeta.lastSyncedAt ?? state.lastSyncedAt,
      ...(stillDirty
        ? {}
        : {
            isDirty: false,
            syncStatus: state.cloudSyncEnabled ? 'synced' : state.syncStatus,
            syncError: null,
          }),
    });
    return true;
  }

  return false;
}
