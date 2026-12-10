/**
 * Structural diff utility for comparing two `DesktopConfig` snapshots
 * (used in 409 ConfigMergeModal, Cloud Backup diff preview, and JSON import preview).
 */

import type { DesktopConfig, DesktopItem, DesktopPage } from '../types/index.ts';

export interface ConfigDiffSummary {
  hasChanges: boolean;
  addedPages: string[];
  removedPages: string[];
  addedLinks: string[];
  removedLinks: string[];
  addedWidgets: string[];
  removedWidgets: string[];
  dockDelta: number;
  settingsChanged: string[];
  todosDelta: number;
  notesDelta: number;
  summaryLines: string[];
}

function flattenItems(pages: readonly DesktopPage[]): DesktopItem[] {
  const out: DesktopItem[] = [];
  for (const page of pages) {
    if (!page || !Array.isArray(page.items)) continue;
    for (const item of page.items) {
      if (!item) continue;
      if (item.type === 'folder' && Array.isArray(item.children)) {
        for (const child of item.children) {
          if (child) out.push(child);
        }
      } else {
        out.push(item);
      }
    }
  }
  return out;
}

function linkSignature(item: DesktopItem): string {
  const url = item.url?.trim().toLowerCase();
  if (url) return `url:${url}`;
  return `${item.type}:${item.action ?? ''}:${item.name.trim().toLowerCase()}`;
}

function widgetSignature(item: DesktopItem): string {
  return `widget:${item.widgetType ?? ''}:${item.name.trim().toLowerCase()}`;
}

function formatNameListPreview(names: readonly string[], limit = 3): string {
  if (names.length === 0) return '';
  const shown = names.slice(0, limit).join('、');
  return names.length > limit ? `${shown} 等 ${names.length} 项` : shown;
}

function deepEqualValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualValue(a[i], b[i])) return false;
    }
    return true;
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA);
  const keysB = Object.keys(recB);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Object.hasOwn(recB, k) || !deepEqualValue(recA[k], recB[k])) return false;
  }
  return true;
}

function shallowEqualRecord(a: unknown, b: unknown): boolean {
  return deepEqualValue(a, b);
}

/**
 * Compute a concise human-readable diff between `base` (current desktop) and `target` (incoming/snapshot).
 */
export function computeDesktopConfigDiff(
  base: DesktopConfig,
  target: DesktopConfig,
): ConfigDiffSummary {
  const basePages = Array.isArray(base.pages) ? base.pages : [];
  const targetPages = Array.isArray(target.pages) ? target.pages : [];

  const basePageIds = new Set(basePages.map((p) => p.id));
  const targetPageIds = new Set(targetPages.map((p) => p.id));
  const basePageNames = new Set(basePages.map((p) => p.name.trim()));
  const targetPageNames = new Set(targetPages.map((p) => p.name.trim()));

  const addedPages: string[] = [];
  for (const p of targetPages) {
    if (!basePageIds.has(p.id) && !basePageNames.has(p.name.trim())) {
      addedPages.push(p.name || p.id);
    }
  }
  const removedPages: string[] = [];
  for (const p of basePages) {
    if (!targetPageIds.has(p.id) && !targetPageNames.has(p.name.trim())) {
      removedPages.push(p.name || p.id);
    }
  }

  const baseItems = flattenItems(basePages);
  const targetItems = flattenItems(targetPages);

  const baseLinks = new Map<string, string>();
  const baseWidgets = new Map<string, string>();
  for (const item of baseItems) {
    if (item.type === 'widget') {
      baseWidgets.set(widgetSignature(item), item.name || item.widgetType || '小组件');
    } else {
      baseLinks.set(linkSignature(item), item.name || item.url || '图标');
    }
  }

  const targetLinks = new Map<string, string>();
  const targetWidgets = new Map<string, string>();
  for (const item of targetItems) {
    if (item.type === 'widget') {
      targetWidgets.set(widgetSignature(item), item.name || item.widgetType || '小组件');
    } else {
      targetLinks.set(linkSignature(item), item.name || item.url || '图标');
    }
  }

  const addedLinks: string[] = [];
  for (const [sig, name] of targetLinks) {
    if (!baseLinks.has(sig)) addedLinks.push(name);
  }
  const removedLinks: string[] = [];
  for (const [sig, name] of baseLinks) {
    if (!targetLinks.has(sig)) removedLinks.push(name);
  }

  const addedWidgets: string[] = [];
  for (const [sig, name] of targetWidgets) {
    if (!baseWidgets.has(sig)) addedWidgets.push(name);
  }
  const removedWidgets: string[] = [];
  for (const [sig, name] of baseWidgets) {
    if (!targetWidgets.has(sig)) removedWidgets.push(name);
  }

  const dockDelta = (target.dock?.length ?? 0) - (base.dock?.length ?? 0);

  const settingsChanged: string[] = [];
  if (base.settings && target.settings) {
    if (!shallowEqualRecord(base.settings.wallpaper, target.settings.wallpaper)) {
      settingsChanged.push('壁纸设置');
    }
    if (base.settings.layout?.theme !== target.settings.layout?.theme) {
      settingsChanged.push('主题外观');
    }
    if (base.settings.layout?.mode !== target.settings.layout?.mode) {
      settingsChanged.push('布局模式');
    }
    if (!shallowEqualRecord(base.settings.icon, target.settings.icon)) {
      settingsChanged.push('图标样式');
    }
    if (!shallowEqualRecord(base.settings.searchBar, target.settings.searchBar)) {
      settingsChanged.push('搜索栏设置');
    }
    if (!shallowEqualRecord(base.settings.dock, target.settings.dock)) {
      settingsChanged.push('Dock 设置');
    }
    if (!shallowEqualRecord(base.settings.clock, target.settings.clock)) {
      settingsChanged.push('时钟设置');
    }
    if (!shallowEqualRecord(base.settings.color, target.settings.color)) {
      settingsChanged.push('颜色与字号');
    }
  }

  const todosDelta =
    (target.widgetData?.todos?.length ?? 0) - (base.widgetData?.todos?.length ?? 0);
  const notesDelta =
    (target.widgetData?.notes?.length ?? 0) - (base.widgetData?.notes?.length ?? 0);

  const summaryLines: string[] = [];
  if (addedPages.length > 0) {
    summaryLines.push(`新增分页 ${addedPages.length} 个（${formatNameListPreview(addedPages)}）`);
  }
  if (removedPages.length > 0) {
    summaryLines.push(
      `移除分页 ${removedPages.length} 个（${formatNameListPreview(removedPages)}）`,
    );
  }
  if (addedLinks.length > 0) {
    summaryLines.push(`新增图标 ${addedLinks.length} 个（${formatNameListPreview(addedLinks)}）`);
  }
  if (removedLinks.length > 0) {
    summaryLines.push(
      `减少图标 ${removedLinks.length} 个（${formatNameListPreview(removedLinks)}）`,
    );
  }
  if (addedWidgets.length > 0) {
    summaryLines.push(
      `新增小组件 ${addedWidgets.length} 个（${formatNameListPreview(addedWidgets)}）`,
    );
  }
  if (removedWidgets.length > 0) {
    summaryLines.push(
      `移除小组件 ${removedWidgets.length} 个（${formatNameListPreview(removedWidgets)}）`,
    );
  }
  if (dockDelta !== 0) {
    summaryLines.push(`Dock 栏 ${dockDelta > 0 ? `+${dockDelta}` : dockDelta} 项`);
  }
  if (settingsChanged.length > 0) {
    summaryLines.push(`外观与设置变更：${settingsChanged.join('、')}`);
  }
  if (todosDelta !== 0) {
    summaryLines.push(`待办事项 ${todosDelta > 0 ? `+${todosDelta}` : todosDelta} 条`);
  }
  if (notesDelta !== 0) {
    summaryLines.push(`快捷便签 ${notesDelta > 0 ? `+${notesDelta}` : notesDelta} 条`);
  }

  const hasChanges = summaryLines.length > 0;
  if (!hasChanges) {
    summaryLines.push('与当前桌面配置内容一致，无明显差异');
  }

  return {
    hasChanges,
    addedPages,
    removedPages,
    addedLinks,
    removedLinks,
    addedWidgets,
    removedWidgets,
    dockDelta,
    settingsChanged,
    todosDelta,
    notesDelta,
    summaryLines,
  };
}
