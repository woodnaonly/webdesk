import { mergeWithDefaults } from '../store/desktop/configSanitizer.ts';
import type { DesktopConfig, DesktopItem, DesktopPage } from '../types/index.ts';
import {
  createId,
  getFallbackColor,
  getFallbackIconText,
  getFaviconUrl,
  normalizeUrl,
} from './layout.ts';
import { sanitizeHttpUrl } from './urlSafety.ts';

export * from './tileStyleSafety.ts';

export const MAX_BOOKMARK_HTML_BYTES = 10 * 1024 * 1024;
export const BOOKMARK_IMPORT_WARN_COUNT = 500;
export const MAX_SINGLE_DATA_ICON_BYTES = 4 * 1024;
export const MAX_TOTAL_DATA_ICONS_BYTES = 256 * 1024;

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
  const re = new RegExp(`(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>/]+))`, 'i');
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
  let totalDataIconBytes = 0;

  const createLinkItem = (node: Extract<RawBookmarkNode, { kind: 'link' }>): DesktopItem | null => {
    const href = node.href.trim();
    if (!href || !/^https?:\/\//i.test(href)) return null;
    const url = sanitizeHttpUrl(normalizeUrl(href));
    if (!url) return null;
    const name = node.title || url;
    let iconAttr = sanitizeHttpUrl(node.icon, true);
    if (iconAttr && /^data:image\//i.test(iconAttr)) {
      const iconBytes = iconAttr.length;
      if (
        iconBytes > MAX_SINGLE_DATA_ICON_BYTES ||
        totalDataIconBytes + iconBytes > MAX_TOTAL_DATA_ICONS_BYTES
      ) {
        iconAttr = '';
      } else {
        totalDataIconBytes += iconBytes;
      }
    }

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

/**
 * Safely parse and merge an imported JSON backup into a valid DesktopConfig.
 * Unwraps `{ schema, config }` envelopes and delegates all field clamping and
 * sanitization to `mergeWithDefaults` as the single source of truth.
 */
export function parseConfigFromJson(jsonText: string): DesktopConfig {
  const raw: unknown = JSON.parse(jsonText);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('无效的配置文件格式');
  }

  const record = raw as Record<string, unknown>;
  const candidate = 'config' in record && record.config !== undefined ? record.config : record;

  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    throw new Error('无效的配置文件格式');
  }

  return mergeWithDefaults(candidate as Partial<DesktopConfig>);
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
