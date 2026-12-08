import {
  getTypedWidgetConfig,
  type DesktopItem,
  type HotSourceId,
  type ItemSize,
  type WidgetConfigMap,
  type WidgetType,
} from '@/types';
import { createId } from '@/utils/layout';

export type ConfigFieldType =
  | 'text'
  | 'number'
  | 'select'
  | 'boolean'
  | 'color'
  | 'multiselect'
  | 'date';

export interface ConfigFieldOption {
  label: string;
  value: string | number;
}

export interface ConfigFieldSchema {
  key: string;
  label: string;
  type: ConfigFieldType;
  description?: string;
  placeholder?: string;
  defaultValue?: unknown;
  min?: number;
  max?: number;
  step?: number;
  options?: readonly ConfigFieldOption[];
}

export type WidgetCategory = 'productivity' | 'information' | 'lifestyle' | 'ai-tools';

export const WIDGET_CATEGORY_LABELS: Record<WidgetCategory, string> = {
  productivity: '效率与专注',
  information: '资讯与热榜',
  lifestyle: '时间与生活',
  'ai-tools': 'AI 与工具',
};

export interface WidgetRegistryEntry {
  type: WidgetType;
  name: string;
  description: string;
  category: WidgetCategory;
  /** Lucide icon identifier (decoupled from static .tsx component imports) */
  iconName: string;
  accentGradient: string;
  defaultSize: ItemSize;
  supportedSizes: readonly ItemSize[];
  allowMultiple: boolean;
  keywords: readonly string[];
  defaultConfig: Record<string, unknown>;
  configSchema: readonly ConfigFieldSchema[];
  createDesktopItem: (overrides?: Partial<DesktopItem>) => DesktopItem;
}

export const HOT_SOURCE_OPTIONS: ReadonlyArray<{ label: string; value: HotSourceId }> = [
  { label: 'GitHub Trending', value: 'github' },
  { label: 'Hacker News', value: 'hackernews' },
  { label: 'V2EX 热门', value: 'v2ex' },
  { label: '哔哩哔哩热榜', value: 'bilibili' },
  { label: '稀土掘金', value: 'juejin' },
  { label: '少数派热门', value: 'sspai' },
  { label: '微博热搜', value: 'weibo' },
  { label: '知乎热榜', value: 'zhihu' },
];

export const SHELL_CONFIG_SCHEMA: readonly ConfigFieldSchema[] = [
  {
    key: 'glass',
    label: '毛玻璃背景',
    type: 'boolean',
    defaultValue: true,
    description: '开启半透明高斯模糊背板材质',
  },
  {
    key: 'frameless',
    label: '无边框纯净模式',
    type: 'boolean',
    defaultValue: false,
    description: '隐藏卡片外边框与阴影，适合时钟和一言悬浮展示',
  },
  {
    key: 'opacity',
    label: '卡片不透明度',
    type: 'number',
    min: 0.1,
    max: 1,
    step: 0.05,
    defaultValue: 0.9,
  },
  {
    key: 'borderRadius',
    label: '圆角半径 (px)',
    type: 'number',
    min: 0,
    max: 48,
    step: 2,
    defaultValue: 18,
  },
  {
    key: 'bgTint',
    label: '自定义背板色调',
    type: 'color',
    defaultValue: '',
    description: '留空跟随系统明暗主题',
  },
];

const ALL_FIVE_SIZES: readonly ItemSize[] = ['1x1', '2x1', '1x2', '2x2', '4x2'];

function getDefaultNextMilestoneDate(): string {
  const now = new Date();
  return `${now.getFullYear() + 1}-01-01`;
}

function makeEntry(
  spec: Omit<WidgetRegistryEntry, 'createDesktopItem'>,
): WidgetRegistryEntry {
  return {
    ...spec,
    createDesktopItem: (overrides = {}) => {
      const mergedConfig = {
        ...spec.defaultConfig,
        ...(overrides.config ?? {}),
      };
      return {
        id: overrides.id || createId(`widget-${spec.type}`),
        type: 'widget',
        widgetType: spec.type,
        name: overrides.name || spec.name,
        size: overrides.size || spec.defaultSize,
        description: overrides.description ?? spec.description,
        config: Object.keys(mergedConfig).length > 0 ? mergedConfig : undefined,
        shell: overrides.shell,
        icon: overrides.icon,
        iconText: overrides.iconText,
        bgColor: overrides.bgColor,
      };
    },
  };
}

export const WIDGET_REGISTRY: Record<WidgetType, WidgetRegistryEntry> = {
  weather: makeEntry({
    type: 'weather',
    name: '实时天气',
    description: '支持多城市实例、实时温湿度风速与未来多日预报',
    category: 'lifestyle',
    iconName: 'CloudSun',
    accentGradient: 'linear-gradient(135deg, #38bdf8 0%, #2563eb 100%)',
    defaultSize: '2x2',
    supportedSizes: ALL_FIVE_SIZES,
    allowMultiple: true,
    keywords: ['天气', '气温', '降雨', '预报', 'weather', 'forecast', 'city'],
    defaultConfig: {
      city: '',
      showForecast: true,
    },
    configSchema: [
      {
        key: 'city',
        label: '绑定城市',
        type: 'text',
        placeholder: '留空使用全局默认城市（如：上海、Tokyo）',
        defaultValue: '',
        description: '支持在桌面同时放置多个不同城市的独立天气卡片',
      },
      {
        key: 'showForecast',
        label: '显示多日预报',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  }),

  todo: makeEntry({
    type: 'todo',
    name: '待办清单',
    description: '轻量优先级任务管理，回车速记、一键勾选完成',
    category: 'productivity',
    iconName: 'CheckSquare',
    accentGradient: 'linear-gradient(135deg, #34d399 0%, #059669 100%)',
    defaultSize: '2x2',
    supportedSizes: ALL_FIVE_SIZES,
    allowMultiple: false,
    keywords: ['待办', '任务', '清单', 'todo', 'task', 'checklist'],
    defaultConfig: {
      title: '待办清单',
      hideCompleted: false,
      filterPriority: 'all',
    },
    configSchema: [
      {
        key: 'title',
        label: '卡片标题',
        type: 'text',
        defaultValue: '待办清单',
      },
      {
        key: 'filterPriority',
        label: '优先级筛选',
        type: 'select',
        defaultValue: 'all',
        options: [
          { label: '全部任务', value: 'all' },
          { label: '仅高优先级', value: 'high' },
          { label: '中/高优先级', value: 'medium' },
        ],
      },
      {
        key: 'hideCompleted',
        label: '自动隐藏已完成项',
        type: 'boolean',
        defaultValue: false,
      },
    ],
  }),

  notes: makeEntry({
    type: 'notes',
    name: '快捷便签',
    description: '支持 5 色主题切换与自动云同步的桌面灵感便签本',
    category: 'productivity',
    iconName: 'StickyNote',
    accentGradient: 'linear-gradient(135deg, #fbbf24 0%, #d97706 100%)',
    defaultSize: '2x2',
    supportedSizes: ALL_FIVE_SIZES,
    allowMultiple: true,
    keywords: ['便签', '笔记', '备忘录', '记事', 'notes', 'memo'],
    defaultConfig: {
      defaultTheme: 'amber',
      pinnedNoteId: '',
    },
    configSchema: [
      {
        key: 'defaultTheme',
        label: '默认便签配色',
        type: 'select',
        defaultValue: 'amber',
        options: [
          { label: '暖黄 (Amber)', value: 'amber' },
          { label: '天蓝 (Sky)', value: 'sky' },
          { label: '薄荷 (Emerald)', value: 'emerald' },
          { label: '樱粉 (Rose)', value: 'rose' },
          { label: '墨灰 (Slate)', value: 'slate' },
        ],
      },
    ],
  }),

  pomodoro: makeEntry({
    type: 'pomodoro',
    name: '番茄专注',
    description: '多标签页毫秒级同步计时、防后台漂移与每日专注统计',
    category: 'productivity',
    iconName: 'Timer',
    accentGradient: 'linear-gradient(135deg, #fb7185 0%, #e11d48 100%)',
    defaultSize: '2x2',
    supportedSizes: ALL_FIVE_SIZES,
    allowMultiple: false,
    keywords: ['番茄钟', '专注', '倒计时', '计时器', 'pomodoro', 'focus', 'timer'],
    defaultConfig: {
      showDailyCount: true,
      muted: false,
      showInTitle: true,
    },
    configSchema: [
      {
        key: 'showDailyCount',
        label: '显示今日完成番茄数',
        type: 'boolean',
        defaultValue: true,
      },
      {
        key: 'showInTitle',
        label: '在标签页标题显示倒计时',
        type: 'boolean',
        defaultValue: true,
        description: '专注或休息计时运行中，在浏览器标签页标题实时同步剩余时间',
      },
      {
        key: 'muted',
        label: '到点静音（仅视觉提醒）',
        type: 'boolean',
        defaultValue: false,
      },
    ],
  }),

  translate: makeEntry({
    type: 'translate',
    name: '快捷翻译',
    description: '多引擎即时互译（Google / DeepL / 百度 / MyMemory）',
    category: 'ai-tools',
    iconName: 'Languages',
    accentGradient: 'linear-gradient(135deg, #22d3ee 0%, #0284c7 100%)',
    defaultSize: '2x2',
    supportedSizes: ALL_FIVE_SIZES,
    allowMultiple: false,
    keywords: ['翻译', '英语', '词典', 'translate', 'dictionary'],
    defaultConfig: {
      provider: 'auto',
      targetLang: 'auto',
    },
    configSchema: [
      {
        key: 'provider',
        label: '首选翻译引擎',
        type: 'select',
        defaultValue: 'auto',
        options: [
          { label: '智能自动选择', value: 'auto' },
          { label: 'Google 翻译', value: 'google' },
          { label: 'DeepL', value: 'deepl' },
          { label: '百度翻译', value: 'baidu' },
          { label: 'MyMemory', value: 'mymemory' },
        ],
      },
      {
        key: 'targetLang',
        label: '默认目标语言',
        type: 'select',
        defaultValue: 'auto',
        options: [
          { label: '中英自动互译', value: 'auto' },
          { label: '简体中文 (zh)', value: 'zh' },
          { label: 'English (en)', value: 'en' },
          { label: '日本語 (ja)', value: 'ja' },
          { label: '한국어 (ko)', value: 'ko' },
        ],
      },
    ],
  }),

  ai: makeEntry({
    type: 'ai',
    name: 'AI 快捷助手',
    description: '桌面直达流式 AI 对话，支持 OpenAI / DeepSeek / Ollama',
    category: 'ai-tools',
    iconName: 'Sparkles',
    accentGradient: 'linear-gradient(135deg, #8b5cf6 0%, #4f46e5 100%)',
    defaultSize: '2x1',
    supportedSizes: ALL_FIVE_SIZES,
    allowMultiple: false,
    keywords: ['AI', 'ChatGPT', 'DeepSeek', '大模型', '问答', 'assistant'],
    defaultConfig: {
      title: 'AI 快捷助手',
      placeholder: '输入问题，回车对话...',
    },
    configSchema: [
      {
        key: 'title',
        label: '卡片标题',
        type: 'text',
        defaultValue: 'AI 快捷助手',
      },
      {
        key: 'placeholder',
        label: '输入框提示语',
        type: 'text',
        defaultValue: '输入问题，回车对话...',
      },
    ],
  }),

  clock: makeEntry({
    type: 'clock',
    name: '世界时钟',
    description: '支持多时区并排放置的数字/日期迷你时钟卡',
    category: 'lifestyle',
    iconName: 'Clock',
    accentGradient: 'linear-gradient(135deg, #64748b 0%, #0f172a 100%)',
    defaultSize: '2x1',
    supportedSizes: ALL_FIVE_SIZES,
    allowMultiple: true,
    keywords: ['时钟', '时间', '世界时钟', '时区', 'UTC', 'clock', 'timezone'],
    defaultConfig: {
      label: '本地时间',
      timezone: 'local',
      format24h: true,
      showSeconds: false,
    },
    configSchema: [
      {
        key: 'label',
        label: '城市 / 时区标签',
        type: 'text',
        placeholder: '例如：东京 / 纽约 / UTC',
        defaultValue: '本地时间',
      },
      {
        key: 'timezone',
        label: '时区选择',
        type: 'select',
        defaultValue: 'local',
        options: [
          { label: '跟随本机时区', value: 'local' },
          { label: 'UTC 标准时间', value: 'UTC' },
          { label: '北京 / 上海 (UTC+8)', value: 'Asia/Shanghai' },
          { label: '东京 (UTC+9)', value: 'Asia/Tokyo' },
          { label: '新加坡 (UTC+8)', value: 'Asia/Singapore' },
          { label: '伦敦 (Europe/London)', value: 'Europe/London' },
          { label: '巴黎 / 柏林 (Europe/Paris)', value: 'Europe/Paris' },
          { label: '纽约 (America/New_York)', value: 'America/New_York' },
          { label: '洛杉矶 / 硅谷 (America/Los_Angeles)', value: 'America/Los_Angeles' },
          { label: '悉尼 (Australia/Sydney)', value: 'Australia/Sydney' },
        ],
      },
      {
        key: 'format24h',
        label: '24 小时制',
        type: 'boolean',
        defaultValue: true,
      },
      {
        key: 'showSeconds',
        label: '显示秒数',
        type: 'boolean',
        defaultValue: false,
      },
    ],
  }),

  countdown: makeEntry({
    type: 'countdown',
    name: '倒数纪念日',
    description: '追踪重要截止日、考试、假期与周年纪念日，支持多卡片',
    category: 'lifestyle',
    iconName: 'CalendarClock',
    accentGradient: 'linear-gradient(135deg, #f97316 0%, #db2777 100%)',
    defaultSize: '2x1',
    supportedSizes: ALL_FIVE_SIZES,
    allowMultiple: true,
    keywords: ['倒数日', '纪念日', '倒计时', '生日', '假期', '截止日', 'countdown', 'days'],
    defaultConfig: {
      title: '新年倒计时',
      targetDate: getDefaultNextMilestoneDate(),
      repeatYearly: false,
      accentColor: '#0ea5e9',
    },
    configSchema: [
      {
        key: 'title',
        label: '事件名称',
        type: 'text',
        placeholder: '例如：考研 / 发版日 / 结婚纪念日',
        defaultValue: '新年倒计时',
      },
      {
        key: 'targetDate',
        label: '目标日期',
        type: 'date',
        defaultValue: getDefaultNextMilestoneDate(),
      },
      {
        key: 'repeatYearly',
        label: '每年自动循环（适合生日/节日）',
        type: 'boolean',
        defaultValue: false,
      },
      {
        key: 'accentColor',
        label: '主题强调色',
        type: 'color',
        defaultValue: '#0ea5e9',
      },
    ],
  }),

  hotlist: makeEntry({
    type: 'hotlist',
    name: '全网热榜',
    description: '聚合 GitHub / HN / V2EX / B站 / 掘金 / 少数派 / 微博 / 知乎实时热榜',
    category: 'information',
    iconName: 'Flame',
    accentGradient: 'linear-gradient(135deg, #ef4444 0%, #f59e0b 100%)',
    defaultSize: '2x2',
    supportedSizes: ALL_FIVE_SIZES,
    allowMultiple: true,
    keywords: [
      '热榜',
      '热搜',
      '资讯',
      '新闻',
      'GitHub',
      'HackerNews',
      'V2EX',
      '知乎',
      '微博',
      'B站',
      '掘金',
      '少数派',
      'hotlist',
      'trending',
    ],
    defaultConfig: {
      source: 'github',
      enabledSources: ['github', 'hackernews', 'v2ex', 'juejin', 'sspai'],
      limit: 12,
      openInIframe: false,
    },
    configSchema: [
      {
        key: 'source',
        label: '默认主榜单',
        type: 'select',
        defaultValue: 'github',
        options: HOT_SOURCE_OPTIONS,
      },
      {
        key: 'enabledSources',
        label: '快捷切换数据源',
        type: 'multiselect',
        defaultValue: ['github', 'hackernews', 'v2ex', 'juejin', 'sspai'],
        options: HOT_SOURCE_OPTIONS,
      },
      {
        key: 'limit',
        label: '展示条数',
        type: 'number',
        min: 5,
        max: 30,
        step: 1,
        defaultValue: 12,
      },
    ],
  }),

  quotes: makeEntry({
    type: 'quotes',
    name: '每日一言',
    description: '精选诗词、文学、哲学与经典语录，离线亦可优雅展示',
    category: 'lifestyle',
    iconName: 'Quote',
    accentGradient: 'linear-gradient(135deg, #6366f1 0%, #a855f7 100%)',
    defaultSize: '2x1',
    supportedSizes: ALL_FIVE_SIZES,
    allowMultiple: true,
    keywords: ['一言', '名言', '诗词', '语录', '格言', 'quote', 'hitokoto'],
    defaultConfig: {
      category: '',
      showAuthor: true,
      autoRefreshMinutes: 30,
    },
    configSchema: [
      {
        key: 'category',
        label: '语录分类',
        type: 'select',
        defaultValue: '',
        options: [
          { label: '综合精选', value: '' },
          { label: '古典诗词', value: 'i' },
          { label: '文学小说', value: 'd' },
          { label: '哲学思考', value: 'k' },
          { label: '影视动画', value: 'a' },
          { label: '音乐热评', value: 'j' },
        ],
      },
      {
        key: 'showAuthor',
        label: '显示出处与作者',
        type: 'boolean',
        defaultValue: true,
      },
      {
        key: 'autoRefreshMinutes',
        label: '自动轮换间隔 (分钟，0 为不自动轮换)',
        type: 'number',
        min: 0,
        max: 240,
        step: 5,
        defaultValue: 30,
      },
    ],
  }),
};

export const WIDGET_LIST: readonly WidgetRegistryEntry[] = Object.values(WIDGET_REGISTRY);

export function getWidgetRegistryEntry(type?: WidgetType | null): WidgetRegistryEntry | undefined {
  if (!type) return undefined;
  return WIDGET_REGISTRY[type];
}

export function createWidgetDesktopItem(
  type: WidgetType,
  overrides?: Partial<DesktopItem>,
): DesktopItem {
  return WIDGET_REGISTRY[type].createDesktopItem(overrides);
}

export function resolveWidgetConfigWithDefaults<K extends WidgetType>(
  type: K,
  config?: Record<string, unknown>,
): WidgetConfigMap[K] {
  return {
    ...WIDGET_REGISTRY[type].defaultConfig,
    ...(config ?? {}),
  } as WidgetConfigMap[K];
}

export function resolveDesktopWidgetConfig<K extends WidgetType>(
  item: DesktopItem | null | undefined,
  type: K,
): WidgetConfigMap[K] {
  return resolveWidgetConfigWithDefaults(type, getTypedWidgetConfig(item, type));
}
