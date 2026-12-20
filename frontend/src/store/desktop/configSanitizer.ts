import { MAX_CLOCK_ZONES, normalizeAppLocale } from '@webdesk/shared';
import {
  createMinimalDefaultDesktopConfig,
  createMinimalDefaultSettings,
  toItemSize,
  toItemType,
  toSystemAction,
  toThemeMode,
  toWidgetType,
} from '../../data/minimalDefaults.ts';
import type {
  ClockZoneItem,
  DesktopConfig,
  DesktopItem,
  DesktopPage,
  DockItem,
  ExtensionProfile,
  LayoutMode,
  NoteItem,
  NoteThemeId,
  PomodoroState,
  PotatoModePref,
  SearchEngine,
  TodoItem,
  TranslateEngine,
  UserSettings,
  WallpaperType,
  WeatherCoords,
} from '../../types/index.ts';
import {
  type BoundUserId,
  readAccountScopedRawConfig,
  readPersistedBoundUserId,
} from '../../utils/accountStorage.ts';
import {
  getRegisteredCssSafetyRuntime,
  sanitizeCustomCssIfLoaded,
} from '../../utils/cssSafetyBridge.ts';
import {
  type PreviewPresetId,
  parsePreviewQuery,
  readPreviewSessionRawConfig,
} from '../../utils/previewQuery.ts';
import {
  isSafeColorOrGradient,
  isValidNoteTheme,
  normalizePinnedPages,
  sanitizeDailyHistory,
  sanitizeNoteItem,
  sanitizePlainRecord,
  sanitizeTileShell,
  sanitizeTodoItem,
} from '../../utils/tileStyleSafety.ts';
import { sanitizeFreePosition } from '../../utils/freeLayout.ts';
import { sanitizeHttpUrl } from '../../utils/urlSafety.ts';

const LEGACY_NOTE_COLORS_KEY = 'webdesk_note_colors_v1';

export interface PreviewSourceMeta {
  kind: 'preset' | 'share';
  id: string;
  label: string;
}

export interface BootContext {
  boundUserId: BoundUserId | null;
  config: DesktopConfig;
  isPreviewMode: boolean;
  previewSource: PreviewSourceMeta | null;
  previewShareCodeToFetch: string | null;
  previewPresetIdToLoad?: PreviewPresetId | null;
  needsBootPresetHydration?: boolean;
  pendingCustomCssToSanitize?: string | null;
  deferred?: boolean;
}

interface CachedNormalizedPagesEntry {
  pageRefs: readonly DesktopPage[];
  itemListRefs: readonly (readonly DesktopItem[] | undefined)[];
  result: DesktopPage[];
}

const normalizedPagesCache = new WeakMap<readonly DesktopPage[], CachedNormalizedPagesEntry>();

let lastRawCustomCss = '';
let lastSanitizedCustomCss: string | undefined;
let lastSanitizedWithFullRuntime = false;

export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

export function clampRatio(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  const clamped = Math.min(max, Math.max(min, num));
  return Math.round(clamped * 100) / 100;
}

function toBoolean(val: unknown, fallback: boolean): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

function toSafeTranslateEngine(val: unknown): TranslateEngine | undefined {
  if (val === 'google' || val === 'mymemory' || val === 'baidu' || val === 'deepl') {
    return val;
  }
  return undefined;
}

function toSafeLayoutMode(val: unknown, fallback: LayoutMode): LayoutMode {
  if (val === 'widget' || val === 'minimal') return val;
  return fallback;
}

function toSafePotatoPref(val: unknown): PotatoModePref | undefined {
  if (val === 'auto' || val === 'on' || val === 'off') return val;
  return undefined;
}

function toSafeWallpaperType(val: unknown, fallback: WallpaperType): WallpaperType {
  if (val === 'image' || val === 'solid' || val === 'gradient' || val === 'bing') {
    return val;
  }
  return fallback;
}

function sanitizeCustomFontFamily(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const cleaned = val.replace(/[\u0000-\u001F\u007F"';{}<>\\]/g, '').trim();
  return cleaned ? cleaned.slice(0, 256) : undefined;
}

function sanitizeCustomFontUrl(val: unknown): string | undefined {
  if (typeof val !== 'string' || !val.trim()) return undefined;
  const safe = sanitizeHttpUrl(val, false);
  return safe.startsWith('https://') ? safe.slice(0, 2048) : undefined;
}

function sanitizeWeatherCoords(
  raw: unknown,
  fallback: WeatherCoords | undefined,
): WeatherCoords | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback;
  const rec = raw as Record<string, unknown>;
  const lat = typeof rec.lat === 'number' ? rec.lat : Number(rec.lat);
  const lon = typeof rec.lon === 'number' ? rec.lon : Number(rec.lon);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    return fallback;
  }
  return { lat, lon };
}

function isDeprecatedOrUnsupportedItem(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return true;
  const item = raw as Record<string, unknown>;
  if (item.type === 'widget') {
    return typeof item.widgetType !== 'string' || !toWidgetType(item.widgetType);
  }
  if (item.type === 'tool' || item.type === 'system') {
    const rawAction = typeof item.action === 'string' ? item.action.trim() : '';
    const rawConfig =
      item.config && typeof item.config === 'object' && !Array.isArray(item.config)
        ? (item.config as Record<string, unknown>)
        : null;
    const rawToolId = typeof rawConfig?.toolId === 'string' ? rawConfig.toolId.trim() : '';
    if (rawAction && !toSystemAction(rawAction)) {
      return true;
    }
    if (rawToolId === 'ai') {
      return true;
    }
  }
  return false;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function sanitizeTodoDueDate(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return ISO_DATE_RE.test(trimmed) ? trimmed : undefined;
}

export function sanitizeTodoItemsWithDueDate(raw: unknown, fallback: TodoItem[] = []): TodoItem[] {
  if (!Array.isArray(raw)) {
    return fallback;
  }
  const out: TodoItem[] = [];
  for (const item of raw) {
    const clean = sanitizeTodoItem(item);
    if (!clean) continue;
    const dueDate = sanitizeTodoDueDate((item as Record<string, unknown>)?.dueDate);
    out.push(dueDate ? { ...clean, dueDate } : clean);
  }
  return out;
}

export function sanitizeSearchEngineBang(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const cleaned = val
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 12);
  return cleaned || undefined;
}

export function sanitizeExtensionProfiles(raw: unknown): ExtensionProfile[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ExtensionProfile[] = [];
  const seenIds = new Set<string>();
  for (const entry of raw) {
    if (out.length >= 20) break;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim().slice(0, 64) : '';
    const name =
      typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim().slice(0, 40) : '';
    if (!id || !name || seenIds.has(id)) continue;
    seenIds.add(id);
    const toIdList = (val: unknown): string[] =>
      Array.isArray(val)
        ? Array.from(
            new Set(
              val
                .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
                .map((x) => x.trim().slice(0, 128)),
            ),
          ).slice(0, 200)
        : [];
    const updatedAt =
      typeof rec.updatedAt === 'string' && rec.updatedAt.trim()
        ? rec.updatedAt.trim().slice(0, 64)
        : undefined;
    out.push({
      id,
      name,
      enabledIds: toIdList(rec.enabledIds),
      disabledIds: toIdList(rec.disabledIds),
      ...(updatedAt ? { updatedAt } : {}),
    });
  }
  return out;
}

function sanitizeHotlistWidgetConfig(
  config: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!config) return undefined;
  const next = { ...config };
  if ('rssUrl' in next) {
    if (typeof next.rssUrl === 'string' && next.rssUrl.trim()) {
      const safe = sanitizeHttpUrl(next.rssUrl, false);
      if (safe) {
        next.rssUrl = safe.slice(0, 1024);
      } else {
        delete next.rssUrl;
      }
    } else {
      delete next.rssUrl;
    }
  }
  if ('rssTitle' in next) {
    if (typeof next.rssTitle === 'string' && next.rssTitle.trim()) {
      next.rssTitle = next.rssTitle.trim().slice(0, 80);
    } else {
      delete next.rssTitle;
    }
  }
  return next;
}

const VALID_WEATHER_METRICS = new Set([
  'feelsLike',
  'humidity',
  'wind',
  'windDirection',
  'aqi',
  'uv',
  'sun',
  'pressure',
  'visibility',
  'precipitation',
  'tempRange',
  'updatedAt',
]);

const VALID_WEATHER_EXTERNAL_PROVIDERS = new Set([
  'bing',
  'baidu',
  'cma',
  'windy',
  'msn',
  'accuweather',
  'custom',
]);

function sanitizeWeatherExternalProvider(
  raw: unknown,
): UserSettings['clock']['weatherExternalProvider'] {
  return typeof raw === 'string' && VALID_WEATHER_EXTERNAL_PROVIDERS.has(raw)
    ? (raw as UserSettings['clock']['weatherExternalProvider'])
    : undefined;
}

function sanitizeWeatherExternalUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const probe = trimmed
    .replace(/\{city\}/g, 'Shanghai')
    .replace(/\{lat\}/g, '31.23')
    .replace(/\{lon\}/g, '121.47');
  if (!sanitizeHttpUrl(probe, false)) {
    return undefined;
  }
  return trimmed.slice(0, 1024);
}

function sanitizeWeatherWidgetConfig(
  config: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!config) return undefined;
  const next: Record<string, unknown> = { ...config };

  if ('city' in next) {
    next.city = typeof next.city === 'string' ? next.city.trim().slice(0, 64) : '';
  }
  if ('cityAlias' in next) {
    const alias = typeof next.cityAlias === 'string' ? next.cityAlias.trim().slice(0, 64) : '';
    if (alias) {
      next.cityAlias = alias;
    } else {
      delete next.cityAlias;
    }
  }
  const hasLat = typeof next.lat === 'number' && Number.isFinite(next.lat);
  const hasLon = typeof next.lon === 'number' && Number.isFinite(next.lon);
  if (
    hasLat &&
    hasLon &&
    (next.lat as number) >= -90 &&
    (next.lat as number) <= 90 &&
    (next.lon as number) >= -180 &&
    (next.lon as number) <= 180
  ) {
    next.lat = Number((next.lat as number).toFixed(4));
    next.lon = Number((next.lon as number).toFixed(4));
  } else {
    delete next.lat;
    delete next.lon;
  }

  if ('unit' in next) {
    next.unit = next.unit === 'F' ? 'F' : 'C';
  }
  if ('windUnit' in next) {
    if (
      next.windUnit !== 'kmh' &&
      next.windUnit !== 'ms' &&
      next.windUnit !== 'mph' &&
      next.windUnit !== 'beaufort'
    ) {
      delete next.windUnit;
    }
  }
  if ('showDecimalTemp' in next && typeof next.showDecimalTemp !== 'boolean') {
    delete next.showDecimalTemp;
  }
  if ('timeFormat' in next) {
    if (next.timeFormat !== 'auto' && next.timeFormat !== '24h' && next.timeFormat !== '12h') {
      delete next.timeFormat;
    }
  }
  if ('forecastMode' in next) {
    if (
      next.forecastMode !== 'daily' &&
      next.forecastMode !== 'hourly' &&
      next.forecastMode !== 'off'
    ) {
      delete next.forecastMode;
    }
  }
  if ('forecastDays' in next) {
    const days = clampInt(next.forecastDays, 3, 5, 4);
    next.forecastDays = days;
  }
  if ('showPrecipProb' in next && typeof next.showPrecipProb !== 'boolean') {
    delete next.showPrecipProb;
  }
  if ('metrics' in next) {
    if (Array.isArray(next.metrics)) {
      const seen = new Set<string>();
      const cleaned: string[] = [];
      for (const entry of next.metrics) {
        if (typeof entry === 'string' && VALID_WEATHER_METRICS.has(entry) && !seen.has(entry)) {
          seen.add(entry);
          cleaned.push(entry);
        }
      }
      next.metrics = cleaned;
    } else {
      delete next.metrics;
    }
  }
  if ('visualTheme' in next) {
    if (
      next.visualTheme !== 'dynamic' &&
      next.visualTheme !== 'glass' &&
      next.visualTheme !== 'dark'
    ) {
      delete next.visualTheme;
    }
  }
  for (const boolKey of [
    'dayNightAware',
    'animatedEffects',
    'showRefreshButton',
    'alertEnabled',
    'showForecast',
  ] as const) {
    if (boolKey in next && typeof next[boolKey] !== 'boolean') {
      delete next[boolKey];
    }
  }
  if ('refreshIntervalMinutes' in next) {
    const num = Number(next.refreshIntervalMinutes);
    if (num === 0 || num === 15 || num === 30 || num === 60) {
      next.refreshIntervalMinutes = num;
    } else {
      delete next.refreshIntervalMinutes;
    }
  }
  if ('clickAction' in next) {
    if (
      next.clickAction !== 'popover' &&
      next.clickAction !== 'refresh' &&
      next.clickAction !== 'external' &&
      next.clickAction !== 'none'
    ) {
      delete next.clickAction;
    }
  }
  if ('externalProvider' in next) {
    if (!sanitizeWeatherExternalProvider(next.externalProvider)) {
      delete next.externalProvider;
    }
  }
  if ('externalUrl' in next) {
    const safeExt = sanitizeWeatherExternalUrl(next.externalUrl);
    if (safeExt) {
      next.externalUrl = safeExt;
    } else {
      delete next.externalUrl;
    }
  }
  if ('alertPrecipThreshold' in next) {
    next.alertPrecipThreshold = clampInt(next.alertPrecipThreshold, 10, 100, 60);
  }
  if ('alertAqiThreshold' in next) {
    next.alertAqiThreshold = clampInt(next.alertAqiThreshold, 50, 300, 100);
  }
  if ('alertHighTemp' in next) {
    next.alertHighTemp = clampInt(next.alertHighTemp, 20, 50, 35);
  }
  if ('alertLowTemp' in next) {
    next.alertLowTemp = clampInt(next.alertLowTemp, -30, 15, 0);
  }

  return next;
}

export function normalizeDesktopItemMetadata(item: DesktopItem): DesktopItem {
  const safeBgColor =
    typeof item.bgColor === 'string' && isSafeColorOrGradient(item.bgColor)
      ? item.bgColor.trim()
      : undefined;
  const safeUrl =
    typeof item.url === 'string' && item.url.trim()
      ? sanitizeHttpUrl(item.url, false) || undefined
      : undefined;
  const safeIcon =
    typeof item.icon === 'string' && item.icon.trim()
      ? sanitizeHttpUrl(item.icon, true) || undefined
      : undefined;
  const resolvedType = toItemType(String(item.type ?? 'link'));
  const resolvedWidgetType =
    typeof item.widgetType === 'string' ? toWidgetType(item.widgetType) : undefined;
  const baseConfig = sanitizePlainRecord(item.config);
  const safeConfig =
    resolvedType === 'widget' && resolvedWidgetType === 'hotlist'
      ? sanitizeHotlistWidgetConfig(baseConfig)
      : resolvedType === 'widget' && resolvedWidgetType === 'weather'
        ? sanitizeWeatherWidgetConfig(baseConfig)
        : baseConfig;
  const safeDescription =
    typeof item.description === 'string' && item.description.trim()
      ? item.description.trim().slice(0, 160)
      : undefined;

  return {
    ...item,
    id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `item-${Date.now()}`,
    type: resolvedType,
    name: typeof item.name === 'string' ? item.name : '未命名',
    size: toItemSize(String(item.size ?? '1x1')),
    url: safeUrl,
    icon: safeIcon,
    iconText: typeof item.iconText === 'string' ? item.iconText : undefined,
    description: safeDescription,
    widgetType: resolvedWidgetType,
    action: typeof item.action === 'string' ? toSystemAction(item.action) : undefined,
    bgColor: safeBgColor,
    config: safeConfig,
    shell: sanitizeTileShell(item.shell),
    freePos: sanitizeFreePosition(item.freePos),
    children: Array.isArray(item.children)
      ? item.children
          .filter(
            (child): child is DesktopItem =>
              !isDeprecatedOrUnsupportedItem(child) &&
              (child.type !== 'link' ||
                (typeof child.url === 'string' && Boolean(sanitizeHttpUrl(child.url, false)))),
          )
          .map(normalizeDesktopItemMetadata)
      : undefined,
  };
}

export function normalizeDesktopPages(pages: DesktopPage[]): DesktopPage[] {
  const validPages = pages.filter((p): p is DesktopPage =>
    Boolean(p && typeof p === 'object' && !Array.isArray(p)),
  );
  const cleaned = validPages.map((page, idx) => ({
    ...page,
    id: typeof page.id === 'string' && page.id.trim() ? page.id.trim() : `page-${idx + 1}`,
    name: typeof page.name === 'string' && page.name.trim() ? page.name.trim() : `第 ${idx + 1} 页`,
    pinned: page.pinned === true ? true : undefined,
    layoutMode: page.layoutMode === 'free' ? ('free' as const) : undefined,
    layoutLocked: page.layoutLocked === true ? true : undefined,
    items: Array.isArray(page.items)
      ? page.items
          .filter(
            (it): it is DesktopItem =>
              !isDeprecatedOrUnsupportedItem(it) &&
              (it.type !== 'link' ||
                (typeof it.url === 'string' && Boolean(sanitizeHttpUrl(it.url, false)))),
          )
          .map(normalizeDesktopItemMetadata)
      : [],
  }));
  return normalizePinnedPages(cleaned);
}

/**
 * Reference-equality WeakMap cache around `normalizeDesktopPages`.
 * When `state.pages` reference (and its page/item array references) has not changed
 * — e.g. during high-frequency note typing (`updateNote`) or todo toggling (`toggleTodo`) —
 * returns the previously normalized `DesktopPage[]` in O(1) without re-running `new URL()` on thousands of bookmarks.
 */
export function normalizeDesktopPagesCached(pages: DesktopPage[]): DesktopPage[] {
  const hit = normalizedPagesCache.get(pages);
  if (
    hit &&
    hit.pageRefs.length === pages.length &&
    pages.every((p, idx) => p === hit.pageRefs[idx] && p?.items === hit.itemListRefs[idx])
  ) {
    return hit.result;
  }

  const normalized = normalizeDesktopPages(pages);
  normalizedPagesCache.set(pages, {
    pageRefs: pages.slice(),
    itemListRefs: pages.map((p) => (Array.isArray(p?.items) ? p.items : undefined)),
    result: normalized,
  });
  return normalized;
}

function sanitizeDockItemRuntime(raw: unknown): DockItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  const type = d.type === 'link' || d.type === 'system' || d.type === 'tool' ? d.type : 'link';
  const safeUrl = typeof d.url === 'string' ? sanitizeHttpUrl(d.url, false) : '';
  if (type === 'link' && !safeUrl) return null;

  const id = typeof d.id === 'string' && d.id.trim() ? d.id.trim() : `dock-${Date.now()}`;
  const name = typeof d.name === 'string' && d.name.trim() ? d.name.trim() : safeUrl || '快捷项';
  const safeIcon =
    typeof d.icon === 'string' && d.icon.trim()
      ? sanitizeHttpUrl(d.icon, true) || undefined
      : undefined;
  const safeBgColor =
    typeof d.bgColor === 'string' && isSafeColorOrGradient(d.bgColor)
      ? d.bgColor.trim()
      : undefined;
  const action = typeof d.action === 'string' ? toSystemAction(d.action) : undefined;
  if (
    (type === 'system' || type === 'tool') &&
    typeof d.action === 'string' &&
    d.action.trim() &&
    !action
  ) {
    return null;
  }

  return {
    id,
    type,
    name,
    ...(safeUrl ? { url: safeUrl } : {}),
    ...(safeIcon ? { icon: safeIcon } : {}),
    ...(typeof d.iconText === 'string' ? { iconText: d.iconText } : {}),
    ...(safeBgColor ? { bgColor: safeBgColor } : {}),
    ...(action ? { action } : {}),
  };
}

function sanitizeSearchEngineRuntime(raw: unknown): SearchEngine | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const e = raw as Record<string, unknown>;
  if (typeof e.id !== 'string' || !e.id.trim()) return null;
  if (typeof e.name !== 'string' || !e.name.trim()) return null;
  if (typeof e.url !== 'string' || !e.url.trim()) return null;

  const trimmedUrl = e.url.trim();
  const probeUrl = trimmedUrl.replace(/\{query\}/g, 'webdesk');
  if (!sanitizeHttpUrl(probeUrl, false)) return null;

  const safeIcon =
    typeof e.icon === 'string' && e.icon.trim()
      ? sanitizeHttpUrl(e.icon, true) || undefined
      : undefined;

  const safeBang = sanitizeSearchEngineBang(e.bang);

  return {
    id: e.id.trim(),
    name: e.name.trim(),
    url: trimmedUrl,
    ...(safeIcon ? { icon: safeIcon } : {}),
    enabled: typeof e.enabled === 'boolean' ? e.enabled : true,
    ...(typeof e.defaultActive === 'boolean' ? { defaultActive: e.defaultActive } : {}),
    ...(typeof e.isCustom === 'boolean' ? { isCustom: e.isCustom } : {}),
    ...(safeBang ? { bang: safeBang } : {}),
  };
}

function readLegacyNoteColorsMap(): Record<string, NoteThemeId> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(LEGACY_NOTE_COLORS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, NoteThemeId> = {};
    for (const [id, theme] of Object.entries(parsed)) {
      if (isValidNoteTheme(theme)) {
        out[id] = theme;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function sanitizeCustomCssCached(rawCss: string | undefined): string | undefined {
  if (typeof rawCss !== 'string' || !rawCss.trim()) {
    return undefined;
  }
  const hasFullRuntime = getRegisteredCssSafetyRuntime() !== null;
  if (rawCss === lastRawCustomCss && lastSanitizedWithFullRuntime === hasFullRuntime) {
    return lastSanitizedCustomCss;
  }
  const sanitized = sanitizeCustomCssIfLoaded(rawCss) || undefined;
  lastRawCustomCss = rawCss;
  lastSanitizedCustomCss = sanitized;
  lastSanitizedWithFullRuntime = hasFullRuntime;
  return sanitized;
}

export function sanitizeSearchBarSettings(
  searchBar: Partial<UserSettings['searchBar']> | undefined,
  fallback: UserSettings['searchBar'],
): UserSettings['searchBar'] {
  const src = searchBar && typeof searchBar === 'object' ? searchBar : {};
  const preferredTranslateEngine = toSafeTranslateEngine(src.preferredTranslateEngine);
  return {
    visible: toBoolean(src.visible, fallback.visible),
    height: clampInt(src.height, 28, 96, fallback.height),
    borderRadius: clampInt(src.borderRadius, 0, 64, fallback.borderRadius),
    opacity: clampRatio(src.opacity, 0, 1, fallback.opacity),
    showHistory: toBoolean(src.showHistory, fallback.showHistory),
    showSuggestions: toBoolean(src.showSuggestions, fallback.showSuggestions),
    enableTranslate: toBoolean(src.enableTranslate, fallback.enableTranslate),
    autoClearInput: toBoolean(src.autoClearInput, fallback.autoClearInput),
    placeholder: typeof src.placeholder === 'string' ? src.placeholder : fallback.placeholder,
    ...(preferredTranslateEngine !== undefined ? { preferredTranslateEngine } : {}),
    ...(typeof src.localSearchFirst === 'boolean'
      ? { localSearchFirst: src.localSearchFirst }
      : fallback.localSearchFirst !== undefined
        ? { localSearchFirst: fallback.localSearchFirst }
        : {}),
    ...(typeof src.tabSwitchEngine === 'boolean'
      ? { tabSwitchEngine: src.tabSwitchEngine }
      : fallback.tabSwitchEngine !== undefined
        ? { tabSwitchEngine: fallback.tabSwitchEngine }
        : {}),
  };
}

export function sanitizeDockSettings(
  dock: Partial<UserSettings['dock']> | undefined,
  fallback: UserSettings['dock'],
): UserSettings['dock'] {
  const src = dock && typeof dock === 'object' ? dock : {};
  return {
    visible: toBoolean(src.visible, fallback.visible),
    autoHide: toBoolean(src.autoHide, fallback.autoHide),
    iconSize: clampInt(src.iconSize, 28, 96, fallback.iconSize),
    opacity: clampRatio(src.opacity, 0, 1, fallback.opacity),
    showDivider: toBoolean(src.showDivider, fallback.showDivider),
    showLabels: toBoolean(src.showLabels, fallback.showLabels),
  };
}

export function sanitizeIconSettings(
  icon: Partial<UserSettings['icon']> | undefined,
  fallback: UserSettings['icon'],
): UserSettings['icon'] {
  const src = icon && typeof icon === 'object' ? icon : {};
  const nameColor =
    typeof src.nameColor === 'string' && isSafeColorOrGradient(src.nameColor)
      ? src.nameColor.trim()
      : fallback.nameColor;
  return {
    size: clampInt(src.size, 32, 160, fallback.size),
    borderRadius: clampInt(src.borderRadius, 0, 80, fallback.borderRadius),
    opacity: clampRatio(src.opacity, 0, 1, fallback.opacity),
    gapX: clampInt(src.gapX, 0, 120, fallback.gapX),
    gapY: clampInt(src.gapY, 0, 120, fallback.gapY),
    showName: toBoolean(src.showName, fallback.showName),
    nameFontSize: clampInt(src.nameFontSize, 9, 32, fallback.nameFontSize),
    nameColor,
    maxWidth: clampInt(src.maxWidth, 600, 3840, fallback.maxWidth),
  };
}

const SAFE_TIMEZONE_ID_RE = /^[A-Za-z0-9/_+-]{1,64}$/;

export function sanitizeClockZones(raw: unknown): ClockZoneItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ClockZoneItem[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < raw.length; i += 1) {
    if (out.length >= MAX_CLOCK_ZONES) break;
    const entry = raw[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const rawTz = typeof rec.timezone === 'string' ? rec.timezone.trim() : '';
    if (!rawTz || !SAFE_TIMEZONE_ID_RE.test(rawTz)) continue;
    let id =
      typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim().slice(0, 64)
        : `zone-${out.length + 1}`;
    while (seenIds.has(id)) {
      id = `${id.slice(0, 56)}-${out.length + 1}`;
    }
    seenIds.add(id);
    const label =
      typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim().slice(0, 40) : undefined;
    const weatherCity =
      typeof rec.weatherCity === 'string' && rec.weatherCity.trim()
        ? rec.weatherCity.trim().slice(0, 64)
        : undefined;
    const weatherCoords = weatherCity
      ? sanitizeWeatherCoords(rec.weatherCoords, undefined)
      : undefined;
    out.push({
      id,
      timezone: rawTz,
      ...(label ? { label } : {}),
      ...(weatherCity ? { weatherCity } : {}),
      ...(weatherCoords
        ? {
            weatherCoords: {
              lat: Number(weatherCoords.lat.toFixed(4)),
              lon: Number(weatherCoords.lon.toFixed(4)),
            },
          }
        : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

export function sanitizeClockSettings(
  clock: Partial<UserSettings['clock']> | undefined,
  fallback: UserSettings['clock'],
): UserSettings['clock'] {
  const src = clock && typeof clock === 'object' ? clock : {};
  const color =
    typeof src.color === 'string' && isSafeColorOrGradient(src.color)
      ? src.color.trim()
      : fallback.color;
  const hasZonesKey = Object.hasOwn(src, 'zones');
  const nextZones = hasZonesKey
    ? sanitizeClockZones(src.zones)
    : sanitizeClockZones(fallback.zones);
  const hasWeatherProviderKey = Object.hasOwn(src, 'weatherExternalProvider');
  const nextWeatherProvider = hasWeatherProviderKey
    ? sanitizeWeatherExternalProvider(src.weatherExternalProvider)
    : sanitizeWeatherExternalProvider(fallback.weatherExternalProvider);
  const hasWeatherUrlKey = Object.hasOwn(src, 'weatherExternalUrl');
  const nextWeatherUrl = hasWeatherUrlKey
    ? sanitizeWeatherExternalUrl(src.weatherExternalUrl)
    : sanitizeWeatherExternalUrl(fallback.weatherExternalUrl);
  return {
    visible: toBoolean(src.visible, fallback.visible),
    format24h: toBoolean(src.format24h, fallback.format24h),
    showSeconds: toBoolean(src.showSeconds, fallback.showSeconds),
    showDate: toBoolean(src.showDate, fallback.showDate),
    showWeekday: toBoolean(src.showWeekday, fallback.showWeekday),
    showLunar: toBoolean(src.showLunar, fallback.showLunar),
    fontSize: clampInt(src.fontSize, 20, 160, fallback.fontSize),
    fontWeight: clampInt(src.fontWeight, 100, 900, fallback.fontWeight),
    color,
    ...(typeof src.showGreeting === 'boolean'
      ? { showGreeting: src.showGreeting }
      : fallback.showGreeting !== undefined
        ? { showGreeting: fallback.showGreeting }
        : {}),
    ...(typeof src.greetingName === 'string'
      ? { greetingName: src.greetingName.trim().slice(0, 64) }
      : fallback.greetingName !== undefined
        ? { greetingName: fallback.greetingName }
        : {}),
    ...(typeof src.showNaturalWeather === 'boolean'
      ? { showNaturalWeather: src.showNaturalWeather }
      : fallback.showNaturalWeather !== undefined
        ? { showNaturalWeather: fallback.showNaturalWeather }
        : {}),
    ...(nextWeatherProvider !== undefined ? { weatherExternalProvider: nextWeatherProvider } : {}),
    ...(nextWeatherUrl !== undefined ? { weatherExternalUrl: nextWeatherUrl } : {}),
    ...(nextZones !== undefined ? { zones: nextZones } : {}),
  };
}

export function sanitizeWallpaperSettings(
  wallpaper: Partial<UserSettings['wallpaper']> | undefined,
  fallback: UserSettings['wallpaper'],
): UserSettings['wallpaper'] {
  const src = wallpaper && typeof wallpaper === 'object' ? wallpaper : {};
  let nextType = toSafeWallpaperType(src.type, fallback.type);
  let nextValue = typeof src.value === 'string' ? src.value : fallback.value;
  let nextThumb = typeof src.thumbnail === 'string' ? src.thumbnail : undefined;

  if (nextType === 'solid' || nextType === 'gradient') {
    if (!isSafeColorOrGradient(nextValue)) {
      nextType = fallback.type;
      nextValue = fallback.value;
    } else {
      nextValue = nextValue.trim();
    }
    if (typeof nextThumb === 'string' && !isSafeColorOrGradient(nextThumb)) {
      nextThumb = sanitizeHttpUrl(nextThumb, true) || undefined;
    }
  } else {
    const safeUrl = sanitizeHttpUrl(nextValue, true);
    if (safeUrl) {
      nextValue = safeUrl;
    } else if (isSafeColorOrGradient(nextValue)) {
      nextValue = nextValue.trim();
    } else {
      nextType = fallback.type;
      nextValue = fallback.value;
    }
    if (nextThumb !== undefined) {
      nextThumb = isSafeColorOrGradient(nextThumb)
        ? sanitizeHttpUrl(nextThumb, true) || nextThumb.trim()
        : sanitizeHttpUrl(nextThumb, true) || undefined;
    }
  }

  return {
    type: nextType,
    value: nextValue,
    ...(nextThumb !== undefined ? { thumbnail: nextThumb } : {}),
    blur: clampInt(src.blur, 0, 60, fallback.blur),
    maskOpacity: clampRatio(src.maskOpacity, 0, 1, fallback.maskOpacity),
    autoRotateBing: toBoolean(src.autoRotateBing, fallback.autoRotateBing),
    ...(typeof src.rotateFavorites === 'boolean'
      ? { rotateFavorites: src.rotateFavorites }
      : fallback.rotateFavorites !== undefined
        ? { rotateFavorites: fallback.rotateFavorites }
        : {}),
  };
}

export function sanitizeLayoutSettings(
  layout: Partial<UserSettings['layout']> | undefined,
  fallback: UserSettings['layout'] = createMinimalDefaultSettings().layout,
): UserSettings['layout'] {
  const src = layout && typeof layout === 'object' ? layout : {};
  const potatoMode = toSafePotatoPref(src.potatoMode);
  const customFontFamily = sanitizeCustomFontFamily(src.customFontFamily);
  const customFontUrl = sanitizeCustomFontUrl(src.customFontUrl);
  const hasCustomCssInput = typeof src.customCss === 'string' && src.customCss.trim().length > 0;
  const customCss = hasCustomCssInput
    ? getRegisteredCssSafetyRuntime() !== null
      ? sanitizeCustomCssCached(src.customCss)
      : src.customCss === fallback.customCss
        ? fallback.customCss
        : sanitizeCustomCssCached(src.customCss)
    : undefined;

  const locale =
    typeof src.locale === 'string' && src.locale.trim()
      ? normalizeAppLocale(src.locale)
      : fallback.locale;

  return {
    mode: toSafeLayoutMode(src.mode, fallback.mode),
    theme: typeof src.theme === 'string' ? toThemeMode(src.theme) : fallback.theme,
    ...(locale !== undefined ? { locale } : {}),
    scrollSwitchPage: toBoolean(src.scrollSwitchPage, fallback.scrollSwitchPage),
    showPageIndicator: toBoolean(src.showPageIndicator, fallback.showPageIndicator),
    ...(typeof src.showAdvancedSettings === 'boolean'
      ? { showAdvancedSettings: src.showAdvancedSettings }
      : {}),
    ...(typeof src.freeSnapToGrid === 'boolean' ? { freeSnapToGrid: src.freeSnapToGrid } : {}),
    ...(potatoMode !== undefined ? { potatoMode } : {}),
    ...(customFontFamily !== undefined ? { customFontFamily } : {}),
    ...(customFontUrl !== undefined ? { customFontUrl } : {}),
    ...(customCss !== undefined ? { customCss } : {}),
  };
}

export function sanitizeOpenModeSettings(
  openMode: Partial<UserSettings['openMode']> | undefined,
  fallback: UserSettings['openMode'],
): UserSettings['openMode'] {
  const src = openMode && typeof openMode === 'object' ? openMode : {};
  return {
    iconOpenInNewTab: toBoolean(src.iconOpenInNewTab, fallback.iconOpenInNewTab),
    searchOpenInNewTab: toBoolean(src.searchOpenInNewTab, fallback.searchOpenInNewTab),
  };
}

function sanitizeOptionalCssColor(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > 2048 || !isSafeColorOrGradient(trimmed)) {
    return undefined;
  }
  return trimmed;
}

export function sanitizeColorSettings(
  color: Partial<NonNullable<UserSettings['color']>> | undefined,
): UserSettings['color'] {
  if (!color || typeof color !== 'object' || Array.isArray(color)) {
    return undefined;
  }
  const src = color as Record<string, unknown>;
  const folderBgColor = sanitizeOptionalCssColor(src.folderBgColor);
  const folderBgOpacity =
    src.folderBgOpacity !== undefined && src.folderBgOpacity !== null && src.folderBgOpacity !== ''
      ? clampRatio(src.folderBgOpacity, 0, 1, Number.NaN)
      : undefined;
  const safeFolderBgOpacity =
    folderBgOpacity !== undefined && Number.isFinite(folderBgOpacity) ? folderBgOpacity : undefined;
  const textColor = sanitizeOptionalCssColor(src.textColor);
  const textScaleRaw =
    src.textScale !== undefined && src.textScale !== null && src.textScale !== ''
      ? clampInt(src.textScale, 75, 150, Number.NaN)
      : undefined;
  const textScale =
    textScaleRaw !== undefined && Number.isFinite(textScaleRaw) ? textScaleRaw : undefined;
  const folderTextColor = sanitizeOptionalCssColor(src.folderTextColor);
  const folderTextSizeRaw =
    src.folderTextSize !== undefined && src.folderTextSize !== null && src.folderTextSize !== ''
      ? clampInt(src.folderTextSize, 10, 24, Number.NaN)
      : undefined;
  const folderTextSize =
    folderTextSizeRaw !== undefined && Number.isFinite(folderTextSizeRaw)
      ? folderTextSizeRaw
      : undefined;
  const searchTextColor = sanitizeOptionalCssColor(src.searchTextColor);
  const uiTextColor = sanitizeOptionalCssColor(src.uiTextColor);

  const out: NonNullable<UserSettings['color']> = {
    ...(folderBgColor !== undefined ? { folderBgColor } : {}),
    ...(safeFolderBgOpacity !== undefined ? { folderBgOpacity: safeFolderBgOpacity } : {}),
    ...(textColor !== undefined ? { textColor } : {}),
    ...(textScale !== undefined ? { textScale } : {}),
    ...(folderTextColor !== undefined ? { folderTextColor } : {}),
    ...(folderTextSize !== undefined ? { folderTextSize } : {}),
    ...(searchTextColor !== undefined ? { searchTextColor } : {}),
    ...(uiTextColor !== undefined ? { uiTextColor } : {}),
  };

  return Object.keys(out).length > 0 ? out : undefined;
}

export function sanitizeUserSettingsNumbers(
  settings: UserSettings,
  defaults: UserSettings = createMinimalDefaultSettings(),
): UserSettings {
  const src = settings && typeof settings === 'object' ? settings : defaults;
  const color = sanitizeColorSettings(src.color ?? defaults.color);
  return {
    openMode: sanitizeOpenModeSettings(src.openMode, defaults.openMode),
    searchBar: sanitizeSearchBarSettings(src.searchBar, defaults.searchBar),
    dock: sanitizeDockSettings(src.dock, defaults.dock),
    icon: sanitizeIconSettings(src.icon, defaults.icon),
    clock: sanitizeClockSettings(src.clock, defaults.clock),
    wallpaper: sanitizeWallpaperSettings(src.wallpaper, defaults.wallpaper),
    layout: sanitizeLayoutSettings(src.layout, defaults.layout),
    ...(color !== undefined ? { color } : {}),
  };
}

export function sanitizePomodoroNumbers(
  pomodoro: Partial<PomodoroState> | undefined,
): PomodoroState {
  const src = pomodoro && typeof pomodoro === 'object' ? pomodoro : {};
  const dailyHistory = sanitizeDailyHistory(src.dailyHistory);
  const boundTodoId =
    typeof src.boundTodoId === 'string' && src.boundTodoId.trim()
      ? src.boundTodoId.trim().slice(0, 120)
      : undefined;
  return {
    focusMinutes: clampInt(src.focusMinutes, 1, 240, 25),
    shortBreakMinutes: clampInt(src.shortBreakMinutes, 1, 120, 5),
    longBreakMinutes: clampInt(src.longBreakMinutes, 1, 180, 15),
    completedCount: clampInt(src.completedCount, 0, 1_000_000, 0),
    ...(dailyHistory ? { dailyHistory } : {}),
    ...(boundTodoId ? { boundTodoId } : {}),
    ...(typeof src.autoStartNext === 'boolean' ? { autoStartNext: src.autoStartNext } : {}),
    ...(typeof src.notifyDesktop === 'boolean' ? { notifyDesktop: src.notifyDesktop } : {}),
  };
}

export function sanitizeDesktopConfigNumbers(config: DesktopConfig): DesktopConfig {
  const defaults = createMinimalDefaultDesktopConfig();
  const extra = sanitizePlainRecord(config.extra);
  const pages = Array.isArray(config.pages)
    ? normalizeDesktopPagesCached(config.pages)
    : defaults.pages;
  const dock = Array.isArray(config.dock)
    ? config.dock.map((d) => sanitizeDockItemRuntime(d)).filter((d): d is DockItem => d !== null)
    : defaults.dock;

  const extensionProfiles = sanitizeExtensionProfiles(config.widgetData?.extensionProfiles);

  return {
    ...config,
    pages: pages.length > 0 ? pages : defaults.pages,
    dock,
    settings: sanitizeUserSettingsNumbers(config.settings, defaults.settings),
    widgetData: {
      ...config.widgetData,
      weatherCity:
        typeof config.widgetData?.weatherCity === 'string' && config.widgetData.weatherCity.trim()
          ? config.widgetData.weatherCity.trim()
          : defaults.widgetData.weatherCity,
      weatherCoords: sanitizeWeatherCoords(
        config.widgetData?.weatherCoords,
        defaults.widgetData.weatherCoords,
      ),
      todos: sanitizeTodoItemsWithDueDate(config.widgetData?.todos),
      notes: Array.isArray(config.widgetData?.notes)
        ? config.widgetData.notes
            .map((n) => sanitizeNoteItem(n))
            .filter((n): n is NoteItem => n !== null)
        : [],
      pomodoro: sanitizePomodoroNumbers(config.widgetData?.pomodoro),
      ...(extensionProfiles !== undefined ? { extensionProfiles } : {}),
    },
    ...(extra ? { extra } : {}),
  };
}

/**
 * Runtime-guarded hydrator that merges untrusted/corrupted `localStorage` or remote partial
 * `DesktopConfig` payloads with safe defaults field-by-field without crashing UI rendering.
 */
export function mergeWithDefaults(
  candidate: Partial<DesktopConfig> | null | undefined,
): DesktopConfig {
  const defaults = createMinimalDefaultDesktopConfig();
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return defaults;
  }

  const rawSettingsInput =
    candidate.settings &&
    typeof candidate.settings === 'object' &&
    !Array.isArray(candidate.settings)
      ? candidate.settings
      : undefined;

  const mergedColor = sanitizeColorSettings(
    rawSettingsInput?.color &&
      typeof rawSettingsInput.color === 'object' &&
      !Array.isArray(rawSettingsInput.color)
      ? { ...(defaults.settings.color ?? {}), ...rawSettingsInput.color }
      : defaults.settings.color,
  );

  const rawSettings: UserSettings = {
    openMode: { ...defaults.settings.openMode, ...(rawSettingsInput?.openMode ?? {}) },
    searchBar: { ...defaults.settings.searchBar, ...(rawSettingsInput?.searchBar ?? {}) },
    dock: { ...defaults.settings.dock, ...(rawSettingsInput?.dock ?? {}) },
    icon: { ...defaults.settings.icon, ...(rawSettingsInput?.icon ?? {}) },
    clock: { ...defaults.settings.clock, ...(rawSettingsInput?.clock ?? {}) },
    wallpaper: { ...defaults.settings.wallpaper, ...(rawSettingsInput?.wallpaper ?? {}) },
    layout: { ...defaults.settings.layout, ...(rawSettingsInput?.layout ?? {}) },
    ...(mergedColor !== undefined ? { color: mergedColor } : {}),
  };

  const rawWidgetData =
    candidate.widgetData &&
    typeof candidate.widgetData === 'object' &&
    !Array.isArray(candidate.widgetData)
      ? candidate.widgetData
      : undefined;

  const rawPomodoro: PomodoroState = {
    ...defaults.widgetData.pomodoro,
    ...(rawWidgetData?.pomodoro && typeof rawWidgetData.pomodoro === 'object'
      ? rawWidgetData.pomodoro
      : {}),
  };

  const legacyColors = readLegacyNoteColorsMap();
  const rawNotesSource = Array.isArray(rawWidgetData?.notes)
    ? rawWidgetData.notes
    : defaults.widgetData.notes;

  const mergedNotes = rawNotesSource
    .filter((note): note is NoteItem =>
      Boolean(note && typeof note === 'object' && !Array.isArray(note)),
    )
    .map((note) => {
      const legacyTheme = typeof note.id === 'string' ? legacyColors[note.id] : undefined;
      return sanitizeNoteItem({
        ...note,
        theme: note.theme ?? legacyTheme,
      });
    })
    .filter((n): n is NoteItem => n !== null);

  const normalizedPages = Array.isArray(candidate.pages)
    ? normalizeDesktopPages(candidate.pages)
    : [];
  const mergedPages = normalizedPages.length > 0 ? normalizedPages : defaults.pages;

  const mergedDock: DockItem[] = Array.isArray(candidate.dock)
    ? candidate.dock.map((d) => sanitizeDockItemRuntime(d)).filter((d): d is DockItem => d !== null)
    : defaults.dock;

  const validEngines: SearchEngine[] = Array.isArray(candidate.searchEngines)
    ? candidate.searchEngines
        .map((e) => sanitizeSearchEngineRuntime(e))
        .filter((e): e is SearchEngine => e !== null)
    : [];
  const mergedEngines =
    validEngines.length > 0 && validEngines.some((e) => e.enabled)
      ? validEngines
      : defaults.searchEngines;

  const candidateActiveId =
    typeof candidate.activeEngineId === 'string' && candidate.activeEngineId.trim()
      ? candidate.activeEngineId.trim()
      : '';
  const mergedActiveEngineId = mergedEngines.some((e) => e.id === candidateActiveId && e.enabled)
    ? candidateActiveId
    : (mergedEngines.find((e) => e.defaultActive && e.enabled)?.id ??
      mergedEngines.find((e) => e.enabled)?.id ??
      defaults.activeEngineId);

  const mergedSearchHistory = Array.isArray(candidate.searchHistory)
    ? candidate.searchHistory
        .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
        .map((q) => q.trim())
        .slice(0, 20)
    : [];

  const mergedFavoriteWallpapers = Array.isArray(candidate.favoriteWallpapers)
    ? candidate.favoriteWallpapers.filter((entry): entry is string => {
        if (typeof entry !== 'string') return false;
        const trimmed = entry.trim();
        if (!trimmed) return false;
        if (/^[a-zA-Z0-9_-]+$/.test(trimmed)) return true;
        return Boolean(sanitizeHttpUrl(trimmed, true));
      })
    : [];

  const weatherCity =
    typeof rawWidgetData?.weatherCity === 'string' && rawWidgetData.weatherCity.trim()
      ? rawWidgetData.weatherCity.trim()
      : defaults.widgetData.weatherCity;

  const weatherCoords = sanitizeWeatherCoords(
    rawWidgetData?.weatherCoords,
    defaults.widgetData.weatherCoords,
  );

  const extra = sanitizePlainRecord(candidate.extra);
  const extensionProfiles = sanitizeExtensionProfiles(rawWidgetData?.extensionProfiles);

  return {
    pages: mergedPages,
    dock: mergedDock,
    searchEngines: mergedEngines,
    activeEngineId: mergedActiveEngineId,
    searchHistory: mergedSearchHistory,
    settings: sanitizeUserSettingsNumbers(rawSettings, defaults.settings),
    favoriteWallpapers: mergedFavoriteWallpapers,
    widgetData: {
      todos: sanitizeTodoItemsWithDueDate(rawWidgetData?.todos, defaults.widgetData.todos),
      notes: mergedNotes,
      weatherCity,
      weatherCoords,
      pomodoro: sanitizePomodoroNumbers(rawPomodoro),
      ...(extensionProfiles !== undefined ? { extensionProfiles } : {}),
    },
    ...(extra ? { extra } : {}),
  };
}

export function loadLocalConfigForUser(boundUserId: BoundUserId | null): DesktopConfig {
  if (typeof window === 'undefined') {
    return createMinimalDefaultDesktopConfig();
  }
  const parsed = readAccountScopedRawConfig(boundUserId);
  if (!parsed) {
    return createMinimalDefaultDesktopConfig();
  }
  return mergeWithDefaults(parsed);
}

/**
 * Lazily hydrates full default boot presets when a user has no cached desktop pages
 * (initial first-time cold boot, logout to an empty guest scope, or exiting preview into an empty scope).
 * Guards against overwriting user edits, preview mode, cloud-synced state, or account switches.
 */
export function hydrateDefaultBootPresetsIfEmpty(
  expectedBoundUserId: BoundUserId | null,
  getState: () => {
    boundUserId: BoundUserId | null;
    isPreviewMode: boolean;
    isDirty: boolean;
    cloudSyncEnabled: boolean;
    pages: DesktopPage[];
  },
  setState: (
    patch: Partial<
      Pick<DesktopConfig, 'pages' | 'dock' | 'searchEngines' | 'activeEngineId' | 'widgetData'>
    > & { currentPage?: number },
  ) => void,
  onHydratedPages?: (pages: DesktopPage[]) => void,
): void {
  if (typeof window === 'undefined') return;
  void import('../../data/defaultPresets.ts').then(({ createDefaultDesktopConfig }) => {
    const state = getState();
    const isStillFreshPlaceholder =
      state.pages.length === 1 &&
      state.pages[0]?.id === 'page-1' &&
      state.pages[0]?.items.length === 0;
    if (
      state.isPreviewMode ||
      state.isDirty ||
      state.cloudSyncEnabled ||
      String(state.boundUserId ?? '') !== String(expectedBoundUserId ?? '') ||
      !isStillFreshPlaceholder
    ) {
      return;
    }
    const defaults = createDefaultDesktopConfig();
    onHydratedPages?.(defaults.pages);
    setState({
      pages: defaults.pages,
      currentPage: 0,
      dock: defaults.dock,
      searchEngines: defaults.searchEngines,
      activeEngineId: defaults.activeEngineId,
      widgetData: defaults.widgetData,
    });
  });
}

function extractRawPendingCustomCss(raw: Partial<DesktopConfig> | null | undefined): string | null {
  if (getRegisteredCssSafetyRuntime() !== null) return null;
  const rawCss = raw?.settings?.layout?.customCss;
  return typeof rawCss === 'string' && rawCss.trim().length > 0 ? rawCss : null;
}

export function resolveInitialBootContext(): BootContext {
  const initialBoundUserId = readPersistedBoundUserId();
  const previewQuery = parsePreviewQuery();
  if (!previewQuery) {
    const rawCached =
      typeof window !== 'undefined' ? readAccountScopedRawConfig(initialBoundUserId) : null;
    const hasCachedPages = Boolean(
      rawCached && Array.isArray(rawCached.pages) && rawCached.pages.length > 0,
    );
    return {
      boundUserId: initialBoundUserId,
      config: rawCached ? mergeWithDefaults(rawCached) : createMinimalDefaultDesktopConfig(),
      isPreviewMode: false,
      previewSource: null,
      previewShareCodeToFetch: null,
      needsBootPresetHydration: !hasCachedPages,
      pendingCustomCssToSanitize: extractRawPendingCustomCss(rawCached),
    };
  }

  if (previewQuery.kind === 'preset' && previewQuery.presetId) {
    const existingSession = readPreviewSessionRawConfig();
    const initialConfig = existingSession
      ? mergeWithDefaults(existingSession)
      : createMinimalDefaultDesktopConfig();
    return {
      boundUserId: initialBoundUserId,
      config: initialConfig,
      isPreviewMode: true,
      previewSource: {
        kind: 'preset',
        id: previewQuery.presetId,
        label: previewQuery.label,
      },
      previewShareCodeToFetch: null,
      previewPresetIdToLoad: existingSession ? null : previewQuery.presetId,
      needsBootPresetHydration: false,
      pendingCustomCssToSanitize: extractRawPendingCustomCss(existingSession),
    };
  }

  const shareCode = previewQuery.shareCode ?? previewQuery.raw.toUpperCase();
  const existingSession = readPreviewSessionRawConfig();
  const initialPreviewConfig = existingSession
    ? mergeWithDefaults(existingSession)
    : createMinimalDefaultDesktopConfig();

  return {
    boundUserId: initialBoundUserId,
    config: initialPreviewConfig,
    isPreviewMode: true,
    previewSource: {
      kind: 'share',
      id: shareCode,
      label: previewQuery.label,
    },
    previewShareCodeToFetch: shareCode,
    previewPresetIdToLoad: null,
    needsBootPresetHydration: false,
    pendingCustomCssToSanitize: extractRawPendingCustomCss(existingSession),
  };
}

export function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { name?: string; code?: number; message?: string };
  return (
    candidate.name === 'QuotaExceededError' ||
    candidate.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    candidate.code === 22 ||
    candidate.code === 1014 ||
    Boolean(candidate.message && /quota/i.test(candidate.message))
  );
}
