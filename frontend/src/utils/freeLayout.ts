import type {
  DesktopItem,
  FreePosition,
  FreePositionAnchor,
  IconSettings,
  PageLayoutMode,
} from '../types/index.ts';
import { getEffectiveRowGap, getTileDimensions, parseItemSize } from './layout.ts';
import { resolveTextScaleFactor } from './themeTokens.ts';

export const FREE_VIEWPORT_MARGIN_PX = 12;
export const FREE_SNAP_THRESHOLD_PX = 8;
export const FREE_CARD_CLEARANCE_PX = 4;
export const FREE_SYSTEM_KEEPOUT_PADDING_PX = 8;
export const FREE_NARROW_BREAKPOINT_PX = 640;
export const FREE_VERTICAL_HALF_RATIO = 0.58;

export interface ViewportSize {
  width: number;
  height: number;
}

export interface LayoutRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface TileBoxMetrics {
  width: number;
  height: number;
  /** Total collision height including external label below 1x1 / folder tiles when showName is ON */
  totalHeight: number;
  hasExternalLabel: boolean;
  effectiveGapY: number;
}

export interface SnapObstacle extends LayoutRect {
  id: string;
  bodyHeight: number;
  hasExternalLabel: boolean;
  anchor?: FreePositionAnchor;
  kind: 'card' | 'system';
}

export interface SnapGuideLine {
  axis: 'x' | 'y';
  /** Screen coordinate along the guide axis (x for vertical line, y for horizontal line) */
  pos: number;
  /** Perpendicular span start (px) */
  start: number;
  /** Perpendicular span end (px) */
  end: number;
  kind: 'edge' | 'center' | 'gap';
}

export interface FreeGridMetrics {
  cols: number;
  iconSize: number;
  gapX: number;
  effectiveGapY: number;
  trackStepX: number;
  halfStepX: number;
  trackStepY: number;
  halfStepY: number;
  originX: number;
  topOriginY: number;
  bottomBaselineY: number;
  splitY: number;
  margin: number;
  viewport: ViewportSize;
}

export interface FreeGridGuideLine {
  axis: 'x' | 'y';
  pos: number;
  start: number;
  end: number;
  tier: 'full' | 'half';
  band?: 'top' | 'bottom';
}

export interface MagneticSnapResult {
  left: number;
  top: number;
  guides: SnapGuideLine[];
  matchedAnchorHint?: FreePositionAnchor;
}

export interface ResolvedFreeCardPlacement {
  id: string;
  left: number;
  top: number;
  metrics: TileBoxMetrics;
}

const VALID_ANCHOR_SET = new Set<string>(['tl', 'tc', 'tr', 'bl', 'bc', 'br']);

export function isValidFreePositionAnchor(value: unknown): value is FreePositionAnchor {
  return typeof value === 'string' && VALID_ANCHOR_SET.has(value);
}

export function isValidPageLayoutMode(value: unknown): value is PageLayoutMode {
  return value === 'grid' || value === 'free';
}

export function sanitizeFreePosition(raw: unknown): FreePosition | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const rec = raw as Record<string, unknown>;
  if (!isValidFreePositionAnchor(rec.anchor)) {
    return undefined;
  }
  const x = typeof rec.x === 'number' ? rec.x : Number(rec.x);
  const y = typeof rec.y === 'number' ? rec.y : Number(rec.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return undefined;
  }
  return {
    anchor: rec.anchor,
    x: Math.round(Math.max(-10_000, Math.min(10_000, x))),
    y: Math.round(Math.max(-10_000, Math.min(10_000, y))),
  };
}

export function clampValue(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

export function computeTileBoxMetrics(
  item: Pick<DesktopItem, 'type' | 'size'>,
  iconSettings: Pick<IconSettings, 'size' | 'gapX' | 'gapY' | 'showName' | 'nameFontSize'>,
  textScale?: number,
  maxCols?: number,
): TileBoxMetrics {
  const scaledNameFontSize = Math.max(
    9,
    Math.min(36, Math.round(iconSettings.nameFontSize * resolveTextScaleFactor(textScale))),
  );
  const effectiveGapY = getEffectiveRowGap(
    iconSettings.gapY,
    iconSettings.showName,
    scaledNameFontSize,
  );
  const rawDims = getTileDimensions(item.size, iconSettings.size, iconSettings.gapX, effectiveGapY);
  const parsedSize = parseItemSize(item.size);
  const clampedCols =
    typeof maxCols === 'number' && maxCols > 0
      ? Math.min(parsedSize.cols, maxCols)
      : parsedSize.cols;
  const width =
    clampedCols < parsedSize.cols
      ? clampedCols * iconSettings.size + Math.max(0, clampedCols - 1) * iconSettings.gapX
      : rawDims.width;
  const height = rawDims.height;

  const isMultiSize = item.size !== '1x1';
  const shouldShowExternalLabel =
    item.type === 'folder' || (item.type !== 'widget' && !isMultiSize);
  const hasExternalLabel = iconSettings.showName && shouldShowExternalLabel;
  const labelExtraHeight = hasExternalLabel ? Math.ceil(scaledNameFontSize * 1.25) + 8 : 0;

  return {
    width,
    height,
    totalHeight: height + labelExtraHeight,
    hasExternalLabel,
    effectiveGapY,
  };
}

export function resolveFreePositionToViewport(
  pos: FreePosition,
  metrics: Pick<TileBoxMetrics, 'width' | 'totalHeight'>,
  viewport: ViewportSize,
  margin = FREE_VIEWPORT_MARGIN_PX,
): { left: number; top: number } {
  const horiz = pos.anchor[1]; // 'l' | 'c' | 'r'
  const vert = pos.anchor[0]; // 't' | 'b'

  let rawLeft: number;
  if (horiz === 'l') {
    rawLeft = pos.x;
  } else if (horiz === 'r') {
    rawLeft = viewport.width - metrics.width - pos.x;
  } else {
    rawLeft = viewport.width / 2 + pos.x;
  }

  let rawTop: number;
  if (vert === 'b') {
    rawTop = viewport.height - metrics.totalHeight - pos.y;
  } else {
    rawTop = pos.y;
  }

  const maxLeft = Math.max(margin, viewport.width - metrics.width - margin);
  const maxTop = Math.max(margin, viewport.height - metrics.totalHeight - margin);

  return {
    left: Math.round(clampValue(rawLeft, margin, maxLeft)),
    top: Math.round(clampValue(rawTop, margin, maxTop)),
  };
}

function computeCenteredGridGeometry(
  viewport: ViewportSize,
  iconSettings: Pick<IconSettings, 'size' | 'gapX' | 'maxWidth'>,
): { cols: number; trackStepX: number; actualGridWidth: number; gridOriginLeft: number } {
  const horizontalPadding = Math.max(16, Math.round(viewport.width * 0.05));
  const availableWidth = Math.max(iconSettings.size, viewport.width - horizontalPadding * 2);
  const effectiveGridWidth = Math.min(availableWidth, iconSettings.maxWidth);
  const trackStepX = Math.max(1, iconSettings.size + iconSettings.gapX);
  const cols = Math.max(1, Math.floor((effectiveGridWidth + iconSettings.gapX) / trackStepX));
  const actualGridWidth = cols * iconSettings.size + Math.max(0, cols - 1) * iconSettings.gapX;
  const gridOriginLeft = Math.round((viewport.width - actualGridWidth) / 2);
  return { cols, trackStepX, actualGridWidth, gridOriginLeft };
}

function resolveMainGridHeaderStartTop(
  viewport: ViewportSize,
  systemObstacles: readonly SnapObstacle[],
  startTop?: number,
): number {
  let computedStartTop = startTop ?? Math.min(260, Math.round(viewport.height * 0.28));
  if (startTop === undefined && systemObstacles.length > 0) {
    let lowestHeaderBottom = 0;
    for (const obs of systemObstacles) {
      const obsBottom = obs.top + obs.height;
      if (obs.top < viewport.height * 0.5 && obsBottom < viewport.height * 0.6) {
        // Ignore top-right corner TopBar when calculating center column top offset
        const overlapsCenter =
          obs.left < viewport.width * 0.65 && obs.left + obs.width > viewport.width * 0.35;
        if (overlapsCenter && obsBottom > lowestHeaderBottom) {
          lowestHeaderBottom = obsBottom;
        }
      }
    }
    if (lowestHeaderBottom > 0) {
      computedStartTop = Math.round(lowestHeaderBottom + 28);
    }
  }
  return computedStartTop;
}

/**
 * Compute full-viewport snap grid metrics shared by drag snapping, anti-overlap fallback,
 * reference grid rendering, and one-click align-to-grid.
 * - Horizontal axis: symmetric centered grid extending across the whole viewport (aligned with grid columns).
 * - Vertical axis: top half anchored below top-center header controls; bottom half anchored upward from bottom margin.
 */
export function computeFreeGridMetrics(params: {
  viewport: ViewportSize;
  iconSettings: Pick<
    IconSettings,
    'size' | 'gapX' | 'gapY' | 'maxWidth' | 'showName' | 'nameFontSize'
  >;
  textScale?: number;
  systemObstacles?: readonly SnapObstacle[];
  startTop?: number;
  margin?: number;
}): FreeGridMetrics {
  const {
    viewport,
    iconSettings,
    textScale,
    systemObstacles = [],
    startTop,
    margin = FREE_VIEWPORT_MARGIN_PX,
  } = params;
  const { cols, trackStepX, gridOriginLeft } = computeCenteredGridGeometry(viewport, iconSettings);
  const scaledNameFontSize = Math.max(
    9,
    Math.min(36, Math.round(iconSettings.nameFontSize * resolveTextScaleFactor(textScale))),
  );
  const effectiveGapY = getEffectiveRowGap(
    iconSettings.gapY,
    iconSettings.showName,
    scaledNameFontSize,
  );
  const trackStepY = Math.max(1, iconSettings.size + effectiveGapY);
  const topOriginY = resolveMainGridHeaderStartTop(viewport, systemObstacles, startTop);
  const bottomBaselineY = Math.max(margin, viewport.height - margin);
  const splitY = viewport.height * FREE_VERTICAL_HALF_RATIO;

  return {
    cols,
    iconSize: iconSettings.size,
    gapX: iconSettings.gapX,
    effectiveGapY,
    trackStepX,
    halfStepX: Math.max(1, trackStepX / 2),
    trackStepY,
    halfStepY: Math.max(1, trackStepY / 2),
    originX: gridOriginLeft,
    topOriginY,
    bottomBaselineY,
    splitY,
    margin,
    viewport,
  };
}

function snapAxisValueToGrid(
  value: number,
  origin: number,
  step: number,
  minVal: number,
  maxVal: number,
): number {
  const safeStep = Math.max(1, step);
  const kFloat = (value - origin) / safeStep;
  const floorK = Math.floor(kFloat);
  const ceilK = Math.ceil(kFloat);

  const valid: Array<{ pos: number; dist: number; isFull: boolean }> = [];
  for (const k of [floorK, ceilK]) {
    const pos = Math.round(origin + k * safeStep);
    if (pos >= minVal && pos <= maxVal) {
      valid.push({ pos, dist: Math.abs(pos - value), isFull: Math.abs(k) % 2 === 0 });
    }
  }
  if (valid.length === 0) {
    // Search outward up to 2 steps in case value is right next to a clamp edge
    for (const k of [floorK - 1, ceilK + 1, floorK - 2, ceilK + 2]) {
      const pos = Math.round(origin + k * safeStep);
      if (pos >= minVal && pos <= maxVal) {
        valid.push({ pos, dist: Math.abs(pos - value), isFull: Math.abs(k) % 2 === 0 });
      }
    }
  }
  if (valid.length === 0) {
    return Math.round(clampValue(value, minVal, maxVal));
  }
  valid.sort((a, b) => {
    if (Math.abs(a.dist - b.dist) <= 0.5 && a.isFull !== b.isFull) {
      return a.isFull ? -1 : 1;
    }
    return a.dist - b.dist;
  });
  return valid[0].pos;
}

/**
 * Snap a rectangle's top-left corner onto the nearest full/half grid coordinate.
 * Bottom-half cards align their bottom edge upward from `bottomBaselineY` so bottom rows sit flush.
 */
export function snapRectToGrid(
  left: number,
  top: number,
  width: number,
  totalHeight: number,
  grid: FreeGridMetrics,
): { left: number; top: number; vertHalf: 'top' | 'bottom' } {
  const maxLeft = Math.max(grid.margin, grid.viewport.width - width - grid.margin);
  const maxTop = Math.max(grid.margin, grid.viewport.height - totalHeight - grid.margin);
  const clampedLeft = clampValue(left, grid.margin, maxLeft);
  const clampedTop = clampValue(top, grid.margin, maxTop);

  const snappedLeft = snapAxisValueToGrid(
    clampedLeft,
    grid.originX,
    grid.halfStepX,
    grid.margin,
    maxLeft,
  );

  const cy = clampedTop + totalHeight / 2;
  const ry = grid.viewport.height > 0 ? cy / grid.viewport.height : 0.5;
  const isBottomHalf = ry >= FREE_VERTICAL_HALF_RATIO;

  const yOrigin = isBottomHalf ? grid.bottomBaselineY - totalHeight : grid.topOriginY;
  const snappedTop = snapAxisValueToGrid(clampedTop, yOrigin, grid.halfStepY, grid.margin, maxTop);

  return {
    left: snappedLeft,
    top: snappedTop,
    vertHalf: isBottomHalf ? 'bottom' : 'top',
  };
}

/**
 * Generate lightweight guide lines for the full-viewport drag overlay:
 * crisp full-grid tracks paired with subtler half-grid midlines.
 */
export function computeFreeGridLines(grid: FreeGridMetrics): FreeGridGuideLine[] {
  const lines: FreeGridGuideLine[] = [];
  const { viewport, originX, halfStepX, topOriginY, bottomBaselineY, halfStepY, splitY, margin } =
    grid;
  const safeHalfX = Math.max(1, halfStepX);
  const safeHalfY = Math.max(1, halfStepY);

  // Vertical columns across entire viewport
  const minKx = Math.floor((margin - originX) / safeHalfX);
  const maxKx = Math.ceil((viewport.width - margin - originX) / safeHalfX);
  for (let k = minKx; k <= maxKx; k += 1) {
    const pos = Math.round(originX + k * safeHalfX);
    if (pos < margin - 1 || pos > viewport.width - margin + 1) continue;
    lines.push({
      axis: 'x',
      pos,
      start: 0,
      end: viewport.height,
      tier: Math.abs(k) % 2 === 0 ? 'full' : 'half',
    });
  }

  // Horizontal rows: top half anchored to topOriginY
  const topEnd = Math.min(viewport.height - margin, Math.round(splitY));
  const minTopKy = Math.floor((margin - topOriginY) / safeHalfY);
  const maxTopKy = Math.ceil((topEnd - topOriginY) / safeHalfY);
  for (let k = minTopKy; k <= maxTopKy; k += 1) {
    const pos = Math.round(topOriginY + k * safeHalfY);
    if (pos < margin - 1 || pos > topEnd) continue;
    lines.push({
      axis: 'y',
      pos,
      start: 0,
      end: viewport.width,
      tier: Math.abs(k) % 2 === 0 ? 'full' : 'half',
      band: 'top',
    });
  }

  // Horizontal rows: bottom half anchored upward from bottomBaselineY
  const bottomStart = Math.max(margin, Math.round(splitY) + 1);
  const maxBottomKy = Math.ceil((bottomBaselineY - bottomStart) / safeHalfY);
  for (let k = 0; k <= maxBottomKy; k += 1) {
    const pos = Math.round(bottomBaselineY - k * safeHalfY);
    if (pos < bottomStart || pos > viewport.height - margin + 1) continue;
    lines.push({
      axis: 'y',
      pos,
      start: 0,
      end: viewport.width,
      tier: k % 2 === 0 ? 'full' : 'half',
      band: 'bottom',
    });
  }

  return lines;
}

export function pickSmartAnchor(
  left: number,
  top: number,
  metrics: Pick<TileBoxMetrics, 'width' | 'totalHeight'>,
  viewport: ViewportSize,
  options?: {
    preferredAnchor?: FreePositionAnchor;
    neighborAnchorHint?: FreePositionAnchor;
  },
): FreePositionAnchor {
  if (options?.preferredAnchor) {
    return options.preferredAnchor;
  }

  const cx = left + metrics.width / 2;
  const cy = top + metrics.totalHeight / 2;
  const rx = viewport.width > 0 ? cx / viewport.width : 0.5;
  const ry = viewport.height > 0 ? cy / viewport.height : 0.5;

  const vert: 't' | 'b' = ry >= FREE_VERTICAL_HALF_RATIO ? 'b' : 't';
  let horiz: 'l' | 'c' | 'r';
  if (rx <= 0.35) {
    horiz = 'l';
  } else if (rx >= 0.65) {
    horiz = 'r';
  } else {
    horiz = 'c';
  }

  // If snapped tightly to a sibling card in the same vertical half & compatible side,
  // inherit its anchor so rows of cards (e.g. 4 weather cards in bottom-left) stay cohesive across resizes.
  if (options?.neighborAnchorHint) {
    const hintVert = options.neighborAnchorHint[0];
    const hintHoriz = options.neighborAnchorHint[1];
    const sameVertHalf = (hintVert === 'b' && ry >= 0.5) || (hintVert === 't' && ry <= 0.65);
    const compatibleHoriz =
      hintHoriz === horiz ||
      (hintHoriz === 'l' && rx <= 0.55) ||
      (hintHoriz === 'r' && rx >= 0.45) ||
      (hintHoriz === 'c' && rx >= 0.2 && rx <= 0.8);
    if (sameVertHalf && compatibleHoriz) {
      return options.neighborAnchorHint;
    }
  }

  return `${vert}${horiz}` as FreePositionAnchor;
}

export function viewportToFreePosition(
  left: number,
  top: number,
  metrics: Pick<TileBoxMetrics, 'width' | 'totalHeight'>,
  viewport: ViewportSize,
  options?: {
    preferredAnchor?: FreePositionAnchor;
    neighborAnchorHint?: FreePositionAnchor;
  },
): FreePosition {
  const anchor = pickSmartAnchor(left, top, metrics, viewport, options);
  const horiz = anchor[1];
  const vert = anchor[0];

  let x: number;
  if (horiz === 'l') {
    x = left;
  } else if (horiz === 'r') {
    x = viewport.width - metrics.width - left;
  } else {
    x = left - viewport.width / 2;
  }

  let y: number;
  if (vert === 'b') {
    y = viewport.height - metrics.totalHeight - top;
  } else {
    y = top;
  }

  return {
    anchor,
    x: Math.round(x),
    y: Math.round(y),
  };
}

export function rectsIntersect(a: LayoutRect, b: LayoutRect, padding = 0): boolean {
  return !(
    a.left + a.width + padding <= b.left ||
    b.left + b.width + padding <= a.left ||
    a.top + a.height + padding <= b.top ||
    b.top + b.height + padding <= a.top
  );
}

export function rectOverlapArea(a: LayoutRect, b: LayoutRect, padding = 0): number {
  const overlapX =
    Math.min(a.left + a.width + padding, b.left + b.width) - Math.max(a.left - padding, b.left);
  if (overlapX <= 0) return 0;
  const overlapY =
    Math.min(a.top + a.height + padding, b.top + b.height) - Math.max(a.top - padding, b.top);
  if (overlapY <= 0) return 0;
  return overlapX * overlapY;
}

function getObstacleClearance(
  obstacle: Pick<SnapObstacle, 'kind'>,
  cardClearance = FREE_CARD_CLEARANCE_PX,
  systemPadding = FREE_SYSTEM_KEEPOUT_PADDING_PX,
): number {
  return obstacle.kind === 'system' ? systemPadding : cardClearance;
}

export function hasAnyObstacleCollision(
  candidate: LayoutRect,
  obstacles: readonly SnapObstacle[],
  cardClearance = FREE_CARD_CLEARANCE_PX,
  systemPadding = FREE_SYSTEM_KEEPOUT_PADDING_PX,
): boolean {
  for (const obs of obstacles) {
    if (rectsIntersect(candidate, obs, getObstacleClearance(obs, cardClearance, systemPadding))) {
      return true;
    }
  }
  return false;
}

/**
 * Compute magnetic alignment snaps and crisp visual guide lines for a dragged rect
 * against viewport edges, sibling cards (edges, centers, and standard spacing),
 * and visible system controls.
 */
export function computeMagneticSnap(params: {
  left: number;
  top: number;
  width: number;
  bodyHeight: number;
  totalHeight: number;
  hasExternalLabel: boolean;
  viewport: ViewportSize;
  obstacles: readonly SnapObstacle[];
  gapX: number;
  gapY: number;
  effectiveGapY: number;
  snapEnabled?: boolean;
  threshold?: number;
  margin?: number;
  /** Optional full/half grid metrics; unmatched axes fall back to forced grid snapping */
  gridMetrics?: FreeGridMetrics;
}): MagneticSnapResult {
  const {
    left,
    top,
    width,
    bodyHeight,
    totalHeight,
    hasExternalLabel,
    viewport,
    obstacles,
    gapX,
    gapY,
    effectiveGapY,
    snapEnabled = true,
    threshold = FREE_SNAP_THRESHOLD_PX,
    margin = FREE_VIEWPORT_MARGIN_PX,
    gridMetrics,
  } = params;

  const maxLeft = Math.max(margin, viewport.width - width - margin);
  const maxTop = Math.max(margin, viewport.height - totalHeight - margin);
  const clampedLeft = clampValue(left, margin, maxLeft);
  const clampedTop = clampValue(top, margin, maxTop);

  if (!snapEnabled) {
    return { left: Math.round(clampedLeft), top: Math.round(clampedTop), guides: [] };
  }

  let bestXDist = threshold + 0.001;
  let bestX = clampedLeft;
  let bestXGuide: SnapGuideLine | null = null;
  let bestXAnchorHint: FreePositionAnchor | undefined;

  let bestYDist = threshold + 0.001;
  let bestY = clampedTop;
  let bestYGuide: SnapGuideLine | null = null;
  let bestYAnchorHint: FreePositionAnchor | undefined;

  const tryX = (
    targetLeft: number,
    guidePos: number,
    start: number,
    end: number,
    kind: SnapGuideLine['kind'],
    anchorHint?: FreePositionAnchor,
  ) => {
    if (targetLeft < margin - 1 || targetLeft > maxLeft + 1) return;
    const dist = Math.abs(targetLeft - clampedLeft);
    if (dist < bestXDist) {
      bestXDist = dist;
      bestX = clampValue(targetLeft, margin, maxLeft);
      bestXGuide = {
        axis: 'x',
        pos: Math.round(guidePos),
        start: Math.round(Math.min(start, end)),
        end: Math.round(Math.max(start, end)),
        kind,
      };
      bestXAnchorHint = anchorHint;
    }
  };

  const tryY = (
    targetTop: number,
    guidePos: number,
    start: number,
    end: number,
    kind: SnapGuideLine['kind'],
    anchorHint?: FreePositionAnchor,
  ) => {
    if (targetTop < margin - 1 || targetTop > maxTop + 1) return;
    const dist = Math.abs(targetTop - clampedTop);
    if (dist < bestYDist) {
      bestYDist = dist;
      bestY = clampValue(targetTop, margin, maxTop);
      bestYGuide = {
        axis: 'y',
        pos: Math.round(guidePos),
        start: Math.round(Math.min(start, end)),
        end: Math.round(Math.max(start, end)),
        kind,
      };
      bestYAnchorHint = anchorHint;
    }
  };

  // 1. Viewport safe edges & center
  tryX(margin, margin, margin, viewport.height - margin, 'edge');
  tryX(maxLeft, viewport.width - margin, margin, viewport.height - margin, 'edge');
  const vpCenterLeft = (viewport.width - width) / 2;
  tryX(vpCenterLeft, viewport.width / 2, margin, viewport.height - margin, 'center');

  tryY(margin, margin, margin, viewport.width - margin, 'edge');
  tryY(maxTop, viewport.height - margin, margin, viewport.width - margin, 'edge');
  const vpCenterTop = (viewport.height - totalHeight) / 2;
  tryY(vpCenterTop, viewport.height / 2, margin, viewport.width - margin, 'center');

  // 2. Sibling cards & visible system controls
  const cardRight = clampedLeft + width;
  const cardBottom = clampedTop + totalHeight;

  for (const obs of obstacles) {
    const obsRight = obs.left + obs.width;
    const obsBodyBottom = obs.top + obs.bodyHeight;
    const obsTotalBottom = obs.top + obs.height;
    const obsCx = obs.left + obs.width / 2;
    const obsCy = obs.top + obs.bodyHeight / 2;
    const spanTop = Math.min(clampedTop, obs.top) - 8;
    const spanBottom = Math.max(cardBottom, obsTotalBottom) + 8;
    const spanLeft = Math.min(clampedLeft, obs.left) - 8;
    const spanRight = Math.max(cardRight, obsRight) + 8;

    const hint = obs.kind === 'card' ? obs.anchor : undefined;
    const spacingX = obs.kind === 'system' ? FREE_SYSTEM_KEEPOUT_PADDING_PX : gapX;
    const spacingBelowObs =
      obs.kind === 'system'
        ? FREE_SYSTEM_KEEPOUT_PADDING_PX
        : obs.hasExternalLabel
          ? effectiveGapY
          : gapY;
    const spacingAboveObs =
      obs.kind === 'system'
        ? FREE_SYSTEM_KEEPOUT_PADDING_PX
        : hasExternalLabel
          ? effectiveGapY
          : gapY;

    // Horizontal alignments (left, right, center)
    tryX(obs.left, obs.left, spanTop, spanBottom, 'edge', hint);
    tryX(obsRight - width, obsRight, spanTop, spanBottom, 'edge', hint);
    tryX(obsCx - width / 2, obsCx, spanTop, spanBottom, 'center', hint);

    // Horizontal standard-gap adjacency when vertically nearby
    const verticalNear = clampedTop < obsTotalBottom + 64 && cardBottom > obs.top - 64;
    if (verticalNear) {
      const rightOfObs = obsRight + spacingX;
      tryX(rightOfObs, rightOfObs, spanTop, spanBottom, 'gap', hint);
      const leftOfObs = obs.left - spacingX - width;
      tryX(leftOfObs, leftOfObs + width, spanTop, spanBottom, 'gap', hint);
    }

    // Vertical alignments (top, body bottom, vertical center)
    tryY(obs.top, obs.top, spanLeft, spanRight, 'edge', hint);
    tryY(obsBodyBottom - bodyHeight, obsBodyBottom, spanLeft, spanRight, 'edge', hint);
    tryY(obsCy - bodyHeight / 2, obsCy, spanLeft, spanRight, 'center', hint);

    // Vertical standard-gap adjacency when horizontally nearby
    const horizontalNear = clampedLeft < obsRight + 64 && cardRight > obs.left - 64;
    if (horizontalNear) {
      const belowObs =
        obs.kind === 'system' ? obsTotalBottom + spacingBelowObs : obsBodyBottom + spacingBelowObs;
      tryY(belowObs, belowObs, spanLeft, spanRight, 'gap', hint);
      const aboveObs =
        obs.kind === 'system'
          ? obs.top - spacingAboveObs - totalHeight
          : obs.top - spacingAboveObs - bodyHeight;
      tryY(aboveObs, aboveObs + bodyHeight, spanLeft, spanRight, 'gap', hint);
    }
  }

  const guides: SnapGuideLine[] = [];
  if (bestXGuide) guides.push(bestXGuide);
  if (bestYGuide) guides.push(bestYGuide);

  let finalLeft = Math.round(bestX);
  let finalTop = Math.round(bestY);

  // Forced full/half grid fallback on any axis that didn't hit a closer magnetic target
  if (gridMetrics && (!bestXGuide || !bestYGuide)) {
    const gridSnapped = snapRectToGrid(clampedLeft, clampedTop, width, totalHeight, gridMetrics);
    if (!bestXGuide) {
      finalLeft = gridSnapped.left;
    }
    if (!bestYGuide) {
      finalTop = gridSnapped.top;
    }
  }

  return {
    left: finalLeft,
    top: finalTop,
    guides,
    matchedAnchorHint: bestXAnchorHint ?? bestYAnchorHint,
  };
}

/**
 * Strict anti-overlap resolver:
 * Given a desired `(left, top)`, returns the exact position if unobstructed;
 * otherwise finds the closest non-overlapping valid position within viewport bounds.
 */
export function resolveNonOverlappingPosition(params: {
  left: number;
  top: number;
  width: number;
  totalHeight: number;
  viewport: ViewportSize;
  obstacles: readonly SnapObstacle[];
  margin?: number;
  cardGap?: number;
  cardClearance?: number;
  systemPadding?: number;
  /** When provided, anti-overlap search prefers nearest valid full/half grid slots first */
  gridMetrics?: FreeGridMetrics;
}): { left: number; top: number; nudged: boolean } {
  const {
    left,
    top,
    width,
    totalHeight,
    viewport,
    obstacles,
    margin = FREE_VIEWPORT_MARGIN_PX,
    cardGap = FREE_CARD_CLEARANCE_PX + 2,
    cardClearance = FREE_CARD_CLEARANCE_PX,
    systemPadding = FREE_SYSTEM_KEEPOUT_PADDING_PX,
    gridMetrics,
  } = params;

  const maxLeft = Math.max(margin, viewport.width - width - margin);
  const maxTop = Math.max(margin, viewport.height - totalHeight - margin);
  const startLeft = Math.round(clampValue(left, margin, maxLeft));
  const startTop = Math.round(clampValue(top, margin, maxTop));

  const initialRect: LayoutRect = {
    left: startLeft,
    top: startTop,
    width,
    height: totalHeight,
  };

  if (!hasAnyObstacleCollision(initialRect, obstacles, cardClearance, systemPadding)) {
    return { left: startLeft, top: startTop, nudged: false };
  }

  // Phase 0 (when grid snapping is active): prefer nearest unobstructed full/half grid cell
  if (gridMetrics) {
    const snappedSeed = snapRectToGrid(startLeft, startTop, width, totalHeight, gridMetrics);
    const seedIsBottom = snappedSeed.vertHalf === 'bottom';
    const seedYOrigin = seedIsBottom
      ? gridMetrics.bottomBaselineY - totalHeight
      : gridMetrics.topOriginY;
    const baseKx = Math.round((snappedSeed.left - gridMetrics.originX) / gridMetrics.halfStepX);
    const baseKy = Math.round((snappedSeed.top - seedYOrigin) / gridMetrics.halfStepY);

    const maxRingsX = Math.ceil(viewport.width / gridMetrics.halfStepX) + 1;
    const maxRingsY = Math.ceil(viewport.height / gridMetrics.halfStepY) + 1;
    const maxGridRings = Math.min(40, Math.max(maxRingsX, maxRingsY));

    const testGridPos = (candLeft: number, candTop: number): boolean => {
      if (candLeft < margin || candLeft > maxLeft || candTop < margin || candTop > maxTop) {
        return false;
      }
      return !hasAnyObstacleCollision(
        { left: candLeft, top: candTop, width, height: totalHeight },
        obstacles,
        cardClearance,
        systemPadding,
      );
    };

    if (testGridPos(snappedSeed.left, snappedSeed.top)) {
      return { left: snappedSeed.left, top: snappedSeed.top, nudged: true };
    }

    for (let ring = 1; ring <= maxGridRings; ring += 1) {
      const ringCandidates: Array<{
        left: number;
        top: number;
        distSq: number;
        isFullCell: boolean;
      }> = [];
      for (let gx = -ring; gx <= ring; gx += 1) {
        for (let gy = -ring; gy <= ring; gy += 1) {
          if (Math.abs(gx) !== ring && Math.abs(gy) !== ring) continue;
          const kx = baseKx + gx;
          const ky = baseKy + gy;
          const candLeft = Math.round(gridMetrics.originX + kx * gridMetrics.halfStepX);
          const rawCandTop = Math.round(seedYOrigin + ky * gridMetrics.halfStepY);
          if (
            candLeft < margin ||
            candLeft > maxLeft ||
            rawCandTop < margin ||
            rawCandTop > maxTop
          ) {
            continue;
          }
          // Re-align vertically onto the opposite half's baseline if the search crossed splitY
          const candCy = rawCandTop + totalHeight / 2;
          const candIsBottom =
            viewport.height > 0 && candCy / viewport.height >= FREE_VERTICAL_HALF_RATIO;
          let candTop = rawCandTop;
          let candKy = ky;
          if (candIsBottom !== seedIsBottom) {
            const altYOrigin = candIsBottom
              ? gridMetrics.bottomBaselineY - totalHeight
              : gridMetrics.topOriginY;
            candKy = Math.round((rawCandTop - altYOrigin) / gridMetrics.halfStepY);
            candTop = snapAxisValueToGrid(
              rawCandTop,
              altYOrigin,
              gridMetrics.halfStepY,
              margin,
              maxTop,
            );
          }
          const dx = candLeft - startLeft;
          const dy = candTop - startTop;
          ringCandidates.push({
            left: candLeft,
            top: candTop,
            distSq: dx * dx + dy * dy,
            isFullCell: Math.abs(kx) % 2 === 0 && Math.abs(candKy) % 2 === 0,
          });
        }
      }
      ringCandidates.sort((a, b) => {
        if (Math.abs(a.distSq - b.distSq) <= 1 && a.isFullCell !== b.isFullCell) {
          return a.isFullCell ? -1 : 1;
        }
        return a.distSq - b.distSq;
      });
      for (const cand of ringCandidates) {
        if (testGridPos(cand.left, cand.top)) {
          return { left: cand.left, top: cand.top, nudged: true };
        }
      }
    }
  }

  // Phase 1: Direct minimal push candidates off each colliding obstacle
  const directCandidates: Array<{ left: number; top: number; distSq: number }> = [];
  const pushCandidate = (candLeft: number, candTop: number) => {
    const cl = Math.round(clampValue(candLeft, margin, maxLeft));
    const ct = Math.round(clampValue(candTop, margin, maxTop));
    const dx = cl - startLeft;
    const dy = ct - startTop;
    directCandidates.push({ left: cl, top: ct, distSq: dx * dx + dy * dy });
  };

  for (const obs of obstacles) {
    const obsClearance = getObstacleClearance(obs, cardClearance, systemPadding);
    const pad = Math.max(obsClearance, cardGap);
    if (!rectsIntersect(initialRect, obs, obsClearance)) continue;
    pushCandidate(obs.left - width - pad, startTop);
    pushCandidate(obs.left + obs.width + pad, startTop);
    pushCandidate(startLeft, obs.top - totalHeight - pad);
    pushCandidate(startLeft, obs.top + obs.height + pad);
    // Also try aligned corners along colliding obstacle
    pushCandidate(obs.left - width - pad, obs.top);
    pushCandidate(obs.left + obs.width + pad, obs.top);
    pushCandidate(obs.left, obs.top - totalHeight - pad);
    pushCandidate(obs.left, obs.top + obs.height + pad);
  }

  directCandidates.sort((a, b) => a.distSq - b.distSq);
  for (const cand of directCandidates) {
    if (
      !hasAnyObstacleCollision(
        { left: cand.left, top: cand.top, width, height: totalHeight },
        obstacles,
        cardClearance,
        systemPadding,
      )
    ) {
      return { left: cand.left, top: cand.top, nudged: true };
    }
  }

  // Phase 2: Expanding concentric grid search around (startLeft, startTop)
  const step = Math.max(12, Math.min(24, Math.round(Math.min(width, totalHeight) / 3)));
  const maxSpan = Math.max(viewport.width, viewport.height);
  const maxRings = Math.min(80, Math.ceil(maxSpan / step) + 2);

  for (let ring = 1; ring <= maxRings; ring += 1) {
    const ringCandidates: Array<{ left: number; top: number; distSq: number }> = [];
    for (let gx = -ring; gx <= ring; gx += 1) {
      for (let gy = -ring; gy <= ring; gy += 1) {
        if (Math.abs(gx) !== ring && Math.abs(gy) !== ring) continue;
        const candLeft = startLeft + gx * step;
        const candTop = startTop + gy * step;
        if (candLeft < margin || candLeft > maxLeft || candTop < margin || candTop > maxTop) {
          continue;
        }
        const dx = candLeft - startLeft;
        const dy = candTop - startTop;
        ringCandidates.push({ left: candLeft, top: candTop, distSq: dx * dx + dy * dy });
      }
    }
    ringCandidates.sort((a, b) => a.distSq - b.distSq);
    for (const cand of ringCandidates) {
      if (
        !hasAnyObstacleCollision(
          { left: cand.left, top: cand.top, width, height: totalHeight },
          obstacles,
          cardClearance,
          systemPadding,
        )
      ) {
        return { left: cand.left, top: cand.top, nudged: true };
      }
    }
  }

  // Phase 3: Extreme-crowding fallback — choose least-overlapping candidate within viewport
  let bestFallback = { left: startLeft, top: startTop };
  let minPenalty = Number.POSITIVE_INFINITY;
  const coarseStep = Math.max(24, Math.round(width / 2));
  for (let y = margin; y <= maxTop; y += coarseStep) {
    for (let x = margin; x <= maxLeft; x += coarseStep) {
      const rect: LayoutRect = { left: x, top: y, width, height: totalHeight };
      let overlapSum = 0;
      for (const obs of obstacles) {
        overlapSum += rectOverlapArea(rect, obs, 0);
      }
      const distPenalty = Math.hypot(x - startLeft, y - startTop) * 0.5;
      const score = overlapSum + distPenalty;
      if (score < minPenalty) {
        minPenalty = score;
        bestFallback = { left: Math.round(x), top: Math.round(y) };
      }
    }
  }

  return { left: bestFallback.left, top: bestFallback.top, nudged: true };
}

/**
 * Resolve non-overlapping positions for a multi-selected group moved together by `(deltaX, deltaY)`.
 * First attempts to preserve the group's exact rigid relative formation; falls back to per-card push
 * only when the rigid block cannot fit anywhere nearby.
 */
export function resolveGroupNonOverlappingPositions(params: {
  movingCards: ReadonlyArray<{
    id: string;
    startLeft: number;
    startTop: number;
    width: number;
    totalHeight: number;
  }>;
  deltaX: number;
  deltaY: number;
  viewport: ViewportSize;
  staticObstacles: readonly SnapObstacle[];
  margin?: number;
  gridMetrics?: FreeGridMetrics;
}): Map<string, { left: number; top: number; nudged: boolean }> {
  const {
    movingCards,
    deltaX,
    deltaY,
    viewport,
    staticObstacles,
    margin = FREE_VIEWPORT_MARGIN_PX,
    gridMetrics,
  } = params;

  const result = new Map<string, { left: number; top: number; nudged: boolean }>();
  if (movingCards.length === 0) return result;

  // Clamp group delta so no card in the rigid group crosses viewport edges
  let minDx = Number.NEGATIVE_INFINITY;
  let maxDx = Number.POSITIVE_INFINITY;
  let minDy = Number.NEGATIVE_INFINITY;
  let maxDy = Number.POSITIVE_INFINITY;

  for (const card of movingCards) {
    minDx = Math.max(minDx, margin - card.startLeft);
    maxDx = Math.min(maxDx, viewport.width - margin - card.width - card.startLeft);
    minDy = Math.max(minDy, margin - card.startTop);
    maxDy = Math.min(maxDy, viewport.height - margin - card.totalHeight - card.startTop);
  }

  const clampedDx =
    minDx <= maxDx ? Math.round(clampValue(deltaX, minDx, maxDx)) : Math.round(deltaX);
  const clampedDy =
    minDy <= maxDy ? Math.round(clampValue(deltaY, minDy, maxDy)) : Math.round(deltaY);

  const testRigidOffset = (ox: number, oy: number): boolean => {
    for (const card of movingCards) {
      const candLeft = card.startLeft + clampedDx + ox;
      const candTop = card.startTop + clampedDy + oy;
      if (
        candLeft < margin ||
        candLeft + card.width > viewport.width - margin ||
        candTop < margin ||
        candTop + card.totalHeight > viewport.height - margin
      ) {
        return false;
      }
      if (
        hasAnyObstacleCollision(
          { left: candLeft, top: candTop, width: card.width, height: card.totalHeight },
          staticObstacles,
        )
      ) {
        return false;
      }
    }
    return true;
  };

  if (testRigidOffset(0, 0)) {
    for (const card of movingCards) {
      result.set(card.id, {
        left: Math.round(card.startLeft + clampedDx),
        top: Math.round(card.startTop + clampedDy),
        nudged: false,
      });
    }
    return result;
  }

  // When grid snapping is active, first try shifting the rigid group in half/full-grid steps
  if (gridMetrics) {
    for (let ring = 1; ring <= 24; ring += 1) {
      const offsets: Array<{ ox: number; oy: number; distSq: number; isFull: boolean }> = [];
      for (let gx = -ring; gx <= ring; gx += 1) {
        for (let gy = -ring; gy <= ring; gy += 1) {
          if (Math.abs(gx) !== ring && Math.abs(gy) !== ring) continue;
          const ox = Math.round(gx * gridMetrics.halfStepX);
          const oy = Math.round(gy * gridMetrics.halfStepY);
          offsets.push({
            ox,
            oy,
            distSq: ox * ox + oy * oy,
            isFull: Math.abs(gx) % 2 === 0 && Math.abs(gy) % 2 === 0,
          });
        }
      }
      offsets.sort((a, b) => {
        if (Math.abs(a.distSq - b.distSq) <= 1 && a.isFull !== b.isFull) {
          return a.isFull ? -1 : 1;
        }
        return a.distSq - b.distSq;
      });
      for (const { ox, oy } of offsets) {
        if (testRigidOffset(ox, oy)) {
          for (const card of movingCards) {
            result.set(card.id, {
              left: Math.round(card.startLeft + clampedDx + ox),
              top: Math.round(card.startTop + clampedDy + oy),
              nudged: true,
            });
          }
          return result;
        }
      }
    }
  }

  // Try shifting the whole group rigidly in concentric rings so relative card alignment stays pristine
  const step = 16;
  for (let ring = 1; ring <= 24; ring += 1) {
    const offsets: Array<{ ox: number; oy: number; distSq: number }> = [];
    for (let gx = -ring; gx <= ring; gx += 1) {
      for (let gy = -ring; gy <= ring; gy += 1) {
        if (Math.abs(gx) !== ring && Math.abs(gy) !== ring) continue;
        const ox = gx * step;
        const oy = gy * step;
        offsets.push({ ox, oy, distSq: ox * ox + oy * oy });
      }
    }
    offsets.sort((a, b) => a.distSq - b.distSq);
    for (const { ox, oy } of offsets) {
      if (testRigidOffset(ox, oy)) {
        for (const card of movingCards) {
          result.set(card.id, {
            left: Math.round(card.startLeft + clampedDx + ox),
            top: Math.round(card.startTop + clampedDy + oy),
            nudged: true,
          });
        }
        return result;
      }
    }
  }

  // Fallback: place each card sequentially with strict anti-overlap
  const placedObstacles: SnapObstacle[] = [...staticObstacles];
  for (const card of movingCards) {
    const resolved = resolveNonOverlappingPosition({
      left: card.startLeft + clampedDx,
      top: card.startTop + clampedDy,
      width: card.width,
      totalHeight: card.totalHeight,
      viewport,
      obstacles: placedObstacles,
      margin,
      gridMetrics,
    });
    result.set(card.id, resolved);
    placedObstacles.push({
      id: card.id,
      left: resolved.left,
      top: resolved.top,
      width: card.width,
      height: card.totalHeight,
      bodyHeight: card.totalHeight,
      hasExternalLabel: false,
      kind: 'card',
    });
  }

  return result;
}

/**
 * Simulate WebDesk's dense centered CSS grid layout in pure geometry so we can:
 * 1) initialize free positions when DOM rects are unavailable (offscreen/reset/tests),
 * 2) reset a free-layout page neatly back into a centered grid arrangement.
 */
export function computeSimulatedGridPositions(params: {
  items: readonly DesktopItem[];
  viewport: ViewportSize;
  iconSettings: Pick<
    IconSettings,
    'size' | 'gapX' | 'gapY' | 'maxWidth' | 'showName' | 'nameFontSize'
  >;
  textScale?: number;
  startTop?: number;
  systemObstacles?: readonly SnapObstacle[];
}): Record<string, FreePosition> {
  const { items, viewport, iconSettings, textScale, systemObstacles = [] } = params;
  const result: Record<string, FreePosition> = {};
  if (items.length === 0) return result;

  const { cols, trackStepX, gridOriginLeft } = computeCenteredGridGeometry(viewport, iconSettings);

  // Determine sensible top start below visible top-center system controls (Clock + SearchBar)
  const computedStartTop = resolveMainGridHeaderStartTop(
    viewport,
    systemObstacles,
    params.startTop,
  );

  const scaledNameFontSize = Math.max(
    9,
    Math.min(36, Math.round(iconSettings.nameFontSize * resolveTextScaleFactor(textScale))),
  );
  const effectiveGapY = getEffectiveRowGap(
    iconSettings.gapY,
    iconSettings.showName,
    scaledNameFontSize,
  );
  const trackStepY = iconSettings.size + effectiveGapY;

  // Dense grid occupancy matrix (rows grow dynamically)
  const occupied: boolean[][] = [];
  const ensureRow = (r: number) => {
    while (occupied.length <= r) {
      occupied.push(new Array<boolean>(cols).fill(false));
    }
  };
  const canPlaceAt = (row: number, col: number, spanC: number, spanR: number): boolean => {
    if (col + spanC > cols) return false;
    for (let r = row; r < row + spanR; r += 1) {
      ensureRow(r);
      for (let c = col; c < col + spanC; c += 1) {
        if (occupied[r][c]) return false;
      }
    }
    return true;
  };
  const markOccupied = (row: number, col: number, spanC: number, spanR: number) => {
    for (let r = row; r < row + spanR; r += 1) {
      ensureRow(r);
      for (let c = col; c < col + spanC; c += 1) {
        occupied[r][c] = true;
      }
    }
  };

  const placedObstacles: SnapObstacle[] = [...systemObstacles];

  for (const item of items) {
    const parsed = parseItemSize(item.size);
    const spanC = Math.max(1, Math.min(parsed.cols, cols));
    const spanR = parsed.rows;
    const metrics = computeTileBoxMetrics(item, iconSettings, textScale, cols);

    let placedRow = 0;
    let placedCol = 0;
    let found = false;
    for (let r = 0; !found && r < 200; r += 1) {
      for (let c = 0; c <= cols - spanC; c += 1) {
        if (canPlaceAt(r, c, spanC, spanR)) {
          placedRow = r;
          placedCol = c;
          found = true;
          break;
        }
      }
    }
    markOccupied(placedRow, placedCol, spanC, spanR);

    const rawLeft = gridOriginLeft + placedCol * trackStepX;
    const rawTop = computedStartTop + placedRow * trackStepY;
    const resolved = resolveNonOverlappingPosition({
      left: rawLeft,
      top: rawTop,
      width: metrics.width,
      totalHeight: metrics.totalHeight,
      viewport,
      obstacles: placedObstacles,
    });

    result[item.id] = viewportToFreePosition(resolved.left, resolved.top, metrics, viewport, {
      preferredAnchor: 'tc',
    });

    placedObstacles.push({
      id: item.id,
      left: resolved.left,
      top: resolved.top,
      width: metrics.width,
      height: metrics.totalHeight,
      bodyHeight: metrics.height,
      hasExternalLabel: metrics.hasExternalLabel,
      anchor: 'tc',
      kind: 'card',
    });
  }

  return result;
}

/**
 * Snap every card on a free-layout page in-place to the nearest full/half grid position
 * while preserving each card's general viewport region and resolving overlaps on the grid.
 */
export function computeAlignedFreeGridPositions(params: {
  items: readonly DesktopItem[];
  viewport: ViewportSize;
  iconSettings: Pick<
    IconSettings,
    'size' | 'gapX' | 'gapY' | 'maxWidth' | 'showName' | 'nameFontSize'
  >;
  textScale?: number;
  systemObstacles?: readonly SnapObstacle[];
}): Record<string, FreePosition> {
  const { items, viewport, iconSettings, textScale, systemObstacles = [] } = params;
  const result: Record<string, FreePosition> = {};
  if (items.length === 0) return result;

  const grid = computeFreeGridMetrics({
    viewport,
    iconSettings,
    textScale,
    systemObstacles,
  });

  const currentPlacements = resolvePageFreeDisplayPlacements({
    items,
    viewport,
    iconSettings,
    textScale,
    systemObstacles,
  });
  const placementById = new Map(currentPlacements.map((p) => [p.id, p]));

  // Process top-to-bottom, left-to-right (prioritizing items that already have explicit freePos)
  // so rows settle cohesively without displacing settled neighbors.
  const ordered = [...items].sort((a, b) => {
    const aHas = a.freePos ? 0 : 1;
    const bHas = b.freePos ? 0 : 1;
    if (aHas !== bHas) return aHas - bHas;
    const pa = placementById.get(a.id);
    const pb = placementById.get(b.id);
    const dy = (pa?.top ?? 0) - (pb?.top ?? 0);
    if (Math.abs(dy) > 8) return dy;
    return (pa?.left ?? 0) - (pb?.left ?? 0);
  });

  const placedObstacles: SnapObstacle[] = [...systemObstacles];
  for (const item of ordered) {
    const placement = placementById.get(item.id);
    if (!placement) continue;
    const { width, totalHeight, height: bodyHeight, hasExternalLabel } = placement.metrics;
    const snapped = snapRectToGrid(placement.left, placement.top, width, totalHeight, grid);
    const resolved = resolveNonOverlappingPosition({
      left: snapped.left,
      top: snapped.top,
      width,
      totalHeight,
      viewport,
      obstacles: placedObstacles,
      gridMetrics: grid,
    });

    const nextPos = viewportToFreePosition(
      resolved.left,
      resolved.top,
      { width, totalHeight },
      viewport,
      {
        preferredAnchor: item.freePos?.anchor,
      },
    );
    // Ensure vertical half matches the resolved grid band when a card was nudged across splitY
    const resolvedCy = resolved.top + totalHeight / 2;
    const resolvedVert: 't' | 'b' =
      viewport.height > 0 && resolvedCy / viewport.height >= FREE_VERTICAL_HALF_RATIO ? 'b' : 't';
    result[item.id] =
      nextPos.anchor[0] === resolvedVert
        ? nextPos
        : viewportToFreePosition(resolved.left, resolved.top, { width, totalHeight }, viewport);

    placedObstacles.push({
      id: item.id,
      left: resolved.left,
      top: resolved.top,
      width,
      height: totalHeight,
      bodyHeight,
      hasExternalLabel,
      anchor: result[item.id].anchor,
      kind: 'card',
    });
  }

  return result;
}

/**
 * Resolve every item on a free-layout page to non-overlapping viewport display coordinates.
 * Never mutates stored `freePos`, so temporarily shrinking a window preserves large-screen coordinates.
 */
export function resolvePageFreeDisplayPlacements(params: {
  items: readonly DesktopItem[];
  viewport: ViewportSize;
  iconSettings: Pick<
    IconSettings,
    'size' | 'gapX' | 'gapY' | 'maxWidth' | 'showName' | 'nameFontSize'
  >;
  textScale?: number;
  systemObstacles?: readonly SnapObstacle[];
}): ResolvedFreeCardPlacement[] {
  const { items, viewport, iconSettings, textScale, systemObstacles = [] } = params;
  if (items.length === 0) return [];

  const horizontalPadding = Math.max(16, Math.round(viewport.width * 0.05));
  const availableWidth = Math.max(iconSettings.size, viewport.width - horizontalPadding * 2);
  const maxCols = Math.max(
    1,
    Math.floor(
      (Math.min(availableWidth, iconSettings.maxWidth) + iconSettings.gapX) /
        Math.max(1, iconSettings.size + iconSettings.gapX),
    ),
  );

  const missingItems = items.filter((it) => !it.freePos);
  const fallbackGridPositions =
    missingItems.length > 0
      ? computeSimulatedGridPositions({
          items,
          viewport,
          iconSettings,
          textScale,
          systemObstacles,
        })
      : {};

  // Place items with explicit `freePos` first so newly added items without `freePos`
  // never displace already-positioned cards.
  const placedObstacles: SnapObstacle[] = [...systemObstacles];
  const placementById = new Map<string, ResolvedFreeCardPlacement>();

  const placeItem = (item: DesktopItem) => {
    const metrics = computeTileBoxMetrics(item, iconSettings, textScale, maxCols);
    const effectivePos = item.freePos ?? fallbackGridPositions[item.id];
    const desired = effectivePos
      ? resolveFreePositionToViewport(effectivePos, metrics, viewport)
      : { left: FREE_VIEWPORT_MARGIN_PX, top: Math.round(viewport.height * 0.3) };

    const resolved = resolveNonOverlappingPosition({
      left: desired.left,
      top: desired.top,
      width: metrics.width,
      totalHeight: metrics.totalHeight,
      viewport,
      obstacles: placedObstacles,
      cardClearance: item.freePos ? 0 : FREE_CARD_CLEARANCE_PX,
      systemPadding: item.freePos ? 2 : FREE_SYSTEM_KEEPOUT_PADDING_PX,
    });

    placementById.set(item.id, {
      id: item.id,
      left: resolved.left,
      top: resolved.top,
      metrics,
    });

    placedObstacles.push({
      id: item.id,
      left: resolved.left,
      top: resolved.top,
      width: metrics.width,
      height: metrics.totalHeight,
      bodyHeight: metrics.height,
      hasExternalLabel: metrics.hasExternalLabel,
      anchor: effectivePos?.anchor,
      kind: 'card',
    });
  };

  for (const item of items) {
    if (item.freePos) {
      placeItem(item);
    }
  }
  for (const item of items) {
    if (!item.freePos) {
      placeItem(item);
    }
  }

  return items
    .map((item) => placementById.get(item.id))
    .filter((entry): entry is ResolvedFreeCardPlacement => entry !== undefined);
}

/**
 * Query currently visible system UI landmarks tagged with `data-system-keepout`
 * so free-layout cards automatically avoid Clock, SearchBar, TopBar, DockBar, and PageDots
 * (and automatically open up space when any of those controls are hidden in Settings).
 */
export function measureSystemKeepoutObstacles(): SnapObstacle[] {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return [];
  }
  const nodes = document.querySelectorAll<HTMLElement>('[data-system-keepout]');
  const obstacles: SnapObstacle[] = [];
  const vpW = window.innerWidth;
  const vpH = window.innerHeight;

  for (const el of nodes) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) continue;
    // Ignore elements slid completely off-screen (e.g. auto-hidden DockBar)
    if (rect.right <= 0 || rect.left >= vpW || rect.bottom <= 0 || rect.top >= vpH) {
      continue;
    }
    const id = el.dataset.systemKeepout || 'system';
    obstacles.push({
      id: `system:${id}`,
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      bodyHeight: Math.round(rect.height),
      hasExternalLabel: false,
      kind: 'system',
    });
  }

  return obstacles;
}

/**
 * Snapshot the exact on-screen positions of currently rendered desktop grid tiles
 * when switching a page from 'grid' to 'free' for the first time (zero visual jump).
 */
export function captureCurrentGridDomFreePositions(params: {
  items: readonly DesktopItem[];
  viewport: ViewportSize;
  iconSettings: Pick<
    IconSettings,
    'size' | 'gapX' | 'gapY' | 'maxWidth' | 'showName' | 'nameFontSize'
  >;
  textScale?: number;
  systemObstacles?: readonly SnapObstacle[];
}): Record<string, FreePosition> {
  const { items, viewport, iconSettings, textScale, systemObstacles = [] } = params;
  const fallback = computeSimulatedGridPositions({
    items,
    viewport,
    iconSettings,
    textScale,
    systemObstacles,
  });

  if (typeof document === 'undefined') {
    return fallback;
  }

  const out: Record<string, FreePosition> = { ...fallback };
  const tileNodes = document.querySelectorAll<HTMLElement>('[data-desktop-tile-id]');
  const domRectMap = new Map<string, DOMRect>();
  for (const node of tileNodes) {
    const tileId = node.dataset.desktopTileId;
    if (!tileId) continue;
    const rect = node.getBoundingClientRect();
    if (rect.width > 1 && rect.height > 1) {
      domRectMap.set(tileId, rect);
    }
  }

  for (const item of items) {
    const domRect = domRectMap.get(item.id);
    if (!domRect) continue;
    const metrics = computeTileBoxMetrics(item, iconSettings, textScale);
    out[item.id] = viewportToFreePosition(domRect.left, domRect.top, metrics, viewport, {
      preferredAnchor: 'tc',
    });
  }

  return out;
}
