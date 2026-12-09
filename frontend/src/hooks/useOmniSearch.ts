import { useMemo } from 'react';
import { TOOL_LIST, type ToolId } from '@/registry/toolRegistry';
import { WIDGET_REGISTRY } from '@/registry/widgetRegistry';
import { useDesktopStore } from '@/store/useDesktopStore';
import type {
  DesktopItem,
  DesktopPage,
  DockItem,
  NoteItem,
  SettingsTabId,
  SystemAction,
  TodoItem,
} from '@/types';
import { extractDomain } from '@/utils/layout';
import { sanitizeHttpUrl } from '@/utils/urlSafety';

export type OmniSearchHitKind =
  | 'bookmark'
  | 'folder'
  | 'dock'
  | 'tool'
  | 'setting'
  | 'note'
  | 'todo';

export interface OmniSearchHit {
  uid: string;
  kind: OmniSearchHitKind;
  id: string;
  title: string;
  subtitle: string;
  breadcrumb: string;
  pageIndex?: number;
  pageName?: string;
  folderId?: string;
  folderName?: string;
  locateTileId?: string;
  url?: string;
  icon?: string;
  iconText?: string;
  bgColor?: string;
  itemType?: DesktopItem['type'];
  action?: SystemAction;
  toolId?: ToolId;
  settingsTab?: SettingsTabId;
  todoDone?: boolean;
  noteTheme?: string;
}

interface IndexedOmniSearchItem extends OmniSearchHit {
  titleLower: string;
  domainLower: string;
  keywordsLower: string;
  fullSearchLower: string;
  basePriority: number;
}

interface SettingsCategoryEntry {
  tabId: SettingsTabId;
  title: string;
  subtitle: string;
  keywords: readonly string[];
}

const SETTINGS_SEARCH_ENTRIES: readonly SettingsCategoryEntry[] = [
  {
    tabId: 'openMode',
    title: '打开方式设置',
    subtitle: '图标与搜索结果在新标签页或当前页打开',
    keywords: ['打开方式', '新标签页', '跳转', 'openmode', 'new tab'],
  },
  {
    tabId: 'searchBar',
    title: '搜索栏与翻译设置',
    subtitle: '搜索引擎、本地优先检索、联想词、搜索历史与快捷翻译',
    keywords: ['搜索栏', '搜索引擎', '翻译', '联想', '历史', '本地搜索', 'search', 'translate'],
  },
  {
    tabId: 'dock',
    title: 'Dock 程序坞设置',
    subtitle: '底部程序坞显隐、自动隐藏、图标尺寸与分隔线',
    keywords: ['dock', '程序坞', '底部栏', '自动隐藏'],
  },
  {
    tabId: 'icon',
    title: '图标与网格设置',
    subtitle: '磁贴尺寸、圆角、透明度、行列间距与名称颜色',
    keywords: ['图标', '网格', '圆角', '间距', '大小', 'icon', 'grid'],
  },
  {
    tabId: 'clock',
    title: '时间日期与问候设置',
    subtitle: '24 小时制、秒针、农历、人文问候语与自然语言天气播报',
    keywords: ['时钟', '时间', '日期', '农历', '秒针', '问候语', '天气播报', 'clock', 'lunar'],
  },
  {
    tabId: 'wallpaper',
    title: '主题壁纸与模糊设置',
    subtitle: '必应每日轮换、壁纸高斯模糊度与暗色遮罩浓度',
    keywords: ['壁纸', '模糊', '遮罩', '背景', '必应', 'wallpaper', 'blur', 'bing'],
  },
  {
    tabId: 'layout',
    title: '布局、主题与高级定制',
    subtitle: '深浅色/日出日落主题、极简模式、低配流畅模式、自定义字体与 CSS',
    keywords: [
      '布局',
      '主题',
      '深色',
      '暗黑',
      '日出日落',
      'sunset',
      '极简',
      '字体',
      '自定义css',
      'css',
      '高级设置',
      '低配',
      '流畅模式',
      'potato',
      'theme',
      'font',
    ],
  },
  {
    tabId: 'backup',
    title: '云备份、短码快传与主题分享',
    subtitle: '多端云同步、6 位短码免登录快传、JSON 导入导出与预设主题画廊',
    keywords: [
      '备份',
      '恢复',
      '云同步',
      '分享',
      '短码',
      '快传',
      '预设主题',
      '导出',
      '导入',
      'backup',
      'share',
    ],
  },
  {
    tabId: 'reset',
    title: '重置与恢复默认',
    subtitle: '恢复默认外观设置或重置桌面图标布局',
    keywords: ['重置', '恢复默认', '清空', 'reset'],
  },
  {
    tabId: 'about',
    title: '关于 WebDesk',
    subtitle: '版本信息、架构概览与全局快捷键说明',
    keywords: ['关于', '版本', '快捷键', 'about', 'version'],
  },
];

/**
 * File extensions that look like `foo.ts` / `App.tsx` / `vue.js` when typed bare
 * without scheme, port, or path — excluded from bare-domain direct URL detection.
 */
const NON_DOMAIN_FILE_EXTENSIONS = new Set([
  'js',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'jsx',
  'json',
  'css',
  'scss',
  'less',
  'vue',
  'svelte',
  'py',
  'rs',
  'cpp',
  'hpp',
  'java',
  'kt',
  'toml',
  'yaml',
  'yml',
  'sql',
  'md',
  'txt',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
  'ico',
  'pdf',
  'exe',
  'dll',
  'bat',
  'ps1',
]);

const LOCALHOST_RE = /^localhost(?::(\d{1,5}))?(?:[/?#].*)?$/i;
const IPV4_RE =
  /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}(?::(\d{1,5}))?(?:[/?#].*)?$/;
const DOMAIN_WITH_OPTIONAL_PORT_PATH_RE =
  /^([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+)(?::(\d{1,5}))?([/?#].*)?$/;

function isValidPort(portStr?: string): boolean {
  if (!portStr) return true;
  const n = Number(portStr);
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

/**
 * Detect whether raw user input is a valid direct URL, domain name, `localhost:port`, or `IP:Port`,
 * and return its sanitized `http(s)://...` URL (or `null` for regular search keywords).
 */
export function detectDirectUrl(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;

  // 1. Explicit http:// or https:// URL
  if (/^https?:\/\//i.test(trimmed)) {
    const safe = sanitizeHttpUrl(trimmed);
    if (!safe) return null;
    try {
      const parsed = new URL(safe);
      const host = parsed.hostname.toLowerCase();
      if (host === 'localhost' || host.includes('.') || host.startsWith('[')) {
        return safe;
      }
    } catch {
      return null;
    }
    return null;
  }

  // 2. localhost[:port][/path]
  const localhostMatch = LOCALHOST_RE.exec(trimmed);
  if (localhostMatch) {
    if (!isValidPort(localhostMatch[1])) return null;
    const safe = sanitizeHttpUrl(`http://${trimmed}`);
    return safe || null;
  }

  // 3. IPv4[:port][/path]
  const ipv4Match = IPV4_RE.exec(trimmed);
  if (ipv4Match) {
    if (!isValidPort(ipv4Match[1])) return null;
    const safe = sanitizeHttpUrl(`http://${trimmed}`);
    return safe || null;
  }

  // 4. Domain[:port][/path] (e.g. github.com, v2ex.com/t/123, dev.local:5173)
  const domainMatch = DOMAIN_WITH_OPTIONAL_PORT_PATH_RE.exec(trimmed);
  if (domainMatch) {
    const [, hostname, portStr, pathPart] = domainMatch;
    if (!isValidPort(portStr)) return null;

    const labels = hostname.toLowerCase().split('.');
    const tld = labels[labels.length - 1] ?? '';
    const isValidTld = /^[a-z]{2,18}$/.test(tld) || /^xn--[a-z0-9]{2,32}$/.test(tld);
    if (!isValidTld) return null;

    // Avoid false positives on bare filenames like `App.tsx` or `vue.js` when neither port nor path is given
    if (!portStr && !pathPart && NON_DOMAIN_FILE_EXTENSIONS.has(tld)) {
      return null;
    }

    const scheme = portStr && tld === 'local' ? 'http://' : 'https://';
    const safe = sanitizeHttpUrl(`${scheme}${trimmed}`);
    return safe || null;
  }

  return null;
}

export function buildFlatSearchIndex(
  pages: DesktopPage[],
  dock: DockItem[],
  notes: NoteItem[],
  todos: TodoItem[],
): IndexedOmniSearchItem[] {
  const list: IndexedOmniSearchItem[] = [];
  let firstNotesWidgetLoc: { pageIndex: number; pageName: string; tileId: string } | null = null;
  let firstTodoWidgetLoc: { pageIndex: number; pageName: string; tileId: string } | null = null;

  // 1. Multi-page desktop tiles & folder children
  pages.forEach((page, pageIndex) => {
    const pageLabel = page.name?.trim() || `第 ${pageIndex + 1} 页`;
    const pageBreadcrumb = `第 ${pageIndex + 1} 页${page.name ? ` · ${page.name}` : ''}`;

    for (const item of page.items) {
      if (item.type === 'widget') {
        if (item.widgetType === 'notes' && !firstNotesWidgetLoc) {
          firstNotesWidgetLoc = { pageIndex, pageName: pageLabel, tileId: item.id };
        }
        if (item.widgetType === 'todo' && !firstTodoWidgetLoc) {
          firstTodoWidgetLoc = { pageIndex, pageName: pageLabel, tileId: item.id };
        }

        const reg = item.widgetType ? WIDGET_REGISTRY[item.widgetType] : undefined;
        const kw = reg ? reg.keywords.join(' ') : '';
        const title = item.name || reg?.name || '桌面组件';
        const subtitle = item.description || reg?.description || '桌面小组件';

        list.push({
          uid: `page-${pageIndex}-widget-${item.id}`,
          kind: 'tool',
          id: item.id,
          title,
          subtitle,
          breadcrumb: `${pageBreadcrumb} · 组件`,
          pageIndex,
          pageName: pageLabel,
          locateTileId: item.id,
          itemType: 'widget',
          iconText: title.slice(0, 2),
          bgColor: item.bgColor,
          titleLower: title.toLowerCase(),
          domainLower: '',
          keywordsLower: kw.toLowerCase(),
          fullSearchLower: `${title} ${subtitle} ${kw} ${pageLabel}`.toLowerCase(),
          basePriority: 7,
        });
        continue;
      }

      if (item.type === 'folder') {
        const childNames = (item.children ?? []).map((c) => c.name).join(' ');
        const childCount = item.children?.length ?? 0;
        list.push({
          uid: `page-${pageIndex}-folder-${item.id}`,
          kind: 'folder',
          id: item.id,
          title: item.name,
          subtitle: `包含 ${childCount} 个项目${childNames ? `：${childNames.slice(0, 40)}` : ''}`,
          breadcrumb: `${pageBreadcrumb} · 文件夹`,
          pageIndex,
          pageName: pageLabel,
          locateTileId: item.id,
          itemType: 'folder',
          titleLower: item.name.toLowerCase(),
          domainLower: '',
          keywordsLower: childNames.toLowerCase(),
          fullSearchLower: `${item.name} 文件夹 ${childNames} ${pageLabel}`.toLowerCase(),
          basePriority: 8,
        });

        for (const child of item.children ?? []) {
          const domain = child.url ? extractDomain(child.url) : '';
          const subtitle = child.description || domain || child.url || '文件夹快捷项';
          list.push({
            uid: `page-${pageIndex}-folder-${item.id}-child-${child.id}`,
            kind: 'bookmark',
            id: child.id,
            title: child.name,
            subtitle,
            breadcrumb: `第 ${pageIndex + 1} 页 · ${item.name}`,
            pageIndex,
            pageName: pageLabel,
            folderId: item.id,
            folderName: item.name,
            locateTileId: child.id,
            url: child.url,
            icon: child.icon,
            iconText: child.iconText,
            bgColor: child.bgColor,
            itemType: child.type,
            action: child.action,
            titleLower: child.name.toLowerCase(),
            domainLower: domain.toLowerCase(),
            keywordsLower: `${item.name} ${child.description ?? ''}`.toLowerCase(),
            fullSearchLower:
              `${child.name} ${domain} ${child.url ?? ''} ${child.description ?? ''} ${item.name} ${pageLabel}`.toLowerCase(),
            basePriority: 10,
          });
        }
        continue;
      }

      // link / system / tool on desktop grid
      const domain = item.url ? extractDomain(item.url) : '';
      const subtitle =
        item.description ||
        domain ||
        item.url ||
        (item.type === 'link' ? '书签网站' : '桌面快捷功能');
      list.push({
        uid: `page-${pageIndex}-item-${item.id}`,
        kind: 'bookmark',
        id: item.id,
        title: item.name,
        subtitle,
        breadcrumb: pageBreadcrumb,
        pageIndex,
        pageName: pageLabel,
        locateTileId: item.id,
        url: item.url,
        icon: item.icon,
        iconText: item.iconText,
        bgColor: item.bgColor,
        itemType: item.type,
        action: item.action,
        titleLower: item.name.toLowerCase(),
        domainLower: domain.toLowerCase(),
        keywordsLower: (item.description ?? '').toLowerCase(),
        fullSearchLower:
          `${item.name} ${domain} ${item.url ?? ''} ${item.description ?? ''} ${pageLabel}`.toLowerCase(),
        basePriority: 10,
      });
    }
  });

  // 2. Dock items (skip exact URL/action duplicates already on desktop? Keep dock items if distinct or index cleanly)
  const existingUrlsAndActions = new Set<string>();
  for (const entry of list) {
    if (entry.url) existingUrlsAndActions.add(`url:${entry.url}`);
    if (entry.action) existingUrlsAndActions.add(`act:${entry.action}`);
  }

  for (const dockItem of dock) {
    const dedupKey = dockItem.url
      ? `url:${dockItem.url}`
      : dockItem.action
        ? `act:${dockItem.action}`
        : '';
    if (dedupKey && existingUrlsAndActions.has(dedupKey)) {
      continue;
    }
    if (dedupKey) existingUrlsAndActions.add(dedupKey);

    const domain = dockItem.url ? extractDomain(dockItem.url) : '';
    list.push({
      uid: `dock-${dockItem.id}`,
      kind: 'dock',
      id: dockItem.id,
      title: dockItem.name,
      subtitle: domain || dockItem.url || 'Dock 快捷项',
      breadcrumb: 'Dock 栏',
      locateTileId: dockItem.id,
      url: dockItem.url,
      icon: dockItem.icon,
      iconText: dockItem.iconText,
      bgColor: dockItem.bgColor,
      itemType: dockItem.type,
      action: dockItem.action,
      titleLower: dockItem.name.toLowerCase(),
      domainLower: domain.toLowerCase(),
      keywordsLower: 'dock 程序坞',
      fullSearchLower: `${dockItem.name} ${domain} ${dockItem.url ?? ''} dock 程序坞`.toLowerCase(),
      basePriority: 9,
    });
  }

  // 3. Built-in Tools from TOOL_LIST (always retrievable even if user deleted tile from desktop)
  for (const tool of TOOL_LIST) {
    const kw = tool.keywords.join(' ');
    list.push({
      uid: `registry-tool-${tool.id}`,
      kind: 'tool',
      id: `tool-${tool.id}`,
      title: tool.name,
      subtitle: tool.description,
      breadcrumb: tool.category === 'system' ? '系统功能' : '内置工具',
      iconText: tool.iconText,
      bgColor: tool.bgColor,
      itemType: tool.itemType,
      action: tool.action,
      toolId: tool.id,
      titleLower: tool.name.toLowerCase(),
      domainLower: tool.id.toLowerCase(),
      keywordsLower: kw.toLowerCase(),
      fullSearchLower: `${tool.name} ${tool.description} ${kw} ${tool.id}`.toLowerCase(),
      basePriority: 8,
    });
  }

  // 4. 10 Settings Tab categories
  for (const cat of SETTINGS_SEARCH_ENTRIES) {
    const kw = cat.keywords.join(' ');
    list.push({
      uid: `setting-tab-${cat.tabId}`,
      kind: 'setting',
      id: `setting-${cat.tabId}`,
      title: cat.title,
      subtitle: cat.subtitle,
      breadcrumb: '系统设置',
      settingsTab: cat.tabId,
      titleLower: cat.title.toLowerCase(),
      domainLower: cat.tabId.toLowerCase(),
      keywordsLower: kw.toLowerCase(),
      fullSearchLower: `${cat.title} ${cat.subtitle} ${kw} ${cat.tabId}`.toLowerCase(),
      basePriority: 6,
    });
  }

  // 5. Notes
  for (const note of notes) {
    const title = note.title?.trim() || '无标题便签';
    const snippet = note.content?.replace(/\s+/g, ' ').trim() || '空白便签';
    list.push({
      uid: `note-${note.id}`,
      kind: 'note',
      id: note.id,
      title,
      subtitle: snippet.slice(0, 64),
      breadcrumb: firstNotesWidgetLoc
        ? `便签 · 第 ${(firstNotesWidgetLoc as { pageIndex: number }).pageIndex + 1} 页`
        : '快捷便签',
      pageIndex: (firstNotesWidgetLoc as { pageIndex: number } | null)?.pageIndex,
      pageName: (firstNotesWidgetLoc as { pageName: string } | null)?.pageName,
      locateTileId: (firstNotesWidgetLoc as { tileId: string } | null)?.tileId,
      noteTheme: note.theme ?? note.color,
      titleLower: title.toLowerCase(),
      domainLower: '',
      keywordsLower: '便签 笔记 note',
      fullSearchLower: `${title} ${snippet} 便签 笔记`.toLowerCase(),
      basePriority: 5,
    });
  }

  // 6. Todos
  for (const todo of todos) {
    const text = todo.text?.trim();
    if (!text) continue;
    list.push({
      uid: `todo-${todo.id}`,
      kind: 'todo',
      id: todo.id,
      title: text,
      subtitle: todo.done ? '已完成待办' : '进行中待办',
      breadcrumb: firstTodoWidgetLoc
        ? `待办 · 第 ${(firstTodoWidgetLoc as { pageIndex: number }).pageIndex + 1} 页`
        : '待办清单',
      pageIndex: (firstTodoWidgetLoc as { pageIndex: number } | null)?.pageIndex,
      pageName: (firstTodoWidgetLoc as { pageName: string } | null)?.pageName,
      locateTileId: (firstTodoWidgetLoc as { tileId: string } | null)?.tileId,
      todoDone: todo.done,
      titleLower: text.toLowerCase(),
      domainLower: '',
      keywordsLower: '待办 任务 todo',
      fullSearchLower: `${text} 待办 任务 todo`.toLowerCase(),
      basePriority: todo.done ? 3 : 5,
    });
  }

  return list;
}

function scoreEntry(
  entry: IndexedOmniSearchItem,
  fullQueryLower: string,
  tokens: string[],
): number {
  for (const tok of tokens) {
    if (!entry.fullSearchLower.includes(tok)) {
      return -1;
    }
  }

  let score = entry.basePriority;

  if (entry.titleLower === fullQueryLower) {
    score += 140;
  } else if (entry.titleLower.startsWith(fullQueryLower)) {
    score += 95;
  } else if (entry.titleLower.includes(fullQueryLower)) {
    score += 65;
  }

  if (entry.domainLower) {
    if (entry.domainLower === fullQueryLower) {
      score += 120;
    } else if (entry.domainLower.startsWith(fullQueryLower)) {
      score += 80;
    } else if (entry.domainLower.includes(fullQueryLower)) {
      score += 45;
    }
  }

  if (entry.keywordsLower.includes(fullQueryLower)) {
    score += 40;
  }

  // Multi-token bonus when all tokens appear in title
  if (tokens.length > 1 && tokens.every((t) => entry.titleLower.includes(t))) {
    score += 35;
  }

  return score;
}

const EMPTY_PAGES: DesktopPage[] = [];
const EMPTY_DOCK: DockItem[] = [];
const EMPTY_NOTES: NoteItem[] = [];
const EMPTY_TODOS: TodoItem[] = [];
const EMPTY_SEARCH_INDEX: IndexedOmniSearchItem[] = [];

export interface OmniSearchResult {
  directUrl: string | null;
  localHits: OmniSearchHit[];
}

export function useOmniSearch(query: string, maxResults = 6): OmniSearchResult {
  const hasQuery = query.trim().length > 0;
  // Gate Zustand selectors when search input is empty so typing in Notes/Todos never wakes SearchBar or rebuilds index
  const pages = useDesktopStore((s) => (hasQuery ? s.pages : EMPTY_PAGES));
  const dock = useDesktopStore((s) => (hasQuery ? s.dock : EMPTY_DOCK));
  const notes = useDesktopStore((s) => (hasQuery ? s.widgetData.notes : EMPTY_NOTES));
  const todos = useDesktopStore((s) => (hasQuery ? s.widgetData.todos : EMPTY_TODOS));

  const flatIndex = useMemo(
    () => (hasQuery ? buildFlatSearchIndex(pages, dock, notes, todos) : EMPTY_SEARCH_INDEX),
    [hasQuery, pages, dock, notes, todos],
  );

  return useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      return { directUrl: null, localHits: [] };
    }

    const directUrl = detectDirectUrl(trimmed);
    const fullLower = trimmed.toLowerCase();
    const tokens = fullLower.split(/\s+/).filter(Boolean);

    const scored: Array<{ entry: IndexedOmniSearchItem; score: number }> = [];
    for (const entry of flatIndex) {
      const score = scoreEntry(entry, fullLower, tokens);
      if (score > 0) {
        scored.push({ entry, score });
      }
    }

    scored.sort((a, b) => b.score - a.score);

    // Avoid duplicate tool entries when an identical system/tool tile is already returned above it
    const seenToolActions = new Set<string>();
    const localHits: OmniSearchHit[] = [];

    for (const { entry } of scored) {
      if (entry.action) {
        if (
          seenToolActions.has(entry.action) &&
          entry.kind === 'tool' &&
          entry.pageIndex === undefined
        ) {
          continue;
        }
        seenToolActions.add(entry.action);
      }
      localHits.push(entry);
      if (localHits.length >= maxResults) break;
    }

    return {
      directUrl,
      localHits,
    };
  }, [flatIndex, maxResults, query]);
}
