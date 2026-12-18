import type {
  AddWallpaperFavoriteRequest,
  AuthPolicyResponse,
  AuthResponse,
  BackupDetailResponse,
  BackupListResponse,
  BackupRecord,
  CheckEmbedResponse,
  ConfigVersionResponse,
  CreateBackupRequest,
  CreateShareRequest,
  CreateShareResponse,
  DirectoryCategoriesResponse,
  DirectoryLinksResponse,
  DirectoryPresetsResponse,
  FetchIconResponse,
  GetShareResponse,
  HealthData,
  HotListResponse,
  HotSourceId,
  LatestBackupTimeResponse,
  LoginRequest,
  QuoteResponse,
  RegisterRequest,
  ResetConfigResponse,
  RevokeOtherSessionsResponse,
  RssFeedResponse,
  SaveConfigRequest,
  SaveConfigResponse,
  SearchEnginesResponse,
  SearchSuggestResponse,
  TranslateRequest,
  TranslateResponse,
  UpdatePasswordRequest,
  UpdateProfileRequest,
  UploadListResponse,
  UploadPurpose,
  UploadResponse,
  UserConfigResponse,
  UserProfile,
  UserSessionsResponse,
  UserSharesListResponse,
  WallpaperCategoriesResponse,
  WallpaperFavorite,
  WallpaperFavoritesResponse,
  WallpaperListResponse,
  WeatherCitiesResponse,
  WeatherResponse,
} from '../types/index.ts';
import { apiRequest, apiUpload } from './client.ts';

export interface ApiCallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  dedupe?: boolean;
  onResponseHeaders?: (headers: Headers) => void;
}

// ============================================================================
// Health
// ============================================================================

export const healthApi = {
  check: (options?: ApiCallOptions) =>
    apiRequest<HealthData>('/health', {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
      dedupe: options?.dedupe,
    }),
};

// ============================================================================
// Auth & User
// ============================================================================

export const authApi = {
  getPolicy: (options?: ApiCallOptions) =>
    apiRequest<AuthPolicyResponse>('/auth/policy', {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
  register: (req: RegisterRequest) =>
    apiRequest<AuthResponse>('/auth/register', { method: 'POST', body: req }),
  login: (req: LoginRequest) =>
    apiRequest<AuthResponse>('/auth/login', { method: 'POST', body: req }),
  refresh: (options?: ApiCallOptions) =>
    apiRequest<AuthResponse>('/auth/refresh', {
      method: 'POST',
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
      onResponseHeaders: options?.onResponseHeaders,
    }),
  logout: () => apiRequest<{ loggedOut: boolean }>('/auth/logout', { method: 'POST' }),
  me: (options?: ApiCallOptions) =>
    apiRequest<UserProfile>('/user/me', {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
      onResponseHeaders: options?.onResponseHeaders,
    }),
  updateProfile: (req: UpdateProfileRequest) =>
    apiRequest<UserProfile>('/user/profile', { method: 'PUT', body: req }),
  updatePassword: (req: UpdatePasswordRequest) =>
    apiRequest<{ updated: boolean }>('/user/password', { method: 'PUT', body: req }),
  deleteAccount: (currentPassword: string) =>
    apiRequest<{ deleted: boolean }>('/user/me', {
      method: 'DELETE',
      body: { currentPassword },
    }),
  getSessions: (options?: ApiCallOptions) =>
    apiRequest<UserSessionsResponse>('/auth/sessions', {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
  revokeSession: (id: string) =>
    apiRequest<{ revoked?: boolean; deleted?: boolean; id?: string }>(
      `/auth/sessions/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),
  revokeOtherSessions: () =>
    apiRequest<RevokeOtherSessionsResponse>('/auth/sessions/revoke-others', {
      method: 'POST',
    }),
};

// ============================================================================
// Desktop Config & Cloud Sync
// ============================================================================

export const configApi = {
  get: (options?: ApiCallOptions) =>
    apiRequest<UserConfigResponse>('/config', {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
  getVersion: (options?: ApiCallOptions) =>
    apiRequest<ConfigVersionResponse>('/config/version', {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
  getBackupDetail: (id: string, options?: ApiCallOptions) =>
    apiRequest<BackupDetailResponse>(`/backups/${encodeURIComponent(id)}`, {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
  save: (req: SaveConfigRequest) =>
    apiRequest<SaveConfigResponse>('/config', { method: 'PUT', body: req }),
  resetSettings: () =>
    apiRequest<ResetConfigResponse>('/config/reset-settings', { method: 'POST' }),
  resetIcons: () => apiRequest<ResetConfigResponse>('/config/reset-icons', { method: 'POST' }),
};

// ============================================================================
// Cloud Backups
// ============================================================================

export const backupApi = {
  list: (options?: ApiCallOptions) =>
    apiRequest<BackupListResponse>('/backups', {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
  getDetail: (id: string, options?: ApiCallOptions) =>
    apiRequest<BackupDetailResponse>(`/backups/${encodeURIComponent(id)}`, {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
  create: (req: CreateBackupRequest = {}) =>
    apiRequest<BackupRecord>('/backups', { method: 'POST', body: req }),
  restore: (id: string) =>
    apiRequest<ResetConfigResponse>(`/backups/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
    }),
  remove: (id: string) =>
    apiRequest<{ deleted: boolean; id: string }>(`/backups/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  latestTime: (options?: ApiCallOptions) =>
    apiRequest<LatestBackupTimeResponse>('/backups/latest-time', {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
};

// ============================================================================
// Navigation Directory & Presets
// ============================================================================

export interface DirectoryLinksQuery {
  category?: string;
  role?: string;
  q?: string;
  page?: number;
  limit?: number;
}

export const directoryApi = {
  getCategories: (options?: ApiCallOptions) =>
    apiRequest<DirectoryCategoriesResponse>('/directory/categories', {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
      dedupe: options?.dedupe ?? true,
    }),
  getLinks: (query: DirectoryLinksQuery = {}, options?: ApiCallOptions) =>
    apiRequest<DirectoryLinksResponse>('/directory/links', {
      query: {
        category: query.category,
        role: query.role,
        q: query.q,
        page: query.page,
        limit: query.limit,
      },
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
      dedupe: options?.dedupe,
    }),
  getPresets: (options?: ApiCallOptions) =>
    apiRequest<DirectoryPresetsResponse>('/directory/presets', {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
      dedupe: options?.dedupe ?? true,
    }),
  fetchIcon: (url: string, options?: ApiCallOptions) =>
    apiRequest<FetchIconResponse>('/directory/fetch-icon', {
      query: { url },
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
  checkEmbed: (url: string, options?: ApiCallOptions) =>
    apiRequest<CheckEmbedResponse>('/directory/check-embed', {
      query: { url },
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
};

// ============================================================================
// Search & Translate Proxy
// ============================================================================

export const searchApi = {
  getEngines: (options?: ApiCallOptions) =>
    apiRequest<SearchEnginesResponse>('/search/engines', {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
      dedupe: options?.dedupe ?? true,
    }),
  suggest: (q: string, engine = 'baidu', options?: ApiCallOptions) =>
    apiRequest<SearchSuggestResponse>('/search/suggest', {
      query: { q, engine },
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
  translate: (req: TranslateRequest, options?: ApiCallOptions) =>
    apiRequest<TranslateResponse>('/search/translate', {
      method: 'POST',
      body: req,
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
};

// ============================================================================
// Wallpapers
// ============================================================================

export const wallpaperApi = {
  getCategories: (options?: ApiCallOptions) =>
    apiRequest<WallpaperCategoriesResponse>('/wallpapers/categories', {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
      dedupe: options?.dedupe ?? true,
    }),
  getList: (category = 'curated', options?: ApiCallOptions) =>
    apiRequest<WallpaperListResponse>('/wallpapers/list', {
      query: { category },
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
      dedupe: options?.dedupe,
    }),
  getFavorites: (options?: ApiCallOptions) =>
    apiRequest<WallpaperFavoritesResponse>('/wallpapers/favorites', {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
  addFavorite: (req: AddWallpaperFavoriteRequest) =>
    apiRequest<WallpaperFavorite>('/wallpapers/favorites', { method: 'POST', body: req }),
  removeFavorite: (id: string) =>
    apiRequest<{ deleted: boolean; id: string }>(
      `/wallpapers/favorites/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),
};

// ============================================================================
// File Uploads
// ============================================================================

export const uploadApi = {
  uploadImage: (
    file: File,
    purpose: UploadPurpose = 'wallpaper',
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('purpose', purpose);
    return apiUpload<UploadResponse>('/upload', formData, options);
  },
  listUploads: (options?: ApiCallOptions) =>
    apiRequest<UploadListResponse>('/uploads', {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
  deleteUpload: (id: string) =>
    apiRequest<{ deleted?: boolean; id?: string } | undefined>(
      `/upload/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),
};

// ============================================================================
// Widgets (Weather, Hot List, Quote)
// ============================================================================

export const widgetApi = {
  getWeather: (
    params: { city?: string; lat?: number; lon?: number; refresh?: boolean } = {},
    options?: ApiCallOptions,
  ) =>
    apiRequest<WeatherResponse>('/widgets/weather', {
      query: {
        city: params.city,
        lat: params.lat,
        lon: params.lon,
        refresh: params.refresh ? 'true' : undefined,
      },
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
  searchWeatherCities: (q: string, options?: ApiCallOptions) =>
    apiRequest<WeatherCitiesResponse>('/widgets/weather/cities', {
      query: { q },
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
  hot: (source: HotSourceId, refresh?: boolean, options?: ApiCallOptions) =>
    apiRequest<HotListResponse>('/widgets/hot', {
      query: {
        source,
        refresh: refresh ? 'true' : undefined,
      },
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
  quote: (category?: string, refresh?: boolean, options?: ApiCallOptions) =>
    apiRequest<QuoteResponse>('/widgets/quote', {
      query: {
        category,
        refresh: refresh ? 'true' : undefined,
      },
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
  rss: (url: string, limit?: number, options?: ApiCallOptions) =>
    apiRequest<RssFeedResponse>('/widgets/rss', {
      query: {
        url,
        limit,
      },
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
};

export const widgetsApi = widgetApi;

// ============================================================================
// Short-Code Desktop Share (Anonymous Gzip Cache)
// ============================================================================

export const shareApi = {
  create: (payload: CreateShareRequest) =>
    apiRequest<CreateShareResponse>('/share', {
      method: 'POST',
      body: payload,
    }),
  get: (code: string, options?: ApiCallOptions) =>
    apiRequest<GetShareResponse>(`/share/${encodeURIComponent(code.trim())}`, {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
  listMine: (options?: ApiCallOptions) =>
    apiRequest<UserSharesListResponse>('/share/mine', {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    }),
  revoke: (code: string) =>
    apiRequest<{ deleted: boolean; code: string }>(`/share/${encodeURIComponent(code.trim())}`, {
      method: 'DELETE',
    }),
};
