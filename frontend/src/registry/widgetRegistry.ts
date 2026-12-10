import {
  getTypedWidgetConfig,
  type DesktopItem,
  type ItemSize,
  type WidgetConfigMap,
  type WidgetType,
} from '../types/index.ts';
import { createId } from '../utils/layout.ts';
import type {
  ConfigFieldOption,
  ConfigFieldSchema,
  ConfigFieldType,
  HOT_SOURCE_OPTIONS as HotSourceOptionsType,
  SHELL_CONFIG_SCHEMA as ShellConfigSchemaType,
  WIDGET_CONFIG_SCHEMAS as WidgetConfigSchemasType,
  getWidgetConfigSchema as GetWidgetConfigSchemaType,
} from './widgetConfigSchemas.ts';

export type { ConfigFieldOption, ConfigFieldSchema, ConfigFieldType };

export interface WidgetConfigSchemaBundle {
  HOT_SOURCE_OPTIONS: typeof HotSourceOptionsType;
  SHELL_CONFIG_SCHEMA: typeof ShellConfigSchemaType;
  WIDGET_CONFIG_SCHEMAS: typeof WidgetConfigSchemasType;
  getWidgetConfigSchema: typeof GetWidgetConfigSchemaType;
}

const EMPTY_CONFIG_SCHEMA: readonly ConfigFieldSchema[] = [];
let cachedSchemaBundle: WidgetConfigSchemaBundle | null = null;
let pendingSchemaBundlePromise: Promise<WidgetConfigSchemaBundle> | null = null;

function getDefaultNextMilestoneDate(): string {
  const now = new Date();
  return `${now.getFullYear() + 1}-01-01`;
}

/**
 * True dynamic on-demand loader for widget config schemas (`./widgetConfigSchemas.ts`).
 * Keeps heavy form field metadata out of the cold-boot entry chunk until an editor/modal needs it.
 */
export async function loadWidgetConfigSchemasAsync(): Promise<WidgetConfigSchemaBundle> {
  if (cachedSchemaBundle) {
    return cachedSchemaBundle;
  }
  if (!pendingSchemaBundlePromise) {
    pendingSchemaBundlePromise = import('./widgetConfigSchemas.ts')
      .then((mod) => {
        const bundle: WidgetConfigSchemaBundle = {
          HOT_SOURCE_OPTIONS: mod.HOT_SOURCE_OPTIONS,
          SHELL_CONFIG_SCHEMA: mod.SHELL_CONFIG_SCHEMA,
          WIDGET_CONFIG_SCHEMAS: mod.WIDGET_CONFIG_SCHEMAS,
          getWidgetConfigSchema: mod.getWidgetConfigSchema,
        };
        cachedSchemaBundle = bundle;
        return bundle;
      })
      .catch((err) => {
        pendingSchemaBundlePromise = null;
        throw err;
      });
  }
  return pendingSchemaBundlePromise;
}

export type WidgetCategory = 'productivity' | 'information' | 'lifestyle' | 'tools';

export const WIDGET_CATEGORY_LABELS: Record<WidgetCategory, string> = {
  productivity: '效率与专注',
  information: '资讯与热榜',
  lifestyle: '时间与生活',
  tools: '实用工具',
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

const ALL_FIVE_SIZES: readonly ItemSize[] = ['1x1', '2x1', '1x2', '2x2', '4x2'];

function makeEntry(
  spec: Omit<WidgetRegistryEntry, 'createDesktopItem' | 'configSchema'>,
): WidgetRegistryEntry {
  return {
    ...spec,
    get configSchema() {
      if (cachedSchemaBundle) {
        return cachedSchemaBundle.WIDGET_CONFIG_SCHEMAS[spec.type];
      }
      void loadWidgetConfigSchemasAsync();
      return EMPTY_CONFIG_SCHEMA;
    },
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
      cityAlias: '',
      unit: 'C',
      windUnit: 'kmh',
      showDecimalTemp: false,
      timeFormat: 'auto',
      showForecast: true,
      forecastMode: 'daily',
      forecastDays: 4,
      showPrecipProb: true,
      metrics: ['feelsLike', 'humidity', 'wind', 'aqi'],
      visualTheme: 'dynamic',
      dayNightAware: true,
      animatedEffects: true,
      showRefreshButton: true,
      refreshIntervalMinutes: 30,
      clickAction: 'popover',
      externalProvider: 'windy',
      externalUrl: '',
      alertEnabled: true,
      alertPrecipThreshold: 60,
      alertAqiThreshold: 100,
      alertHighTemp: 35,
      alertLowTemp: 0,
    },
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
  }),

  translate: makeEntry({
    type: 'translate',
    name: '快捷翻译',
    description: '多引擎即时互译（Google / DeepL / 百度 / MyMemory）',
    category: 'tools',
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
