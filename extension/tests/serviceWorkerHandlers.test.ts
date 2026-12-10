import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  ACTION_FEEDBACK_BADGE_STALE_MS,
  buildPendingBookmarkKey,
  EXTENSION_RUNTIME_MESSAGES,
  EXTENSION_STORAGE_KEYS,
  type PendingExtensionBookmark,
  QUOTA_LIMITS,
} from '@webdesk/shared';
import {
  ACTION_FEEDBACK_BADGE_DURATION_MS,
  COMMAND_OPEN_WEBDESK,
  createServiceWorkerController,
  defaultCreateContextMenuItem,
  isFlushCloudSyncMessage,
  SW_FLUSH_TIMEOUT_MS,
} from '../src/background/handlers.ts';
import {
  type ContextMenuItemDefinition,
  computeContextMenuPagesSignature,
  healStaleActionFeedbackBadge,
  MENU_ID_ADD_LINK,
  MENU_ID_ADD_LINK_DOCK,
  MENU_ID_ADD_LINK_ROOT,
  MENU_ID_ADD_PAGE,
  MENU_ID_ADD_PAGE_DOCK,
  MENU_ID_ADD_PAGE_ROOT,
  MENU_ID_CLIP_NOTE,
  MENU_ID_CLIP_TODO,
  MENU_PREFIX_ADD_PAGE_FOLDER,
  MENU_PREFIX_ADD_PAGE_SUBMENU,
} from '../src/shared/extensionUx.ts';

function createFakeTimerHarness() {
  let nextId = 1;
  const pending = new Map<number, { cb: () => void; ms: number }>();

  const scheduleTimeout = (cb: () => void, ms: number): ReturnType<typeof setTimeout> => {
    const id = nextId++;
    pending.set(id, { cb, ms });
    return id as unknown as ReturnType<typeof setTimeout>;
  };

  const cancelTimeout = (id: ReturnType<typeof setTimeout>): void => {
    pending.delete(id as unknown as number);
  };

  const flushAll = () => {
    const entries = [...pending.entries()];
    pending.clear();
    for (const [, task] of entries) {
      task.cb();
    }
  };

  return {
    pending,
    scheduleTimeout,
    cancelTimeout,
    flushAll,
  };
}

describe('Extension MV3 Service Worker Event Handlers', () => {
  it('enqueues right-clicked page, link, submenu page, and dock bookmarks with full UUID and shows ✓ feedback', async () => {
    const enqueued: PendingExtensionBookmark[] = [];
    const badgeCalls: Array<{ text: string; color: string }> = [];
    let badgeSyncCount = 0;
    const timers = createFakeTimerHarness();

    const controller = createServiceWorkerController({
      enqueueBookmark: async (entry) => {
        enqueued.push(entry);
      },
      setBadgeFeedback: (text, color) => {
        badgeCalls.push({ text, color });
      },
      syncPendingBadge: async () => {
        badgeSyncCount += 1;
      },
      now: () => 1_750_000_000_000,
      scheduleTimeout: timers.scheduleTimeout,
      cancelTimeout: timers.cancelTimeout,
    });

    // 1. Page bookmark -> uses tab title & sanitized favicon
    const pageOutcome = await controller.handleContextMenuClick(
      {
        menuItemId: 'webdesk-add-page:page:page-work',
        pageUrl: 'https://github.com/rust-lang/rust',
      },
      {
        title: 'Rust Repository',
        favIconUrl: 'data:image/svg+xml;base64,PHN2Zz4=',
      },
    );
    assert.equal(pageOutcome.ok, true);
    assert.equal(enqueued.length, 1);
    assert.match(
      enqueued[0].id,
      /^ext-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    assert.equal(enqueued[0].title, 'Rust Repository');
    assert.equal(enqueued[0].url, 'https://github.com/rust-lang/rust');
    // Unsafe SVG favicon falls back to origin /favicon.ico
    assert.equal(enqueued[0].icon, 'https://github.com/favicon.ico');
    assert.equal(enqueued[0].targetType, 'page');
    assert.equal(enqueued[0].targetPageId, 'page-work');
    assert.equal(badgeCalls[0]?.text, '✓');
    assert.equal(badgeCalls[0]?.color, '#10B981');

    // 2. Link bookmark without selection text -> derives friendly title from URL pathname & targets Dock
    const linkOutcome = await controller.handleContextMenuClick({
      menuItemId: MENU_ID_ADD_LINK_DOCK,
      linkUrl: 'https://example.com/docs/getting-started.html',
    });
    assert.equal(linkOutcome.ok, true);
    assert.equal(enqueued[1].title, 'getting started');
    assert.equal(enqueued[1].targetType, 'dock');
    assert.equal(enqueued[1].targetPageId, undefined);

    // 3. Link bookmark with selection text -> prefers selectionText
    const selectedLinkOutcome = await controller.handleContextMenuClick({
      menuItemId: MENU_ID_ADD_LINK,
      linkUrl: 'https://developer.mozilla.org/en-US/docs/Web',
      selectionText: '  MDN Web Docs  ',
    });
    assert.equal(selectedLinkOutcome.ok, true);
    assert.equal(enqueued[2].title, 'MDN Web Docs');

    // 4. Unknown menu item -> silently ignored without touching queue or badge
    const ignored = await controller.handleContextMenuClick({
      menuItemId: 'unrelated-menu-id',
      pageUrl: 'https://example.com',
    });
    assert.equal(ignored.ok, false);
    assert.equal(ignored.reason, 'ignored');
    assert.equal(enqueued.length, 3);

    // Feedback timer scheduled for 2500ms clears badge via syncPendingBadge when fired
    assert.equal(controller.hasActiveFeedbackTimer(), true);
    const activeTimer = [...timers.pending.values()][0];
    assert.equal(activeTimer?.ms, ACTION_FEEDBACK_BADGE_DURATION_MS);
    timers.flushAll();
    assert.equal(controller.hasActiveFeedbackTimer(), false);
    assert.equal(badgeSyncCount, 1);

    controller.dispose();
  });

  it('intercepts non-HTTP(S) / invalid pages and surfaces ! feedback on invalid URLs or storage errors', async () => {
    const enqueued: PendingExtensionBookmark[] = [];
    const badgeCalls: Array<{ text: string; color: string }> = [];
    let shouldFailStorage = false;
    const timers = createFakeTimerHarness();

    const controller = createServiceWorkerController({
      enqueueBookmark: async (entry) => {
        if (shouldFailStorage) {
          throw new Error('QUOTA_BYTES quota exceeded');
        }
        enqueued.push(entry);
      },
      setBadgeFeedback: (text, color) => {
        badgeCalls.push({ text, color });
      },
      syncPendingBadge: async () => undefined,
      scheduleTimeout: timers.scheduleTimeout,
      cancelTimeout: timers.cancelTimeout,
    });

    for (const badUrl of [
      'chrome://extensions/',
      'edge://settings/',
      'about:blank',
      'file:///C:/Users/demo/index.html',
      'javascript:alert(1)',
      'chrome-extension://abcdef/newtab.html',
      'github.com', // missing explicit http(s):// scheme on page/link URL
      '',
    ]) {
      const outcome = await controller.handleContextMenuClick({
        menuItemId: MENU_ID_ADD_PAGE,
        pageUrl: badUrl,
      });
      assert.equal(outcome.ok, false, `Expected "${badUrl}" to be rejected`);
      assert.equal(outcome.reason, 'invalid-url');
    }

    assert.equal(enqueued.length, 0);
    assert.equal(badgeCalls.length, 8);
    assert.ok(badgeCalls.every((b) => b.text === '!' && b.color === '#EF4444'));

    // Storage write rejection also shows '!' feedback
    shouldFailStorage = true;
    const storageFail = await controller.handleContextMenuClick({
      menuItemId: MENU_ID_ADD_PAGE,
      pageUrl: 'https://valid.example.com',
    });
    assert.equal(storageFail.ok, false);
    assert.equal(storageFail.reason, 'storage-error');
    assert.equal(badgeCalls[badgeCalls.length - 1]?.text, '!');
    assert.equal(badgeCalls[badgeCalls.length - 1]?.color, '#EF4444');

    controller.dispose();
  });

  it('serializes concurrent context menu rebuilds without interleaving and deduplicates identical signatures', async () => {
    const ops: string[] = [];
    let persistedSig: string | null = null;

    const controller = createServiceWorkerController({
      hasContextMenusCreate: () => true,
      removeAllContextMenus: async () => {
        ops.push('removeAll:start');
        await new Promise((r) => setTimeout(r, 15));
        ops.push('removeAll:end');
      },
      createContextMenuItem: async (def: ContextMenuItemDefinition) => {
        ops.push(`create:${def.id}`);
        await new Promise((r) => setTimeout(r, 2));
      },
      getPersistedMenuSignature: async () => persistedSig,
      setPersistedMenuSignature: async (sig) => {
        persistedSig = sig;
        ops.push(`persist:${sig}`);
      },
    });

    const metaOne = {
      pages: [
        { id: 'p1', name: '主页' },
        { id: 'p2', name: '工作' },
      ],
    };
    const metaTwo = {
      pages: [
        { id: 'p1', name: '主页' },
        { id: 'p2', name: '工作' },
        { id: 'p3', name: '工具' },
      ],
    };

    // Launch two concurrent rebuilds -> must execute strictly sequentially (no interleaved create/removeAll)
    const [res1, res2] = await Promise.all([
      controller.rebuildContextMenusFromMeta(metaOne, false),
      controller.rebuildContextMenusFromMeta(metaTwo, false),
    ]);

    assert.equal(res1.rebuilt, true);
    assert.equal(res2.rebuilt, true);
    assert.equal(res1.itemCount, 12);
    assert.equal(res2.itemCount, 14);

    const firstPersistIdx = ops.findIndex((o) => o.startsWith(`persist:${res1.signature}`));
    const secondRemoveIdx = ops.lastIndexOf('removeAll:start');
    assert.ok(firstPersistIdx > 0, 'First rebuild must persist signature');
    assert.ok(
      secondRemoveIdx > firstPersistIdx,
      `Second rebuild must not start before first completes; ops=${JSON.stringify(ops)}`,
    );

    // Parent menu root is always created before its child page item
    const rootIdx = ops.indexOf(`create:${MENU_ID_ADD_PAGE_ROOT}`);
    const childIdx = ops.indexOf('create:webdesk-add-page:page:p1');
    assert.ok(rootIdx >= 0 && childIdx > rootIdx);

    // Rebuilding with identical meta (non-force) is skipped via signature cache
    const opsBeforeDedup = ops.length;
    const resDedup = await controller.rebuildContextMenusFromMeta(metaTwo, false);
    assert.equal(resDedup.rebuilt, false);
    assert.equal(ops.length, opsBeforeDedup);

    // Cold-wakeup new controller instance reads persisted signature and skips redundant rebuild
    const coldOps: string[] = [];
    const coldController = createServiceWorkerController({
      hasContextMenusCreate: () => true,
      removeAllContextMenus: async () => {
        coldOps.push('removeAll');
      },
      createContextMenuItem: async (def) => {
        coldOps.push(`create:${def.id}`);
      },
      getPersistedMenuSignature: async () => persistedSig,
      setPersistedMenuSignature: async () => undefined,
    });
    const coldRes = await coldController.rebuildContextMenusFromMeta(metaTwo, false);
    assert.equal(coldRes.rebuilt, false);
    assert.equal(coldOps.length, 0);

    // Force rebuild bypasses signature dedup
    const forcedRes = await coldController.rebuildContextMenusFromMeta(metaTwo, true);
    assert.equal(forcedRes.rebuilt, true);
    assert.equal(coldOps[0], 'removeAll');
  });

  it('syncs action badge on storage changes, protects active feedback timer on add, and cancels timer on removal', async () => {
    let badgeSyncCount = 0;
    let menuCreateCount = 0;
    let openedWebDesk = 0;
    const timers = createFakeTimerHarness();

    const controller = createServiceWorkerController({
      hasContextMenusCreate: () => true,
      removeAllContextMenus: async () => undefined,
      createContextMenuItem: async () => {
        menuCreateCount += 1;
      },
      getPersistedMenuSignature: async () => null,
      setPersistedMenuSignature: async () => undefined,
      enqueueBookmark: async () => undefined,
      setBadgeFeedback: () => undefined,
      syncPendingBadge: async () => {
        badgeSyncCount += 1;
      },
      openOrFocusWebDesk: async () => {
        openedWebDesk += 1;
      },
      scheduleTimeout: timers.scheduleTimeout,
      cancelTimeout: timers.cancelTimeout,
    });

    // 1. Non-local storage area changes are ignored
    const sessionChange = await controller.handleStorageChanged(
      { [buildPendingBookmarkKey('x1')]: { newValue: { id: 'x1' } } },
      'session',
    );
    assert.equal(sessionChange.ignored, true);
    assert.equal(badgeSyncCount, 0);

    // 2. Local pending add with no active feedback timer -> syncs badge immediately
    const addIdle = await controller.handleStorageChanged(
      { [buildPendingBookmarkKey('a1')]: { newValue: { id: 'a1' } } },
      'local',
    );
    assert.equal(addIdle.ignored, false);
    assert.equal(addIdle.syncedBadge, true);
    assert.equal(badgeSyncCount, 1);

    // 3. Local pending add WHILE transient feedback timer is active -> does NOT clobber ✓/! badge
    controller.notifyActionFeedback(true);
    assert.equal(controller.hasActiveFeedbackTimer(), true);
    const addDuringFeedback = await controller.handleStorageChanged(
      { [buildPendingBookmarkKey('a2')]: { newValue: { id: 'a2' } } },
      'local',
    );
    assert.equal(addDuringFeedback.syncedBadge, false);
    assert.equal(addDuringFeedback.clearedFeedbackTimer, false);
    assert.equal(badgeSyncCount, 1);

    // 4. Local pending REMOVAL (consumed by New Tab) while ✓ success feedback timer is active ->
    //    MUST preserve the active ✓ feedback timer so the SW 2.5s timer clears it cleanly
    const removeDuringSuccessFeedback = await controller.handleStorageChanged(
      { [buildPendingBookmarkKey('a2')]: { oldValue: { id: 'a2' }, newValue: undefined } },
      'local',
    );
    assert.equal(removeDuringSuccessFeedback.clearedFeedbackTimer, false);
    assert.equal(removeDuringSuccessFeedback.syncedBadge, false);
    assert.equal(controller.hasActiveFeedbackTimer(), true);
    assert.equal(badgeSyncCount, 1);

    // Once the 2.5s feedback timer fires, badge syncs and clears ✓
    timers.flushAll();
    assert.equal(controller.hasActiveFeedbackTimer(), false);
    assert.equal(badgeSyncCount, 2);

    // 4b. Removal during '!' error feedback timer cancels timer and syncs badge
    controller.notifyActionFeedback(false);
    assert.equal(controller.hasActiveFeedbackTimer(), true);
    const removeDuringErrorFeedback = await controller.handleStorageChanged(
      { [buildPendingBookmarkKey('a3')]: { oldValue: { id: 'a3' }, newValue: undefined } },
      'local',
    );
    assert.equal(removeDuringErrorFeedback.clearedFeedbackTimer, true);
    assert.equal(removeDuringErrorFeedback.syncedBadge, true);
    assert.equal(controller.hasActiveFeedbackTimer(), false);
    assert.equal(badgeSyncCount, 3);

    // 5. META change rebuilds context menus
    const metaChange = await controller.handleStorageChanged(
      {
        [EXTENSION_STORAGE_KEYS.META]: {
          newValue: {
            pages: [
              { id: 'p1', name: '首页' },
              { id: 'p2', name: '开发' },
            ],
          },
        },
      },
      'local',
    );
    assert.equal(metaChange.rebuiltMenu, true);
    assert.equal(menuCreateCount, 12);

    // 6. Command handler
    assert.equal(await controller.handleCommand('other-command'), false);
    assert.equal(await controller.handleCommand(COMMAND_OPEN_WEBDESK), true);
    assert.equal(openedWebDesk, 1);

    controller.dispose();
  });

  it('prevents SW cold-wakeup healStaleActionFeedbackBadge from clobbering fresh ✓/! feedback via session timestamp & active timer', async () => {
    const globalRec = globalThis as unknown as Record<string, unknown>;
    const originalChrome = globalRec.chrome;
    const timers = createFakeTimerHarness();
    const sessionStore = new Map<string, unknown>();
    const localStore = new Map<string, unknown>();
    const badge = { text: '', color: '' };
    let currentNow = 1_760_000_000_000;

    globalRec.chrome = {
      runtime: { id: 'sw-race-test-ext' },
      action: {
        getBadgeText: (_details: unknown, cb: (text: string) => void) => {
          cb(badge.text);
          return Promise.resolve(badge.text);
        },
        setBadgeText: (details: { text: string }, cb: () => void) => {
          badge.text = details.text;
          cb();
          return Promise.resolve();
        },
        setBadgeBackgroundColor: (details: { color: string }, cb: () => void) => {
          badge.color = details.color;
          cb();
          return Promise.resolve();
        },
      },
      storage: {
        local: {
          get: (_keys: unknown, cb: (items: Record<string, unknown>) => void) => {
            cb(Object.fromEntries(localStore.entries()));
          },
          set: (items: Record<string, unknown>, cb: () => void) => {
            for (const [k, v] of Object.entries(items)) localStore.set(k, v);
            cb();
          },
          remove: (keys: string | string[], cb: () => void) => {
            const list = Array.isArray(keys) ? keys : [keys];
            for (const k of list) localStore.delete(k);
            cb();
          },
        },
        session: {
          get: (keys: string[] | null, cb: (items: Record<string, unknown>) => void) => {
            const out: Record<string, unknown> = {};
            const list = keys === null ? Array.from(sessionStore.keys()) : keys;
            for (const k of list) {
              if (sessionStore.has(k)) out[k] = sessionStore.get(k);
            }
            cb(out);
          },
          set: (items: Record<string, unknown>, cb: () => void) => {
            for (const [k, v] of Object.entries(items)) sessionStore.set(k, v);
            cb();
          },
          remove: (keys: string | string[], cb: () => void) => {
            const list = Array.isArray(keys) ? keys : [keys];
            for (const k of list) sessionStore.delete(k);
            cb();
          },
        },
      },
    };

    try {
      const controller = createServiceWorkerController({
        enqueueBookmark: async (entry) => {
          localStore.set(buildPendingBookmarkKey(entry.id), entry);
        },
        now: () => currentNow,
        scheduleTimeout: timers.scheduleTimeout,
        cancelTimeout: timers.cancelTimeout,
      });

      // Right-click fires on cold wakeup -> writes '✓' + records session timestamp
      const outcome = await controller.handleContextMenuClick(
        {
          menuItemId: MENU_ID_ADD_PAGE,
          pageUrl: 'https://github.com/webdesk/app',
        },
        { title: 'WebDesk' },
      );
      assert.equal(outcome.ok, true);
      assert.equal(badge.text, '✓');
      assert.equal(sessionStore.get(EXTENSION_STORAGE_KEYS.FEEDBACK_BADGE_TS), currentNow);

      // 1. Concurrent top-level heal on same SW wakeup (active timer = true) -> MUST NOT clobber '✓'
      const healDuringActive = await healStaleActionFeedbackBadge({
        hasActiveFeedbackTimer: () => controller.hasActiveFeedbackTimer(),
        now: () => currentNow + 50,
      });
      assert.equal(healDuringActive, false);
      assert.equal(badge.text, '✓');

      // 2. Another fresh wakeup without in-memory timer while still within stale window -> MUST NOT clobber '✓'
      const healWhileFresh = await healStaleActionFeedbackBadge({
        hasActiveFeedbackTimer: () => false,
        now: () => currentNow + 1500,
      });
      assert.equal(healWhileFresh, false);
      assert.equal(badge.text, '✓');

      // 3. After SW was suspended past stale threshold -> heals '✓' to pending count '1' and clears timestamp
      currentNow += ACTION_FEEDBACK_BADGE_STALE_MS + 100;
      const healAfterExpiry = await healStaleActionFeedbackBadge({
        hasActiveFeedbackTimer: () => false,
        now: () => currentNow,
      });
      assert.equal(healAfterExpiry, true);
      assert.equal(badge.text, '1');
      assert.equal(sessionStore.has(EXTENSION_STORAGE_KEYS.FEEDBACK_BADGE_TS), false);

      controller.dispose();
    } finally {
      if (originalChrome === undefined) {
        delete globalRec.chrome;
      } else {
        globalRec.chrome = originalChrome;
      }
    }
  });

  it('distinguishes duplicate-id from real menu creation errors, clears signature on failure, and self-heals on cold wakeup', async () => {
    const globalRec = globalThis as unknown as Record<string, unknown>;
    const originalChrome = globalRec.chrome;

    // 1. Unit test defaultCreateContextMenuItem with runtime.lastError variants
    let simulatedError: { message: string } | undefined;
    globalRec.chrome = {
      runtime: {
        get lastError() {
          return simulatedError;
        },
      },
      contextMenus: {
        create: (_props: unknown, cb?: () => void) => {
          cb?.();
        },
      },
    };
    try {
      const sampleDef: ContextMenuItemDefinition = {
        id: MENU_ID_ADD_PAGE,
        title: 'Test',
        contexts: ['page'],
      };
      simulatedError = undefined;
      assert.equal(await defaultCreateContextMenuItem(sampleDef), true);

      simulatedError = { message: 'Cannot create item with duplicate id webdesk-add-page' };
      assert.equal(await defaultCreateContextMenuItem(sampleDef), true);

      // Firefox duplicate context menu error phrasing
      simulatedError = { message: 'The menu id webdesk-add-page already exists in menus.create' };
      assert.equal(await defaultCreateContextMenuItem(sampleDef), true);

      simulatedError = { message: 'Context menu internal failure' };
      assert.equal(await defaultCreateContextMenuItem(sampleDef), false);
    } finally {
      if (originalChrome === undefined) {
        delete globalRec.chrome;
      } else {
        globalRec.chrome = originalChrome;
      }
    }

    // 2. Partial creation failure must preserve already-created menus (NO removeAll wipe),
    //    clear stale signature, and self-heal on next cold wakeup
    let persistedSig: string | null = 'stale-sig';
    let clearCount = 0;
    let removeAllCount = 0;
    let shouldFailCreate = true;
    const createdIds: string[] = [];

    const controller = createServiceWorkerController({
      hasContextMenusCreate: () => true,
      removeAllContextMenus: async () => {
        removeAllCount += 1;
      },
      createContextMenuItem: async (def) => {
        createdIds.push(def.id);
        if (shouldFailCreate && def.id === MENU_ID_ADD_LINK) {
          return false;
        }
        return true;
      },
      readStoredMeta: async () => ({ pages: [{ id: 'p1', name: '主页' }] }),
      readStoredLocale: async () => 'zh-CN',
      getPersistedMenuSignature: async () => persistedSig,
      setPersistedMenuSignature: async (sig) => {
        persistedSig = sig;
      },
      clearPersistedMenuSignature: async () => {
        persistedSig = null;
        clearCount += 1;
      },
    });

    const failedRebuild = await controller.rebuildContextMenusFromMeta(
      { pages: [{ id: 'p1', name: '主页' }] },
      false,
    );
    assert.equal(failedRebuild.rebuilt, false);
    assert.equal(failedRebuild.itemCount, 3);
    assert.equal(persistedSig, null);
    assert.equal(clearCount, 1);
    assert.equal(
      removeAllCount,
      1,
      'Must NOT wipe already-created menus with a second removeAllContextMenus() on partial failure',
    );

    // 3. Cold wakeup with no persisted signature runs non-forced fallback and succeeds on retry
    shouldFailCreate = false;
    const wakeupOutcome = await controller.ensureContextMenusOnWakeup();
    assert.equal(wakeupOutcome?.rebuilt, true);
    assert.equal(persistedSig, computeContextMenuPagesSignature([], 'zh-CN'));

    // 4. Subsequent cold wakeup with persisted signature skips rebuild
    const secondWakeup = await controller.ensureContextMenusOnWakeup();
    assert.equal(secondWakeup, null);
  });

  it('preserves unexpired ✓ feedback badge across cold-wakeup live pending drain', async () => {
    let syncCount = 0;
    const currentNow = 1_770_000_000_000;
    const controller = createServiceWorkerController({
      readBadgeText: async () => '✓',
      getFeedbackTimestamp: async () => currentNow - 500,
      syncPendingBadge: async () => {
        syncCount += 1;
      },
      now: () => currentNow,
    });

    const res = await controller.handleStorageChanged(
      { [buildPendingBookmarkKey('live-1')]: { oldValue: { id: 'live-1' }, newValue: undefined } },
      'local',
    );
    assert.equal(res.syncedBadge, false);
    assert.equal(syncCount, 0);
  });

  it('creates context menu children strictly sequentially per parent after parents complete, rebuilds on LOCALE change, and deduplicates wakeup vs lifecycle init', async () => {
    const activeByParent = new Map<string, number>();
    let sameParentOverlap = false;
    let parentsCompleted = 0;
    let childStartedBeforeParentsDone = false;
    const createdByParent = new Map<string, string[]>();
    const createdTitles = new Map<string, string>();
    let removeAllCalls = 0;
    let persistedSig: string | null = null;
    let currentLocale: 'zh-CN' | 'en-US' = 'zh-CN';

    const controller = createServiceWorkerController({
      hasContextMenusCreate: () => true,
      removeAllContextMenus: async () => {
        removeAllCalls += 1;
        createdByParent.clear();
        createdTitles.clear();
      },
      readStoredMeta: async () => ({
        pages: [
          { id: 'p1', name: '主页' },
          { id: 'p2', name: '开发' },
          { id: 'p3', name: '工具' },
        ],
      }),
      readStoredLocale: async () => currentLocale,
      getPersistedMenuSignature: async () => persistedSig,
      setPersistedMenuSignature: async (sig) => {
        persistedSig = sig;
      },
      syncPendingBadge: async () => undefined,
      createContextMenuItem: async (def) => {
        if (def.title) {
          createdTitles.set(def.id, def.title);
        }
        if (!def.parentId) {
          await new Promise((r) => setTimeout(r, 8));
          parentsCompleted += 1;
          return true;
        }
        if (parentsCompleted < 4) {
          childStartedBeforeParentsDone = true;
        }
        const cur = (activeByParent.get(def.parentId) ?? 0) + 1;
        activeByParent.set(def.parentId, cur);
        if (cur > 1) {
          sameParentOverlap = true;
        }
        // Varying delays prove order is strictly sequential within each parent
        const delayMs = def.id.endsWith('p1') ? 15 : 3;
        await new Promise((r) => setTimeout(r, delayMs));
        const list = createdByParent.get(def.parentId) ?? [];
        list.push(def.id);
        createdByParent.set(def.parentId, list);
        activeByParent.set(def.parentId, (activeByParent.get(def.parentId) ?? 1) - 1);
        return true;
      },
    });

    // 1. Concurrent cold wakeup + onInstalled/onStartup lifecycle init -> ONLY 1 removeAll + rebuild!
    await Promise.all([controller.ensureContextMenusOnWakeup(), controller.handleLifecycleInit()]);
    assert.equal(removeAllCalls, 1, 'Wakeup + lifecycle init must NOT rebuild menus twice');
    assert.equal(childStartedBeforeParentsDone, false);
    assert.equal(
      sameParentOverlap,
      false,
      'Sibling children within the same parent must execute strictly sequentially for deterministic ordering',
    );
    assert.deepEqual(createdByParent.get(MENU_ID_ADD_PAGE_ROOT), [
      'webdesk-add-page:page:p1',
      'webdesk-add-page:page:p2',
      'webdesk-add-page:page:p3',
      'webdesk-add-page:sep',
      MENU_ID_ADD_PAGE_DOCK,
    ]);
    assert.deepEqual(createdByParent.get(MENU_ID_ADD_LINK_ROOT), [
      'webdesk-add-link:page:p1',
      'webdesk-add-link:page:p2',
      'webdesk-add-link:page:p3',
      'webdesk-add-link:sep',
      MENU_ID_ADD_LINK_DOCK,
    ]);
    assert.equal(createdTitles.get(MENU_ID_ADD_PAGE_ROOT), '添加到 WebDesk 云桌面');
    assert.equal(createdTitles.get(MENU_ID_ADD_PAGE_DOCK), '底部程序坞 (Dock)');

    // 2. Switching locale in chrome.storage.local triggers bilingual menu rebuild to English
    currentLocale = 'en-US';
    const localeChange = await controller.handleStorageChanged(
      { [EXTENSION_STORAGE_KEYS.LOCALE]: { oldValue: 'zh-CN', newValue: 'en-US' } },
      'local',
    );
    assert.equal(localeChange.rebuiltMenu, true);
    assert.equal(removeAllCalls, 2);
    assert.equal(createdTitles.get(MENU_ID_ADD_PAGE_ROOT), 'Add to WebDesk Cloud Desktop');
    assert.equal(createdTitles.get(MENU_ID_ADD_LINK_ROOT), 'Bookmark Link to WebDesk');
    assert.equal(createdTitles.get(MENU_ID_ADD_PAGE_DOCK), 'Bottom Dock');
    assert.equal(createdTitles.get(MENU_ID_CLIP_NOTE), 'Clip Selection to WebDesk Note');
    assert.equal(createdTitles.get(MENU_ID_CLIP_TODO), 'Clip Selection as WebDesk To-Do');
  });

  it('creates 3-level folder submenus sequentially and handles folder bookmark & selection clip (note/todo) clicks', async () => {
    const enqueued: PendingExtensionBookmark[] = [];
    const badgeCalls: Array<{ text: string; color: string }> = [];
    const createdDefs: ContextMenuItemDefinition[] = [];
    const timers = createFakeTimerHarness();

    const controller = createServiceWorkerController({
      hasContextMenusCreate: () => true,
      removeAllContextMenus: async () => undefined,
      createContextMenuItem: async (def) => {
        createdDefs.push(def);
        return true;
      },
      getPersistedMenuSignature: async () => null,
      setPersistedMenuSignature: async () => undefined,
      enqueueBookmark: async (entry) => {
        enqueued.push(entry);
      },
      setBadgeFeedback: (text, color) => {
        badgeCalls.push({ text, color });
      },
      syncPendingBadge: async () => undefined,
      now: () => 1_780_000_000_000,
      scheduleTimeout: timers.scheduleTimeout,
      cancelTimeout: timers.cancelTimeout,
    });

    const rebuild = await controller.rebuildContextMenusFromMeta(
      {
        pages: [
          {
            id: 'p-work',
            name: '工作台',
            folders: [
              { id: 'f-docs', name: '开发文档' },
              { id: 'f-ai', name: 'AI 工具' },
              ...Array.from({ length: 10 }, (_, idx) => ({
                id: `f-extra-${idx + 1}`,
                name: `扩展分组 ${idx + 1}`,
              })),
            ],
          },
        ],
      },
      true,
    );
    assert.equal(rebuild.rebuilt, true);
    const subIdx = createdDefs.findIndex((d) => d.id === `${MENU_PREFIX_ADD_PAGE_SUBMENU}p-work`);
    const folderIdx = createdDefs.findIndex(
      (d) => d.id === `${MENU_PREFIX_ADD_PAGE_FOLDER}p-work/f-docs`,
    );
    const twelfthFolderIdx = createdDefs.findIndex(
      (d) => d.id === `${MENU_PREFIX_ADD_PAGE_FOLDER}p-work/f-extra-10`,
    );
    assert.ok(
      subIdx >= 0 && folderIdx > subIdx,
      'Folder menu item must be created after page submenu',
    );
    assert.ok(
      twelfthFolderIdx > folderIdx,
      'Context menu should support more than 8 folders per page (up to 20)',
    );

    // 1. Right-click directly into folder
    const folderOutcome = await controller.handleContextMenuClick(
      {
        menuItemId: `${MENU_PREFIX_ADD_PAGE_FOLDER}p-work/f-docs`,
        pageUrl: 'https://docs.rs/axum',
      },
      { title: 'Axum Docs' },
    );
    assert.equal(folderOutcome.ok, true);
    assert.equal(enqueued[0]?.targetType, 'folder');
    assert.equal(enqueued[0]?.targetPageId, 'p-work');
    assert.equal(enqueued[0]?.targetFolderId, 'f-docs');
    assert.equal(enqueued[0]?.title, 'Axum Docs');

    // 2. Selection clip to Note
    const noteOutcome = await controller.handleContextMenuClick(
      {
        menuItemId: MENU_ID_CLIP_NOTE,
        pageUrl: 'https://example.com/article',
        selectionText: '  Remember to benchmark MV3 cold start.  ',
      },
      { title: 'MV3 Guide' },
    );
    assert.equal(noteOutcome.ok, true);
    assert.equal(enqueued[1]?.targetType, 'note');
    assert.equal(enqueued[1]?.title, 'MV3 Guide');
    assert.equal(enqueued[1]?.url, 'https://example.com/article');
    assert.equal(enqueued[1]?.content, 'Remember to benchmark MV3 cold start.');

    // 3. Selection clip to Note without page title falls back to '网页剪藏'
    const fallbackNote = await controller.handleContextMenuClick({
      menuItemId: MENU_ID_CLIP_NOTE,
      pageUrl: 'https://example.com/no-title',
      selectionText: 'Clipped body text',
    });
    assert.equal(fallbackNote.ok, true);
    assert.equal(enqueued[2]?.title, '网页剪藏');

    // 4. Selection clip to To-Do truncates title to 120 chars while keeping full content
    const longSelection = '任务项：'.repeat(40);
    const todoOutcome = await controller.handleContextMenuClick({
      menuItemId: MENU_ID_CLIP_TODO,
      pageUrl: 'https://example.com/tasks',
      selectionText: longSelection,
    });
    assert.equal(todoOutcome.ok, true);
    assert.equal(enqueued[3]?.targetType, 'todo');
    assert.equal(enqueued[3]?.title, longSelection.slice(0, 120));
    assert.equal(enqueued[3]?.content, longSelection);

    // 5. Empty selection rejected with error feedback
    const emptyOutcome = await controller.handleContextMenuClick({
      menuItemId: MENU_ID_CLIP_TODO,
      pageUrl: 'https://example.com/tasks',
      selectionText: '   ',
    });
    assert.equal(emptyOutcome.ok, false);
    assert.equal(emptyOutcome.reason, 'empty-selection');
    assert.equal(badgeCalls[badgeCalls.length - 1]?.text, '!');

    controller.dispose();
  });

  it('relays same-origin FLUSH_CLOUD_SYNC PUT with fail-closed sender, live storage token, 1MB cap, 12s timeout, and { version, updatedAt } parsing', async () => {
    assert.equal(SW_FLUSH_TIMEOUT_MS, 12_000);

    const fetchCalls: Array<{
      url: string;
      method: string;
      headers: Record<string, string>;
      body: string;
      credentials: string;
      hasSignal: boolean;
    }> = [];
    let configuredServerUrl = 'https://desk.example.com/sub';
    let liveStoredToken: string | null = 'live-authoritative-jwt';
    let nextResponseVersion = 42;
    let nextUpdatedAt = '2026-12-09T08:00:00Z';

    const controller = createServiceWorkerController({
      getRuntimeId: () => 'own-ext-id',
      readStoredServerUrl: async () => configuredServerUrl,
      readStoredAuthToken: async () => liveStoredToken,
      fetchFn: async (input, init) => {
        fetchCalls.push({
          url: input,
          method: init.method,
          headers: init.headers,
          body: init.body,
          credentials: init.credentials,
          hasSignal: Boolean(init.signal),
        });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            code: 0,
            message: 'ok',
            data: { version: nextResponseVersion, updatedAt: nextUpdatedAt },
          }),
        };
      },
    });

    assert.equal(
      isFlushCloudSyncMessage({ type: EXTENSION_RUNTIME_MESSAGES.FLUSH_CLOUD_SYNC }),
      true,
    );
    assert.equal(isFlushCloudSyncMessage({ type: 'OTHER' }), false);

    // 1. Valid >= 60KB payload on same-origin reverse-proxy subpath -> uses live authoritative token
    //    (overriding stale message header/token) and returns { ok, status, version, updatedAt }
    const largeBody = JSON.stringify({
      config: { pages: [{ id: 'p1', pad: 'x'.repeat(65_000) }] },
      expectedVersion: 12,
    });
    const okOutcome = await controller.handleFlushCloudSyncMessage(
      {
        type: EXTENSION_RUNTIME_MESSAGES.FLUSH_CLOUD_SYNC,
        url: 'https://desk.example.com/sub/api/v1/config',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer stale-message-jwt',
          'X-Ignored-Header': 'drop-me',
        },
        body: largeBody,
      },
      { id: 'own-ext-id' },
    );
    assert.deepEqual(okOutcome, {
      ok: true,
      status: 200,
      version: 42,
      updatedAt: '2026-12-09T08:00:00Z',
    });
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, 'https://desk.example.com/sub/api/v1/config');
    assert.equal(fetchCalls[0].method, 'PUT');
    assert.equal(fetchCalls[0].credentials, 'omit');
    assert.equal(fetchCalls[0].hasSignal, true);
    assert.deepEqual(fetchCalls[0].headers, {
      'Content-Type': 'application/json',
      Authorization: 'Bearer live-authoritative-jwt',
    });
    assert.equal(fetchCalls[0].body, largeBody);

    // 2. Nested payload format also uses authoritative live token
    nextResponseVersion = 43;
    nextUpdatedAt = '2026-12-09T08:01:00Z';
    const nestedOutcome = await controller.handleFlushCloudSyncMessage(
      {
        type: EXTENSION_RUNTIME_MESSAGES.FLUSH_CLOUD_SYNC,
        payload: {
          url: 'https://desk.example.com/sub/api/v1/config',
          token: 'stale-raw-token',
          body: { config: { pages: [] }, expectedVersion: 42 },
        },
      },
      { id: 'own-ext-id' },
    );
    assert.deepEqual(nestedOutcome, {
      ok: true,
      status: 200,
      version: 43,
      updatedAt: '2026-12-09T08:01:00Z',
    });
    assert.equal(fetchCalls.length, 2);
    assert.equal(fetchCalls[1].headers.Authorization, 'Bearer live-authoritative-jwt');

    // 3. Fail-closed sender check: foreign extension, missing sender, missing sender.id, or missing runtimeId
    const foreignSender = await controller.handleFlushCloudSyncMessage(
      {
        type: EXTENSION_RUNTIME_MESSAGES.FLUSH_CLOUD_SYNC,
        url: 'https://desk.example.com/sub/api/v1/config',
        body: '{}',
      },
      { id: 'evil-other-extension' },
    );
    assert.equal(foreignSender.ok, false);
    assert.equal(foreignSender.reason, 'unauthorized-sender');

    const missingSender = await controller.handleFlushCloudSyncMessage({
      type: EXTENSION_RUNTIME_MESSAGES.FLUSH_CLOUD_SYNC,
      url: 'https://desk.example.com/sub/api/v1/config',
      body: '{}',
    });
    assert.equal(missingSender.ok, false);
    assert.equal(missingSender.reason, 'unauthorized-sender');

    const noRuntimeController = createServiceWorkerController({
      getRuntimeId: () => null,
      readStoredServerUrl: async () => configuredServerUrl,
      readStoredAuthToken: async () => 'live-token',
      fetchFn: async () => ({ ok: true, status: 200 }),
    });
    const noRuntimeOutcome = await noRuntimeController.handleFlushCloudSyncMessage(
      {
        type: EXTENSION_RUNTIME_MESSAGES.FLUSH_CLOUD_SYNC,
        url: 'https://desk.example.com/sub/api/v1/config',
        body: '{}',
      },
      { id: 'own-ext-id' },
    );
    assert.equal(noRuntimeOutcome.ok, false);
    assert.equal(noRuntimeOutcome.reason, 'unauthorized-sender');

    // 4. Logged-out / missing authoritative token -> MUST return 'unauthorized' and NEVER send bare PUT
    liveStoredToken = null;
    const unauthOutcome = await controller.handleFlushCloudSyncMessage(
      {
        type: EXTENSION_RUNTIME_MESSAGES.FLUSH_CLOUD_SYNC,
        url: 'https://desk.example.com/sub/api/v1/config',
        token: 'stale-message-token-must-not-bypass-logout',
        body: '{}',
      },
      { id: 'own-ext-id' },
    );
    assert.equal(unauthOutcome.ok, false);
    assert.equal(unauthOutcome.reason, 'unauthorized');
    liveStoredToken = 'live-authoritative-jwt';

    // 5. Payload exceeding backend 1MB limit (`QUOTA_LIMITS.JSON_BODY_LIMIT_BYTES`) is rejected
    const oversizedBody = 'a'.repeat(QUOTA_LIMITS.JSON_BODY_LIMIT_BYTES + 1);
    const oversizedOutcome = await controller.handleFlushCloudSyncMessage(
      {
        type: EXTENSION_RUNTIME_MESSAGES.FLUSH_CLOUD_SYNC,
        url: 'https://desk.example.com/sub/api/v1/config',
        body: oversizedBody,
      },
      { id: 'own-ext-id' },
    );
    assert.equal(oversizedOutcome.ok, false);
    assert.equal(oversizedOutcome.reason, 'invalid-body');

    // 6. Reject SSRF / cross-origin / scheme / port / credentials / wrong path
    const blockedCases: Array<{ url: string; expectedReason: string }> = [
      { url: 'https://evil.example.com/sub/api/v1/config', expectedReason: 'origin-mismatch' },
      { url: 'http://desk.example.com/sub/api/v1/config', expectedReason: 'origin-mismatch' },
      { url: 'https://desk.example.com:8443/sub/api/v1/config', expectedReason: 'origin-mismatch' },
      { url: 'http://169.254.169.254/latest/meta-data/', expectedReason: 'origin-mismatch' },
      { url: 'file:///etc/passwd', expectedReason: 'invalid-url' },
      {
        url: 'https://user:pass@desk.example.com/sub/api/v1/config',
        expectedReason: 'invalid-url',
      },
      { url: 'https://desk.example.com/sub/api/v1/auth/logout', expectedReason: 'invalid-path' },
      { url: 'https://desk.example.com/api/v1/config', expectedReason: 'invalid-path' },
    ];
    for (const c of blockedCases) {
      const res = await controller.handleFlushCloudSyncMessage(
        {
          type: EXTENSION_RUNTIME_MESSAGES.FLUSH_CLOUD_SYNC,
          url: c.url,
          body: '{}',
        },
        { id: 'own-ext-id' },
      );
      assert.equal(res.ok, false, `Expected "${c.url}" to be blocked`);
      assert.equal(res.reason, c.expectedReason, `Unexpected reason for "${c.url}"`);
    }

    // No blocked request ever reached fetchFn
    assert.equal(fetchCalls.length, 2);

    // 7. Timeout protection aborts hanging fetch and cleans up timer
    let clearedTimeoutCount = 0;
    const hangingController = createServiceWorkerController({
      getRuntimeId: () => 'own-ext-id',
      readStoredServerUrl: async () => 'https://desk.example.com',
      readStoredAuthToken: async () => 'live-token',
      flushTimeoutMs: 25,
      cancelTimeout: (id) => {
        clearedTimeoutCount += 1;
        clearTimeout(id);
      },
      fetchFn: (_input, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            const abortErr = new Error('The operation was aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        }),
    });
    const timeoutOutcome = await hangingController.handleFlushCloudSyncMessage(
      {
        type: EXTENSION_RUNTIME_MESSAGES.FLUSH_CLOUD_SYNC,
        url: 'https://desk.example.com/api/v1/config',
        body: '{}',
      },
      { id: 'own-ext-id' },
    );
    assert.equal(timeoutOutcome.ok, false);
    assert.equal(timeoutOutcome.reason, 'timeout');
    assert.equal(clearedTimeoutCount, 1);

    // Non-matching message type is safely ignored
    configuredServerUrl = 'https://webdesk.dyos.top';
    const ignored = await controller.handleFlushCloudSyncMessage({ type: 'UNRELATED' });
    assert.equal(ignored.ok, false);
    assert.equal(ignored.reason, 'ignored');
  });

  it('clears and suppresses context menus when CONTEXT_MENU_ENABLED is false and restores live on toggle', async () => {
    let contextMenuEnabled = false;
    let persistedSig: string | null = null;
    let removeAllCalls = 0;
    const createdIds: string[] = [];

    const controller = createServiceWorkerController({
      hasContextMenusCreate: () => true,
      readStoredContextMenuEnabled: async () => contextMenuEnabled,
      readStoredMeta: async () => ({
        pages: [{ id: 'p-main', name: '主页', folders: [] }],
      }),
      readStoredLocale: async () => 'zh-CN',
      getPersistedMenuSignature: async () => persistedSig,
      setPersistedMenuSignature: async (sig) => {
        persistedSig = sig;
      },
      clearPersistedMenuSignature: async () => {
        persistedSig = null;
      },
      removeAllContextMenus: async () => {
        removeAllCalls += 1;
        createdIds.length = 0;
      },
      createContextMenuItem: async (def) => {
        createdIds.push(def.id);
        return true;
      },
      syncPendingBadge: async () => undefined,
    });

    // 1. Lifecycle init while disabled clears menus, persists '__disabled__', and creates 0 items
    await controller.handleLifecycleInit();
    assert.equal(removeAllCalls, 1);
    assert.equal(createdIds.length, 0);
    assert.equal(persistedSig, '__disabled__');
    assert.equal(computeContextMenuPagesSignature([], 'zh-CN', false), '__disabled__');

    // 2. Meta or locale updates while disabled stay deduped without rebuilding or calling removeAll
    const metaUpdateWhileDisabled = await controller.handleStorageChanged(
      {
        [EXTENSION_STORAGE_KEYS.META]: {
          newValue: {
            pages: [
              { id: 'p-1', name: '工作', folders: [] },
              { id: 'p-2', name: '学习', folders: [] },
            ],
          },
        },
      },
      'local',
    );
    assert.equal(metaUpdateWhileDisabled.rebuiltMenu, false);
    assert.equal(removeAllCalls, 1);
    assert.equal(createdIds.length, 0);

    // 3. Toggling CONTEXT_MENU_ENABLED -> true via storage.onChanged immediately rebuilds full menus
    contextMenuEnabled = true;
    const reenabledOutcome = await controller.handleStorageChanged(
      {
        [EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED]: { oldValue: false, newValue: true },
      },
      'local',
    );
    assert.equal(reenabledOutcome.rebuiltMenu, true);
    assert.equal(removeAllCalls, 2);
    assert.ok(createdIds.includes(MENU_ID_ADD_PAGE));
    assert.ok(createdIds.includes(MENU_ID_ADD_LINK));
    assert.ok(createdIds.includes(MENU_ID_CLIP_NOTE));
    assert.ok(createdIds.includes(MENU_ID_CLIP_TODO));
    assert.notEqual(persistedSig, '__disabled__');

    // 4. Toggling CONTEXT_MENU_ENABLED -> false via storage.onChanged immediately wipes all menus
    contextMenuEnabled = false;
    const disabledAgain = await controller.handleStorageChanged(
      {
        [EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED]: { oldValue: true, newValue: false },
      },
      'local',
    );
    assert.equal(disabledAgain.rebuiltMenu, true);
    assert.equal(removeAllCalls, 3);
    assert.equal(createdIds.length, 0);
    assert.equal(persistedSig, '__disabled__');

    controller.dispose();
  });
});

afterEach(() => {
  // Keep test suite isolated
});
