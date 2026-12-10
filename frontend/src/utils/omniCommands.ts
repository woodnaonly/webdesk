/**
 * OmniSearch `>` Command Palette registry & Bang engine prefix resolver.
 * Zero-DOM pure module so command matching and bang routing are trivially unit-testable.
 */

import type { DesktopPage, SearchEngine, SettingsTabId, ThemeMode } from '../types/index.ts';

export type OmniCommandCategory = 'quick' | 'theme' | 'layout' | 'modal' | 'tool' | 'page';

export type OmniCommandAction =
  | { type: 'setTheme'; theme: ThemeMode }
  | { type: 'toggleLayoutMode' }
  | { type: 'toggleEditMode' }
  | { type: 'undo' }
  | {
      type: 'openModal';
      modal:
        | 'settings'
        | 'wallpaper'
        | 'bookmarks'
        | 'extensions'
        | 'guide'
        | 'searchEngines'
        | 'jsonTool'
        | 'qrTool'
        | 'backup';
      settingsTab?: SettingsTabId;
    }
  | { type: 'jumpPage'; pageIndex: number }
  | { type: 'addTodo'; text: string }
  | { type: 'addNote'; text: string };

export interface OmniCommandItem {
  id: string;
  title: string;
  subtitle: string;
  category: OmniCommandCategory;
  badge: string;
  action: OmniCommandAction;
}

interface StaticCommandSpec extends OmniCommandItem {
  keywords: readonly string[];
}

const STATIC_COMMANDS: readonly StaticCommandSpec[] = [
  {
    id: 'theme-light',
    title: '切换浅色主题',
    subtitle: '将桌面外观切换为明亮浅色主题',
    category: 'theme',
    badge: '外观',
    keywords: ['theme', 'light', '浅色', '明亮', '白天', '主题'],
    action: { type: 'setTheme', theme: 'light' },
  },
  {
    id: 'theme-dark',
    title: '切换深色主题',
    subtitle: '将桌面外观切换为护眼深色主题',
    category: 'theme',
    badge: '外观',
    keywords: ['theme', 'dark', '深色', '暗黑', '夜间', '主题'],
    action: { type: 'setTheme', theme: 'dark' },
  },
  {
    id: 'theme-sunset',
    title: '切换日出日落主题',
    subtitle: '按本地时间段自动在昼夜氛围间过渡',
    category: 'theme',
    badge: '外观',
    keywords: ['theme', 'sunset', '日出', '日落', '主题'],
    action: { type: 'setTheme', theme: 'sunset' },
  },
  {
    id: 'theme-auto',
    title: '跟随系统主题',
    subtitle: '自动同步操作系统的浅色/深色偏好',
    category: 'theme',
    badge: '外观',
    keywords: ['theme', 'auto', 'system', '自动', '系统', '主题'],
    action: { type: 'setTheme', theme: 'auto' },
  },
  {
    id: 'toggle-layout-mode',
    title: '切换极简 / 组件模式',
    subtitle: '在纯净搜索模式与完整桌面磁贴之间切换',
    category: 'layout',
    badge: '布局',
    keywords: ['minimal', 'widget', 'mode', '极简', '组件', '纯净', '模式', '布局'],
    action: { type: 'toggleLayoutMode' },
  },
  {
    id: 'toggle-edit-mode',
    title: '切换桌面编辑模式',
    subtitle: '开启或退出多选批量整理、拖拽排序与尺寸调节',
    category: 'layout',
    badge: '整理',
    keywords: ['edit', 'sort', 'batch', '编辑', '整理', '多选', '批量'],
    action: { type: 'toggleEditMode' },
  },
  {
    id: 'undo-last-action',
    title: '撤销上一步操作',
    subtitle: '恢复最近一次删除的分页、图标、待办或便签（Ctrl+Z）',
    category: 'layout',
    badge: '撤销',
    keywords: ['undo', 'revert', 'ctrl+z', '撤销', '恢复'],
    action: { type: 'undo' },
  },
  {
    id: 'open-settings',
    title: '打开系统设置',
    subtitle: '调整搜索栏、图标、Dock、外观与云同步选项',
    category: 'modal',
    badge: '弹窗',
    keywords: ['settings', 'config', 'preferences', '设置', '偏好'],
    action: { type: 'openModal', modal: 'settings' },
  },
  {
    id: 'open-wallpaper',
    title: '打开壁纸中心',
    subtitle: '切换必应每日壁纸、渐变色、上传自定义壁纸与收藏轮播',
    category: 'modal',
    badge: '弹窗',
    keywords: ['wallpaper', 'background', '壁纸', '背景'],
    action: { type: 'openModal', modal: 'wallpaper' },
  },
  {
    id: 'open-color-settings',
    title: '打开颜色与字号设置',
    subtitle: '自定义文件夹背景颜色与不透明度，统一调整所有文字颜色和大小',
    category: 'theme',
    badge: '外观',
    keywords: [
      'color',
      'folder',
      'text',
      'size',
      '颜色',
      '文件夹背景',
      '文字颜色',
      '字号',
      '字体大小',
    ],
    action: { type: 'openModal', modal: 'settings', settingsTab: 'color' },
  },
  {
    id: 'open-bookmarks',
    title: '打开书签导入',
    subtitle: '导入浏览器书签或 HTML 书签文件到桌面',
    category: 'modal',
    badge: '弹窗',
    keywords: ['bookmarks', 'import', '书签', '导入'],
    action: { type: 'openModal', modal: 'bookmarks' },
  },
  {
    id: 'open-extensions',
    title: '打开扩展管理',
    subtitle: '管理浏览器扩展启用状态与场景分组预设',
    category: 'modal',
    badge: '弹窗',
    keywords: ['extensions', 'plugins', 'addons', '扩展', '插件'],
    action: { type: 'openModal', modal: 'extensions' },
  },
  {
    id: 'open-search-engines',
    title: '管理搜索引擎与 Bang 前缀',
    subtitle: '排序、编辑或自定义搜索引擎与快捷前缀',
    category: 'modal',
    badge: '搜索',
    keywords: ['engines', 'search', 'bang', '搜索引擎', '引擎'],
    action: { type: 'openModal', modal: 'searchEngines' },
  },
  {
    id: 'open-backup',
    title: '打开备份与短码分享',
    subtitle: '查看云端快照差异、导出 JSON 或生成分享短码',
    category: 'modal',
    badge: '同步',
    keywords: ['backup', 'share', 'sync', 'diff', '备份', '分享', '短码', '同步'],
    action: { type: 'openModal', modal: 'settings', settingsTab: 'backup' },
  },
  {
    id: 'open-guide',
    title: '打开使用指南与快捷键',
    subtitle: '查看全部键盘快捷键与高效技巧说明',
    category: 'modal',
    badge: '帮助',
    keywords: ['guide', 'help', 'shortcuts', '指南', '帮助', '快捷键'],
    action: { type: 'openModal', modal: 'guide' },
  },
  {
    id: 'open-json-tool',
    title: '打开 JSON 格式化工具',
    subtitle: '格式化、校验、键名排序与高亮筛选 JSON 数据',
    category: 'tool',
    badge: '工具',
    keywords: ['json', 'format', 'formatter', '格式化', '工具'],
    action: { type: 'openModal', modal: 'jsonTool' },
  },
  {
    id: 'open-qr-tool',
    title: '打开二维码生成器',
    subtitle: '生成网址、文本、Wi-Fi 与名片二维码',
    category: 'tool',
    badge: '工具',
    keywords: ['qr', 'qrcode', 'wifi', 'vcard', '二维码', '工具'],
    action: { type: 'openModal', modal: 'qrTool' },
  },
];

export function isOmniCommandQuery(rawQuery: string): boolean {
  const trimmed = rawQuery.trim();
  return trimmed.startsWith('>') || trimmed.startsWith('》');
}

export function stripOmniCommandPrefix(rawQuery: string): string {
  const trimmed = rawQuery.trim();
  if (trimmed.startsWith('>') || trimmed.startsWith('》')) {
    return trimmed.slice(1).trim();
  }
  return trimmed;
}

function scoreCommandMatch(
  title: string,
  subtitle: string,
  keywords: readonly string[],
  filterLower: string,
  tokens: readonly string[],
): number {
  if (!filterLower) return 10;
  const titleLower = title.toLowerCase();
  const fullLower = `${titleLower} ${subtitle.toLowerCase()} ${keywords.join(' ').toLowerCase()}`;

  for (const tok of tokens) {
    if (!fullLower.includes(tok)) return -1;
  }

  let score = 20;
  if (titleLower === filterLower) score += 120;
  else if (titleLower.startsWith(filterLower)) score += 80;
  else if (titleLower.includes(filterLower)) score += 55;

  if (keywords.some((k) => k.toLowerCase() === filterLower)) score += 90;
  else if (keywords.some((k) => k.toLowerCase().startsWith(filterLower))) score += 50;

  return score;
}

export function resolveOmniCommands(
  rawQuery: string,
  pages: readonly DesktopPage[] = [],
  maxResults = 10,
): OmniCommandItem[] {
  if (!isOmniCommandQuery(rawQuery)) return [];

  const body = stripOmniCommandPrefix(rawQuery);
  const bodyLower = body.toLowerCase();
  const quickCommands: OmniCommandItem[] = [];

  // Quick-add Todo (`>todo <text>` or `>待办 <text>`)
  const todoMatch = /^(?:todo|待办)\s+(.+)$/i.exec(body);
  if (todoMatch?.[1]?.trim()) {
    const todoText = todoMatch[1].trim();
    quickCommands.push({
      id: 'quick-add-todo',
      title: `新建待办：${todoText}`,
      subtitle: '按 Enter 立即添加到待办清单',
      category: 'quick',
      badge: '快捷新建',
      action: { type: 'addTodo', text: todoText },
    });
  }

  // Quick-add Note (`>note <text>` or `>便签 <text>`)
  const noteMatch = /^(?:note|便签)\s+(.+)$/i.exec(body);
  if (noteMatch?.[1]?.trim()) {
    const noteText = noteMatch[1].trim();
    quickCommands.push({
      id: 'quick-add-note',
      title: `新建便签：${noteText}`,
      subtitle: '按 Enter 立即保存为快捷便签',
      category: 'quick',
      badge: '快捷新建',
      action: { type: 'addNote', text: noteText },
    });
  }

  const tokens = bodyLower.split(/\s+/).filter(Boolean);
  const candidates: Array<{ item: OmniCommandItem; score: number }> = [];

  for (const spec of STATIC_COMMANDS) {
    const score = scoreCommandMatch(spec.title, spec.subtitle, spec.keywords, bodyLower, tokens);
    if (score > 0) {
      candidates.push({
        item: {
          id: spec.id,
          title: spec.title,
          subtitle: spec.subtitle,
          category: spec.category,
          badge: spec.badge,
          action: spec.action,
        },
        score,
      });
    }
  }

  pages.forEach((page, idx) => {
    const pageName = page.name?.trim() || `第 ${idx + 1} 页`;
    const title = `跳转到分页：${pageName}`;
    const subtitle = `第 ${idx + 1} 页 · 共 ${page.items.length} 项`;
    const keywords = ['page', 'jump', `p${idx + 1}`, `第${idx + 1}页`, '分页', '跳转', pageName];
    const score = scoreCommandMatch(title, subtitle, keywords, bodyLower, tokens);
    if (score > 0) {
      candidates.push({
        item: {
          id: `jump-page-${page.id}`,
          title,
          subtitle,
          category: 'page',
          badge: `第 ${idx + 1} 页`,
          action: { type: 'jumpPage', pageIndex: idx },
        },
        score: bodyLower ? score : 5,
      });
    }
  });

  candidates.sort((a, b) => b.score - a.score);

  const out: OmniCommandItem[] = [...quickCommands];
  for (const c of candidates) {
    if (out.length >= maxResults) break;
    out.push(c.item);
  }
  return out;
}

// ============================================================================
// Bang Search Engine Prefix Matching
// ============================================================================

export const DEFAULT_ENGINE_BANGS: Readonly<Record<string, string>> = {
  google: 'g',
  baidu: 'b',
  bing: 'bi',
  github: 'gh',
  zhihu: 'zh',
};

export function getEffectiveEngineBang(engine: SearchEngine): string | undefined {
  const custom = engine.bang?.trim().toLowerCase();
  if (custom) return custom;
  return DEFAULT_ENGINE_BANGS[engine.id.toLowerCase()];
}

export interface MatchedSearchBang {
  bang: string;
  engine: SearchEngine;
  restQuery: string;
}

const BANG_PREFIX_RE = /^([a-zA-Z0-9_-]{1,12})\s+(.*)$/;

/**
 * Resolve a short bang prefix (e.g. `g rust`, `gh webdesk`, `b 天气`, or custom `engine.bang`)
 * against the user's configured search engines. Custom `engine.bang` takes precedence over defaults.
 */
export function resolveSearchBang(
  rawQuery: string,
  engines: readonly SearchEngine[],
): MatchedSearchBang | null {
  if (!rawQuery || isOmniCommandQuery(rawQuery)) return null;
  const trimmedStart = rawQuery.trimStart();
  const match = BANG_PREFIX_RE.exec(trimmedStart);
  if (!match) return null;

  const prefix = match[1].toLowerCase();
  const restQuery = match[2];

  // 1. Prioritize explicit custom `engine.bang`
  const customMatch = engines.find((e) => e.bang?.trim().toLowerCase() === prefix);
  if (customMatch) {
    return {
      bang: prefix,
      engine: customMatch,
      restQuery,
    };
  }

  // 2. Fallback to built-in default bang mapping
  const defaultMatch = engines.find(
    (e) => !e.bang && DEFAULT_ENGINE_BANGS[e.id.toLowerCase()] === prefix,
  );
  if (defaultMatch) {
    return {
      bang: prefix,
      engine: defaultMatch,
      restQuery,
    };
  }

  return null;
}
