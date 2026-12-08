import { createDefaultDesktopConfig } from '../data/defaultPresets.ts';
import type {
  DesktopConfig,
  DesktopItem,
  DesktopPage,
  DockItem,
  NoteItem,
  NoteThemeId,
  PotatoModePref,
  SearchEngine,
  ThemeMode,
  TileShellStyle,
  TranslateEngine,
} from '../types/index.ts';
import { sanitizeCustomCss } from './cssSafety.ts';
import {
  createId,
  getFallbackColor,
  getFallbackIconText,
  getFaviconUrl,
  normalizeUrl,
} from './layout.ts';
import { sanitizeHttpUrl } from './urlSafety.ts';

type RawBookmarkNode =
  | { kind: 'folder'; name: string; children: RawBookmarkNode[] }
  | { kind: 'link'; href: string; icon?: string; title: string };

function stripInnerTags(raw: string): string {
  return raw.replace(/<[^>]*>/g, '');
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&amp;/gi, '&');
}

function extractHtmlAttr(attrChunk: string, attrName: string): string | undefined {
  const re = new RegExp(
    `(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>/]+))`,
    'i',
  );
  const match = re.exec(attrChunk);
  if (!match) return undefined;
  const rawVal = match[1] ?? match[2] ?? match[3] ?? '';
  return decodeHtmlEntities(rawVal);
}

function parseNetscapeTree(html: string): RawBookmarkNode[] {
  const cleaned = html.replace(/<!--[\s\S]*?-->/g, '');
  if (!/<\s*dl\b/i.test(cleaned)) return [];

  const rootChildren: RawBookmarkNode[] = [];
  const stack: Array<{ list: RawBookmarkNode[]; pendingHeading: string | null }> = [];

  const tokenRe =
    /<\s*dl\b(?:[^>"']|"[^"]*"|'[^']*')*>|<\s*\/\s*dl\s*>|<\s*h3\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\s*\/\s*h3\s*>|<\s*a\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\s*\/\s*a\s*>/gi;

  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(cleaned)) !== null) {
    const full = match[0];

    if (/^<\s*dl\b/i.test(full)) {
      if (stack.length === 0) {
        stack.push({ list: rootChildren, pendingHeading: null });
      } else {
        const parent = stack[stack.length - 1];
        if (parent.pendingHeading !== null) {
          const folderChildren: RawBookmarkNode[] = [];
          parent.list.push({
            kind: 'folder',
            name: parent.pendingHeading,
            children: folderChildren,
          });
          parent.pendingHeading = null;
          stack.push({ list: folderChildren, pendingHeading: null });
        } else {
          stack.push({ list: parent.list, pendingHeading: null });
        }
      }
    } else if (/^<\s*\/\s*dl/i.test(full)) {
      if (stack.length > 0) {
        stack.pop();
      }
    } else if (match[1] !== undefined) {
      if (stack.length > 0) {
        const headingText = decodeHtmlEntities(stripInnerTags(match[1])).trim() || '导入书签';
        stack[stack.length - 1].pendingHeading = headingText;
      }
    } else if (match[2] !== undefined || match[3] !== undefined) {
      if (stack.length > 0) {
        const current = stack[stack.length - 1];
        current.pendingHeading = null;
        const attrs = match[2] ?? '';
        const href = extractHtmlAttr(attrs, 'href')?.trim() ?? '';
        const icon = extractHtmlAttr(attrs, 'icon');
        const title = decodeHtmlEntities(stripInnerTags(match[3] ?? '')).trim();
        current.list.push({ kind: 'link', href, icon, title });
      }
    }
  }

  return rootChildren;
}

/**
 * Parse Chrome / Edge / Firefox Netscape Bookmark HTML into WebDesk DesktopItem[].
 * Zero DOMParser dependency (runs identically in Browser, MV3 Service Worker, and Node.js).
 * Preserves folder hierarchy (nested folders are flattened into top-level folders or links
 * so they map cleanly to WebDesk's 1-level desktop folders).
 */
export function parseNetscapeBookmarks(html: string): DesktopItem[] {
  if (typeof html !== 'string' || !html.trim()) return [];
  const rootNodes = parseNetscapeTree(html);
  if (rootNodes.length === 0) return [];

  const result: DesktopItem[] = [];

  const createLinkItem = (
    node: Extract<RawBookmarkNode, { kind: 'link' }>,
  ): DesktopItem | null => {
    const href = node.href.trim();
    if (!href || !/^https?:\/\//i.test(href)) return null;
    const url = sanitizeHttpUrl(normalizeUrl(href));
    if (!url) return null;
    const name = node.title || url;
    const iconAttr = sanitizeHttpUrl(node.icon, true);

    return {
      id: createId('bm'),
      type: 'link',
      name,
      size: '1x1',
      url,
      icon: iconAttr || getFaviconUrl(url),
      iconText: getFallbackIconText(name, url),
      bgColor: getFallbackColor(name + url),
    };
  };

  const collectLinksRecursive = (nodes: RawBookmarkNode[], out: DesktopItem[]): void => {
    for (const node of nodes) {
      if (node.kind === 'link') {
        const item = createLinkItem(node);
        if (item) out.push(item);
      } else {
        collectLinksRecursive(node.children, out);
      }
    }
  };

  const walkTopLevel = (nodes: RawBookmarkNode[]): void => {
    for (const node of nodes) {
      if (node.kind === 'folder') {
        // Skip generic Chrome/Edge/Firefox top wrapper ("书签栏" / "Bookmarks bar") by unwrapping its children
        const isRootBar =
          /^(bookmarks?\s*bar|bookmarks?\s*toolbar|书签栏|收藏夹栏|个人收藏栏)$/i.test(node.name);
        if (isRootBar) {
          walkTopLevel(node.children);
          continue;
        }

        const folderLinks: DesktopItem[] = [];
        collectLinksRecursive(node.children, folderLinks);
        if (folderLinks.length > 0) {
          result.push({
            id: createId('folder'),
            type: 'folder',
            name: node.name,
            size: '1x1',
            children: folderLinks,
          });
        }
      } else {
        const item = createLinkItem(node);
        if (item) result.push(item);
      }
    }
  };

  walkTopLevel(rootNodes);
  return result;
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Export DesktopPage[] to standard Netscape Bookmark HTML importable by Chrome/Edge/Firefox.
 */
export function exportToNetscapeBookmarks(pages: DesktopPage[]): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const lines: string[] = [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<!-- Exported from WebDesk Cloud Desktop -->',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    '<TITLE>WebDesk 书签导出</TITLE>',
    '<H1>WebDesk 书签</H1>',
    '<DL><p>',
  ];

  for (const page of pages) {
    lines.push(
      `    <DT><H3 ADD_DATE="${nowSec}" LAST_MODIFIED="${nowSec}">${escapeHtml(page.name)}</H3>`,
    );
    lines.push('    <DL><p>');

    for (const item of page.items) {
      if (item.type === 'link' && item.url) {
        const iconAttr = item.icon ? ` ICON="${escapeHtml(item.icon)}"` : '';
        lines.push(
          `        <DT><A HREF="${escapeHtml(item.url)}" ADD_DATE="${nowSec}"${iconAttr}>${escapeHtml(item.name)}</A>`,
        );
      } else if (item.type === 'folder' && item.children && item.children.length > 0) {
        lines.push(
          `        <DT><H3 ADD_DATE="${nowSec}" LAST_MODIFIED="${nowSec}">${escapeHtml(item.name)}</H3>`,
        );
        lines.push('        <DL><p>');
        for (const child of item.children) {
          if (child.type === 'link' && child.url) {
            const iconAttr = child.icon ? ` ICON="${escapeHtml(child.icon)}"` : '';
            lines.push(
              `            <DT><A HREF="${escapeHtml(child.url)}" ADD_DATE="${nowSec}"${iconAttr}>${escapeHtml(child.name)}</A>`,
            );
          }
        }
        lines.push('        </DL><p>');
      }
    }

    lines.push('    </DL><p>');
  }

  lines.push('</DL><p>');
  return lines.join('\n');
}

export function exportConfigToJson(config: DesktopConfig): string {
  return JSON.stringify(
    {
      schema: 'webdesk-config-v1',
      exportedAt: new Date().toISOString(),
      config,
    },
    null,
    2,
  );
}

export function isSafeColorOrGradient(val: string): boolean {
  const trimmed = val.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return false;
  if (/url\s*\(|javascript:|expression\s*\(|;|<|>/i.test(trimmed)) return false;
  return true;
}

export function sanitizeTileShell(rawShell: unknown): TileShellStyle | undefined {
  if (!rawShell || typeof rawShell !== 'object' || Array.isArray(rawShell)) {
    return undefined;
  }
  const s = rawShell as Record<string, unknown>;
  const out: TileShellStyle = {};

  if (typeof s.opacity === 'number' && Number.isFinite(s.opacity)) {
    out.opacity = Math.round(Math.min(1, Math.max(0, s.opacity)) * 100) / 100;
  }
  if (typeof s.borderRadius === 'number' && Number.isFinite(s.borderRadius)) {
    out.borderRadius = Math.round(Math.min(80, Math.max(0, s.borderRadius)));
  }
  if (typeof s.glass === 'boolean') {
    out.glass = s.glass;
  }
  if (typeof s.frameless === 'boolean') {
    out.frameless = s.frameless;
  }
  if (typeof s.bgTint === 'string' && s.bgTint.trim() && isSafeColorOrGradient(s.bgTint)) {
    out.bgTint = s.bgTint.trim();
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

export function sanitizePlainRecord(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  return { ...(raw as Record<string, unknown>) };
}

export function isValidNoteTheme(val: unknown): val is NoteThemeId {
  return (
    val === 'amber' ||
    val === 'sky' ||
    val === 'emerald' ||
    val === 'rose' ||
    val === 'slate'
  );
}

export function sanitizeNoteItem(raw: NoteItem): NoteItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const resolvedTheme: NoteThemeId | undefined = isValidNoteTheme(raw.theme)
    ? raw.theme
    : isValidNoteTheme(raw.color)
      ? raw.color
      : undefined;
  const safeColor =
    typeof raw.color === 'string' && raw.color.trim() && isSafeColorOrGradient(raw.color)
      ? raw.color.trim()
      : resolvedTheme;

  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : createId('note'),
    title: typeof raw.title === 'string' ? raw.title : '便签',
    content: typeof raw.content === 'string' ? raw.content : '',
    color: safeColor,
    theme: resolvedTheme,
    updatedAt:
      typeof raw.updatedAt === 'string' && raw.updatedAt
        ? raw.updatedAt
        : new Date().toISOString(),
  };
}

export function sanitizeDailyHistory(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const entries = Object.entries(raw as Record<string, unknown>)
    .filter(
      ([dateKey, count]) =>
        /^\d{4}-\d{2}-\d{2}$/.test(dateKey) &&
        typeof count === 'number' &&
        Number.isFinite(count) &&
        count >= 0,
    )
    .sort(([a], [b]) => b.localeCompare(a))
    .slice(0, 120);

  if (entries.length === 0) return undefined;

  const out: Record<string, number> = {};
  for (const [dateKey, count] of entries) {
    out[dateKey] = Math.min(10_000, Math.round(count as number));
  }
  return out;
}

/**
 * Enforce single primary pinned home page invariant:
 * At most one page may have `pinned: true`, and if present, it is locked at `pages[0]`.
 */
export function normalizePinnedPages(pages: DesktopPage[]): DesktopPage[] {
  if (pages.length === 0) return pages;
  const firstPinnedIdx = pages.findIndex((p) => p.pinned === true);
  if (firstPinnedIdx === -1) {
    return pages;
  }
  const normalized = pages.map((page, idx) => ({
    ...page,
    pinned: idx === firstPinnedIdx ? true : undefined,
  }));
  if (firstPinnedIdx === 0) {
    return normalized;
  }
  const pinnedPage = normalized[firstPinnedIdx];
  return [pinnedPage, ...normalized.filter((_, idx) => idx !== firstPinnedIdx)];
}

function sanitizeImportedItem(item: DesktopItem): DesktopItem | null {
  if (!item || typeof item !== 'object') return null;
  const safeUrl = item.url !== undefined ? sanitizeHttpUrl(item.url, false) : undefined;
  if (item.type === 'link' && !safeUrl) {
    return null;
  }
  const safeIcon = item.icon !== undefined ? sanitizeHttpUrl(item.icon, true) : undefined;
  const safeBgColor =
    typeof item.bgColor === 'string' && isSafeColorOrGradient(item.bgColor)
      ? item.bgColor.trim()
      : undefined;
  const safeChildren = Array.isArray(item.children)
    ? item.children
        .map((child) => sanitizeImportedItem(child))
        .filter((child): child is DesktopItem => child !== null)
    : undefined;

  return {
    ...item,
    url: safeUrl || undefined,
    icon: safeIcon || undefined,
    bgColor: safeBgColor,
    children: safeChildren,
    config: sanitizePlainRecord(item.config),
    shell: sanitizeTileShell(item.shell),
  };
}

function sanitizeImportedDockItem(item: DockItem): DockItem | null {
  if (!item || typeof item !== 'object') return null;
  const safeUrl = item.url !== undefined ? sanitizeHttpUrl(item.url, false) : undefined;
  if (item.type === 'link' && !safeUrl) {
    return null;
  }
  const safeIcon = item.icon !== undefined ? sanitizeHttpUrl(item.icon, true) : undefined;
  const safeBgColor =
    typeof item.bgColor === 'string' && isSafeColorOrGradient(item.bgColor)
      ? item.bgColor.trim()
      : undefined;
  return {
    ...item,
    url: safeUrl || undefined,
    icon: safeIcon || undefined,
    bgColor: safeBgColor,
  };
}

function sanitizeImportedSearchEngine(engine: SearchEngine): SearchEngine | null {
  if (!engine || typeof engine !== 'object' || typeof engine.url !== 'string') return null;
  const probeUrl = engine.url.trim().replace(/\{query\}/g, 'webdesk');
  if (!sanitizeHttpUrl(probeUrl, false)) {
    return null;
  }
  const safeIcon = engine.icon !== undefined ? sanitizeHttpUrl(engine.icon, true) : undefined;
  return {
    ...engine,
    url: engine.url.trim(),
    icon: safeIcon || undefined,
  };
}

function sanitizeTranslateEngine(val: unknown): TranslateEngine | undefined {
  if (val === 'google' || val === 'mymemory' || val === 'baidu' || val === 'deepl') {
    return val;
  }
  return undefined;
}

function sanitizeThemeMode(val: unknown, fallback: ThemeMode): ThemeMode {
  if (val === 'light' || val === 'dark' || val === 'auto' || val === 'sunset') {
    return val;
  }
  return fallback;
}

function sanitizePotatoPref(val: unknown): PotatoModePref | undefined {
  if (val === 'auto' || val === 'on' || val === 'off') {
    return val;
  }
  return undefined;
}

function sanitizeHttpsOnlyUrl(val: unknown): string | undefined {
  if (typeof val !== 'string' || !val.trim()) return undefined;
  const safe = sanitizeHttpUrl(val, false);
  return safe.startsWith('https://') ? safe : undefined;
}

/**
 * Safely parse and merge an imported JSON backup into a valid DesktopConfig.
 * Preserves all extended slots (`extra`, `page.pinned`, `item.config`, `item.shell`,
 * `NoteItem.theme`, `PomodoroState.dailyHistory`, and all extended `settings` fields)
 * while strictly sanitizing URLs, colors, and custom CSS.
 */
export function parseConfigFromJson(jsonText: string): DesktopConfig {
  const raw = JSON.parse(jsonText) as Record<string, unknown>;
  const candidate = (
    raw && typeof raw === 'object' && 'config' in raw && raw.config && typeof raw.config === 'object'
      ? raw.config
      : raw
  ) as Partial<DesktopConfig>;

  const defaults = createDefaultDesktopConfig();
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    throw new Error('无效的配置文件格式');
  }

  const rawPages: DesktopPage[] =
    Array.isArray(candidate.pages) && candidate.pages.length > 0
      ? candidate.pages.map((page, idx) => ({
          id: typeof page?.id === 'string' && page.id ? page.id : `page-${idx + 1}`,
          name: typeof page?.name === 'string' && page.name ? page.name : `第 ${idx + 1} 页`,
          pinned: page?.pinned === true ? true : undefined,
          items: Array.isArray(page?.items)
            ? page.items
                .map((it) => sanitizeImportedItem(it))
                .filter((it): it is DesktopItem => it !== null)
            : [],
        }))
      : defaults.pages;

  const sanitizedPages = normalizePinnedPages(rawPages);

  const sanitizedDock: DockItem[] = Array.isArray(candidate.dock)
    ? candidate.dock
        .map((it) => sanitizeImportedDockItem(it))
        .filter((it): it is DockItem => it !== null)
    : defaults.dock;

  const parsedEngines = Array.isArray(candidate.searchEngines)
    ? candidate.searchEngines
        .map((eng) => sanitizeImportedSearchEngine(eng))
        .filter((eng): eng is SearchEngine => eng !== null)
    : [];
  const sanitizedSearchEngines =
    parsedEngines.length > 0 ? parsedEngines : defaults.searchEngines;

  const mergedWallpaper = {
    ...defaults.settings.wallpaper,
    ...(candidate.settings?.wallpaper ?? {}),
  };
  if (mergedWallpaper.type === 'solid' || mergedWallpaper.type === 'gradient') {
    if (!isSafeColorOrGradient(mergedWallpaper.value)) {
      mergedWallpaper.value = defaults.settings.wallpaper.value;
      mergedWallpaper.type = defaults.settings.wallpaper.type;
    }
    if (mergedWallpaper.thumbnail && !isSafeColorOrGradient(mergedWallpaper.thumbnail)) {
      mergedWallpaper.thumbnail = sanitizeHttpUrl(mergedWallpaper.thumbnail, true) || undefined;
    }
  } else {
    const safeWallpaperUrl = sanitizeHttpUrl(mergedWallpaper.value, true);
    if (safeWallpaperUrl) {
      mergedWallpaper.value = safeWallpaperUrl;
    } else {
      mergedWallpaper.value = defaults.settings.wallpaper.value;
    }
    if (mergedWallpaper.thumbnail !== undefined) {
      mergedWallpaper.thumbnail = sanitizeHttpUrl(mergedWallpaper.thumbnail, true) || undefined;
    }
  }

  const sanitizedFavorites = Array.isArray(candidate.favoriteWallpapers)
    ? candidate.favoriteWallpapers.filter((entry): entry is string => {
        if (typeof entry !== 'string') return false;
        const trimmed = entry.trim();
        if (!trimmed) return false;
        if (/^[a-zA-Z0-9_-]+$/.test(trimmed)) return true;
        return Boolean(sanitizeHttpUrl(trimmed, true));
      })
    : [];

  const rawSearchBar = candidate.settings?.searchBar;
  const rawClock = candidate.settings?.clock;
  const rawLayout = candidate.settings?.layout;

  const sanitizedCustomCss =
    typeof rawLayout?.customCss === 'string' && rawLayout.customCss.trim()
      ? sanitizeCustomCss(rawLayout.customCss)
      : undefined;

  const sanitizedFontFamily =
    typeof rawLayout?.customFontFamily === 'string'
      ? rawLayout.customFontFamily.replace(/[\u0000-\u001F\u007F"';{}<>\\]/g, '').trim() ||
        undefined
      : undefined;

  const sanitizedNotes: NoteItem[] = Array.isArray(candidate.widgetData?.notes)
    ? candidate.widgetData.notes
        .map((n) => sanitizeNoteItem(n))
        .filter((n): n is NoteItem => n !== null)
    : defaults.widgetData.notes;

  const sanitizedExtra = sanitizePlainRecord(candidate.extra);

  return {
    pages: sanitizedPages,
    dock: sanitizedDock,
    searchEngines: sanitizedSearchEngines,
    activeEngineId:
      typeof candidate.activeEngineId === 'string' && candidate.activeEngineId
        ? candidate.activeEngineId
        : defaults.activeEngineId,
    searchHistory: Array.isArray(candidate.searchHistory)
      ? candidate.searchHistory.filter((q): q is string => typeof q === 'string')
      : [],
    settings: {
      openMode: { ...defaults.settings.openMode, ...(candidate.settings?.openMode ?? {}) },
      searchBar: {
        ...defaults.settings.searchBar,
        ...(rawSearchBar ?? {}),
        preferredTranslateEngine: sanitizeTranslateEngine(rawSearchBar?.preferredTranslateEngine),
        localSearchFirst:
          typeof rawSearchBar?.localSearchFirst === 'boolean'
            ? rawSearchBar.localSearchFirst
            : defaults.settings.searchBar.localSearchFirst,
      },
      dock: { ...defaults.settings.dock, ...(candidate.settings?.dock ?? {}) },
      icon: { ...defaults.settings.icon, ...(candidate.settings?.icon ?? {}) },
      clock: {
        ...defaults.settings.clock,
        ...(rawClock ?? {}),
        showGreeting:
          typeof rawClock?.showGreeting === 'boolean'
            ? rawClock.showGreeting
            : defaults.settings.clock.showGreeting,
        greetingName:
          typeof rawClock?.greetingName === 'string'
            ? rawClock.greetingName.trim().slice(0, 64)
            : defaults.settings.clock.greetingName,
        showNaturalWeather:
          typeof rawClock?.showNaturalWeather === 'boolean'
            ? rawClock.showNaturalWeather
            : defaults.settings.clock.showNaturalWeather,
      },
      wallpaper: mergedWallpaper,
      layout: {
        ...defaults.settings.layout,
        ...(rawLayout ?? {}),
        theme: sanitizeThemeMode(rawLayout?.theme, defaults.settings.layout.theme),
        showAdvancedSettings:
          typeof rawLayout?.showAdvancedSettings === 'boolean'
            ? rawLayout.showAdvancedSettings
            : undefined,
        potatoMode: sanitizePotatoPref(rawLayout?.potatoMode),
        customFontFamily: sanitizedFontFamily,
        customFontUrl: sanitizeHttpsOnlyUrl(rawLayout?.customFontUrl),
        customCss: sanitizedCustomCss || undefined,
      },
    },
    favoriteWallpapers: sanitizedFavorites,
    widgetData: {
      todos: Array.isArray(candidate.widgetData?.todos)
        ? candidate.widgetData.todos
        : defaults.widgetData.todos,
      notes: sanitizedNotes,
      weatherCity: candidate.widgetData?.weatherCity || defaults.widgetData.weatherCity,
      weatherCoords: candidate.widgetData?.weatherCoords ?? defaults.widgetData.weatherCoords,
      pomodoro: {
        ...defaults.widgetData.pomodoro,
        ...(candidate.widgetData?.pomodoro ?? {}),
        dailyHistory: sanitizeDailyHistory(candidate.widgetData?.pomodoro?.dailyHistory),
      },
    },
    ...(sanitizedExtra ? { extra: sanitizedExtra } : {}),
  };
}

export function downloadTextFile(
  filename: string,
  content: string,
  mimeType = 'application/json;charset=utf-8',
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
