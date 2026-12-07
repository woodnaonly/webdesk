import type {
  AddWallpaperFavoriteRequest,
  AiChatRequest,
  AiChatResponse,
  AiCloudSettings,
  AuthResponse,
  BackupListResponse,
  BackupRecord,
  CreateBackupRequest,
  DirectoryCategoriesResponse,
  DirectoryLinksResponse,
  DirectoryPresetsResponse,
  FetchIconResponse,
  HealthData,
  LatestBackupTimeResponse,
  LoginRequest,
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
  UploadPurpose,
  UploadResponse,
  UserConfigResponse,
  UserProfile,
  WallpaperCategoriesResponse,
  WallpaperFavorite,
  WallpaperFavoritesResponse,
  WallpaperListResponse,
  WeatherResponse,
} from '@/types';
import { ApiError, apiRequest, apiUpload, buildApiUrl } from './client';
import { getAuthToken } from '@/utils/extensionBridge';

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
};

// ============================================================================
// Search & Translate Proxy
// ============================================================================

export const searchApi = {
  getEngines: () => apiRequest<SearchEnginesResponse>('/search/engines'),
  suggest: (q: string, engine = 'baidu') =>
    apiRequest<SearchSuggestResponse>('/search/suggest', { query: { q, engine } }),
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
  uploadImage: (file: File, purpose: UploadPurpose = 'wallpaper') => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('purpose', purpose);
    return apiUpload<UploadResponse>('/upload', formData);
  },
};

// ============================================================================
// Widgets (Weather)
// ============================================================================

export const widgetApi = {
  getWeather: (params: { city?: string; lat?: number; lon?: number } = {}) =>
    apiRequest<WeatherResponse>('/widgets/weather', {
      query: {
        city: params.city,
        lat: params.lat,
        lon: params.lon,
      },
    }),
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
    const url = buildApiUrl('/ai/chat');
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      };
      const authToken = getAuthToken();
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
      }

      const response = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({ ...req, stream: true }),
        signal,
      });

      const contentType = response.headers.get('content-type') ?? '';

      if (!response.ok) {
        let message = `AI 请求失败 (HTTP ${response.status})`;
        if (contentType.includes('application/json')) {
          try {
            const errJson = (await response.json()) as { message?: string; error?: { message?: string } };
            message = errJson.message || errJson.error?.message || message;
          } catch {
            // keep default message
          }
        }
        throw new ApiError(message, response.status);
      }

      // If backend or upstream returned non-streaming JSON envelope
      if (contentType.includes('application/json')) {
        const json = (await response.json()) as {
          code?: number;
          data?: { content?: string };
          message?: string;
          choices?: Array<{ message?: { content?: string } }>;
        };
        if (json.code && json.code !== 0) {
          throw new ApiError(json.message || 'AI 响应错误', response.status, json.code);
        }
        const content = json.data?.content ?? json.choices?.[0]?.message?.content ?? '';
        if (content) onChunk(content);
        onDone();
        return;
      }

      const reader = response.body?.getReader();
      if (!reader) {
        throw new ApiError('浏览器不支持流式响应读取', 500);
      }

      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line || line.startsWith(':')) continue;
          if (!line.startsWith('data:')) continue;

          const dataStr = line.slice(5).trim();
          if (!dataStr) continue;
          if (dataStr === '[DONE]') {
            onDone();
            return;
          }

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
            // Ignore partial or non-JSON comment frames
          }
        }
      }

      onDone();
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        onDone();
        return;
      }
      onError(err instanceof Error ? err : new Error('AI 流式请求失败'));
    }
  },

  getSettings: () => apiRequest<AiCloudSettings>('/ai/settings'),
  saveSettings: (req: UpdateAiSettingsRequest) =>
    apiRequest<AiCloudSettings>('/ai/settings', { method: 'PUT', body: req }),
  deleteSettings: () => apiRequest<{ deleted: boolean }>('/ai/settings', { method: 'DELETE' }),
};
