import { createDefaultDesktopConfig } from '@/data/defaultPresets';
import type { DesktopConfig, DesktopItem, DesktopPage, DockItem, SearchEngine } from '@/types';
import { createId, getFallbackColor, getFallbackIconText, getFaviconUrl, normalizeUrl } from './layout';
import { sanitizeHttpUrl } from './urlSafety';

/**
 * Parse Chrome / Edge / Firefox Netscape Bookmark HTML into WebDesk DesktopItem[].
 * Preserves folder hierarchy (nested folders are flattened into top-level folders or links
 * so they map cleanly to WebDesk's 1-level desktop folders).
 */
export function parseNetscapeBookmarks(html: string): DesktopItem[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const rootDl = doc.querySelector('dl');
  if (!rootDl) return [];

  const result: DesktopItem[] = [];

  const createLinkItem = (anchor: HTMLAnchorElement): DesktopItem | null => {
    const href = anchor.getAttribute('href')?.trim() ?? '';
    if (!href || !/^https?:\/\//i.test(href)) return null;
    const url = sanitizeHttpUrl(normalizeUrl(href));
    if (!url) return null;
    const name = anchor.textContent?.trim() || url;
    const iconAttr = sanitizeHttpUrl(anchor.getAttribute('icon'), true);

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

  const collectLinksRecursive = (dl: Element, out: DesktopItem[]): void => {
    const children = Array.from(dl.children);
    for (let i = 0; i < children.length; i += 1) {
      const el = children[i];
      if (el.tagName.toUpperCase() === 'DT') {
        const anchor = el.querySelector(':scope > a');
        if (anchor) {
          const item = createLinkItem(anchor as HTMLAnchorElement);
          if (item) out.push(item);
        }
        const nestedDl = el.querySelector(':scope > dl');
        if (nestedDl) {
          collectLinksRecursive(nestedDl, out);
        }
      } else if (el.tagName.toUpperCase() === 'DL') {
        collectLinksRecursive(el, out);
      }
    }
  };

  const walkTopLevel = (dl: Element): void => {
    const children = Array.from(dl.children);
    for (let i = 0; i < children.length; i += 1) {
      const el = children[i];
      if (el.tagName.toUpperCase() !== 'DT') continue;

      const heading = el.querySelector(':scope > h3');
      const anchor = el.querySelector(':scope > a');

      if (heading) {
        const folderName = heading.textContent?.trim() || '导入书签';
        // Next sibling or child DL contains this folder's items
        let folderDl: Element | null = el.querySelector(':scope > dl');
        if (!folderDl && children[i + 1]?.tagName.toUpperCase() === 'DL') {
          folderDl = children[i + 1];
        }

        // Skip generic Chrome/Edge top wrapper ("书签栏" / "Bookmarks bar") by unwrapping its children
        const isRootBar =
          /^(bookmarks?\s*bar|bookmarks?\s*toolbar|书签栏|收藏夹栏|个人收藏栏)$/i.test(folderName);
        if (isRootBar && folderDl) {
          walkTopLevel(folderDl);
          continue;
        }

        if (folderDl) {
          const folderLinks: DesktopItem[] = [];
          collectLinksRecursive(folderDl, folderLinks);
          if (folderLinks.length > 0) {
            result.push({
              id: createId('folder'),
              type: 'folder',
              name: folderName,
              size: '1x1',
              children: folderLinks,
            });
          }
        }
      } else if (anchor) {
        const item = createLinkItem(anchor as HTMLAnchorElement);
        if (item) result.push(item);
      }
    }
  };

  walkTopLevel(rootDl);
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

function sanitizeImportedItem(item: DesktopItem): DesktopItem | null {
  if (!item || typeof item !== 'object') return null;
  const safeUrl = item.url !== undefined ? sanitizeHttpUrl(item.url, false) : undefined;
  if (item.type === 'link' && !safeUrl) {
    return null;
  }
  const safeIcon = item.icon !== undefined ? sanitizeHttpUrl(item.icon, true) : undefined;
  const safeChildren = Array.isArray(item.children)
    ? item.children
        .map((child) => sanitizeImportedItem(child))
        .filter((child): child is DesktopItem => child !== null)
    : undefined;

  return {
    ...item,
    url: safeUrl || undefined,
    icon: safeIcon || undefined,
    children: safeChildren,
  };
}

function sanitizeImportedDockItem(item: DockItem): DockItem | null {
  if (!item || typeof item !== 'object') return null;
  const safeUrl = item.url !== undefined ? sanitizeHttpUrl(item.url, false) : undefined;
  if (item.type === 'link' && !safeUrl) {
    return null;
  }
  const safeIcon = item.icon !== undefined ? sanitizeHttpUrl(item.icon, true) : undefined;
  return {
    ...item,
    url: safeUrl || undefined,
    icon: safeIcon || undefined,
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

function isSafeColorOrGradient(val: string): boolean {
  const trimmed = val.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return false;
  if (/url\s*\(|javascript:|expression\s*\(/i.test(trimmed)) return false;
  return true;
}

/**
 * Safely parse and merge an imported JSON backup into a valid DesktopConfig.
 */
export function parseConfigFromJson(jsonText: string): DesktopConfig {
  const raw = JSON.parse(jsonText) as Record<string, unknown>;
  const candidate = (
    raw && typeof raw === 'object' && 'config' in raw && raw.config && typeof raw.config === 'object'
      ? raw.config
      : raw
  ) as Partial<DesktopConfig>;

  const defaults = createDefaultDesktopConfig();
  if (!candidate || typeof candidate !== 'object') {
    throw new Error('无效的配置文件格式');
  }

  const sanitizedPages: DesktopPage[] =
    Array.isArray(candidate.pages) && candidate.pages.length > 0
      ? candidate.pages.map((page, idx) => ({
          id: typeof page?.id === 'string' && page.id ? page.id : `page-${idx + 1}`,
          name: typeof page?.name === 'string' && page.name ? page.name : `第 ${idx + 1} 页`,
          items: Array.isArray(page?.items)
            ? page.items
                .map((it) => sanitizeImportedItem(it))
                .filter((it): it is DesktopItem => it !== null)
            : [],
        }))
      : defaults.pages;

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
      searchBar: { ...defaults.settings.searchBar, ...(candidate.settings?.searchBar ?? {}) },
      dock: { ...defaults.settings.dock, ...(candidate.settings?.dock ?? {}) },
      icon: { ...defaults.settings.icon, ...(candidate.settings?.icon ?? {}) },
      clock: { ...defaults.settings.clock, ...(candidate.settings?.clock ?? {}) },
      wallpaper: mergedWallpaper,
      layout: { ...defaults.settings.layout, ...(candidate.settings?.layout ?? {}) },
    },
    favoriteWallpapers: sanitizedFavorites,
    widgetData: {
      todos: Array.isArray(candidate.widgetData?.todos)
        ? candidate.widgetData.todos
        : defaults.widgetData.todos,
      notes: Array.isArray(candidate.widgetData?.notes)
        ? candidate.widgetData.notes
        : defaults.widgetData.notes,
      weatherCity: candidate.widgetData?.weatherCity || defaults.widgetData.weatherCity,
      weatherCoords: candidate.widgetData?.weatherCoords ?? defaults.widgetData.weatherCoords,
      pomodoro: {
        ...defaults.widgetData.pomodoro,
        ...(candidate.widgetData?.pomodoro ?? {}),
      },
    },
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
