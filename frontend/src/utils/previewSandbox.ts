import { createDefaultDesktopConfig } from '../data/defaultPresets.ts';
import type { DesktopConfig, DesktopItem, DesktopPage, DockItem } from '../types/index.ts';
import { parseConfigFromJson } from './bookmarks.ts';

export const PREVIEW_SESSION_STORAGE_KEY = 'webdesk_preview_config_v1';

export type PreviewPresetId = 'zen' | 'developer' | 'efficiency' | 'creative';

export interface PreviewPresetDefinition {
  id: PreviewPresetId;
  aliases: readonly string[];
  name: string;
  tagline: string;
  accentGradient: string;
  buildConfig: () => DesktopConfig;
}

export interface ParsedPreviewQuery {
  raw: string;
  kind: 'preset' | 'share';
  presetId?: PreviewPresetId;
  shareCode?: string;
  label: string;
}

function buildZenPreset(): DesktopConfig {
  const base = createDefaultDesktopConfig();
  const pages: DesktopPage[] = [
    {
      id: 'zen-home',
      name: '静谧主页',
      pinned: true,
      items: [
        {
          id: 'zen-quotes',
          type: 'widget',
          widgetType: 'quotes',
          name: '每日一言',
          size: '4x2',
          config: { category: 'i', showAuthor: true, autoRefreshMinutes: 30 },
          shell: { glass: true, opacity: 0.78, borderRadius: 24 },
        },
        {
          id: 'zen-weather',
          type: 'widget',
          widgetType: 'weather',
          name: '今日天气',
          size: '2x2',
          config: { city: '杭州' },
        },
        {
          id: 'zen-pomodoro',
          type: 'widget',
          widgetType: 'pomodoro',
          name: '心流专注',
          size: '2x2',
        },
        {
          id: 'zen-link-unsplash',
          type: 'link',
          name: 'Unsplash',
          size: '1x1',
          url: 'https://unsplash.com',
          iconText: 'UN',
          bgColor: '#334155',
        },
        {
          id: 'zen-link-read',
          type: 'link',
          name: '微信读书',
          size: '1x1',
          url: 'https://weread.qq.com',
          iconText: '读书',
          bgColor: '#0284c7',
        },
        {
          id: 'zen-link-music',
          type: 'link',
          name: 'Rainy Mood',
          size: '1x1',
          url: 'https://rainymood.com',
          iconText: 'RM',
          bgColor: '#0f766e',
        },
        {
          id: 'zen-sys-wallpaper',
          type: 'system',
          action: 'wallpaper',
          name: '壁纸画廊',
          size: '1x1',
        },
      ],
    },
  ];

  const dock: DockItem[] = [
    { id: 'zen-dock-ai', type: 'tool', action: 'ai-chat', name: 'AI 助手' },
    { id: 'zen-dock-wp', type: 'system', action: 'wallpaper', name: '壁纸库' },
    { id: 'zen-dock-set', type: 'system', action: 'settings', name: '设置' },
  ];

  return {
    ...base,
    pages,
    dock,
    settings: {
      ...base.settings,
      clock: {
        ...base.settings.clock,
        visible: true,
        showSeconds: false,
        showLunar: true,
        showGreeting: true,
        showNaturalWeather: true,
        fontSize: 76,
        fontWeight: 300,
      },
      searchBar: {
        ...base.settings.searchBar,
        borderRadius: 28,
        opacity: 0.76,
        localSearchFirst: true,
      },
      wallpaper: {
        ...base.settings.wallpaper,
        type: 'gradient',
        value: 'linear-gradient(135deg, #0f172a 0%, #1e293b 45%, #334155 100%)',
        blur: 16,
        maskOpacity: 0.25,
      },
      icon: {
        ...base.settings.icon,
        borderRadius: 22,
        opacity: 0.88,
        gapX: 24,
        gapY: 26,
      },
      layout: {
        ...base.settings.layout,
        mode: 'widget',
        theme: 'dark',
      },
    },
  };
}

function buildDeveloperPreset(): DesktopConfig {
  const base = createDefaultDesktopConfig();
  const devLinks: DesktopItem[] = [
    {
      id: 'dev-gh',
      type: 'link',
      name: 'GitHub',
      size: '1x1',
      url: 'https://github.com',
      iconText: 'GH',
      bgColor: '#1e293b',
    },
    {
      id: 'dev-mdn',
      type: 'link',
      name: 'MDN Docs',
      size: '1x1',
      url: 'https://developer.mozilla.org',
      iconText: 'MD',
      bgColor: '#2563eb',
    },
    {
      id: 'dev-crates',
      type: 'link',
      name: 'crates.io',
      size: '1x1',
      url: 'https://crates.io',
      iconText: 'RS',
      bgColor: '#d97706',
    },
    {
      id: 'dev-npm',
      type: 'link',
      name: 'npm',
      size: '1x1',
      url: 'https://www.npmjs.com',
      iconText: 'NP',
      bgColor: '#dc2626',
    },
  ];

  const pages: DesktopPage[] = [
    {
      id: 'dev-main',
      name: '开发主控台',
      pinned: true,
      items: [
        {
          id: 'dev-hot-gh',
          type: 'widget',
          widgetType: 'hotlist',
          name: 'GitHub Trending',
          size: '2x2',
          config: { source: 'github', limit: 10 },
        },
        {
          id: 'dev-hot-hn',
          type: 'widget',
          widgetType: 'hotlist',
          name: 'Hacker News',
          size: '2x2',
          config: { source: 'hackernews', limit: 10 },
        },
        {
          id: 'dev-ai-card',
          type: 'widget',
          widgetType: 'ai',
          name: 'AI 代码助手',
          size: '2x1',
        },
        {
          id: 'dev-clock-utc',
          type: 'widget',
          widgetType: 'clock',
          name: 'UTC 世界时钟',
          size: '2x1',
          config: { timezone: 'UTC', label: 'UTC', showSeconds: true },
        },
        ...devLinks,
        {
          id: 'dev-tool-json',
          type: 'tool',
          action: 'json-tool',
          name: 'JSON 格式化',
          size: '1x1',
        },
        {
          id: 'dev-tool-qr',
          type: 'tool',
          action: 'qrcode-tool',
          name: '二维码调试',
          size: '1x1',
        },
        {
          id: 'dev-folder-cloud',
          type: 'folder',
          name: '云与架构',
          size: '1x1',
          children: [
            {
              id: 'dev-cf',
              type: 'link',
              name: 'Cloudflare',
              size: '1x1',
              url: 'https://dash.cloudflare.com',
              iconText: 'CF',
              bgColor: '#f97316',
            },
            {
              id: 'dev-vercel',
              type: 'link',
              name: 'Vercel',
              size: '1x1',
              url: 'https://vercel.com',
              iconText: 'VC',
              bgColor: '#0f172a',
            },
            {
              id: 'dev-docker',
              type: 'link',
              name: 'Docker Hub',
              size: '1x1',
              url: 'https://hub.docker.com',
              iconText: 'DK',
              bgColor: '#0284c7',
            },
          ],
        },
      ],
    },
  ];

  return {
    ...base,
    pages,
    activeEngineId: 'google',
    settings: {
      ...base.settings,
      clock: {
        ...base.settings.clock,
        format24h: true,
        showSeconds: true,
        showGreeting: true,
        greetingName: 'Developer',
      },
      searchBar: {
        ...base.settings.searchBar,
        localSearchFirst: true,
        placeholder: '搜索书签、工具或输入网址直达...',
      },
      wallpaper: {
        ...base.settings.wallpaper,
        type: 'gradient',
        value: 'linear-gradient(135deg, #090d16 0%, #111827 50%, #1e1b4b 100%)',
        blur: 8,
        maskOpacity: 0.32,
      },
      layout: {
        ...base.settings.layout,
        mode: 'widget',
        theme: 'dark',
        customFontFamily: 'JetBrains Mono',
      },
    },
  };
}

function buildEfficiencyPreset(): DesktopConfig {
  const base = createDefaultDesktopConfig();
  const nextYear = new Date().getFullYear() + 1;
  const pages: DesktopPage[] = [
    {
      id: 'eff-dashboard',
      name: '效率仪表盘',
      pinned: true,
      items: [
        {
          id: 'eff-todo',
          type: 'widget',
          widgetType: 'todo',
          name: '今日待办',
          size: '2x2',
        },
        {
          id: 'eff-pomodoro',
          type: 'widget',
          widgetType: 'pomodoro',
          name: '番茄工作法',
          size: '2x2',
        },
        {
          id: 'eff-notes',
          type: 'widget',
          widgetType: 'notes',
          name: '速记便签',
          size: '2x2',
        },
        {
          id: 'eff-countdown',
          type: 'widget',
          widgetType: 'countdown',
          name: '年度里程碑',
          size: '2x1',
          config: {
            title: `${nextYear} 元旦`,
            targetDate: `${nextYear}-01-01`,
            accentColor: '#0ea5e9',
          },
        },
        {
          id: 'eff-weather',
          type: 'widget',
          widgetType: 'weather',
          name: '实时天气',
          size: '2x1',
          config: { city: '北京' },
        },
      ],
    },
    {
      id: 'eff-reading',
      name: '资讯与充电',
      items: [
        {
          id: 'eff-hot-sspai',
          type: 'widget',
          widgetType: 'hotlist',
          name: '少数派热榜',
          size: '2x2',
          config: { source: 'sspai', limit: 8 },
        },
        {
          id: 'eff-translate',
          type: 'widget',
          widgetType: 'translate',
          name: '快捷翻译',
          size: '2x2',
        },
      ],
    },
  ];

  return {
    ...base,
    pages,
    settings: {
      ...base.settings,
      clock: {
        ...base.settings.clock,
        showGreeting: true,
        showNaturalWeather: true,
      },
      wallpaper: {
        ...base.settings.wallpaper,
        type: 'gradient',
        value: 'linear-gradient(135deg, #0c4a6e 0%, #1e3a8a 50%, #1e293b 100%)',
        blur: 12,
        maskOpacity: 0.24,
      },
      layout: {
        ...base.settings.layout,
        mode: 'widget',
        theme: 'auto',
      },
    },
  };
}

function buildCreativePreset(): DesktopConfig {
  const base = createDefaultDesktopConfig();
  const pages: DesktopPage[] = [
    {
      id: 'cre-studio',
      name: '创意灵感舱',
      pinned: true,
      items: [
        {
          id: 'cre-quotes',
          type: 'widget',
          widgetType: 'quotes',
          name: '灵感语录',
          size: '2x1',
          config: { category: 'd', showAuthor: true },
        },
        {
          id: 'cre-ai',
          type: 'widget',
          widgetType: 'ai',
          name: '脑暴伙伴',
          size: '2x1',
        },
        {
          id: 'cre-notes',
          type: 'widget',
          widgetType: 'notes',
          name: '灵感卡片',
          size: '2x2',
        },
        {
          id: 'cre-translate',
          type: 'widget',
          widgetType: 'translate',
          name: '多语翻译',
          size: '2x2',
        },
        {
          id: 'cre-figma',
          type: 'link',
          name: 'Figma',
          size: '1x1',
          url: 'https://www.figma.com',
          iconText: 'FG',
          bgColor: '#ec4899',
        },
        {
          id: 'cre-dribbble',
          type: 'link',
          name: 'Dribbble',
          size: '1x1',
          url: 'https://dribbble.com',
          iconText: 'DR',
          bgColor: '#db2777',
        },
        {
          id: 'cre-pinterest',
          type: 'link',
          name: 'Pinterest',
          size: '1x1',
          url: 'https://www.pinterest.com',
          iconText: 'PT',
          bgColor: '#e11d48',
        },
        {
          id: 'cre-iconify',
          type: 'link',
          name: 'Iconify',
          size: '1x1',
          url: 'https://icon-sets.iconify.design',
          iconText: 'IC',
          bgColor: '#6366f1',
        },
      ],
    },
  ];

  return {
    ...base,
    pages,
    widgetData: {
      ...base.widgetData,
      notes: [
        {
          id: 'cre-note-1',
          title: '今日色彩与排版灵感',
          content: '毛玻璃层次 = 低饱和暖调渐变 + 1px 高光描边 + 克制留白。',
          color: 'rose',
          theme: 'rose',
          updatedAt: new Date().toISOString(),
        },
      ],
    },
    settings: {
      ...base.settings,
      clock: {
        ...base.settings.clock,
        showGreeting: true,
        showNaturalWeather: true,
      },
      wallpaper: {
        ...base.settings.wallpaper,
        type: 'gradient',
        value: 'linear-gradient(135deg, #4c1d95 0%, #831843 52%, #9a3412 100%)',
        blur: 14,
        maskOpacity: 0.22,
      },
      layout: {
        ...base.settings.layout,
        mode: 'widget',
        theme: 'sunset',
      },
    },
  };
}

export const PREVIEW_PRESETS: readonly PreviewPresetDefinition[] = [
  {
    id: 'zen',
    aliases: ['zen', 'preset-zen', 'minimal'],
    name: '极简禅意',
    tagline: '克制留白、每日一言与心流番茄钟，回归呼吸感桌面',
    accentGradient: 'linear-gradient(135deg, #334155 0%, #0f172a 100%)',
    buildConfig: buildZenPreset,
  },
  {
    id: 'developer',
    aliases: ['developer', 'preset-developer', 'dev'],
    name: '开发者工作台',
    tagline: 'GitHub / HN 双源技术热榜 + AI 提问 + JSON/二维码极客工具箱',
    accentGradient: 'linear-gradient(135deg, #1d4ed8 0%, #1e1b4b 100%)',
    buildConfig: buildDeveloperPreset,
  },
  {
    id: 'efficiency',
    aliases: ['efficiency', 'preset-efficiency', 'focus'],
    name: '效率仪表盘',
    tagline: '待办清单、番茄工作法、年度倒数日与少数派充电页双屏联动',
    accentGradient: 'linear-gradient(135deg, #0284c7 0%, #1e3a8a 100%)',
    buildConfig: buildEfficiencyPreset,
  },
  {
    id: 'creative',
    aliases: ['creative', 'preset-creative', 'design'],
    name: '创意灵感舱',
    tagline: '日出日落暖调主题、灵感便签、AI 脑暴与全球设计素材直达',
    accentGradient: 'linear-gradient(135deg, #db2777 0%, #9a3412 100%)',
    buildConfig: buildCreativePreset,
  },
];

export function getPreviewPresetById(rawId: string): PreviewPresetDefinition | null {
  const key = rawId.trim().toLowerCase();
  if (!key) return null;
  return (
    PREVIEW_PRESETS.find(
      (preset) => preset.id === key || preset.aliases.includes(key),
    ) ?? null
  );
}

/**
 * Parse `?preview=<codeOrPresetId>` from `window.location.search` (or custom search string).
 */
export function parsePreviewQuery(search?: string): ParsedPreviewQuery | null {
  const rawSearch =
    search !== undefined
      ? search
      : typeof window !== 'undefined'
        ? window.location.search
        : '';
  if (!rawSearch) return null;

  try {
    const params = new URLSearchParams(rawSearch);
    const rawVal = params.get('preview')?.trim() ?? '';
    if (!rawVal) return null;

    const preset = getPreviewPresetById(rawVal);
    if (preset) {
      return {
        raw: rawVal,
        kind: 'preset',
        presetId: preset.id,
        label: `预设主题 · ${preset.name}`,
      };
    }

    if (/^[a-zA-Z0-9_-]{4,16}$/.test(rawVal)) {
      const code = rawVal.toUpperCase();
      return {
        raw: rawVal,
        kind: 'share',
        shareCode: code,
        label: `分享桌面 · #${code}`,
      };
    }
  } catch {
    // Ignore malformed query string
  }
  return null;
}

/**
 * Read isolated preview `DesktopConfig` from `sessionStorage['webdesk_preview_config_v1']`.
 */
export function readPreviewSessionConfig(): DesktopConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(PREVIEW_SESSION_STORAGE_KEY);
    if (!raw) return null;
    return parseConfigFromJson(raw);
  } catch {
    return null;
  }
}

/**
 * Write isolated preview `DesktopConfig` to `sessionStorage['webdesk_preview_config_v1']`.
 */
export function writePreviewSessionConfig(config: DesktopConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(PREVIEW_SESSION_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore sessionStorage quota errors
  }
}

/**
 * Clear isolated preview `DesktopConfig` from `sessionStorage`.
 */
export function clearPreviewSessionConfig(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(PREVIEW_SESSION_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

/**
 * Remove `?preview=...` parameter from the current browser URL via `history.replaceState`
 * without triggering a full page reload.
 */
export function removePreviewQueryFromLocation(): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has('preview')) {
      url.searchParams.delete('preview');
      window.history.replaceState(window.history.state, '', url.toString());
    }
  } catch {
    // Ignore URL errors
  }
}
