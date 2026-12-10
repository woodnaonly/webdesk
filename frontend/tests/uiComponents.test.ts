import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Active, CollisionDetection, DroppableContainer } from '@dnd-kit/core';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import {
  createDesktopCollisionDetection,
  isPointOutsideBounds,
} from '../src/components/desktop/dnd/collisionDetection.ts';
import {
  canDesktopItemsMerge,
  computeReorderTargetIndex,
  evaluateGridDropIntent,
  extractGridVisualFeedback,
  isDockCompatibleDesktopItem,
  isDockDropHighlighted,
  isInCenterMergeCore,
  parseHoveredPageDotIndex,
  resolveDragEndDecision,
} from '../src/components/desktop/dnd/dragFeedbackLogic.ts';
import {
  isDragZone,
  parseActiveDragData,
  type ActiveDragMeta,
} from '../src/components/desktop/dnd/types.ts';
import {
  isValidEmail,
  validateLoginInput,
  validatePasswordChangeInput,
  validateProfileInput,
  validateRegisterInput,
} from '../src/components/modals/auth/authValidation.ts';
import {
  extractIconifyMeta,
  formatIconSourceDisplay,
  isCompactIconSource,
  resolveHostnameFallbackName,
  stripIconifyMetaFromConfig,
} from '../src/components/modals/shared/iconAppearanceHelpers.ts';
import {
  buildNavigableRows,
  computeDefaultActiveIndex,
  cycleEngineIndex,
  resolveEnterKeyAction,
  stepActiveIndex,
} from '../src/hooks/useSearchKeyboardNav.ts';
import {
  createSuggestionRequester,
  isAbortError,
  normalizeSuggestionList,
} from '../src/hooks/useSearchSuggestions.ts';
import type { DesktopItem, DockItem, UserProfile } from '../src/types/index.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_SRC_DIR = path.resolve(__dirname, '../src');

function resolveTsCandidate(basePath: string): string | null {
  const candidates = [
    basePath,
    `${basePath}.tsx`,
    `${basePath}.ts`,
    path.join(basePath, 'index.tsx'),
    path.join(basePath, 'index.ts'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

// Register an in-process TypeScript/JSX loader hook so React .tsx components
// using Vite `@/` aliases can be rendered directly with react-dom/server in Node tests.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) {
      const target = resolveTsCandidate(path.join(FRONTEND_SRC_DIR, specifier.slice(2)));
      if (target) {
        return {
          url: pathToFileURL(target).href,
          shortCircuit: true,
        };
      }
    }

    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      context.parentURL?.startsWith('file://')
    ) {
      const parentPath = fileURLToPath(context.parentURL);
      if (parentPath.startsWith(FRONTEND_SRC_DIR)) {
        const target = resolveTsCandidate(path.resolve(path.dirname(parentPath), specifier));
        if (target) {
          return {
            url: pathToFileURL(target).href,
            shortCircuit: true,
          };
        }
      }
    }

    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith('file://')) {
      const filePath = fileURLToPath(url);
      if (filePath.startsWith(FRONTEND_SRC_DIR) && filePath.endsWith('.tsx')) {
        const source = fs.readFileSync(filePath, 'utf8');
        const transpiled = ts.transpileModule(source, {
          fileName: filePath,
          compilerOptions: {
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.ESNext,
            jsx: ts.JsxEmit.ReactJSX,
            verbatimModuleSyntax: true,
          },
        });
        return {
          format: 'module',
          source: transpiled.outputText,
          shortCircuit: true,
        };
      }
    }
    return nextLoad(url, context);
  },
});

const noopAsync = async () => {};
const noop = () => {};

async function loadTsxModule<TModule>(srcRelPath: string): Promise<TModule> {
  const moduleUrl = pathToFileURL(path.join(FRONTEND_SRC_DIR, srcRelPath)).href;
  return (await import(moduleUrl)) as TModule;
}

interface LoginFormComponentProps {
  isLoading: boolean;
  onLogin: (payload: { account: string; password: string }) => Promise<unknown>;
  onSuccess: () => void;
  onError: (msg: string | null) => void;
  onClearMessages: () => void;
}

interface RegisterFormComponentProps {
  isLoading: boolean;
  onRegister: (payload: {
    username: string;
    email: string | null;
    password: string;
    nickname: string;
  }) => Promise<unknown>;
  onSuccess: () => void;
  onError: (msg: string | null) => void;
  onClearMessages: () => void;
}

interface PasswordPanelComponentProps {
  onUpdatePassword: (payload: { currentPassword: string; newPassword: string }) => Promise<unknown>;
  onSuccess: (message: string) => void;
  onError: (msg: string | null) => void;
  onClearMessages: () => void;
}

interface ProfilePanelComponentProps {
  user: UserProfile;
  isLoading: boolean;
  onUpdateProfile: (payload: {
    nickname?: string;
    email?: string | null;
    avatar?: string;
  }) => Promise<unknown>;
  onUploadAvatar: (file: File) => Promise<{ url: string }>;
  onUpdatePassword: (payload: { currentPassword: string; newPassword: string }) => Promise<unknown>;
  onLogout: () => Promise<unknown>;
  onError: (msg: string | null) => void;
  onSuccess: (msg: string | null) => void;
  onClearMessages: () => void;
  defaultShowPasswordPanel?: boolean;
}

interface IconAppearanceEditorComponentProps {
  layout?: 'edit' | 'custom';
  name: string;
  onNameChange: (name: string) => void;
  nameLabel?: string;
  showUrlField?: boolean;
  url: string;
  onUrlChange: (url: string) => void;
  fetchButtonLabel?: string;
  fetchingIcon: boolean;
  onFetchIcon: () => void;
  icon: string;
  iconSourceDisplay: string;
  isCompactIcon: boolean;
  onIconUrlChange: (value: string) => void;
  onClearIcon?: () => void;
  showClearIconButton?: boolean;
  uploadingIcon: boolean;
  onLocalIconUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  iconText: string;
  onIconTextChange: (text: string) => void;
  bgColor: string;
  onBgColorChange: (color: string) => void;
  showSizeSelector?: boolean;
  size: '1x1' | '2x1' | '1x2' | '2x2' | '4x2';
  onSizeChange: (size: '1x1' | '2x1' | '1x2' | '2x2' | '4x2') => void;
  showIconifyHint?: boolean;
}

interface TileSizeSelectorComponentProps {
  value: '1x1' | '2x1' | '1x2' | '2x2' | '4x2';
  sizes?: ReadonlyArray<'1x1' | '2x1' | '1x2' | '2x2' | '4x2'>;
  onChange: (size: '1x1' | '2x1' | '1x2' | '2x2' | '4x2') => void;
}

interface DesktopDragOverlayContentComponentProps {
  activeDrag: ActiveDragMeta | null;
  safePageIndex: number;
  isDraggingOutOfFolder: boolean;
  iconRadius: number;
  dockIconSize: number;
  folderTileSize: number;
}

interface EditModeFloatingBarComponentProps {
  onAddIcon: () => void;
  onFinishEditMode: () => void;
}

describe('1. AuthModal split subforms (validation & SSR rendering)', () => {
  it('validates login, register, profile, and password inputs accurately', () => {
    assert.equal(isValidEmail('alice@example.com'), true);
    assert.equal(isValidEmail('invalid-email'), false);

    assert.equal(validateLoginInput('   ', 'secret'), '请输入用户名或邮箱');
    assert.equal(validateLoginInput('alice', ''), '请输入登录密码');
    assert.equal(validateLoginInput('alice', 'secret'), null);

    assert.equal(
      validateRegisterInput({
        username: 'ab',
        email: '',
        password: 'password123',
        confirmPassword: 'password123',
      }),
      '用户名长度需在 3 到 32 个字符之间',
    );
    assert.equal(
      validateRegisterInput({
        username: 'bad name!',
        email: '',
        password: 'password123',
        confirmPassword: 'password123',
      }),
      '用户名仅支持字母、数字、下划线、点或连字符',
    );
    assert.equal(
      validateRegisterInput({
        username: 'alice_01',
        email: 'bad-mail',
        password: 'password123',
        confirmPassword: 'password123',
      }),
      '请输入有效的电子邮箱地址',
    );
    assert.equal(
      validateRegisterInput({
        username: 'alice_01',
        email: 'alice@example.com',
        password: '123',
        confirmPassword: '123',
      }),
      '密码长度至少为 6 位',
    );
    assert.equal(
      validateRegisterInput({
        username: 'alice_01',
        email: 'alice@example.com',
        password: 'password123',
        confirmPassword: 'password456',
      }),
      '两次输入的密码不一致',
    );
    assert.equal(
      validateRegisterInput({
        username: 'alice_01',
        email: 'alice@example.com',
        password: 'password123',
        confirmPassword: 'password123',
      }),
      null,
    );

    assert.equal(validateProfileInput(''), null);
    assert.equal(validateProfileInput('not-an-email'), '请输入有效的邮箱格式');
    assert.equal(validateProfileInput('user@webdesk.dev'), null);

    assert.equal(
      validatePasswordChangeInput('', '123456'),
      '请输入当前密码，且新密码长度不少于 6 位',
    );
    assert.equal(
      validatePasswordChangeInput('oldpass', '12345'),
      '请输入当前密码，且新密码长度不少于 6 位',
    );
    assert.equal(validatePasswordChangeInput('oldpass', 'newpass123'), null);
  });

  it('renders LoginForm, RegisterForm, PasswordPanel, and ProfilePanel with safe avatar handling', async () => {
    const [{ LoginForm }, { RegisterForm }, { PasswordPanel }, { ProfilePanel }] =
      await Promise.all([
        loadTsxModule<{ LoginForm: React.FC<LoginFormComponentProps> }>(
          'components/modals/auth/LoginForm.tsx',
        ),
        loadTsxModule<{ RegisterForm: React.FC<RegisterFormComponentProps> }>(
          'components/modals/auth/RegisterForm.tsx',
        ),
        loadTsxModule<{ PasswordPanel: React.FC<PasswordPanelComponentProps> }>(
          'components/modals/auth/PasswordPanel.tsx',
        ),
        loadTsxModule<{ ProfilePanel: React.FC<ProfilePanelComponentProps> }>(
          'components/modals/auth/ProfilePanel.tsx',
        ),
      ]);

    const loginIdleHtml = renderToStaticMarkup(
      React.createElement(LoginForm, {
        isLoading: false,
        onLogin: noopAsync,
        onSuccess: noop,
        onError: noop,
        onClearMessages: noop,
      }),
    );
    assert.ok(loginIdleHtml.includes('用户名或邮箱'));
    assert.ok(
      loginIdleHtml.includes('autoComplete="username"') ||
        loginIdleHtml.includes('autocomplete="username"'),
    );
    assert.ok(loginIdleHtml.includes('立即登录'));

    const loginBusyHtml = renderToStaticMarkup(
      React.createElement(LoginForm, {
        isLoading: true,
        onLogin: noopAsync,
        onSuccess: noop,
        onError: noop,
        onClearMessages: noop,
      }),
    );
    assert.ok(loginBusyHtml.includes('正在登录...'));
    assert.ok(loginBusyHtml.includes('disabled=""'));

    const registerHtml = renderToStaticMarkup(
      React.createElement(RegisterForm, {
        isLoading: false,
        onRegister: noopAsync,
        onSuccess: noop,
        onError: noop,
        onClearMessages: noop,
      }),
    );
    assert.ok(registerHtml.includes('用户名 *'));
    assert.ok(registerHtml.includes('电子邮箱（可选）'));
    assert.ok(registerHtml.includes('确认密码 *'));
    assert.ok(registerHtml.includes('注册并开启云同步'));

    const passwordHtml = renderToStaticMarkup(
      React.createElement(PasswordPanel, {
        onUpdatePassword: noopAsync,
        onSuccess: noop,
        onError: noop,
        onClearMessages: noop,
      }),
    );
    assert.ok(passwordHtml.includes('修改密码'));
    assert.ok(passwordHtml.includes('当前密码'));
    assert.ok(passwordHtml.includes('确认修改密码'));

    const userWithSafeAvatar: UserProfile = {
      id: 'u-1',
      username: 'alice',
      nickname: 'Alice',
      email: 'alice@example.com',
      avatar: '/uploads/alice.webp',
      createdAt: '2026-12-01T08:00:00Z',
    };
    const profileSafeHtml = renderToStaticMarkup(
      React.createElement(ProfilePanel, {
        user: userWithSafeAvatar,
        isLoading: false,
        onUpdateProfile: noopAsync,
        onUploadAvatar: async () => ({ url: '/uploads/new.webp' }),
        onUpdatePassword: noopAsync,
        onLogout: noopAsync,
        onError: noop,
        onSuccess: noop,
        onClearMessages: noop,
        defaultShowPasswordPanel: true,
      }),
    );
    assert.ok(profileSafeHtml.includes('@alice'));
    assert.ok(profileSafeHtml.includes('src="/uploads/alice.webp"'));
    assert.ok(profileSafeHtml.includes('收起修改密码'));
    assert.ok(profileSafeHtml.includes('确认修改密码'));
    assert.ok(profileSafeHtml.includes('退出当前账号'));

    const userWithUnsafeAvatar: UserProfile = {
      ...userWithSafeAvatar,
      avatar: 'javascript:alert(1)',
    };
    const profileUnsafeHtml = renderToStaticMarkup(
      React.createElement(ProfilePanel, {
        user: userWithUnsafeAvatar,
        isLoading: false,
        onUpdateProfile: noopAsync,
        onUploadAvatar: async () => ({ url: '/uploads/new.webp' }),
        onUpdatePassword: noopAsync,
        onLogout: noopAsync,
        onError: noop,
        onSuccess: noop,
        onClearMessages: noop,
      }),
    );
    assert.ok(!profileUnsafeHtml.includes('javascript:alert(1)'));
    assert.ok(!profileUnsafeHtml.includes('<img '));
    assert.ok(profileUnsafeHtml.includes('>A<'));
  });
});

describe('2. Shared IconAppearanceEditor, helpers & EditItemModal reset architecture', () => {
  it('formats compact icon sources and manages iconify metadata cleanly', () => {
    assert.equal(isCompactIconSource('https://example.com/icon.png'), false);
    assert.equal(isCompactIconSource('idb://icon-abc123'), true);
    assert.equal(isCompactIconSource('data:image/png;base64,AAAA'), true);

    assert.equal(
      formatIconSourceDisplay('https://example.com/icon.png'),
      'https://example.com/icon.png',
    );
    assert.equal(formatIconSourceDisplay('idb://icon-abc123'), '[本地高清缓存] idb://icon-abc123');
    assert.equal(
      formatIconSourceDisplay('data:image/png;base64,AAAA', 'mdi:github'),
      '[Iconify 2x 位图] mdi:github',
    );
    assert.equal(formatIconSourceDisplay('data:image/png;base64,AAAA'), '[内联优化位图 DataURI]');

    const cfg = { city: '上海', iconifyId: 'mdi:weather', iconifyColor: '#ffffff' };
    assert.deepEqual(extractIconifyMeta(cfg), {
      iconifyId: 'mdi:weather',
      iconifyColor: '#ffffff',
    });
    assert.deepEqual(stripIconifyMetaFromConfig(cfg), { city: '上海' });
    assert.equal(extractIconifyMeta({ city: '上海' }), null);

    assert.equal(resolveHostnameFallbackName('https://www.github.com/explore'), 'github.com');
    assert.equal(resolveHostnameFallbackName('not-a-url'), '');
  });

  it('renders IconAppearanceEditor in edit/custom layouts and verifies EditItemModal removes eslint-disable', async () => {
    const { IconAppearanceEditor, TileSizeSelector } = await loadTsxModule<{
      IconAppearanceEditor: React.FC<IconAppearanceEditorComponentProps>;
      TileSizeSelector: React.FC<TileSizeSelectorComponentProps>;
    }>('components/modals/shared/IconAppearanceEditor.tsx');

    const editLayoutHtml = renderToStaticMarkup(
      React.createElement(IconAppearanceEditor, {
        layout: 'edit',
        name: 'GitHub',
        onNameChange: noop,
        showUrlField: true,
        url: 'https://github.com',
        onUrlChange: noop,
        fetchingIcon: false,
        onFetchIcon: noop,
        icon: 'https://github.com/favicon.ico',
        iconSourceDisplay: 'https://github.com/favicon.ico',
        isCompactIcon: false,
        onIconUrlChange: noop,
        uploadingIcon: false,
        onLocalIconUpload: noop,
        iconText: 'GH',
        onIconTextChange: noop,
        bgColor: '#1890ff',
        onBgColorChange: noop,
        showSizeSelector: true,
        size: '2x1',
        onSizeChange: noop,
        showIconifyHint: true,
      }),
    );
    assert.ok(editLayoutHtml.includes('抓取图标'));
    assert.ok(editLayoutHtml.includes('本地上传'));
    assert.ok(editLayoutHtml.includes('右侧可搜索 20万+ 矢量图标并自由着色'));
    assert.ok(editLayoutHtml.includes('>2x1<'));
    assert.ok(editLayoutHtml.includes('>4x2<'));

    const customLayoutHtml = renderToStaticMarkup(
      React.createElement(IconAppearanceEditor, {
        layout: 'custom',
        name: 'Docs',
        onNameChange: noop,
        nameLabel: '图标名称',
        showUrlField: true,
        url: 'https://docs.example.com',
        onUrlChange: noop,
        fetchButtonLabel: '获取图标',
        fetchingIcon: false,
        onFetchIcon: noop,
        icon: 'data:image/png;base64,AAAA',
        iconSourceDisplay: '[Iconify 2x 位图] mdi:book',
        isCompactIcon: true,
        onIconUrlChange: noop,
        onClearIcon: noop,
        showClearIconButton: true,
        uploadingIcon: false,
        onLocalIconUpload: noop,
        iconText: 'DC',
        onIconTextChange: noop,
        bgColor: '#6366f1',
        onBgColorChange: noop,
        showSizeSelector: true,
        size: '1x1',
        onSizeChange: noop,
      }),
    );
    assert.ok(customLayoutHtml.includes('获取图标'));
    assert.ok(customLayoutHtml.includes('[Iconify 2x 位图] mdi:book'));
    assert.ok(customLayoutHtml.includes('readOnly=""') || customLayoutHtml.includes('readonly=""'));
    assert.ok(customLayoutHtml.includes('>清除<'));

    const restrictedSizeHtml = renderToStaticMarkup(
      React.createElement(TileSizeSelector, {
        value: '2x2',
        sizes: ['2x2', '4x2'],
        onChange: noop,
      }),
    );
    assert.ok(restrictedSizeHtml.includes('>2x2<'));
    assert.ok(restrictedSizeHtml.includes('>4x2<'));
    assert.ok(!restrictedSizeHtml.includes('>1x1<'));

    const editModalSource = fs.readFileSync(
      path.join(FRONTEND_SRC_DIR, 'components/modals/EditItemModal.tsx'),
      'utf8',
    );
    assert.ok(
      !editModalSource.includes('eslint-disable'),
      'EditItemModal.tsx must not contain eslint-disable suppressions',
    );
    assert.ok(
      editModalSource.includes('key={editingItem.item.id}'),
      'EditItemModal.tsx must reset inner form state via key={editingItem.item.id}',
    );
  });
});

describe('3. Search hooks & keyboard navigation helpers (useSearchSuggestions & useSearchKeyboardNav)', () => {
  it('guards suggestion requests with AbortController and monotonic sequence ids', async () => {
    assert.equal(isAbortError(Object.assign(new Error('Aborted'), { name: 'AbortError' })), true);
    assert.equal(isAbortError(new Error('Network error')), false);
    assert.deepEqual(normalizeSuggestionList(['a', 'b', 'c'], 2), ['a', 'b']);
    assert.deepEqual(normalizeSuggestionList(undefined, 6), []);

    const resolvers: Array<{
      signal: AbortSignal;
      resolve: (value: { suggestions: string[] }) => void;
      reject: (reason?: unknown) => void;
    }> = [];

    const requester = createSuggestionRequester(
      (_q, _engine, { signal }) =>
        new Promise((resolve, reject) => {
          resolvers.push({ signal, resolve, reject });
        }),
    );

    const received: string[][] = [];
    const firstCtrl = requester.request('we', 'baidu', (list) => received.push(list), 4);
    const secondCtrl = requester.request('webdesk', 'baidu', (list) => received.push(list), 4);

    assert.equal(firstCtrl.signal.aborted, true, 'Older suggestion request must be aborted');
    assert.equal(secondCtrl.signal.aborted, false);

    // Late resolution from stale 1st request must be ignored
    resolvers[0].resolve({ suggestions: ['stale-1', 'stale-2'] });
    resolvers[1].resolve({ suggestions: ['webdesk', 'webdesk cloud', 'webdesk dock', 's4', 's5'] });
    await Promise.resolve();
    await Promise.resolve();

    assert.deepEqual(received, [['webdesk', 'webdesk cloud', 'webdesk dock', 's4']]);

    // Non-abort error clears suggestions to []
    requester.request('err-query', 'google', (list) => received.push(list));
    resolvers[2].reject(new Error('502 Bad Gateway'));
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(received[1], []);

    // Manual abortPending aborts active request and ignores AbortError
    const thirdCtrl = requester.request('cancel-me', 'bing', (list) => received.push(list));
    requester.abortPending();
    assert.equal(thirdCtrl.signal.aborted, true);
    resolvers[3].reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(received.length, 2);
  });

  it('builds navigable rows, computes default highlight, steps index, and resolves Enter actions', () => {
    const sampleHit = {
      uid: 'bm-1',
      kind: 'bookmark' as const,
      id: 'item-1',
      title: 'GitHub',
      subtitle: 'github.com',
      breadcrumb: '工作台',
      pageIndex: 0,
      url: 'https://github.com',
    };

    // Closed popover yields no rows
    assert.deepEqual(
      buildNavigableRows({
        isOpen: false,
        trimmedQuery: 'git',
        directUrl: null,
        localHits: [sampleHit],
        suggestions: ['github'],
        searchHistory: ['old'],
        showHistory: true,
        showSuggestions: true,
        localSearchFirst: true,
      }),
      [],
    );

    // Empty query returns up to 12 history entries
    const manyHistory = Array.from({ length: 15 }, (_, i) => `q-${i}`);
    const historyRows = buildNavigableRows({
      isOpen: true,
      trimmedQuery: '',
      directUrl: null,
      localHits: [],
      suggestions: [],
      searchHistory: manyHistory,
      showHistory: true,
      showSuggestions: true,
      localSearchFirst: false,
    });
    assert.equal(historyRows.length, 12);
    assert.equal(historyRows[0]?.kind, 'history');

    // Local-search-first without directUrl inserts web-search fallback row after local hits
    const localFirstRows = buildNavigableRows({
      isOpen: true,
      trimmedQuery: 'git',
      directUrl: null,
      localHits: [sampleHit],
      suggestions: ['github actions'],
      searchHistory: [],
      showHistory: true,
      showSuggestions: true,
      localSearchFirst: true,
    });
    assert.deepEqual(
      localFirstRows.map((r) => r.kind),
      ['local', 'web-search', 'suggestion'],
    );

    // Direct URL puts direct-url + web-search first
    const directUrlRows = buildNavigableRows({
      isOpen: true,
      trimmedQuery: 'https://github.com',
      directUrl: 'https://github.com',
      localHits: [sampleHit],
      suggestions: [],
      searchHistory: [],
      showHistory: true,
      showSuggestions: true,
      localSearchFirst: true,
    });
    assert.deepEqual(
      directUrlRows.map((r) => r.kind),
      ['direct-url', 'web-search', 'local'],
    );

    assert.equal(
      computeDefaultActiveIndex({
        trimmedQuery: '',
        directUrl: null,
        localSearchFirst: true,
        localHitsCount: 2,
      }),
      -1,
    );
    assert.equal(
      computeDefaultActiveIndex({
        trimmedQuery: 'github.com',
        directUrl: 'https://github.com',
        localSearchFirst: false,
        localHitsCount: 0,
      }),
      0,
    );
    assert.equal(
      computeDefaultActiveIndex({
        trimmedQuery: 'git',
        directUrl: null,
        localSearchFirst: true,
        localHitsCount: 1,
      }),
      0,
    );
    assert.equal(
      computeDefaultActiveIndex({
        trimmedQuery: 'git',
        directUrl: null,
        localSearchFirst: false,
        localHitsCount: 1,
      }),
      -1,
    );

    assert.equal(stepActiveIndex(-1, 1, 3), 0);
    assert.equal(stepActiveIndex(2, 1, 3), 0);
    assert.equal(stepActiveIndex(0, -1, 3), 2);
    assert.equal(stepActiveIndex(-1, -1, 3), 2);
    assert.equal(stepActiveIndex(0, 1, 0), -1);

    assert.equal(cycleEngineIndex(0, 1, 3), 1);
    assert.equal(cycleEngineIndex(0, -1, 3), 2);

    // Enter key resolution matrix
    assert.deepEqual(
      resolveEnterKeyAction({
        translateOpen: true,
        shiftKey: true,
        ctrlOrMetaKey: false,
        altKey: false,
        query: 'hello',
        trimmedQuery: 'hello',
        directUrl: null,
        activeIndex: -1,
        navigableRows: [],
        localHits: [],
      }),
      { type: 'translate-external' },
    );
    assert.deepEqual(
      resolveEnterKeyAction({
        translateOpen: false,
        shiftKey: false,
        ctrlOrMetaKey: true,
        altKey: false,
        query: 'git',
        trimmedQuery: 'git',
        directUrl: null,
        activeIndex: -1,
        navigableRows: localFirstRows,
        localHits: [sampleHit],
      }),
      { type: 'locate-local-hit', hit: sampleHit },
    );
    assert.deepEqual(
      resolveEnterKeyAction({
        translateOpen: false,
        shiftKey: false,
        ctrlOrMetaKey: false,
        altKey: true,
        query: 'git',
        trimmedQuery: 'git',
        directUrl: null,
        activeIndex: -1,
        navigableRows: localFirstRows,
        localHits: [sampleHit],
      }),
      { type: 'execute-local-hit', hit: sampleHit },
    );
    assert.deepEqual(
      resolveEnterKeyAction({
        translateOpen: false,
        shiftKey: false,
        ctrlOrMetaKey: false,
        altKey: false,
        query: 'git',
        trimmedQuery: 'git',
        directUrl: null,
        activeIndex: 2,
        navigableRows: localFirstRows,
        localHits: [sampleHit],
      }),
      { type: 'web-search', query: 'github actions', syncQueryText: true },
    );
  });
});

describe('4. DesktopDnd collision detection, drag feedback logic & overlay rendering', () => {
  const linkItemA: DesktopItem = {
    id: 'link-a',
    type: 'link',
    name: 'GitHub',
    size: '1x1',
    url: 'https://github.com',
  };
  const linkItemB: DesktopItem = {
    id: 'link-b',
    type: 'link',
    name: 'MDN',
    size: '1x1',
    url: 'https://developer.mozilla.org',
  };
  const folderItem: DesktopItem = {
    id: 'folder-1',
    type: 'folder',
    name: '开发工具',
    size: '1x1',
    children: [linkItemB],
  };
  const widgetItem: DesktopItem = {
    id: 'widget-1',
    type: 'widget',
    name: '天气',
    size: '2x2',
    widgetType: 'weather',
  };
  const dockItem: DockItem = {
    id: 'dock-1',
    type: 'link',
    name: 'Mail',
    url: 'https://mail.example.com',
  };

  it('validates DragZone type guards and active drag payload parsing', () => {
    assert.equal(isDragZone('grid'), true);
    assert.equal(isDragZone('dock'), true);
    assert.equal(isDragZone('folder-item'), true);
    assert.equal(isDragZone('unknown'), false);

    assert.deepEqual(parseActiveDragData(null), {});
    assert.deepEqual(
      parseActiveDragData({
        zone: 'folder-item',
        itemId: 'link-b',
        item: linkItemB,
        folderId: 'folder-1',
        pageIndex: 0,
      }),
      {
        zone: 'folder-item',
        itemId: 'link-b',
        item: linkItemB,
        dockItem: undefined,
        folderId: 'folder-1',
        pageIndex: 0,
      },
    );
  });

  it('routes collisions cleanly by zone without backdrop bleed', () => {
    const makeContainer = (id: string): DroppableContainer =>
      ({
        id,
        key: id,
        disabled: false,
        node: { current: null },
        rect: { current: null },
        data: { current: {} },
      }) as DroppableContainer;

    const allContainers = [
      makeContainer('grid:link-a'),
      makeContainer('grid:link-b'),
      makeContainer('zone:grid-stage'),
      makeContainer('dock:dock-1'),
      makeContainer('zone:dock-bar'),
      makeContainer('pagedot:1'),
      makeContainer('folder-item:link-b'),
    ];

    const panelRect = { left: 100, right: 400, top: 100, bottom: 400 };

    const seenBuckets: string[][] = [];
    const mockPointerWithin: CollisionDetection = (args) => {
      const ids = args.droppableContainers.map((c) => String(c.id));
      seenBuckets.push(ids);
      if (ids.includes('dock:dock-1') && args.pointerCoordinates?.y === 600) {
        return [{ id: 'zone:dock-bar' }, { id: 'dock:dock-1' }];
      }
      if (ids.includes('pagedot:1') && args.pointerCoordinates?.y === 550) {
        return [{ id: 'pagedot:1' }];
      }
      if (ids.includes('folder-item:link-b') && args.pointerCoordinates?.x === 200) {
        return [{ id: 'folder-item:link-b' }];
      }
      return [];
    };

    const mockClosestCenter: CollisionDetection = (args) => {
      const first = args.droppableContainers[0];
      return first ? [{ id: first.id }] : [];
    };

    const detect = createDesktopCollisionDetection(() => panelRect, {
      pointerWithinFn: mockPointerWithin,
      closestCenterFn: mockClosestCenter,
    });

    const baseArgs = {
      collisionRect: { left: 0, top: 0, width: 64, height: 64, right: 64, bottom: 64 },
      droppableRects: new Map(),
      droppableContainers: allContainers,
    };

    const makeActive = (id: string, zone: 'grid' | 'dock' | 'folder-item'): Active => ({
      id,
      data: { current: { zone } },
      rect: { current: { initial: null, translated: null } },
    });

    // 1. Grid drag over DockBar prioritizes specific dock item over zone:dock-bar
    const gridOverDock = detect({
      ...baseArgs,
      active: makeActive('grid:link-a', 'grid'),
      pointerCoordinates: { x: 200, y: 600 },
    });
    assert.deepEqual(
      gridOverDock.map((c) => c.id),
      ['dock:dock-1'],
    );

    // 2. Grid drag in open area falls back to closestCenter on grid tiles only
    const gridFallback = detect({
      ...baseArgs,
      active: makeActive('grid:link-a', 'grid'),
      pointerCoordinates: { x: 50, y: 50 },
    });
    assert.deepEqual(
      gridFallback.map((c) => c.id),
      ['grid:link-a'],
    );

    // 3. Folder-item inside panel hits folder-item targets; outside panel switches to floating external targets
    assert.equal(isPointOutsideBounds({ x: 200, y: 200 }, panelRect, 22), false);
    assert.equal(isPointOutsideBounds({ x: 500, y: 550 }, panelRect, 22), true);

    const insideFolder = detect({
      ...baseArgs,
      active: makeActive('folder-item:link-b', 'folder-item'),
      pointerCoordinates: { x: 200, y: 200 },
    });
    assert.deepEqual(
      insideFolder.map((c) => c.id),
      ['folder-item:link-b'],
    );

    const outsideFolderOverPageDot = detect({
      ...baseArgs,
      active: makeActive('folder-item:link-b', 'folder-item'),
      pointerCoordinates: { x: 500, y: 550 },
    });
    assert.deepEqual(
      outsideFolderOverPageDot.map((c) => c.id),
      ['pagedot:1'],
    );
    assert.ok(seenBuckets.length >= 4);
  });

  it('evaluates static-grid zero-dwell merge cores, insertion-bar reorder indices, and drag-end decisions across zones', () => {
    assert.equal(isDockCompatibleDesktopItem(linkItemA), true);
    assert.equal(isDockCompatibleDesktopItem(folderItem), false);
    assert.equal(isDockCompatibleDesktopItem(widgetItem), false);

    assert.equal(canDesktopItemsMerge(linkItemA, linkItemB), true);
    assert.equal(canDesktopItemsMerge(linkItemA, folderItem), true);
    assert.equal(canDesktopItemsMerge(linkItemA, widgetItem), false);
    assert.equal(canDesktopItemsMerge(linkItemA, linkItemA), false);

    const overRect = { left: 100, top: 100, width: 100, height: 100 };
    // Regular icon target uses 68% core ([116, 184]):
    assert.equal(isInCenterMergeCore({ x: 150, y: 150 }, null, overRect, 'link'), true);
    assert.equal(isInCenterMergeCore({ x: 112, y: 150 }, null, overRect, 'link'), false);
    // Existing folder target uses generous 82% core ([109, 191]):
    assert.equal(isInCenterMergeCore({ x: 112, y: 150 }, null, overRect, 'folder'), true);
    assert.equal(isInCenterMergeCore({ x: 105, y: 150 }, null, overRect, 'folder'), false);
    // Point outside tile rect (in inter-tile gap) never triggers merge
    assert.equal(isInCenterMergeCore({ x: 88, y: 150 }, null, overRect, 'folder'), false);

    // Reorder target index computation across all relative slots
    assert.equal(computeReorderTargetIndex(0, 1, 'before'), null); // adjacent no-op
    assert.equal(computeReorderTargetIndex(0, 1, 'after'), 1);
    assert.equal(computeReorderTargetIndex(0, 2, 'before'), 1);
    assert.equal(computeReorderTargetIndex(0, 3, 'after'), 3);
    assert.equal(computeReorderTargetIndex(3, 2, 'after'), null); // adjacent no-op
    assert.equal(computeReorderTargetIndex(3, 2, 'before'), 2);
    assert.equal(computeReorderTargetIndex(3, 0, 'before'), 0);
    assert.equal(computeReorderTargetIndex(2, 0, 'after'), 1);

    const pageItems: DesktopItem[] = [linkItemA, linkItemB, folderItem, widgetItem];

    // Zero-dwell instant merge on link center -> create new folder
    const linkMergeIntent = evaluateGridDropIntent({
      activeDrag: { zone: 'grid', itemId: linkItemA.id, item: linkItemA },
      overRawId: `grid:${linkItemB.id}`,
      overRect,
      activeTranslatedRect: null,
      currentPointer: { x: 150, y: 150 },
      pageItems,
    });
    assert.deepEqual(linkMergeIntent, {
      kind: 'merge',
      targetId: linkItemB.id,
      label: '松手新建文件夹',
    });
    assert.deepEqual(extractGridVisualFeedback(linkMergeIntent), {
      mergeTargetId: linkItemB.id,
      mergeTargetLabel: '松手新建文件夹',
      insertionIndicator: null,
    });

    // Zero-dwell instant merge on folder center -> drop into existing folder
    assert.deepEqual(
      evaluateGridDropIntent({
        activeDrag: { zone: 'grid', itemId: linkItemA.id, item: linkItemA },
        overRawId: `grid:${folderItem.id}`,
        overRect,
        activeTranslatedRect: null,
        currentPointer: { x: 112, y: 150 },
        pageItems,
      }),
      { kind: 'merge', targetId: folderItem.id, label: '松手移入「开发工具」' },
    );

    // Outer edge of folder -> reorder insertion indicator (before folderItem at idx 2 -> toIdx 1)
    const edgeReorderIntent = evaluateGridDropIntent({
      activeDrag: { zone: 'grid', itemId: linkItemA.id, item: linkItemA },
      overRawId: `grid:${folderItem.id}`,
      overRect,
      activeTranslatedRect: null,
      currentPointer: { x: 104, y: 150 },
      pageItems,
    });
    assert.deepEqual(edgeReorderIntent, {
      kind: 'reorder',
      targetId: folderItem.id,
      placement: 'before',
      toIdx: 1,
    });
    assert.deepEqual(extractGridVisualFeedback(edgeReorderIntent), {
      mergeTargetId: null,
      mergeTargetLabel: null,
      insertionIndicator: { targetId: folderItem.id, placement: 'before' },
    });

    // Adjacent left edge of linkItemB (index 1) while dragging linkItemA (index 0) is a no-op
    assert.deepEqual(
      evaluateGridDropIntent({
        activeDrag: { zone: 'grid', itemId: linkItemA.id, item: linkItemA },
        overRawId: `grid:${linkItemB.id}`,
        overRect,
        activeTranslatedRect: null,
        currentPointer: { x: 104, y: 150 },
        pageItems,
      }),
      { kind: 'none' },
    );

    // Widget never triggers merge even at dead center; resolves to reorder instead
    assert.deepEqual(
      evaluateGridDropIntent({
        activeDrag: { zone: 'grid', itemId: linkItemA.id, item: linkItemA },
        overRawId: `grid:${widgetItem.id}`,
        overRect,
        activeTranslatedRect: null,
        currentPointer: { x: 155, y: 150 },
        pageItems,
      }),
      { kind: 'reorder', targetId: widgetItem.id, placement: 'after', toIdx: 3 },
    );

    // Dock icon hovering over folder center -> dock-to-folder
    assert.deepEqual(
      evaluateGridDropIntent({
        activeDrag: { zone: 'dock', itemId: dockItem.id, dockItem },
        overRawId: `grid:${folderItem.id}`,
        overRect,
        activeTranslatedRect: null,
        currentPointer: { x: 150, y: 150 },
        pageItems,
      }),
      { kind: 'dock-to-folder', targetId: folderItem.id, label: '松手移入「开发工具」' },
    );

    assert.equal(isDockDropHighlighted('dock:dock-1', true, 'grid'), true);
    assert.equal(isDockDropHighlighted('dock:dock-1', true, 'dock'), false);
    assert.equal(parseHoveredPageDotIndex('pagedot:1', 'grid', 3, 0), 1);
    assert.equal(parseHoveredPageDotIndex('pagedot:0', 'grid', 3, 0), null);
    assert.equal(parseHoveredPageDotIndex('pagedot:0', 'folder-item', 3, 0), 0);

    const pages = [
      { name: '首页', items: [linkItemA, linkItemB, folderItem] },
      { name: '娱乐', items: [] },
    ];

    // Instant zero-dwell drop onto folder center -> merge-grid-items
    const gridDrag: ActiveDragMeta = {
      dndId: 'grid:link-a',
      zone: 'grid',
      itemId: 'link-a',
      item: linkItemA,
      canMoveToDock: true,
    };
    assert.deepEqual(
      resolveDragEndDecision({
        drag: gridDrag,
        overRawId: 'grid:folder-1',
        overRect,
        finalPointer: { x: 150, y: 150 },
        panelRect: null,
        alreadyDeliveredPage: null,
        activePageIdx: 0,
        pages,
        dock: [dockItem],
      }),
      {
        type: 'merge-grid-items',
        pageIndex: 0,
        activeId: 'link-a',
        overId: 'folder-1',
      },
    );

    // Drop on right outer edge of linkItemB -> reorder-grid
    assert.deepEqual(
      resolveDragEndDecision({
        drag: gridDrag,
        overRawId: 'grid:link-b',
        overRect,
        finalPointer: { x: 196, y: 150 },
        panelRect: null,
        alreadyDeliveredPage: null,
        activePageIdx: 0,
        pages,
        dock: [dockItem],
      }),
      { type: 'reorder-grid', pageIndex: 0, fromIdx: 0, toIdx: 1 },
    );

    // Folder child dragged outside panel moves out to desktop
    const folderDrag: ActiveDragMeta = {
      dndId: 'folder-item:link-b',
      zone: 'folder-item',
      itemId: 'link-b',
      item: linkItemB,
      folderId: 'folder-1',
      canMoveToDock: true,
    };
    assert.deepEqual(
      resolveDragEndDecision({
        drag: folderDrag,
        overRawId: null,
        finalPointer: { x: 600, y: 600 },
        panelRect: { left: 100, right: 400, top: 100, bottom: 400 },
        alreadyDeliveredPage: null,
        activePageIdx: 0,
        pages,
        dock: [dockItem],
      }),
      {
        type: 'move-out-of-folder',
        folderId: 'folder-1',
        itemId: 'link-b',
        pageIndex: 0,
        toastMessage: '已将「MDN」移出到桌面',
      },
    );

    // Dock item dropped onto folder center moves directly into folder
    const dockDrag: ActiveDragMeta = {
      dndId: 'dock:dock-1',
      zone: 'dock',
      itemId: 'dock-1',
      dockItem,
      canMoveToDock: true,
    };
    assert.deepEqual(
      resolveDragEndDecision({
        drag: dockDrag,
        overRawId: 'grid:folder-1',
        overRect,
        finalPointer: { x: 150, y: 150 },
        panelRect: null,
        alreadyDeliveredPage: null,
        activePageIdx: 0,
        pages,
        dock: [dockItem],
      }),
      {
        type: 'move-dock-to-folder',
        itemId: 'dock-1',
        targetFolderId: 'folder-1',
      },
    );

    // Dock item dropped onto regular grid tile edge moves back to desktop at exact slot
    assert.deepEqual(
      resolveDragEndDecision({
        drag: dockDrag,
        overRawId: 'grid:link-b',
        overRect,
        finalPointer: { x: 120, y: 150 },
        panelRect: null,
        alreadyDeliveredPage: null,
        activePageIdx: 0,
        pages,
        dock: [dockItem],
      }),
      {
        type: 'move-dock-to-grid',
        itemId: 'dock-1',
        gridIndex: 1,
        toastMessage: '已将「Mail」移回桌面',
      },
    );
  });

  it('renders DesktopDragOverlayContent / EditModeFloatingBar and confirms redundant DesktopDnd context removal', async () => {
    const { DesktopDragOverlayContent, EditModeFloatingBar } = await loadTsxModule<{
      DesktopDragOverlayContent: React.FC<DesktopDragOverlayContentComponentProps>;
      EditModeFloatingBar: React.FC<EditModeFloatingBarComponentProps>;
    }>('components/desktop/dnd/DesktopDragOverlay.tsx');

    const folderOutHtml = renderToStaticMarkup(
      React.createElement(DesktopDragOverlayContent, {
        activeDrag: {
          dndId: 'folder-item:link-b',
          zone: 'folder-item',
          itemId: 'link-b',
          item: linkItemB,
          folderId: 'folder-1',
          canMoveToDock: true,
        },
        safePageIndex: 0,
        isDraggingOutOfFolder: true,
        iconRadius: 16,
        dockIconSize: 52,
        folderTileSize: 64,
      }),
    );
    assert.ok(folderOutHtml.includes('松手移出到桌面'));
    assert.ok(folderOutHtml.includes('MDN'));

    const toolbarHtml = renderToStaticMarkup(
      React.createElement(EditModeFloatingBar, {
        onAddIcon: noop,
        onFinishEditMode: noop,
      }),
    );
    assert.ok(toolbarHtml.includes('桌面整理模式操作栏'));
    assert.ok(toolbarHtml.includes('完成整理 (Esc)'));

    const coordinatorSrc = fs.readFileSync(
      path.join(FRONTEND_SRC_DIR, 'components/desktop/DesktopDndCoordinator.tsx'),
      'utf8',
    );
    const indexSrc = fs.readFileSync(
      path.join(FRONTEND_SRC_DIR, 'components/desktop/index.ts'),
      'utf8',
    );
    assert.ok(!coordinatorSrc.includes('DesktopDndReactContext'));
    assert.ok(!coordinatorSrc.includes('useDesktopDnd'));
    assert.ok(!indexSrc.includes('useDesktopDnd'));
    assert.ok(!indexSrc.includes('DesktopDndContextValue'));
  });
});
