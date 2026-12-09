import type { HotlistSource, WidgetType } from '@webdesk/shared';

export type TranslateEngine = 'google' | 'mymemory' | 'baidu' | 'deepl';

export type TranslateProvider = 'auto' | TranslateEngine;

export type HotSourceId = HotlistSource;

export type NoteThemeId = 'amber' | 'sky' | 'emerald' | 'rose' | 'slate';

export interface WeatherWidgetConfig {
  city?: string;
  lat?: number;
  lon?: number;
  unit?: 'C' | 'F';
  showForecast?: boolean;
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
}

export interface WeatherDailyItem {
  date: string;
  tempMax: number;
  tempMin: number;
  weatherCode: number;
  conditionText: string;
  sunrise?: string;
  sunset?: string;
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
  weatherCode: number;
  conditionText: string;
  icon: string;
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

export interface QuoteResponse {
  text: string;
  from?: string | null;
  author?: string | null;
}
