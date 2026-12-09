import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { API_ERROR_REASON_CODES } from '@webdesk/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminApp } from '@/admin/AdminApp';
import { resetAdminAuthStoreForTests } from '@/admin/store/useAdminAuthStore';
import { setLocale } from '@/i18n/core';

function jsonRes(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const SAMPLE_OVERVIEW = {
  service: {
    version: '2.0.0',
    uptimeSeconds: 7265,
    startedAt: '2026-12-09T10:00:00Z',
    environment: 'production',
  },
  health: {
    dbOk: true,
    uploadDirWritable: true,
    overall: 'ok',
  },
  database: {
    dbSizeBytes: 524_288,
    walSizeBytes: 16_384,
    journalMode: 'wal',
    tables: [
      { name: 'users', rows: 12 },
      { name: 'user_sessions', rows: 18 },
    ],
  },
  counts: {
    users: 12,
    admins: 2,
    disabledUsers: 1,
    activeSessions: 18,
    backups: 34,
    uploads: 9,
    uploadsTotalBytes: 4_194_304,
    shares: 5,
    activeShares: 3,
    directoryCategories: 8,
    directoryLinks: 120,
    wallpapers: 24,
    cacheEntries: 42,
    auditLogs: 16,
    invitesTotal: 6,
    invitesAvailable: 3,
  },
  runtime: {
    l1Cache: {
      entries: 25,
      bytes: 65_536,
      maxEntries: 2048,
      maxBytes: 33_554_432,
    },
    circuitBreakers: [{ name: 'weather', state: 'closed', failures: 0 }],
    metrics: {
      httpRequestsTotal: 1024,
      httpErrors5xx: 0,
      authLoginSuccess: 40,
      authLoginFailure: 3,
      rateLimitHits: 1,
    },
  },
};

const SAMPLE_ADMIN_USER = {
  id: 'u-admin',
  username: 'rootadmin',
  email: 'admin@example.com',
  nickname: 'Root Admin',
  avatar: null,
  role: 'admin' as const,
  createdAt: '2026-01-01T00:00:00Z',
};

describe('AdminApp DOM flows', () => {
  beforeEach(() => {
    document.documentElement.dataset.app = 'admin';
    window.history.replaceState({}, '', '/admin');
    setLocale('zh-CN', { persist: false, syncExtension: false });
    resetAdminAuthStoreForTests();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete document.documentElement.dataset.app;
  });

  it('redirects unauthenticated visit to AdminLoginPage and loads overview after admin sign-in', async () => {
    let authed = false;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.endsWith('/api/v1/admin/me')) {
        if (!authed) {
          return jsonRes(401, {
            code: 401,
            message: '未登录',
            errorCode: API_ERROR_REASON_CODES.UNAUTHORIZED,
          });
        }
        return jsonRes(200, {
          code: 0,
          data: { user: SAMPLE_ADMIN_USER, serverVersion: '2.0.0' },
          message: 'ok',
        });
      }

      if (url.endsWith('/api/v1/auth/login') && method === 'POST') {
        authed = true;
        return jsonRes(200, {
          code: 0,
          data: { token: 'mock-jwt', user: SAMPLE_ADMIN_USER },
          message: 'ok',
        });
      }

      if (url.endsWith('/api/v1/admin/overview')) {
        return jsonRes(200, { code: 0, data: SAMPLE_OVERVIEW, message: 'ok' });
      }

      return jsonRes(404, { code: 404, message: `Unexpected ${method} ${url}` });
    });

    render(<AdminApp />);

    expect(await screen.findByRole('heading', { name: '管理员登录' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('用户名或邮箱'), {
      target: { value: 'rootadmin' },
    });
    fireEvent.change(screen.getByLabelText('登录密码'), {
      target: { value: 'SuperSecret123!' },
    });
    fireEvent.click(screen.getByRole('button', { name: '登录管理后台' }));

    expect(await screen.findByText('服务运行正常')).toBeTruthy();
    expect(screen.getAllByText('v2.0.0').length).toBeGreaterThanOrEqual(2);
    expect(fetchMock).toHaveBeenCalled();
  });

  it('renders 403 non-admin guard screen with grant-admin guidance', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/admin/me')) {
        return jsonRes(403, {
          code: 403,
          message: '需要管理员权限',
          errorCode: API_ERROR_REASON_CODES.ADMIN_REQUIRED,
        });
      }
      if (url.endsWith('/api/v1/user/me')) {
        return jsonRes(200, {
          code: 0,
          data: {
            id: 'u-normal',
            username: 'alice',
            email: null,
            nickname: 'Alice',
            avatar: null,
            role: 'user',
            createdAt: '2026-01-01T00:00:00Z',
          },
          message: 'ok',
        });
      }
      return jsonRes(404, { code: 404, message: 'Not found' });
    });

    render(<AdminApp />);

    expect(await screen.findByRole('heading', { name: '当前账号暂无管理员权限' })).toBeTruthy();
    expect(screen.getByText(/webdesk-backend --grant-admin alice/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '退出并切换账号' })).toBeTruthy();
  });

  it('renders disabled account screen when backend returns 403 ACCOUNT_DISABLED', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/admin/me')) {
        return jsonRes(403, {
          code: 403,
          message: '账号已被禁用',
          errorCode: API_ERROR_REASON_CODES.ACCOUNT_DISABLED,
        });
      }
      return jsonRes(404, { code: 404, message: 'Not found' });
    });

    render(<AdminApp />);

    expect(await screen.findByRole('heading', { name: '该账号已被禁用' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '退出并切换账号' })).toBeTruthy();
  });

  it('navigates across Users, System Settings, and Audit Logs with confirmation and drawer flows', async () => {
    let deleteBody: Record<string, unknown> | null = null;
    let patchSettingsBody: Record<string, unknown> | null = null;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.endsWith('/api/v1/admin/me')) {
        return jsonRes(200, {
          code: 0,
          data: { user: SAMPLE_ADMIN_USER, serverVersion: '2.0.0' },
          message: 'ok',
        });
      }
      if (url.endsWith('/api/v1/admin/overview')) {
        return jsonRes(200, { code: 0, data: SAMPLE_OVERVIEW, message: 'ok' });
      }
      if (url.includes('/api/v1/admin/users') && method === 'GET') {
        return jsonRes(200, {
          code: 0,
          data: {
            items: [
              {
                ...SAMPLE_ADMIN_USER,
                disabledAt: null,
                disabledReason: null,
                updatedAt: '2026-12-09T00:00:00Z',
                activeSessionCount: 2,
                backupCount: 4,
                uploadCount: 1,
                uploadBytes: 2048,
                lastSeenAt: '2026-12-09T10:00:00Z',
              },
              {
                id: 'u-bob',
                username: 'bob',
                email: 'bob@example.com',
                nickname: 'Bob',
                avatar: null,
                role: 'user',
                disabledAt: null,
                disabledReason: null,
                createdAt: '2026-02-01T00:00:00Z',
                updatedAt: '2026-12-09T00:00:00Z',
                activeSessionCount: 1,
                backupCount: 0,
                uploadCount: 0,
                uploadBytes: 0,
                lastSeenAt: '2026-12-09T09:00:00Z',
              },
            ],
            total: 2,
            page: 1,
            pageSize: 20,
          },
          message: 'ok',
        });
      }
      if (url.endsWith('/api/v1/admin/users/u-bob') && method === 'DELETE') {
        deleteBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return jsonRes(200, { code: 0, data: { deleted: true, id: 'u-bob' }, message: 'ok' });
      }
      if (url.endsWith('/api/v1/admin/config') && method === 'GET') {
        return jsonRes(200, {
          code: 0,
          data: {
            runtime: {
              environment: 'production',
              devMode: false,
              host: '0.0.0.0',
              port: 3000,
              cookieSecure: true,
              trustProxyHeaders: false,
              trustedProxies: ['127.0.0.1/32'],
              corsOrigins: ['https://desk.example.com'],
              allowedExtensionIds: ['ext-1'],
              jwtSecretConfigured: true,
              jwtPreviousConfigured: false,
              metricsTokenConfigured: true,
              adminUsersConfigured: 1,
              uploadDir: '/app/data/uploads',
              frontendDistDir: '/app/frontend-dist',
              dbPathDisplay: '/app/data/webdesk.db',
            },
            settings: {
              registrationMode: 'open',
              allowRegistration: true,
              maxUsers: 100,
              shareRequireAuth: false,
              directoryProxyRequireAuth: false,
              maxUploadQuotaMb: 100,
            },
            settingSources: {
              registrationMode: 'env',
              allowRegistration: 'env',
              maxUsers: 'env',
              shareRequireAuth: 'env',
              directoryProxyRequireAuth: 'env',
              maxUploadQuotaMb: 'env',
            },
          },
          message: 'ok',
        });
      }
      if (url.endsWith('/api/v1/admin/settings') && method === 'PATCH') {
        patchSettingsBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return jsonRes(200, {
          code: 0,
          data: {
            runtime: {
              environment: 'production',
              devMode: false,
              host: '0.0.0.0',
              port: 3000,
              cookieSecure: true,
              trustProxyHeaders: false,
              trustedProxies: ['127.0.0.1/32'],
              corsOrigins: ['https://desk.example.com'],
              allowedExtensionIds: ['ext-1'],
              jwtSecretConfigured: true,
              jwtPreviousConfigured: false,
              metricsTokenConfigured: true,
              adminUsersConfigured: 1,
              uploadDir: '/app/data/uploads',
              frontendDistDir: '/app/frontend-dist',
              dbPathDisplay: '/app/data/webdesk.db',
            },
            settings: {
              registrationMode: 'closed',
              allowRegistration: false,
              maxUsers: 100,
              shareRequireAuth: false,
              directoryProxyRequireAuth: false,
              maxUploadQuotaMb: 100,
            },
            settingSources: {
              registrationMode: 'db',
              allowRegistration: 'db',
              maxUsers: 'env',
              shareRequireAuth: 'env',
              directoryProxyRequireAuth: 'env',
              maxUploadQuotaMb: 'env',
            },
          },
          message: 'ok',
        });
      }
      if (url.includes('/api/v1/admin/audit-logs') && method === 'GET') {
        return jsonRes(200, {
          code: 0,
          data: {
            items: [
              {
                id: 'log-1',
                actorUserId: 'u-admin',
                actorUsername: 'rootadmin',
                action: 'user.delete',
                targetType: 'user',
                targetId: 'u-bob',
                detailJson: '{"reason":"cleanup"}',
                clientIp: '127.0.0.1',
                requestId: 'req-abc-123',
                createdAt: '2026-12-09T12:00:00Z',
              },
            ],
            total: 1,
            page: 1,
            pageSize: 25,
          },
          message: 'ok',
        });
      }

      return jsonRes(404, { code: 404, message: `Unhandled ${method} ${url}` });
    });

    render(<AdminApp />);
    expect(await screen.findByText('服务运行正常', {}, { timeout: 5000 })).toBeTruthy();

    // 1. Navigate to Users and delete non-self user bob with re-auth
    fireEvent.click(screen.getByRole('button', { name: '用户管理' }));
    expect(await screen.findAllByText('Bob', {}, { timeout: 5000 })).toBeTruthy();

    const deleteButtons = screen.getAllByTitle('删除');
    const enabledDeleteBtn = deleteButtons.find((btn) => !(btn as HTMLButtonElement).disabled);
    expect(enabledDeleteBtn).toBeTruthy();
    if (enabledDeleteBtn) fireEvent.click(enabledDeleteBtn);

    expect(await screen.findByText('永久删除用户 @bob')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('请输入 "bob" 以确认操作'), {
      target: { value: 'bob' },
    });
    fireEvent.change(screen.getByLabelText('当前管理员密码（二次验证）'), {
      target: { value: 'AdminPass123' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认' }));

    await waitFor(() => {
      expect(deleteBody).toEqual({ adminPassword: 'AdminPass123' });
    });

    // 2. Navigate to System Settings and switch tri-state registrationMode
    fireEvent.click(screen.getByRole('button', { name: '系统设置与运维' }));
    const inviteOnlyRadio = await screen.findByRole(
      'radio',
      { name: '仅邀请码注册' },
      { timeout: 5000 },
    );
    fireEvent.click(inviteOnlyRadio);
    expect(screen.getByRole('button', { name: '前往邀请码管理' })).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: '关闭注册' }));
    fireEvent.click(screen.getByRole('button', { name: '保存业务设置' }));

    await waitFor(() => {
      expect(patchSettingsBody?.registrationMode).toBe('closed');
      expect(patchSettingsBody?.allowRegistration).toBe(false);
    });

    // 3. Navigate to Audit Logs and open DetailDrawer
    fireEvent.click(screen.getByRole('button', { name: '审计日志' }));
    expect(
      (await screen.findAllByText('user.delete', {}, { timeout: 5000 })).length,
    ).toBeGreaterThanOrEqual(1);
    fireEvent.click(screen.getAllByTitle('详情')[0]);

    expect(await screen.findByText('审计记录详情')).toBeTruthy();
    expect(screen.getByText('req-abc-123')).toBeTruthy();
    expect(screen.getByText(/"reason": "cleanup"/)).toBeTruthy();
  });

  it('manages invite codes: lists invites, generates batch with result copy panel, and traces used user', async () => {
    let createPayload: Record<string, unknown> | null = null;
    let lastUsersUrl = '';
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    const initialInvites = [
      {
        id: 'inv-1',
        code: 'WD-AAA1-BBB2-CCC3',
        status: 'available' as const,
        note: 'Early access',
        createdByUserId: 'u-admin',
        createdByUsername: 'rootadmin',
        usedByUserId: null,
        usedByUsername: null,
        usedAt: null,
        expiresAt: '2026-12-20T00:00:00Z',
        revokedAt: null,
        revokedByUsername: null,
        createdAt: '2026-12-09T09:00:00Z',
      },
      {
        id: 'inv-2',
        code: 'WD-DDD4-EEE5-FFF6',
        status: 'used' as const,
        note: 'Friend',
        createdByUserId: 'u-admin',
        createdByUsername: 'rootadmin',
        usedByUserId: 'u-alice',
        usedByUsername: 'alice',
        usedAt: '2026-12-09T11:00:00Z',
        expiresAt: null,
        revokedAt: null,
        revokedByUsername: null,
        createdAt: '2026-12-09T08:00:00Z',
      },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.endsWith('/api/v1/admin/me')) {
        return jsonRes(200, {
          code: 0,
          data: { user: SAMPLE_ADMIN_USER, serverVersion: '2.0.0' },
          message: 'ok',
        });
      }
      if (url.endsWith('/api/v1/admin/overview')) {
        return jsonRes(200, { code: 0, data: SAMPLE_OVERVIEW, message: 'ok' });
      }
      if (url.includes('/api/v1/admin/invites') && method === 'GET') {
        return jsonRes(200, {
          code: 0,
          data: {
            items: initialInvites,
            total: initialInvites.length,
            page: 1,
            pageSize: 20,
            summary: { total: 2, available: 1, used: 1, expired: 0, revoked: 0 },
          },
          message: 'ok',
        });
      }
      if (url.endsWith('/api/v1/admin/invites') && method === 'POST') {
        createPayload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return jsonRes(200, {
          code: 0,
          data: {
            items: [
              {
                id: 'inv-new-1',
                code: 'WD-NEW1-2222-3333',
                status: 'available',
                note: 'VIP Batch',
                createdByUserId: 'u-admin',
                createdByUsername: 'rootadmin',
                usedByUserId: null,
                usedByUsername: null,
                usedAt: null,
                expiresAt: '2026-12-10T15:00:00Z',
                revokedAt: null,
                revokedByUsername: null,
                createdAt: '2026-12-09T15:00:00Z',
              },
              {
                id: 'inv-new-2',
                code: 'WD-NEW2-4444-5555',
                status: 'available',
                note: 'VIP Batch',
                createdByUserId: 'u-admin',
                createdByUsername: 'rootadmin',
                usedByUserId: null,
                usedByUsername: null,
                usedAt: null,
                expiresAt: '2026-12-10T15:00:00Z',
                revokedAt: null,
                revokedByUsername: null,
                createdAt: '2026-12-09T15:00:00Z',
              },
            ],
          },
          message: 'ok',
        });
      }
      if (url.includes('/api/v1/admin/users') && method === 'GET') {
        lastUsersUrl = url;
        return jsonRes(200, {
          code: 0,
          data: { items: [], total: 0, page: 1, pageSize: 20 },
          message: 'ok',
        });
      }

      return jsonRes(404, { code: 404, message: `Unhandled ${method} ${url}` });
    });

    render(<AdminApp />);
    expect(await screen.findByText('服务运行正常', {}, { timeout: 5000 })).toBeTruthy();

    // Navigate to Invite Codes page
    fireEvent.click(screen.getByRole('button', { name: '邀请码管理' }));
    expect(
      (await screen.findAllByText('WD-AAA1-BBB2-CCC3', {}, { timeout: 5000 })).length,
    ).toBeGreaterThanOrEqual(1);

    // Open Generate Invites modal
    fireEvent.click(screen.getByRole('button', { name: '生成邀请码' }));
    expect(await screen.findByRole('heading', { name: '生成一次性邀请码' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('生成数量（1 ~ 50）'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: '24 小时' }));
    fireEvent.change(screen.getByLabelText('备注（可选，最多 120 字）'), {
      target: { value: 'VIP Batch' },
    });
    fireEvent.click(screen.getByRole('button', { name: '立即生成' }));

    await waitFor(() => {
      expect(createPayload).toEqual({
        count: 2,
        expiresInHours: 24,
        note: 'VIP Batch',
      });
    });

    // Verify modal transitioned seamlessly to result panel with batch copy actions
    expect(await screen.findByRole('heading', { name: '已成功生成 2 个邀请码' })).toBeTruthy();
    expect(screen.getByText('WD-NEW1-2222-3333')).toBeTruthy();
    expect(screen.getByText('WD-NEW2-4444-5555')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '一键复制全部邀请链接' }));
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(
        `${window.location.origin}/?invite=WD-NEW1-2222-3333\n${window.location.origin}/?invite=WD-NEW2-4444-5555`,
      );
    });

    fireEvent.click(screen.getByRole('button', { name: '完成' }));

    // Clicking used user @alice jumps to /admin/users?q=alice
    const aliceBtn = screen.getAllByRole('button', { name: '查看用户 @alice' })[0];
    fireEvent.click(aliceBtn);
    await waitFor(() => {
      expect(lastUsersUrl).toContain('/api/v1/admin/users');
      expect(lastUsersUrl).toContain('q=alice');
    });
  });
});
