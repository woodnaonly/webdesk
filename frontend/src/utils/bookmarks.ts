import { createDefaultDesktopConfig } from '@/data/defaultPresets';
import type { DesktopConfig, DesktopItem, DesktopPage } from '@/types';
import { createId, getFallbackColor, getFallbackIconText, getFaviconUrl, normalizeUrl } from './layout';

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
    const name = anchor.textContent?.trim() || href;
    const iconAttr = anchor.getAttribute('icon')?.trim();
    const url = normalizeUrl(href);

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

  return {
    pages: Array.isArray(candidate.pages) && candidate.pages.length > 0 ? candidate.pages : defaults.pages,
    dock: Array.isArray(candidate.dock) ? candidate.dock : defaults.dock,
    searchEngines:
      Array.isArray(candidate.searchEngines) && candidate.searchEngines.length > 0
        ? candidate.searchEngines
        : defaults.searchEngines,
    activeEngineId:
      typeof candidate.activeEngineId === 'string' && candidate.activeEngineId
        ? candidate.activeEngineId
        : defaults.activeEngineId,
    searchHistory: Array.isArray(candidate.searchHistory) ? candidate.searchHistory : [],
    settings: {
      openMode: { ...defaults.settings.openMode, ...(candidate.settings?.openMode ?? {}) },
      searchBar: { ...defaults.settings.searchBar, ...(candidate.settings?.searchBar ?? {}) },
      dock: { ...defaults.settings.dock, ...(candidate.settings?.dock ?? {}) },
      icon: { ...defaults.settings.icon, ...(candidate.settings?.icon ?? {}) },
      clock: { ...defaults.settings.clock, ...(candidate.settings?.clock ?? {}) },
      wallpaper: { ...defaults.settings.wallpaper, ...(candidate.settings?.wallpaper ?? {}) },
      layout: { ...defaults.settings.layout, ...(candidate.settings?.layout ?? {}) },
    },
    favoriteWallpapers: Array.isArray(candidate.favoriteWallpapers) ? candidate.favoriteWallpapers : [],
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
