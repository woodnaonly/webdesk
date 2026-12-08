import type {
  AddWallpaperFavoriteRequest,
  AiChatRequest,
  AiChatResponse,
  AiCloudSettings,
  AuthResponse,
  BackupListResponse,
  BackupRecord,
  CheckEmbedResponse,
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
  SaveConfigRequest,
  SaveConfigResponse,
  SearchEnginesResponse,
  SearchSuggestResponse,
  TranslateRequest,
  TranslateResponse,
  UpdateAiSettingsRequest,
  UpdatePasswordRequest,
  UpdateProfileRequest,
  UploadListResponse,
  UploadPurpose,
  UploadResponse,
  UserConfigResponse,
  UserProfile,
  WallpaperCategoriesResponse,
  WallpaperFavorite,
  WallpaperFavoritesResponse,
  WallpaperListResponse,
  WeatherCitiesResponse,
  WeatherResponse,
} from '../types/index.ts';
import { ApiError, apiRequest, apiUpload } from './client.ts';

// ============================================================================
// Health
// ============================================================================

export const healthApi = {
  check: () => apiRequest<HealthData>('/health'),
};

// ============================================================================
// Auth & User
// ============================================================================

export const authApi = {
  register: (req: RegisterRequest) =>
    apiRequest<AuthResponse>('/auth/register', { method: 'POST', body: req }),
  login: (req: LoginRequest) =>
    apiRequest<AuthResponse>('/auth/login', { method: 'POST', body: req }),
  logout: () => apiRequest<{ loggedOut: boolean }>('/auth/logout', { method: 'POST' }),
  me: () => apiRequest<UserProfile>('/user/me'),
  updateProfile: (req: UpdateProfileRequest) =>
    apiRequest<UserProfile>('/user/profile', { method: 'PUT', body: req }),
  updatePassword: (req: UpdatePasswordRequest) =>
    apiRequest<{ updated: boolean }>('/user/password', { method: 'PUT', body: req }),
};

// ============================================================================
// Desktop Config & Cloud Sync
// ============================================================================

export const configApi = {
  get: () => apiRequest<UserConfigResponse>('/config'),
  save: (req: SaveConfigRequest) =>
    apiRequest<SaveConfigResponse>('/config', { method: 'PUT', body: req }),
  resetSettings: () =>
    apiRequest<ResetConfigResponse>('/config/reset-settings', { method: 'POST' }),
  resetIcons: () =>
    apiRequest<ResetConfigResponse>('/config/reset-icons', { method: 'POST' }),
};

// ============================================================================
// Cloud Backups
// ============================================================================

export const backupApi = {
  list: () => apiRequest<BackupListResponse>('/backups'),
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
  latestTime: () => apiRequest<LatestBackupTimeResponse>('/backups/latest-time'),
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
  getCategories: () => apiRequest<DirectoryCategoriesResponse>('/directory/categories'),
  getLinks: (query: DirectoryLinksQuery = {}) =>
    apiRequest<DirectoryLinksResponse>('/directory/links', {
      query: {
        category: query.category,
        role: query.role,
        q: query.q,
        page: query.page,
        limit: query.limit,
      },
    }),
  getPresets: () => apiRequest<DirectoryPresetsResponse>('/directory/presets'),
  fetchIcon: (url: string) =>
    apiRequest<FetchIconResponse>('/directory/fetch-icon', { query: { url } }),
  checkEmbed: (url: string) =>
    apiRequest<CheckEmbedResponse>('/directory/check-embed', { query: { url } }),
};

// ============================================================================
// Search & Translate Proxy
// ============================================================================

export const searchApi = {
  getEngines: () => apiRequest<SearchEnginesResponse>('/search/engines'),
  suggest: (q: string, engine = 'baidu', options?: { signal?: AbortSignal }) =>
    apiRequest<SearchSuggestResponse>('/search/suggest', {
      query: { q, engine },
      signal: options?.signal,
    }),
  translate: (req: TranslateRequest) =>
    apiRequest<TranslateResponse>('/search/translate', { method: 'POST', body: req }),
};

// ============================================================================
// Wallpapers
// ============================================================================

export const wallpaperApi = {
  getCategories: () => apiRequest<WallpaperCategoriesResponse>('/wallpapers/categories'),
  getList: (category = 'curated') =>
    apiRequest<WallpaperListResponse>('/wallpapers/list', { query: { category } }),
  getFavorites: () => apiRequest<WallpaperFavoritesResponse>('/wallpapers/favorites'),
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
  listUploads: (options?: { signal?: AbortSignal }) =>
    apiRequest<UploadListResponse>('/uploads', {
      signal: options?.signal,
    }),
  deleteUpload: (id: string) =>
    apiRequest<{ deleted?: boolean; id?: string } | void>(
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
  ) =>
    apiRequest<WeatherResponse>('/widgets/weather', {
      query: {
        city: params.city,
        lat: params.lat,
        lon: params.lon,
        refresh: params.refresh ? 'true' : undefined,
      },
    }),
  searchWeatherCities: (q: string) =>
    apiRequest<WeatherCitiesResponse>('/widgets/weather/cities', {
      query: { q },
    }),
  hot: (source: HotSourceId, refresh?: boolean) =>
    apiRequest<HotListResponse>('/widgets/hot', {
      query: {
        source,
        refresh: refresh ? 'true' : undefined,
      },
    }),
  quote: (category?: string, refresh?: boolean) =>
    apiRequest<QuoteResponse>('/widgets/quote', {
      query: {
        category,
        refresh: refresh ? 'true' : undefined,
      },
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
  get: (code: string) =>
    apiRequest<GetShareResponse>(`/share/${encodeURIComponent(code.trim())}`),
};

// ============================================================================
// AI Quick Chat Proxy & Cloud Encrypted Key Sync
// ============================================================================

export const aiApi = {
  chat: (req: AiChatRequest) =>
    apiRequest<AiChatResponse>('/ai/chat', {
      method: 'POST',
      body: { ...req, stream: false },
    }),

  /**
   * Stream OpenAI-compatible SSE responses through `/api/v1/ai/chat`.
   * Parses `data: {...}` lines and invokes `onChunk` with incremental delta text.
   */
  streamChat: async (
    req: AiChatRequest,
    onChunk: (deltaText: string) => void,
    onDone: () => void,
    onError: (err: Error) => void,
    signal?: AbortSignal,
  ): Promise<void> => {
    const { streamSseRequest } = await import('./sseClient.ts');

    return streamSseRequest({
      path: '/ai/chat',
      method: 'POST',
      body: { ...req, stream: true },
      signal,
      errorFallbackPrefix: 'AI 请求失败',
      idleTimeoutMessage: 'AI 响应超时（60秒无新数据），请重试',
      onData: (dataStr) => {
        try {
          const parsed = JSON.parse(dataStr) as {
            choices?: Array<{
              delta?: { content?: string | null; reasoning_content?: string | null };
              text?: string;
            }>;
            error?: { message?: string };
          };
          if (parsed.error?.message) {
            throw new ApiError(parsed.error.message, 502);
          }
          const choice = parsed.choices?.[0];
          const delta = choice?.delta?.content ?? choice?.text ?? '';
          if (delta) {
            onChunk(delta);
          }
        } catch (e) {
          if (e instanceof ApiError) throw e;
          // Ignore non-JSON keepalive or malformed frame comments
        }
      },
      onJsonResponse: (payload, status) => {
        const json = payload as {
          code?: number;
          data?: { content?: string };
          message?: string;
          choices?: Array<{ message?: { content?: string } }>;
        };
        if (json.code && json.code !== 0) {
          throw new ApiError(json.message || 'AI 响应错误', status, json.code);
        }
        const content = json.data?.content ?? json.choices?.[0]?.message?.content ?? '';
        if (content) onChunk(content);
      },
      onDone,
      onError,
    });
  },

  getSettings: () => apiRequest<AiCloudSettings>('/ai/settings'),
  saveSettings: (req: UpdateAiSettingsRequest) =>
    apiRequest<AiCloudSettings>('/ai/settings', { method: 'PUT', body: req }),
  deleteSettings: () => apiRequest<{ deleted: boolean }>('/ai/settings', { method: 'DELETE' }),
};
