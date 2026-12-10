import type { HotlistSource, WidgetType } from '../constants.ts';

export type TranslateEngine = 'google' | 'mymemory' | 'baidu' | 'deepl';

export type TranslateProvider = 'auto' | TranslateEngine;

export type HotSourceId = HotlistSource;

export type NoteThemeId = 'amber' | 'sky' | 'emerald' | 'rose' | 'slate';

export type WeatherWindUnit = 'kmh' | 'ms' | 'mph' | 'beaufort';

export type WeatherTimeFormat = 'auto' | '24h' | '12h';

export type WeatherForecastMode = 'daily' | 'hourly' | 'off';

export type WeatherVisualTheme = 'dynamic' | 'glass' | 'dark';

export type WeatherClickAction = 'popover' | 'refresh' | 'external' | 'none';

export type WeatherExternalProvider =
  | 'bing'
  | 'baidu'
  | 'cma'
  | 'windy'
  | 'msn'
  | 'accuweather'
  | 'custom';

export type WeatherMetricKey =
  | 'feelsLike'
  | 'humidity'
  | 'wind'
  | 'windDirection'
  | 'aqi'
  | 'uv'
  | 'sun'
  | 'pressure'
  | 'visibility'
  | 'precipitation'
  | 'tempRange'
  | 'updatedAt';

export interface WeatherWidgetConfig {
  city?: string;
  cityAlias?: string;
  lat?: number;
  lon?: number;
  unit?: 'C' | 'F';
  windUnit?: WeatherWindUnit;
  showDecimalTemp?: boolean;
  timeFormat?: WeatherTimeFormat;
  showForecast?: boolean;
  forecastMode?: WeatherForecastMode;
  forecastDays?: 3 | 4 | 5;
  showPrecipProb?: boolean;
  metrics?: WeatherMetricKey[];
  visualTheme?: WeatherVisualTheme;
  dayNightAware?: boolean;
  animatedEffects?: boolean;
  showRefreshButton?: boolean;
  refreshIntervalMinutes?: 0 | 15 | 30 | 60;
  clickAction?: WeatherClickAction;
  externalProvider?: WeatherExternalProvider;
  externalUrl?: string;
  alertEnabled?: boolean;
  alertPrecipThreshold?: number;
  alertAqiThreshold?: number;
  alertHighTemp?: number;
  alertLowTemp?: number;
}

export interface TodoWidgetConfig {
  title?: string;
  hideCompleted?: boolean;
  filterPriority?: 'all' | 'high' | 'medium' | 'low';
}

export interface NotesWidgetConfig {
  defaultTheme?: NoteThemeId;
  pinnedNoteId?: string;
}

export interface PomodoroWidgetConfig {
  showDailyCount?: boolean;
  muted?: boolean;
  showInTitle?: boolean;
  showTitle?: boolean;
}

export interface TranslateWidgetConfig {
  provider?: TranslateProvider;
  targetLang?: string;
}

export interface ClockWidgetConfig {
  label?: string;
  timezone?: string;
  format24h?: boolean;
  showSeconds?: boolean;
  dialStyle?: 'digital' | 'analog';
}

export interface CountdownWidgetConfig {
  title?: string;
  targetDate?: string;
  repeatYearly?: boolean;
  isLunar?: boolean;
  mode?: 'countdown' | 'anniversary';
  accentColor?: string;
}

export interface HotlistWidgetConfig {
  source?: HotSourceId;
  enabledSources?: HotSourceId[];
  sources?: HotSourceId[];
  limit?: number;
  openInIframe?: boolean;
  rssUrl?: string;
  rssTitle?: string;
}

export interface QuotesWidgetConfig {
  category?: string;
  showAuthor?: boolean;
  autoRefreshMinutes?: number;
}

export interface WidgetConfigMap {
  weather: WeatherWidgetConfig;
  todo: TodoWidgetConfig;
  notes: NotesWidgetConfig;
  pomodoro: PomodoroWidgetConfig;
  translate: TranslateWidgetConfig;
  clock: ClockWidgetConfig;
  countdown: CountdownWidgetConfig;
  hotlist: HotlistWidgetConfig;
  quotes: QuotesWidgetConfig;
}

export type AnyWidgetConfig = WidgetConfigMap[WidgetType];

export interface TodoItem {
  id: string;
  text: string;
  done: boolean;
  priority?: 'low' | 'medium' | 'high';
  /** Optional due date in `YYYY-MM-DD` format */
  dueDate?: string;
  createdAt: string;
}

export interface NoteItem {
  id: string;
  title: string;
  content: string;
  color?: string;
  theme?: NoteThemeId;
  updatedAt: string;
}

export interface PomodoroState {
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  completedCount: number;
  dailyHistory?: Record<string, number>;
  boundTodoId?: string;
  autoStartNext?: boolean;
  notifyDesktop?: boolean;
}

export interface ExtensionProfile {
  id: string;
  name: string;
  enabledIds: string[];
  disabledIds: string[];
  updatedAt?: string;
}

export interface WeatherCoords {
  lat: number;
  lon: number;
}

export interface WidgetData {
  todos: TodoItem[];
  notes: NoteItem[];
  weatherCity: string;
  weatherCoords?: WeatherCoords;
  pomodoro: PomodoroState;
  extensionProfiles?: ExtensionProfile[];
}

export interface WeatherHourlyItem {
  time: string;
  temperature: number;
  weatherCode: number;
  precipProb?: number;
}

export interface WeatherDailyItem {
  date: string;
  tempMax: number;
  tempMin: number;
  weatherCode: number;
  conditionText: string;
  sunrise?: string;
  sunset?: string;
  precipProb?: number;
  uvIndexMax?: number;
}

export interface WeatherCityCandidate {
  name: string;
  admin1?: string | null;
  country: string;
  lat: number;
  lon: number;
}

export interface WeatherCitiesResponse {
  items: WeatherCityCandidate[];
}

export interface WeatherResponse {
  city: string;
  country: string;
  lat: number;
  lon: number;
  temperature: number;
  feelsLike: number;
  humidity: number;
  windSpeed: number;
  windDirection?: number;
  pressure?: number;
  visibility?: number;
  precipitation?: number;
  isDay?: boolean;
  weatherCode: number;
  conditionText: string;
  icon: string;
  uvIndex?: number;
  aqi?: number;
  aqiLabel?: string;
  hourly?: WeatherHourlyItem[];
  daily: WeatherDailyItem[];
  updatedAt: string;
  isFallback: boolean;
}

export interface HotListItem {
  id: string;
  title: string;
  url: string;
  hot?: string | number;
  desc?: string;
}

export interface HotListResponse {
  source: HotSourceId;
  sourceName: string;
  updatedAt: string;
  items: HotListItem[];
}

export interface RssFeedItem {
  id: string;
  title: string;
  url: string;
  publishedAt?: string;
  desc?: string;
}

export interface RssFeedResponse {
  feedUrl: string;
  title: string;
  updatedAt: string;
  items: RssFeedItem[];
}

export interface QuoteResponse {
  text: string;
  from?: string | null;
  author?: string | null;
}
