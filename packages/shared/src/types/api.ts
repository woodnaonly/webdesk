import type { BackupSource, ShareTtl } from '../constants.ts';
import type {
  DesktopConfig,
  DesktopPage,
  DockItem,
  SearchEngine,
  UserSettings,
  WallpaperType,
} from './desktop.ts';
import type { TranslateProvider, WidgetData } from './widgets.ts';

export interface HealthData {
  status: string;
  version: string;
  time: string;
  dbWritable?: boolean;
  uploadDirWritable?: boolean;
}

// Config Sync & Cloud Backup API Types
export interface ConfigVersionResponse {
  version: number;
  updatedAt: string;
}

export interface UserConfigResponse {
  config: DesktopConfig;
  version: number;
  isDefault: boolean;
  updatedAt: string;
}

export interface SaveConfigRequest {
  config: DesktopConfig;
  expectedVersion?: number;
}

export interface SaveConfigResponse {
  version: number;
  updatedAt: string;
}

export interface ResetConfigResponse {
  config: DesktopConfig;
  version: number;
  updatedAt: string;
}

export interface BackupRecord {
  id: string;
  note: string;
  source: BackupSource;
  sizeBytes: number;
  createdAt: string;
  configVersion?: number;
}

export interface BackupListResponse {
  items: BackupRecord[];
}

export interface BackupDetailResponse extends BackupRecord {
  config: DesktopConfig;
}

export interface CreateBackupRequest {
  note?: string;
  source?: 'manual' | 'auto';
  config?: DesktopConfig | null;
}

export interface LatestBackupTimeResponse {
  latestBackupAt: string | null;
  totalBackups: number;
}

// Navigation Directory & Presets
export interface DirectoryCategory {
  id: string;
  name: string;
  icon?: string;
  sortOrder: number;
  roles?: RoleCategory[];
}

export interface RoleCategory {
  id: string;
  name: string;
  sortOrder: number;
}

export interface DirectoryCategoriesResponse {
  categories: DirectoryCategory[];
  roles: RoleCategory[];
}

export interface DirectoryLink {
  id: string;
  name: string;
  url: string;
  description: string;
  categoryId: string;
  roleTag?: string | null;
  icon?: string | null;
  bgColor?: string | null;
  iconText?: string | null;
  sortOrder?: number;
}

export interface DirectoryLinksResponse {
  items: DirectoryLink[];
  total: number;
  page: number;
  limit: number;
}

export interface DirectoryPresetsResponse {
  defaultDesktopPages: DesktopPage[];
  defaultDock: DockItem[];
  searchEngines: SearchEngine[];
  defaultSettings: UserSettings;
  defaultWidgetData: WidgetData;
}

export interface FetchIconResponse {
  url: string;
  domain: string;
  title: string;
  icon: string;
  fallbackColor: string;
  iconText: string;
  fetched: boolean;
  themeColor?: string | null;
  description?: string | null;
}

export interface CheckEmbedResponse {
  embeddable: boolean;
  reason?: string;
}

// Search & Translate Proxy
export interface SearchEnginesResponse {
  engines: SearchEngine[];
}

export interface SearchSuggestResponse {
  query: string;
  engine: string;
  suggestions: string[];
}

export interface TranslateRequest {
  text: string;
  from?: string;
  to?: string;
  provider?: TranslateProvider;
}

export interface TranslateExternalLinks {
  baidu: string;
  google: string;
  deepl: string;
  youdao: string;
}

export interface TranslateDictEntry {
  pos: string;
  terms: string[];
}

export interface TranslateResponse {
  text: string;
  translatedText: string;
  detectedLang: string;
  targetLang: string;
  provider: string;
  fallbackUsed: boolean;
  externalLinks: TranslateExternalLinks;
  phonetic?: string | null;
  definitions?: TranslateDictEntry[];
}

// Wallpapers & File Uploads
export interface WallpaperCategory {
  id: string;
  name: string;
  sortOrder: number;
}

export interface WallpaperCategoriesResponse {
  categories: WallpaperCategory[];
}

export interface WallpaperItem {
  id: string;
  category: string;
  type: 'image' | 'solid' | 'gradient';
  title: string;
  url: string;
  thumbnail?: string | null;
  fallbackColor?: string | null;
  copyright?: string | null;
  sortOrder?: number;
}

export interface WallpaperListResponse {
  category: string;
  items: WallpaperItem[];
}

export interface WallpaperFavorite {
  id: string;
  wallpaperId?: string | null;
  type: WallpaperType;
  url: string;
  thumbnail?: string | null;
  title: string;
  createdAt: string;
}

export interface WallpaperFavoritesResponse {
  items: WallpaperFavorite[];
  total?: number;
  limit?: number;
  offset?: number;
  hasMore?: boolean;
}

export interface AddWallpaperFavoriteRequest {
  wallpaperId?: string | null;
  type: WallpaperType;
  url: string;
  thumbnail?: string | null;
  title?: string;
}

export type UploadPurpose = 'wallpaper' | 'icon' | 'avatar';

export interface UploadResponse {
  id: string;
  url: string;
  filename: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  purpose: UploadPurpose;
}

export interface UploadedAssetItem {
  id: string;
  url: string;
  filename: string;
  originalName?: string;
  mimeType: string;
  sizeBytes: number;
  purpose: UploadPurpose;
  createdAt: string;
}

export interface UploadListResponse {
  items: UploadedAssetItem[];
  usedBytes: number;
  quotaBytes: number;
  total?: number;
  limit?: number;
  offset?: number;
  maxFiles?: number;
}

// Presets JSON Shape (docs/presets.json)
export interface PresetsFile {
  searchEngines: SearchEngine[];
  categories: DirectoryCategory[];
  roles: RoleCategory[];
  directoryLinks: DirectoryLink[];
  defaultDesktopPages: DesktopPage[];
  defaultDock: DockItem[];
  defaultSettings: UserSettings;
  defaultWidgetData: WidgetData;
  solidWallpapers: WallpaperItem[];
  curatedWallpapers: WallpaperItem[];
}

// Short-Code Desktop Share
export type ShareScope = 'full' | 'page' | 'theme';

export interface CreateShareRequest {
  config: DesktopConfig;
  ttl?: ShareTtl;
  includeNotesTodos?: boolean;
  title?: string;
  scope?: ShareScope;
}

export interface CreateShareResponse {
  code: string;
  expiresAt: string;
  ttl: string;
  title?: string | null;
  scope?: ShareScope;
}

export type ShareDesktopResponse = CreateShareResponse;

export interface GetShareResponse {
  code: string;
  config: DesktopConfig;
  expiresAt: string;
  title?: string | null;
  scope?: ShareScope;
  isOwner?: boolean;
}

export interface UserShareSummary {
  code: string;
  title?: string | null;
  scope: ShareScope;
  expiresAt: string;
  createdAt: string;
}

export interface UserSharesListResponse {
  items: UserShareSummary[];
}
