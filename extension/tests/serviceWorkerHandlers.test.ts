import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  EXTENSION_STORAGE_KEYS,
  buildPendingBookmarkKey,
  type PendingExtensionBookmark,
} from '@webdesk/shared';
import {
  MENU_ID_ADD_LINK,
  MENU_ID_ADD_LINK_DOCK,
  MENU_ID_ADD_PAGE,
  MENU_ID_ADD_PAGE_ROOT,
  type ContextMenuItemDefinition,
} from '../src/shared/extensionUx.ts';
import {
  ACTION_FEEDBACK_BADGE_DURATION_MS,
  COMMAND_OPEN_WEBDESK,
  createServiceWorkerController,
} from '../src/background/handlers.ts';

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

    // 4. Local pending REMOVAL (consumed by New Tab) while feedback timer active -> cancels timer & syncs badge
    const removeDuringFeedback = await controller.handleStorageChanged(
      { [buildPendingBookmarkKey('a2')]: { oldValue: { id: 'a2' }, newValue: undefined } },
      'local',
    );
    assert.equal(removeDuringFeedback.clearedFeedbackTimer, true);
    assert.equal(removeDuringFeedback.syncedBadge, true);
    assert.equal(controller.hasActiveFeedbackTimer(), false);
    assert.equal(badgeSyncCount, 2);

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
});
