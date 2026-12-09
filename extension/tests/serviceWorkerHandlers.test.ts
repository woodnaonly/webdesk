import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  ACTION_FEEDBACK_BADGE_STALE_MS,
  buildPendingBookmarkKey,
  EXTENSION_STORAGE_KEYS,
  type PendingExtensionBookmark,
} from '@webdesk/shared';
import {
  ACTION_FEEDBACK_BADGE_DURATION_MS,
  COMMAND_OPEN_WEBDESK,
  createServiceWorkerController,
  defaultCreateContextMenuItem,
} from '../src/background/handlers.ts';
import {
  type ContextMenuItemDefinition,
  healStaleActionFeedbackBadge,
  MENU_ID_ADD_LINK,
  MENU_ID_ADD_LINK_DOCK,
  MENU_ID_ADD_PAGE,
  MENU_ID_ADD_PAGE_ROOT,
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
    assert.equal(res1.itemCount, 10);
    assert.equal(res2.itemCount, 12);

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
    assert.equal(menuCreateCount, 10);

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

    // 2. Partial creation failure must clean up partial menus, clear stale signature, and retry next time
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
    assert.equal(persistedSig, null);
    assert.equal(clearCount, 1);
    assert.equal(
      removeAllCount,
      2,
      'Expected removeAllContextMenus before creation AND again for cleanup after partial failure',
    );

    // 3. Cold wakeup with no persisted signature runs non-forced fallback and succeeds on retry
    shouldFailCreate = false;
    const wakeupOutcome = await controller.ensureContextMenusOnWakeup();
    assert.equal(wakeupOutcome?.rebuilt, true);
    assert.equal(persistedSig, '__single__');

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
});

afterEach(() => {
  // Keep test suite isolated
});
