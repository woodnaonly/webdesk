import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createDesktopCollisionDetection } from '../src/components/desktop/dnd/collisionDetection.ts';
import {
  evaluateGridDropIntent,
  parseHoveredPageDotIndex,
  resolveDragEndDecision,
} from '../src/components/desktop/dnd/dragFeedbackLogic.ts';
import type { ActiveDragMeta } from '../src/components/desktop/dnd/types.ts';
import { createMinimalDefaultDesktopConfig } from '../src/data/minimalDefaults.ts';
import {
  normalizeDesktopItemMetadata,
  normalizeDesktopPages,
  sanitizeLayoutSettings,
} from '../src/store/desktop/configSanitizer.ts';
import { computeMergedFolderPageItems } from '../src/store/desktop/itemTreeHelpers.ts';
import type { DesktopConfig, DesktopItem, IconSettings } from '../src/types/index.ts';
import { mergeDesktopConfigsCore } from '../src/utils/configMergeCore.ts';
import {
  FREE_VIEWPORT_MARGIN_PX,
  type SnapObstacle,
  computeAlignedFreeGridPositions,
  computeFreeGridLines,
  computeFreeGridMetrics,
  computeMagneticSnap,
  computeSimulatedGridPositions,
  computeTileBoxMetrics,
  rectsIntersect,
  resolveFreePositionToViewport,
  resolveGroupNonOverlappingPositions,
  resolveNonOverlappingPosition,
  resolvePageFreeDisplayPlacements,
  sanitizeFreePosition,
  snapRectToGrid,
  viewportToFreePosition,
} from '../src/utils/freeLayout.ts';

const DEFAULT_ICON_SETTINGS: Pick<
  IconSettings,
  'size' | 'gapX' | 'gapY' | 'maxWidth' | 'showName' | 'nameFontSize'
> = {
  size: 68,
  gapX: 24,
  gapY: 28,
  maxWidth: 1120,
  showName: true,
  nameFontSize: 12,
};

describe('Free Layout geometry engine: smart anchors, snapping, anti-overlap & group drag', () => {
  it('keeps 4 bottom-left weather cards cohesive & non-overlapping across 1920px, 2560px, and 1280px viewports', () => {
    const weatherItems: DesktopItem[] = ['合肥', '上海', '南宁', '北京'].map((city, idx) => ({
      id: `w-${idx}`,
      type: 'widget',
      widgetType: 'weather',
      name: `${city}天气`,
      size: '2x1',
      config: { city },
      freePos: { anchor: 'bl', x: 16 + idx * 176, y: 16 },
    }));

    for (const viewport of [
      { width: 1920, height: 1080 },
      { width: 2560, height: 1440 },
      { width: 1280, height: 720 },
    ]) {
      const placements = resolvePageFreeDisplayPlacements({
        items: weatherItems,
        viewport,
        iconSettings: DEFAULT_ICON_SETTINGS,
      });

      assert.equal(placements.length, 4);
      // All 4 cards sit on the exact same bottom row
      const firstTop = placements[0].top;
      for (let i = 0; i < placements.length; i += 1) {
        assert.equal(placements[i].top, firstTop, `Card ${i} stays aligned on bottom row`);
        assert.equal(
          placements[i].top + placements[i].metrics.totalHeight,
          viewport.height - 16,
          `Card ${i} stays pinned 16px from viewport bottom`,
        );
      }
      // Spacing between adjacent cards remains uniform and non-overlapping
      for (let i = 1; i < placements.length; i += 1) {
        assert.equal(placements[i].left - placements[i - 1].left, 176);
        assert.ok(placements[i].left > placements[i - 1].left + placements[i - 1].metrics.width);
      }
    }
  });

  it('keeps top-center (tc) grid snapshot items centered cleanly when viewport width changes', () => {
    const metrics = computeTileBoxMetrics({ type: 'folder', size: '1x1' }, DEFAULT_ICON_SETTINGS);
    const pos = viewportToFreePosition(
      800,
      260,
      metrics,
      { width: 1920, height: 1080 },
      {
        preferredAnchor: 'tc',
      },
    );
    assert.equal(pos.anchor, 'tc');
    assert.equal(pos.x, 800 - 960);
    assert.equal(pos.y, 260);

    const onWide = resolveFreePositionToViewport(pos, metrics, { width: 2560, height: 1440 });
    assert.equal(onWide.left, 1280 - 160);
    assert.equal(onWide.top, 260);

    // Clamps cleanly inside tiny viewports without disappearing off-screen
    const onTiny = resolveFreePositionToViewport({ anchor: 'br', x: -500, y: -200 }, metrics, {
      width: 800,
      height: 600,
    });
    assert.ok(onTiny.left >= FREE_VIEWPORT_MARGIN_PX);
    assert.ok(onTiny.left + metrics.width <= 800 - FREE_VIEWPORT_MARGIN_PX);
    assert.ok(onTiny.top >= FREE_VIEWPORT_MARGIN_PX);
    assert.ok(onTiny.top + metrics.totalHeight <= 600 - FREE_VIEWPORT_MARGIN_PX);
  });

  it('snaps magnetically to sibling edges, standard gapX spacing, and viewport edges unless Alt bypasses snap', () => {
    const sibling: SnapObstacle = {
      id: 'w-1',
      left: 16,
      top: 996,
      width: 160,
      height: 68,
      bodyHeight: 68,
      hasExternalLabel: false,
      anchor: 'bl',
      kind: 'card',
    };

    // Dragging a second 2x1 card close to sibling.right + gapX (16 + 160 + 24 = 200) & sibling.top (996)
    const snapped = computeMagneticSnap({
      left: 204,
      top: 992,
      width: 160,
      bodyHeight: 68,
      totalHeight: 68,
      hasExternalLabel: false,
      viewport: { width: 1920, height: 1080 },
      obstacles: [sibling],
      gapX: 24,
      gapY: 28,
      effectiveGapY: 28,
      snapEnabled: true,
    });

    assert.equal(snapped.left, 200);
    assert.equal(snapped.top, 996);
    assert.equal(snapped.matchedAnchorHint, 'bl');
    assert.equal(snapped.guides.length, 2);
    assert.ok(snapped.guides.some((g) => g.axis === 'x' && g.kind === 'gap'));
    assert.ok(snapped.guides.some((g) => g.axis === 'y' && g.kind === 'edge'));

    // With Alt snap bypass disabled -> preserves exact raw drop position and zero guide lines
    const unsnapped = computeMagneticSnap({
      left: 204,
      top: 992,
      width: 160,
      bodyHeight: 68,
      totalHeight: 68,
      hasExternalLabel: false,
      viewport: { width: 1920, height: 1080 },
      obstacles: [sibling],
      gapX: 24,
      gapY: 28,
      effectiveGapY: 28,
      snapEnabled: false,
    });
    assert.equal(unsnapped.left, 204);
    assert.equal(unsnapped.top, 992);
    assert.deepEqual(unsnapped.guides, []);
  });

  it('strictly pushes overlapping drops away from sibling cards and visible system controls', () => {
    const obstacles: SnapObstacle[] = [
      {
        id: 'system:search',
        left: 420,
        top: 170,
        width: 600,
        height: 46,
        bodyHeight: 46,
        hasExternalLabel: false,
        kind: 'system',
      },
      {
        id: 'card-a',
        left: 16,
        top: 800,
        width: 160,
        height: 68,
        bodyHeight: 68,
        hasExternalLabel: false,
        anchor: 'bl',
        kind: 'card',
      },
    ];

    // Drop overlapping system search bar -> nudged out with >= 8px clearance
    const fromSearch = resolveNonOverlappingPosition({
      left: 600,
      top: 165,
      width: 160,
      totalHeight: 68,
      viewport: { width: 1440, height: 900 },
      obstacles,
    });
    assert.equal(fromSearch.nudged, true);
    assert.equal(
      rectsIntersect(
        { left: fromSearch.left, top: fromSearch.top, width: 160, height: 68 },
        obstacles[0],
        8,
      ),
      false,
    );

    // Drop overlapping sibling card -> nudged cleanly next to card-a
    const fromCard = resolveNonOverlappingPosition({
      left: 40,
      top: 810,
      width: 160,
      totalHeight: 68,
      viewport: { width: 1440, height: 900 },
      obstacles,
    });
    assert.equal(fromCard.nudged, true);
    assert.equal(
      rectsIntersect(
        { left: fromCard.left, top: fromCard.top, width: 160, height: 68 },
        obstacles[1],
        4,
      ),
      false,
    );
  });

  it('preserves rigid relative formation when multi-select batch dragging 4 weather cards to bottom-left', () => {
    const movingCards = [0, 1, 2, 3].map((i) => ({
      id: `w-${i}`,
      startLeft: 400 + i * 180,
      startTop: 340,
      width: 160,
      totalHeight: 68,
    }));

    const dockKeepout: SnapObstacle = {
      id: 'system:dock',
      left: 600,
      top: 830,
      width: 240,
      height: 60,
      bodyHeight: 60,
      hasExternalLabel: false,
      kind: 'system',
    };

    const resolved = resolveGroupNonOverlappingPositions({
      movingCards,
      deltaX: -380,
      deltaY: 470,
      viewport: { width: 1440, height: 900 },
      staticObstacles: [dockKeepout],
    });

    const p0 = resolved.get('w-0');
    const p1 = resolved.get('w-1');
    const p2 = resolved.get('w-2');
    const p3 = resolved.get('w-3');
    assert.ok(p0 && p1 && p2 && p3);
    // Relative horizontal spacing (180px) and shared row top stay strictly preserved
    assert.equal(p1.left - p0.left, 180);
    assert.equal(p2.left - p1.left, 180);
    assert.equal(p3.left - p2.left, 180);
    assert.equal(p0.top, p1.top);
    assert.equal(p1.top, p2.top);
    assert.equal(p2.top, p3.top);
    // None of the 4 cards overlap the dock keepout
    for (const [idx, p] of [p0, p1, p2, p3].entries()) {
      assert.equal(
        rectsIntersect({ left: p.left, top: p.top, width: 160, height: 68 }, dockKeepout, 8),
        false,
        `Card ${idx} must not collide with dock`,
      );
    }
  });

  it('places newly added items without displacing explicitly positioned free-layout cards', () => {
    const existing: DesktopItem = {
      id: 'pinned-card',
      type: 'widget',
      widgetType: 'weather',
      name: '南宁',
      size: '2x1',
      freePos: { anchor: 'bl', x: 20, y: 20 },
    };
    const newlyAdded: DesktopItem = {
      id: 'new-link',
      type: 'link',
      name: 'Docs',
      url: 'https://example.com',
      size: '1x1',
    };

    const placements = resolvePageFreeDisplayPlacements({
      items: [newlyAdded, existing],
      viewport: { width: 1440, height: 900 },
      iconSettings: DEFAULT_ICON_SETTINGS,
    });

    const existingPlacement = placements.find((p) => p.id === 'pinned-card');
    const newPlacement = placements.find((p) => p.id === 'new-link');
    assert.ok(existingPlacement && newPlacement);
    assert.equal(existingPlacement.left, 20);
    assert.equal(existingPlacement.top, 900 - existingPlacement.metrics.totalHeight - 20);
    assert.equal(
      rectsIntersect(
        {
          left: existingPlacement.left,
          top: existingPlacement.top,
          width: existingPlacement.metrics.width,
          height: existingPlacement.metrics.totalHeight,
        },
        {
          left: newPlacement.left,
          top: newPlacement.top,
          width: newPlacement.metrics.width,
          height: newPlacement.metrics.totalHeight,
        },
        0,
      ),
      false,
    );
  });

  it('computes non-overlapping simulated centered grid positions for reset-to-grid', () => {
    const items: DesktopItem[] = [
      { id: 'f1', type: 'folder', name: '设计', size: '1x1', children: [] },
      { id: 'w1', type: 'widget', widgetType: 'weather', name: '天气', size: '2x1' },
      { id: 'l1', type: 'link', name: 'GitHub', url: 'https://github.com', size: '1x1' },
    ];
    const simulated = computeSimulatedGridPositions({
      items,
      viewport: { width: 1440, height: 900 },
      iconSettings: DEFAULT_ICON_SETTINGS,
    });
    assert.equal(simulated.f1.anchor, 'tc');
    assert.equal(simulated.w1.anchor, 'tc');
    assert.equal(simulated.l1.anchor, 'tc');
    assert.ok(simulated.w1.x > simulated.f1.x);
    assert.ok(simulated.l1.x > simulated.w1.x);
  });

  it('snaps free drags to centered full/half grid across viewport while letting 8px magnetic targets win', () => {
    const viewport = { width: 1440, height: 900 };
    const grid = computeFreeGridMetrics({
      viewport,
      iconSettings: DEFAULT_ICON_SETTINGS,
    });
    // Full step = 68 + 24 = 92; half step = 46
    assert.equal(grid.trackStepX, 92);
    assert.equal(grid.halfStepX, 46);
    assert.equal(grid.originX > 0, true);

    // 1. Far from any obstacle/edge -> forced snap onto nearest full/half grid line (top half)
    const freeTopSnap = computeMagneticSnap({
      left: grid.originX + 46 + 17, // closer to +1 half-step (46) than 0 or 92
      top: grid.topOriginY + 20, // closer to row 0 than +halfStepY
      width: 68,
      bodyHeight: 68,
      totalHeight: 92,
      hasExternalLabel: true,
      viewport,
      obstacles: [],
      gapX: DEFAULT_ICON_SETTINGS.gapX,
      gapY: DEFAULT_ICON_SETTINGS.gapY,
      effectiveGapY: grid.effectiveGapY,
      snapEnabled: true,
      gridMetrics: grid,
    });
    assert.equal(freeTopSnap.left, grid.originX + 46);
    assert.equal(freeTopSnap.top, grid.topOriginY);

    // 2. Bottom half anchors upward from viewport bottom margin (12px)
    const bottomSnapped = snapRectToGrid(
      grid.originX + 92 + 12,
      viewport.height - 68 - 30,
      160,
      68,
      grid,
    );
    assert.equal(bottomSnapped.vertHalf, 'bottom');
    assert.equal(bottomSnapped.left, grid.originX + 92);
    assert.equal(bottomSnapped.top + 68, viewport.height - FREE_VIEWPORT_MARGIN_PX);

    // 3. Within 8px of a system keepout control -> prefers magnetic alignment over grid line
    const systemBar: SnapObstacle = {
      id: 'system:search',
      left: 500,
      top: 170,
      width: 440,
      height: 46,
      bodyHeight: 46,
      hasExternalLabel: false,
      kind: 'system',
    };
    const magneticPriority = computeMagneticSnap({
      left: 504, // 4px from systemBar.left (500)
      top: 228, // 4px from systemBar bottom + 8px padding (224)
      width: 160,
      bodyHeight: 68,
      totalHeight: 68,
      hasExternalLabel: false,
      viewport,
      obstacles: [systemBar],
      gapX: DEFAULT_ICON_SETTINGS.gapX,
      gapY: DEFAULT_ICON_SETTINGS.gapY,
      effectiveGapY: grid.effectiveGapY,
      snapEnabled: true,
      gridMetrics: grid,
    });
    assert.equal(magneticPriority.left, 500);
    assert.equal(magneticPriority.top, 224);
    assert.equal(magneticPriority.guides.length, 2);

    // 4. Holding Alt bypasses both grid and magnetic snap
    const bypassed = computeMagneticSnap({
      left: grid.originX + 19,
      top: grid.topOriginY + 19,
      width: 68,
      bodyHeight: 68,
      totalHeight: 92,
      hasExternalLabel: true,
      viewport,
      obstacles: [systemBar],
      gapX: DEFAULT_ICON_SETTINGS.gapX,
      gapY: DEFAULT_ICON_SETTINGS.gapY,
      effectiveGapY: grid.effectiveGapY,
      snapEnabled: false,
      gridMetrics: grid,
    });
    assert.equal(bypassed.left, grid.originX + 19);
    assert.equal(bypassed.top, grid.topOriginY + 19);

    // 5. Reference grid lines include full & half tiers for both top and bottom bands
    const lines = computeFreeGridLines(grid);
    assert.ok(lines.some((l) => l.axis === 'x' && l.tier === 'full'));
    assert.ok(lines.some((l) => l.axis === 'x' && l.tier === 'half'));
    assert.ok(lines.some((l) => l.axis === 'y' && l.band === 'top' && l.tier === 'full'));
    assert.ok(lines.some((l) => l.axis === 'y' && l.band === 'bottom' && l.tier === 'full'));
  });

  it('nudges overlapping single and grouped drops onto valid full/half grid cells', () => {
    const viewport = { width: 1440, height: 900 };
    const grid = computeFreeGridMetrics({
      viewport,
      iconSettings: DEFAULT_ICON_SETTINGS,
    });
    const blocker: SnapObstacle = {
      id: 'blocker',
      left: grid.originX,
      top: grid.topOriginY,
      width: 160,
      height: 68,
      bodyHeight: 68,
      hasExternalLabel: false,
      anchor: 'tl',
      kind: 'card',
    };

    const single = resolveNonOverlappingPosition({
      left: grid.originX + 20,
      top: grid.topOriginY + 4,
      width: 160,
      totalHeight: 68,
      viewport,
      obstacles: [blocker],
      gridMetrics: grid,
    });
    assert.equal(single.nudged, true);
    assert.equal(
      rectsIntersect({ left: single.left, top: single.top, width: 160, height: 68 }, blocker, 4),
      false,
    );
    // Resulting coordinate aligns cleanly to halfStepX relative to originX
    const remX = Math.abs((single.left - grid.originX) % grid.halfStepX);
    assert.ok(remX <= 1 || Math.abs(remX - grid.halfStepX) <= 1);

    const groupResolved = resolveGroupNonOverlappingPositions({
      movingCards: [
        {
          id: 'g1',
          startLeft: grid.originX,
          startTop: grid.topOriginY,
          width: 68,
          totalHeight: 68,
        },
        {
          id: 'g2',
          startLeft: grid.originX + 92,
          startTop: grid.topOriginY,
          width: 68,
          totalHeight: 68,
        },
      ],
      deltaX: 0,
      deltaY: 0,
      viewport,
      staticObstacles: [blocker],
      gridMetrics: grid,
    });
    const p1 = groupResolved.get('g1');
    const p2 = groupResolved.get('g2');
    assert.ok(p1 && p2);
    assert.equal(p2.left - p1.left, 92);
    assert.equal(p1.top, p2.top);
    assert.equal(
      rectsIntersect({ left: p1.left, top: p1.top, width: 68, height: 68 }, blocker, 4),
      false,
    );
  });

  it('aligns existing free-layout cards in-place to nearest grid without resetting bottom cards to center', () => {
    const viewport = { width: 1440, height: 900 };
    const grid = computeFreeGridMetrics({
      viewport,
      iconSettings: DEFAULT_ICON_SETTINGS,
    });
    const items: DesktopItem[] = [
      {
        id: 'w-left',
        type: 'widget',
        widgetType: 'weather',
        name: '上海天气',
        size: '2x1',
        freePos: { anchor: 'bl', x: grid.originX + 18, y: 27 },
      },
      {
        id: 'w-right',
        type: 'widget',
        widgetType: 'weather',
        name: '北京天气',
        size: '2x1',
        freePos: { anchor: 'bl', x: grid.originX + 18 + 168, y: 31 },
      },
    ];

    const aligned = computeAlignedFreeGridPositions({
      items,
      viewport,
      iconSettings: DEFAULT_ICON_SETTINGS,
    });
    assert.equal(aligned['w-left'].anchor, 'bl');
    assert.equal(aligned['w-right'].anchor, 'bl');
    // Both cards stay flush to the bottom baseline grid and align to horizontal half/full tracks
    assert.equal(aligned['w-left'].y, FREE_VIEWPORT_MARGIN_PX);
    assert.equal(aligned['w-right'].y, FREE_VIEWPORT_MARGIN_PX);
    assert.ok(aligned['w-right'].x >= aligned['w-left'].x + 160 + 4);
    const leftRem = Math.abs((aligned['w-left'].x - grid.originX) % grid.halfStepX);
    assert.ok(leftRem <= 1 || Math.abs(leftRem - grid.halfStepX) <= 1);
  });
});

describe('Free Layout sanitizer, folder merge, 3-way cloud merge, and DnD routing', () => {
  it('sanitizes valid freePos & page layoutMode while dropping malformed values', () => {
    assert.deepEqual(sanitizeFreePosition({ anchor: 'bl', x: 16.4, y: 18.6 }), {
      anchor: 'bl',
      x: 16,
      y: 19,
    });
    assert.equal(sanitizeFreePosition({ anchor: 'invalid', x: 0, y: 0 }), undefined);
    assert.equal(sanitizeFreePosition({ anchor: 'tl', x: Number.NaN, y: 10 }), undefined);

    const normalizedItem = normalizeDesktopItemMetadata({
      id: 'i1',
      type: 'link',
      name: 'Test',
      size: '1x1',
      url: 'https://example.com',
      freePos: { anchor: 'br', x: 24, y: 32 },
    });
    assert.deepEqual(normalizedItem.freePos, { anchor: 'br', x: 24, y: 32 });

    const pages = normalizeDesktopPages([
      {
        id: 'p1',
        name: '自由页',
        layoutMode: 'free',
        layoutLocked: true,
        items: [normalizedItem],
      },
      {
        id: 'p2',
        name: '网格页',
        layoutMode: 'grid',
        layoutLocked: false,
        items: [],
      },
    ]);
    assert.equal(pages[0].layoutMode, 'free');
    assert.equal(pages[0].layoutLocked, true);
    assert.equal(pages[1].layoutMode, undefined);
    assert.equal(pages[1].layoutLocked, undefined);

    const defaults = createMinimalDefaultDesktopConfig().settings.layout;
    assert.equal(sanitizeLayoutSettings({ freeSnapToGrid: false }, defaults).freeSnapToGrid, false);
    assert.equal(sanitizeLayoutSettings({ freeSnapToGrid: true }, defaults).freeSnapToGrid, true);
    assert.equal(sanitizeLayoutSettings({}, defaults).freeSnapToGrid, undefined);
  });

  it('inherits target freePos when merging two icons into a folder and clears freePos on children', () => {
    const items: DesktopItem[] = [
      {
        id: 'src',
        type: 'link',
        name: 'A',
        url: 'https://a.example',
        size: '1x1',
        freePos: { anchor: 'tl', x: 40, y: 300 },
      },
      {
        id: 'dst',
        type: 'link',
        name: 'B',
        url: 'https://b.example',
        size: '1x1',
        freePos: { anchor: 'br', x: 48, y: 64 },
      },
    ];

    const merged = computeMergedFolderPageItems(items, 'src', 'dst', '组合文件夹');
    assert.ok(merged && merged.length === 1);
    assert.equal(merged[0].type, 'folder');
    assert.deepEqual(merged[0].freePos, { anchor: 'br', x: 48, y: 64 });
    assert.equal(merged[0].children?.[0].freePos, undefined);
    assert.equal(merged[0].children?.[1].freePos, undefined);
  });

  it('preserves local free-layout mode, lock state, and folder freePos during 3-way cloud merge', () => {
    const base: DesktopConfig = createMinimalDefaultDesktopConfig();
    base.pages = [
      {
        id: 'page-home',
        name: '首页',
        items: [
          {
            id: 'folder-1',
            type: 'folder',
            name: '工具',
            size: '1x1',
            children: [
              { id: 'c1', type: 'link', name: 'GitHub', url: 'https://github.com', size: '1x1' },
            ],
          },
        ],
      },
    ];

    const local: DesktopConfig = structuredClone(base);
    local.pages[0].layoutMode = 'free';
    local.pages[0].layoutLocked = true;
    local.pages[0].items[0].freePos = { anchor: 'bl', x: 24, y: 24 };

    const remote: DesktopConfig = structuredClone(base);
    // Remote renamed the folder concurrently without changing layoutMode/freePos
    remote.pages[0].items[0].name = '开发工具';

    const { merged } = mergeDesktopConfigsCore({ local, remote, base });
    assert.equal(merged.pages[0].layoutMode, 'free');
    assert.equal(merged.pages[0].layoutLocked, true);
    assert.equal(merged.pages[0].items[0].name, '开发工具');
    assert.deepEqual(merged.pages[0].items[0].freePos, { anchor: 'bl', x: 24, y: 24 });
  });

  it('routes free-zone DnD collisions & drop decisions for free-drop, center merge, dock, and multi-select', () => {
    const items: DesktopItem[] = [
      { id: 'link-a', type: 'link', name: 'A', url: 'https://a.example', size: '1x1' },
      { id: 'folder-b', type: 'folder', name: '文件夹B', size: '1x1', children: [] },
      { id: 'widget-w', type: 'widget', widgetType: 'weather', name: '天气', size: '2x1' },
    ];

    // PageDot hover supports zone === 'free'
    assert.equal(parseHoveredPageDotIndex('pagedot:1', 'free', 2, 0), 1);

    // Single free link hovered over folder center -> merge intent
    const freeDrag: ActiveDragMeta = {
      dndId: 'free:link-a',
      zone: 'free',
      itemId: 'link-a',
      item: items[0],
      pageIndex: 0,
      canMoveToDock: true,
    };
    const mergeIntent = evaluateGridDropIntent({
      activeDrag: freeDrag,
      overRawId: 'free:folder-b',
      overRect: { left: 200, top: 200, width: 68, height: 68 },
      activeTranslatedRect: { left: 200, top: 200, width: 68, height: 68 },
      currentPointer: { x: 234, y: 234 },
      pageItems: items,
    });
    assert.equal(mergeIntent.kind, 'merge');

    // Dropping on empty free canvas resolves to 'free-drop'
    const freeDropDecision = resolveDragEndDecision({
      drag: freeDrag,
      overRawId: 'zone:free-canvas',
      finalPointer: { x: 80, y: 800 },
      panelRect: null,
      alreadyDeliveredPage: null,
      activePageIdx: 0,
      pages: [{ name: '首页', items }],
      dock: [],
    });
    assert.deepEqual(freeDropDecision, { type: 'free-drop', pageIndex: 0 });

    // Multi-select group drag never triggers accidental folder merge or dock pin
    const groupDrag: ActiveDragMeta = {
      ...freeDrag,
      canMoveToDock: false,
      selectedIds: ['link-a', 'widget-w'],
    };
    const groupDecision = resolveDragEndDecision({
      drag: groupDrag,
      overRawId: 'free:folder-b',
      overRect: { left: 200, top: 200, width: 68, height: 68 },
      finalPointer: { x: 234, y: 234 },
      panelRect: null,
      alreadyDeliveredPage: null,
      activePageIdx: 0,
      pages: [{ name: '首页', items }],
      dock: [],
    });
    assert.deepEqual(groupDecision, { type: 'free-drop', pageIndex: 0 });

    // Dragging a dock item onto free canvas resolves to 'move-dock-to-free'
    const dockItem = {
      id: 'd1',
      type: 'link' as const,
      name: 'DockLink',
      url: 'https://d.example',
    };
    const dockDrag: ActiveDragMeta = {
      dndId: 'dock:d1',
      zone: 'dock',
      itemId: 'd1',
      dockItem,
      canMoveToDock: true,
    };
    const dockToFree = resolveDragEndDecision({
      drag: dockDrag,
      overRawId: 'zone:free-canvas',
      finalPointer: { x: 100, y: 760 },
      panelRect: null,
      alreadyDeliveredPage: null,
      activePageIdx: 0,
      pages: [{ name: '首页', items }],
      dock: [dockItem],
    });
    assert.equal(dockToFree.type, 'move-dock-to-free');

    // Collision detection for zone === 'free' falls back to 'zone:free-canvas' when pointer hits empty wallpaper
    const detector = createDesktopCollisionDetection(() => null, {
      pointerWithinFn: () => [],
      closestCenterFn: () => [],
    });
    const hits = detector({
      active: {
        id: 'free:widget-w',
        data: { current: { zone: 'free' } },
      },
      droppableContainers: [
        { id: 'free:widget-w' },
        { id: 'free:link-a' },
        { id: 'zone:free-canvas' },
      ],
      pointerCoordinates: { x: 40, y: 820 },
    } as unknown as Parameters<typeof detector>[0]);
    assert.deepEqual(hits, [{ id: 'zone:free-canvas' }]);
  });
});
