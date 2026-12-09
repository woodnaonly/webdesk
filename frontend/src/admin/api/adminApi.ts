import {
  type AdminAuditLogsListResponse,
  type AdminCacheClearInput,
  type AdminCacheClearResult,
  type AdminCacheStatsResponse,
  type AdminConfigResponse,
  type AdminCreateInvitesInput,
  type AdminCreateInvitesResponse,
  type AdminDbOptimizeResult,
  type AdminDeleteInviteResponse,
  type AdminDeleteUserInput,
  type AdminDirectoryCategoriesListResponse,
  type AdminDirectoryCategory,
  type AdminDirectoryCategoryInput,
  type AdminDirectoryLink,
  type AdminDirectoryLinkInput,
  type AdminDirectoryLinksListResponse,
  type AdminInviteStatus,
  type AdminInvitesListResponse,
  type AdminMeResponse,
  type AdminOverviewResponse,
  type AdminPurgeInvitesResponse,
  type AdminResetPasswordInput,
  type AdminRevokeInviteResponse,
  type AdminSessionsListResponse,
  type AdminSharesListResponse,
  type AdminSharesPurgeResult,
  type AdminUpdateSettingsInput,
  type AdminUpdateUserInput,
  type AdminUploadsGcResult,
  type AdminUploadsListResponse,
  type AdminUserDetailResponse,
  type AdminUserSummary,
  type AdminUsersListResponse,
  type AdminWallpaperInput,
  type AdminWallpaperItem,
  type AdminWallpapersListResponse,
  isApiErrorEnvelope,
} from '@webdesk/shared';
import {
  ApiError,
  apiRequest,
  attachAuthHeader,
  buildApiUrl,
  notifySessionExpired,
  shouldTriggerSessionExpired,
} from '../../api/client.ts';
import { translateErrorCode } from '../../i18n/core.ts';
import { parseContentDispositionFilename } from '../utils/formatters.ts';

export interface AdminUsersQuery {
  page?: number;
  pageSize?: number;
  q?: string;
  role?: string;
  status?: string;
}

export interface AdminSessionsQuery {
  page?: number;
  pageSize?: number;
  userId?: string;
  q?: string;
  includeRevoked?: boolean;
}

export interface AdminInvitesQuery {
  page?: number;
  pageSize?: number;
  status?: 'all' | AdminInviteStatus;
  q?: string;
}

export interface AdminLinksQuery {
  categoryId?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}

export interface AdminWallpapersQuery {
  category?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}

export interface AdminUploadsQuery {
  page?: number;
  pageSize?: number;
  userId?: string;
  q?: string;
}

export interface AdminSharesQuery {
  page?: number;
  pageSize?: number;
  q?: string;
  status?: string;
}

export interface AdminAuditLogsQuery {
  page?: number;
  pageSize?: number;
  action?: string;
  actor?: string;
  targetType?: string;
}

export interface BackupDownloadResult {
  blob: Blob;
  filename: string;
}

export const adminApi = {
  // Identity & Overview
  getMe: (signal?: AbortSignal) =>
    apiRequest<AdminMeResponse>('/admin/me', {
      signal,
      retryOnNetworkError: false,
    }),

  getOverview: (signal?: AbortSignal) =>
    apiRequest<AdminOverviewResponse>('/admin/overview', { signal }),

  // Users
  listUsers: (query: AdminUsersQuery = {}, signal?: AbortSignal) =>
    apiRequest<AdminUsersListResponse>('/admin/users', {
      query: {
        page: query.page,
        pageSize: query.pageSize,
        q: query.q,
        role: query.role,
        status: query.status,
      },
      signal,
    }),

  getUserDetail: (id: string, signal?: AbortSignal) =>
    apiRequest<AdminUserDetailResponse>(`/admin/users/${encodeURIComponent(id)}`, { signal }),

  updateUser: (id: string, input: AdminUpdateUserInput) =>
    apiRequest<AdminUserSummary>(`/admin/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: input,
    }),

  resetUserPassword: (id: string, input: AdminResetPasswordInput) =>
    apiRequest<{ updated?: boolean; revokedSessions?: number }>(
      `/admin/users/${encodeURIComponent(id)}/reset-password`,
      {
        method: 'POST',
        body: input,
      },
    ),

  deleteUser: (id: string, input: AdminDeleteUserInput) =>
    apiRequest<{ deleted: boolean; id?: string }>(`/admin/users/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      body: input,
    }),

  // Sessions
  listSessions: (query: AdminSessionsQuery = {}, signal?: AbortSignal) =>
    apiRequest<AdminSessionsListResponse>('/admin/sessions', {
      query: {
        page: query.page,
        pageSize: query.pageSize,
        userId: query.userId,
        q: query.q,
        includeRevoked: query.includeRevoked ? 'true' : undefined,
      },
      signal,
    }),

  listUserSessions: (userId: string, signal?: AbortSignal) =>
    apiRequest<AdminSessionsListResponse>(`/admin/users/${encodeURIComponent(userId)}/sessions`, {
      signal,
    }),

  revokeSession: (sessionId: string) =>
    apiRequest<{ revoked?: boolean; deleted?: boolean; id?: string }>(
      `/admin/sessions/${encodeURIComponent(sessionId)}`,
      { method: 'DELETE' },
    ),

  revokeAllUserSessions: (userId: string) =>
    apiRequest<{ revokedCount: number }>(
      `/admin/users/${encodeURIComponent(userId)}/sessions/revoke-all`,
      { method: 'POST' },
    ),

  // Invite Codes
  listInvites: (query: AdminInvitesQuery = {}, signal?: AbortSignal) =>
    apiRequest<AdminInvitesListResponse>('/admin/invites', {
      query: {
        page: query.page,
        pageSize: query.pageSize,
        status: query.status && query.status !== 'all' ? query.status : undefined,
        q: query.q,
      },
      signal,
    }),

  createInvites: (input: AdminCreateInvitesInput = {}) =>
    apiRequest<AdminCreateInvitesResponse>('/admin/invites', {
      method: 'POST',
      body: input,
    }),

  revokeInvite: (id: string) =>
    apiRequest<AdminRevokeInviteResponse>(`/admin/invites/${encodeURIComponent(id)}/revoke`, {
      method: 'POST',
    }),

  deleteInvite: (id: string) =>
    apiRequest<AdminDeleteInviteResponse>(`/admin/invites/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  purgeInactiveInvites: () =>
    apiRequest<AdminPurgeInvitesResponse>('/admin/invites/purge-inactive', {
      method: 'POST',
    }),

  // Directory Categories CMS
  listDirectoryCategories: (signal?: AbortSignal) =>
    apiRequest<AdminDirectoryCategoriesListResponse>('/admin/directory/categories', { signal }),

  createDirectoryCategory: (input: AdminDirectoryCategoryInput) =>
    apiRequest<AdminDirectoryCategory>('/admin/directory/categories', {
      method: 'POST',
      body: input,
    }),

  updateDirectoryCategory: (id: string, input: AdminDirectoryCategoryInput) =>
    apiRequest<AdminDirectoryCategory>(`/admin/directory/categories/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: input,
    }),

  deleteDirectoryCategory: (id: string) =>
    apiRequest<{ deleted: boolean; id?: string }>(
      `/admin/directory/categories/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  // Directory Links CMS
  listDirectoryLinks: (query: AdminLinksQuery = {}, signal?: AbortSignal) =>
    apiRequest<AdminDirectoryLinksListResponse>('/admin/directory/links', {
      query: {
        categoryId: query.categoryId,
        q: query.q,
        page: query.page,
        pageSize: query.pageSize,
      },
      signal,
    }),

  createDirectoryLink: (input: AdminDirectoryLinkInput) =>
    apiRequest<AdminDirectoryLink>('/admin/directory/links', {
      method: 'POST',
      body: input,
    }),

  updateDirectoryLink: (id: string, input: AdminDirectoryLinkInput) =>
    apiRequest<AdminDirectoryLink>(`/admin/directory/links/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: input,
    }),

  deleteDirectoryLink: (id: string) =>
    apiRequest<{ deleted: boolean; id?: string }>(
      `/admin/directory/links/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  // Wallpapers CMS
  listWallpapers: (query: AdminWallpapersQuery = {}, signal?: AbortSignal) =>
    apiRequest<AdminWallpapersListResponse>('/admin/wallpapers', {
      query: {
        category: query.category,
        q: query.q,
        page: query.page,
        pageSize: query.pageSize,
      },
      signal,
    }),

  createWallpaper: (input: AdminWallpaperInput) =>
    apiRequest<AdminWallpaperItem>('/admin/wallpapers', {
      method: 'POST',
      body: input,
    }),

  updateWallpaper: (id: string, input: AdminWallpaperInput) =>
    apiRequest<AdminWallpaperItem>(`/admin/wallpapers/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: input,
    }),

  deleteWallpaper: (id: string) =>
    apiRequest<{ deleted: boolean; id?: string }>(`/admin/wallpapers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Uploads, Shares & Cache
  listUploads: (query: AdminUploadsQuery = {}, signal?: AbortSignal) =>
    apiRequest<AdminUploadsListResponse>('/admin/uploads', {
      query: {
        page: query.page,
        pageSize: query.pageSize,
        userId: query.userId,
        q: query.q,
      },
      signal,
    }),

  deleteUpload: (id: string) =>
    apiRequest<{ deleted: boolean; id?: string }>(`/admin/uploads/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  runUploadsGc: () =>
    apiRequest<AdminUploadsGcResult>('/admin/maintenance/uploads-gc', {
      method: 'POST',
      timeoutMs: 60_000,
    }),

  listShares: (query: AdminSharesQuery = {}, signal?: AbortSignal) =>
    apiRequest<AdminSharesListResponse>('/admin/shares', {
      query: {
        page: query.page,
        pageSize: query.pageSize,
        q: query.q,
        status: query.status,
      },
      signal,
    }),

  deleteShare: (code: string) =>
    apiRequest<{ deleted: boolean; code?: string }>(`/admin/shares/${encodeURIComponent(code)}`, {
      method: 'DELETE',
    }),

  purgeExpiredShares: () =>
    apiRequest<AdminSharesPurgeResult>('/admin/shares/purge-expired', {
      method: 'POST',
    }),

  getCacheStats: (signal?: AbortSignal) =>
    apiRequest<AdminCacheStatsResponse>('/admin/cache/stats', { signal }),

  clearCache: (input: AdminCacheClearInput) =>
    apiRequest<AdminCacheClearResult>('/admin/cache/clear', {
      method: 'POST',
      body: input,
    }),

  // System Config & Maintenance
  getConfig: (signal?: AbortSignal) => apiRequest<AdminConfigResponse>('/admin/config', { signal }),

  updateSettings: (input: AdminUpdateSettingsInput) =>
    apiRequest<AdminConfigResponse>('/admin/settings', {
      method: 'PATCH',
      body: input,
    }),

  runDbOptimize: () =>
    apiRequest<AdminDbOptimizeResult>('/admin/maintenance/db-optimize', {
      method: 'POST',
      timeoutMs: 60_000,
    }),

  exportDatabaseBackup: async (adminPassword: string): Promise<BackupDownloadResult> => {
    const path = '/admin/maintenance/backup';
    const url = buildApiUrl(path);
    const headers = new Headers({ 'Content-Type': 'application/json' });
    const hadToken = attachAuthHeader(headers);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    try {
      const response = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({ adminPassword }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const contentType = response.headers.get('content-type') ?? '';
        let message = `HTTP ${response.status}`;
        let code = response.status;
        let errorCode: string | undefined;
        if (contentType.includes('application/json')) {
          try {
            const payload: unknown = await response.json();
            if (isApiErrorEnvelope(payload)) {
              errorCode =
                typeof payload.errorCode === 'string' ? payload.errorCode.trim() : undefined;
              message = translateErrorCode(errorCode, payload.message || message);
              code = payload.code;
            }
          } catch {
            // Keep default HTTP message
          }
        }
        if (shouldTriggerSessionExpired(response.status, path, hadToken)) {
          notifySessionExpired(message);
        }
        throw new ApiError(message, response.status, code, errorCode);
      }

      const blob = await response.blob();
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const filename = parseContentDispositionFilename(
        response.headers.get('content-disposition'),
        `webdesk-backup-${timestamp}.db`,
      );
      return { blob, filename };
    } finally {
      clearTimeout(timer);
    }
  },

  // Audit Logs
  listAuditLogs: (query: AdminAuditLogsQuery = {}, signal?: AbortSignal) =>
    apiRequest<AdminAuditLogsListResponse>('/admin/audit-logs', {
      query: {
        page: query.page,
        pageSize: query.pageSize,
        action: query.action,
        actor: query.actor,
        targetType: query.targetType,
      },
      signal,
    }),
};
