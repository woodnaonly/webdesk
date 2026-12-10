import type { HotSourceId, WidgetType } from '../types/index.ts';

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

export function getDefaultNextMilestoneDate(): string {
  const now = new Date();
  return `${now.getFullYear() + 1}-01-01`;
}

export const WIDGET_CONFIG_SCHEMAS: Record<WidgetType, readonly ConfigFieldSchema[]> = {
  weather: [
    {
      key: 'city',
      label: '绑定城市',
      type: 'text',
      placeholder: '留空使用全局默认城市（如：上海、Tokyo）',
      defaultValue: '',
      description: '支持在桌面同时放置多个不同城市的独立天气卡片',
    },
    {
      key: 'cityAlias',
      label: '自定义显示别名',
      type: 'text',
      placeholder: '留空显示城市原名（如：公司 / 家）',
      defaultValue: '',
    },
    {
      key: 'unit',
      label: '温度单位',
      type: 'select',
      defaultValue: 'C',
      options: [
        { label: '摄氏度 (°C)', value: 'C' },
        { label: '华氏度 (°F)', value: 'F' },
      ],
    },
    {
      key: 'windUnit',
      label: '风速单位',
      type: 'select',
      defaultValue: 'kmh',
      options: [
        { label: 'km/h', value: 'kmh' },
        { label: 'm/s', value: 'ms' },
        { label: '蒲福风级', value: 'beaufort' },
        { label: 'mph', value: 'mph' },
      ],
    },
    {
      key: 'showDecimalTemp',
      label: '温度显示小数点',
      type: 'boolean',
      defaultValue: false,
    },
    {
      key: 'timeFormat',
      label: '时间制式',
      type: 'select',
      defaultValue: 'auto',
      options: [
        { label: '跟随全局', value: 'auto' },
        { label: '24 小时制', value: '24h' },
        { label: '12 小时制', value: '12h' },
      ],
    },
    {
      key: 'forecastMode',
      label: '预报视图模式',
      type: 'select',
      defaultValue: 'daily',
      options: [
        { label: '多日预报', value: 'daily' },
        { label: '24h 逐时', value: 'hourly' },
        { label: '关闭预报', value: 'off' },
      ],
    },
    {
      key: 'forecastDays',
      label: '多日预报天数',
      type: 'select',
      defaultValue: 4,
      options: [
        { label: '3 天', value: 3 },
        { label: '4 天', value: 4 },
        { label: '5 天', value: 5 },
      ],
    },
    {
      key: 'showForecast',
      label: '显示多日预报',
      type: 'boolean',
      defaultValue: true,
    },
    {
      key: 'showPrecipProb',
      label: '显示降水概率',
      type: 'boolean',
      defaultValue: true,
    },
    {
      key: 'metrics',
      label: '实时气象指标',
      type: 'multiselect',
      defaultValue: ['feelsLike', 'humidity', 'wind', 'aqi'],
      options: [
        { label: '体感温度', value: 'feelsLike' },
        { label: '相对湿度', value: 'humidity' },
        { label: '风速', value: 'wind' },
        { label: '风向', value: 'windDirection' },
        { label: '空气质量 AQI', value: 'aqi' },
        { label: '紫外线 UV', value: 'uv' },
        { label: '日出日落', value: 'sun' },
        { label: '气压', value: 'pressure' },
        { label: '能见度', value: 'visibility' },
        { label: '当前降水', value: 'precipitation' },
        { label: '今日温差', value: 'tempRange' },
        { label: '更新时间', value: 'updatedAt' },
      ],
    },
    {
      key: 'visualTheme',
      label: '天气视觉主题',
      type: 'select',
      defaultValue: 'dynamic',
      options: [
        { label: '动态天气', value: 'dynamic' },
        { label: '通透毛玻璃', value: 'glass' },
        { label: '深色仪表盘', value: 'dark' },
      ],
    },
    {
      key: 'dayNightAware',
      label: '昼夜图标与夜空配色',
      type: 'boolean',
      defaultValue: true,
    },
    {
      key: 'animatedEffects',
      label: '天气氛围微动效',
      type: 'boolean',
      defaultValue: true,
    },
    {
      key: 'showRefreshButton',
      label: '显示卡片刷新按钮',
      type: 'boolean',
      defaultValue: true,
    },
    {
      key: 'refreshIntervalMinutes',
      label: '自动刷新间隔',
      type: 'select',
      defaultValue: 30,
      options: [
        { label: '仅手动刷新', value: 0 },
        { label: '每 15 分钟', value: 15 },
        { label: '每 30 分钟', value: 30 },
        { label: '每 60 分钟', value: 60 },
      ],
    },
    {
      key: 'clickAction',
      label: '点击卡片行为',
      type: 'select',
      defaultValue: 'popover',
      options: [
        { label: '打开详情弹窗', value: 'popover' },
        { label: '立即刷新数据', value: 'refresh' },
        { label: '跳转外部天气', value: 'external' },
        { label: '仅展示不交互', value: 'none' },
      ],
    },
    {
      key: 'alertEnabled',
      label: '恶劣天气与异常提醒',
      type: 'boolean',
      defaultValue: true,
    },
  ],

  todo: [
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
        { label: '低优先级', value: 'low' },
      ],
    },
    {
      key: 'hideCompleted',
      label: '自动隐藏已完成项',
      type: 'boolean',
      defaultValue: false,
    },
  ],

  notes: [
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

  pomodoro: [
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
    {
      key: 'autoStartNext',
      label: '自动开始下一阶段',
      type: 'boolean',
      defaultValue: false,
      description: '当前专注或休息倒计时结束后自动开启下一阶段计时',
    },
    {
      key: 'notifyDesktop',
      label: '后台浏览器通知',
      type: 'boolean',
      defaultValue: false,
      description: '标签页处于后台时，到点自动推送系统桌面通知提醒',
    },
  ],

  translate: [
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

  clock: [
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

  countdown: [
    {
      key: 'title',
      label: '事件名称',
      type: 'text',
      placeholder: '例如：考研 / 发版日 / 结婚纪念日',
      defaultValue: '新年倒计时',
    },
    {
      key: 'mode',
      label: '计时模式',
      type: 'select',
      defaultValue: 'countdown',
      options: [
        { label: '倒计时', value: 'countdown' },
        { label: '纪念日正计时', value: 'anniversary' },
      ],
      description: '倒计时显示剩余天数；纪念日模式显示已过去天数与周年数',
    },
    {
      key: 'targetDate',
      label: '目标日期',
      type: 'date',
      defaultValue: getDefaultNextMilestoneDate(),
    },
    {
      key: 'isLunar',
      label: '农历日期模式',
      type: 'boolean',
      defaultValue: false,
      description: '按农历月日计算目标日期（适合春节、端午、中秋与农历生日）',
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

  hotlist: [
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
    {
      key: 'openInIframe',
      label: '站内弹窗预览打开',
      type: 'boolean',
      defaultValue: false,
      description: '点击热榜条目时优先在站内 Iframe 弹窗中预览网页',
    },
    {
      key: 'rssUrl',
      label: '自定义 RSS/Atom 订阅地址',
      type: 'text',
      placeholder: 'https://example.com/feed.xml',
      defaultValue: '',
      description: '填写公网 RSS/Atom 地址后，可直接在热榜卡片中阅读自定义订阅源',
    },
    {
      key: 'rssTitle',
      label: '自定义订阅名称',
      type: 'text',
      placeholder: '留空将自动使用订阅源标题',
      defaultValue: '',
    },
  ],

  quotes: [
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
};

export function getWidgetConfigSchema(type: WidgetType): readonly ConfigFieldSchema[] {
  return WIDGET_CONFIG_SCHEMAS[type];
}
