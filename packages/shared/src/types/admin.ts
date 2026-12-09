import type { UploadPurpose } from './api.ts';
import type { RegistrationMode, UserProfile, UserRole } from './auth.ts';

// ============================================================================
// Admin Management API Contracts (camelCase JSON, wrapped in ApiResponse<T>)
// ============================================================================

export interface AdminPaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

// Identity & Overview
export interface AdminMeResponse {
  user: UserProfile;
  serverVersion: string;
}

export interface AdminServiceInfo {
  version: string;
  uptimeSeconds: number;
  startedAt: string;
  environment: string;
}

export interface AdminHealthSummary {
  dbOk: boolean;
  uploadDirWritable: boolean;
  overall: string;
}

export interface AdminTableStat {
  name: string;
  rows: number;
}

export interface AdminDatabaseOverview {
  dbSizeBytes: number;
  walSizeBytes: number;
  journalMode: string;
  tables: AdminTableStat[];
}

export interface AdminCountsOverview {
  users: number;
  admins: number;
  disabledUsers: number;
  activeSessions: number;
  backups: number;
  uploads: number;
  uploadsTotalBytes: number;
  shares: number;
  activeShares: number;
  directoryCategories: number;
  directoryLinks: number;
  wallpapers: number;
  cacheEntries: number;
  auditLogs: number;
  invitesTotal: number;
  invitesAvailable: number;
}

export interface AdminL1CacheStats {
  entries: number;
  bytes: number;
  maxEntries: number;
  maxBytes: number;
}

export interface AdminCircuitBreakerStatus {
  name: string;
  state: string;
  failures: number;
}

export interface AdminRuntimeMetrics {
  httpRequestsTotal: number;
  httpErrors5xx: number;
  authLoginSuccess: number;
  authLoginFailure: number;
  rateLimitHits: number;
}

export interface AdminRuntimeOverview {
  l1Cache: AdminL1CacheStats;
  circuitBreakers: AdminCircuitBreakerStatus[];
  metrics: AdminRuntimeMetrics;
}

export interface AdminOverviewResponse {
  service: AdminServiceInfo;
  health: AdminHealthSummary;
  database: AdminDatabaseOverview;
  counts: AdminCountsOverview;
  runtime: AdminRuntimeOverview;
}

// Users & Sessions
export interface AdminUserSummary {
  id: string;
  username: string;
  email: string | null;
  nickname: string;
  avatar: string | null;
  role: UserRole;
  disabledAt: string | null;
  disabledReason: string | null;
  createdAt: string;
  updatedAt: string;
  activeSessionCount: number;
  backupCount: number;
  uploadCount: number;
  uploadBytes: number;
  lastSeenAt: string | null;
}

export interface AdminUserConfigMeta {
  exists: boolean;
  version: number;
  updatedAt: string | null;
  sizeBytes: number;
}

export interface AdminUserDetailResponse {
  user: AdminUserSummary;
  configMeta: AdminUserConfigMeta;
}

export type AdminUsersListResponse = AdminPaginatedResponse<AdminUserSummary>;

export interface AdminUpdateUserInput {
  role?: UserRole;
  disabled?: boolean;
  disabledReason?: string | null;
  nickname?: string;
  email?: string | null;
  adminPassword?: string;
}

export interface AdminResetPasswordInput {
  newPassword: string;
  adminPassword: string;
}

export interface AdminDeleteUserInput {
  adminPassword: string;
}

export interface AdminSessionItem {
  id: string;
  userId: string;
  username: string;
  deviceLabel: string;
  userAgent: string;
  ipPrefix: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  revokedAt: string | null;
  isCurrent: boolean;
}

export type AdminSessionsListResponse = AdminPaginatedResponse<AdminSessionItem>;

// Directory & Wallpaper CMS
export interface AdminDirectoryCategory {
  id: string;
  name: string;
  icon?: string | null;
  sortOrder: number;
  linkCount?: number;
}

export interface AdminDirectoryCategoryInput {
  id?: string;
  name: string;
  icon?: string | null;
  sortOrder?: number;
}

export interface AdminDirectoryCategoriesListResponse {
  items: AdminDirectoryCategory[];
  total: number;
}

export interface AdminDirectoryLink {
  id: string;
  name: string;
  url: string;
  description: string;
  categoryId: string;
  roleTag?: string | null;
  icon?: string | null;
  bgColor?: string | null;
  iconText?: string | null;
  sortOrder: number;
}

export interface AdminDirectoryLinkInput {
  name: string;
  url: string;
  description?: string;
  categoryId: string;
  roleTag?: string | null;
  icon?: string | null;
  bgColor?: string | null;
  iconText?: string | null;
  sortOrder?: number;
}

export type AdminDirectoryLinksListResponse = AdminPaginatedResponse<AdminDirectoryLink>;

export type AdminWallpaperType = 'image' | 'solid' | 'gradient';

export interface AdminWallpaperItem {
  id: string;
  category: string;
  type: AdminWallpaperType;
  title: string;
  url: string;
  thumbnail?: string | null;
  fallbackColor?: string | null;
  copyright?: string | null;
  sortOrder: number;
}

export interface AdminWallpaperInput {
  category: string;
  type: AdminWallpaperType;
  title: string;
  url: string;
  thumbnail?: string | null;
  fallbackColor?: string | null;
  copyright?: string | null;
  sortOrder?: number;
}

export type AdminWallpapersListResponse = AdminPaginatedResponse<AdminWallpaperItem>;

// Uploads, Shares & Cache
export interface AdminUploadItem {
  id: string;
  userId: string | null;
  username: string | null;
  url: string;
  filename: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  purpose: UploadPurpose;
  createdAt: string;
}

export type AdminUploadsListResponse = AdminPaginatedResponse<AdminUploadItem>;

export interface AdminUploadsGcResult {
  scannedFiles: number;
  removedOrphanFiles: number;
  reclaimedBytes: number;
}

export interface AdminShareItem {
  code: string;
  sizeBytes: number;
  createdAt: string;
  expiresAt: string;
  expired: boolean;
}

export type AdminSharesListResponse = AdminPaginatedResponse<AdminShareItem>;

export interface AdminSharesPurgeResult {
  purgedCount: number;
}

export interface AdminL2CacheStats {
  totalEntries: number;
  expiredEntries: number;
  totalBytes: number;
}

export interface AdminCacheStatsResponse {
  l1: AdminL1CacheStats;
  l2: AdminL2CacheStats;
}

export type AdminCacheClearScope = 'all' | 'l1' | 'l2' | 'expired_l2';

export interface AdminCacheClearInput {
  scope: AdminCacheClearScope;
}

export interface AdminCacheClearResult {
  scope: AdminCacheClearScope;
  clearedL1Entries: number;
  clearedL2Entries: number;
}

// System Config & Maintenance
export type AdminSettingSource = 'env' | 'db';

export interface AdminDynamicSettings {
  registrationMode: RegistrationMode;
  allowRegistration: boolean;
  maxUsers: number;
  shareRequireAuth: boolean;
  directoryProxyRequireAuth: boolean;
  maxUploadQuotaMb: number;
}

export interface AdminRuntimeConfigSnapshot {
  environment: string;
  devMode: boolean;
  host: string;
  port: number;
  cookieSecure: boolean;
  trustProxyHeaders: boolean;
  trustedProxies: string[];
  corsOrigins: string[];
  allowedExtensionIds: string[];
  jwtSecretConfigured: boolean;
  jwtPreviousConfigured: boolean;
  metricsTokenConfigured: boolean;
  adminUsersConfigured: number;
  uploadDir: string;
  frontendDistDir: string;
  dbPathDisplay: string;
}

export interface AdminConfigResponse {
  runtime: AdminRuntimeConfigSnapshot;
  settings: AdminDynamicSettings;
  settingSources: Record<keyof AdminDynamicSettings, AdminSettingSource>;
}

export type AdminUpdateSettingsInput = Partial<AdminDynamicSettings>;

export interface AdminDbOptimizeResult {
  expiredCachePurged: number;
  expiredSharesPurged: number;
  expiredSessionsPurged: number;
  walCheckpointed: boolean;
  optimized: boolean;
}

export interface AdminBackupExportInput {
  adminPassword: string;
}

// Audit Logs
export interface AdminAuditLogItem {
  id: string;
  actorUserId: string | null;
  actorUsername: string;
  action: string;
  targetType: string;
  targetId: string | null;
  detailJson: string | null;
  clientIp: string | null;
  requestId: string | null;
  createdAt: string;
}

export type AdminAuditLogsListResponse = AdminPaginatedResponse<AdminAuditLogItem>;

// Invite Codes
export type AdminInviteStatus = 'available' | 'used' | 'expired' | 'revoked';

export interface AdminInviteCodeItem {
  id: string;
  code: string;
  status: AdminInviteStatus;
  note: string | null;
  createdByUserId: string | null;
  createdByUsername: string;
  usedByUserId: string | null;
  usedByUsername: string | null;
  usedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedByUsername: string | null;
  createdAt: string;
}

export interface AdminInviteSummary {
  total: number;
  available: number;
  used: number;
  expired: number;
  revoked: number;
}

export interface AdminInvitesListResponse extends AdminPaginatedResponse<AdminInviteCodeItem> {
  summary: AdminInviteSummary;
}

export interface AdminCreateInvitesInput {
  count?: number;
  expiresInHours?: number | null;
  note?: string | null;
}

export interface AdminCreateInvitesResponse {
  items: AdminInviteCodeItem[];
}

export interface AdminRevokeInviteResponse {
  item: AdminInviteCodeItem;
}

export interface AdminDeleteInviteResponse {
  deleted: boolean;
  id: string;
}

export interface AdminPurgeInvitesResponse {
  purgedCount: number;
}
