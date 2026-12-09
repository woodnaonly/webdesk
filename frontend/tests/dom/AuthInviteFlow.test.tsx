import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '@/App';
import { authApi } from '@/api/endpoints';
import { AuthModal } from '@/components/modals/AuthModal';
import { createDefaultDesktopConfig } from '@/data/defaultPresets';
import { setLocale } from '@/i18n';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import { toast } from '@/utils/toastBus';

function resetStores(): void {
  localStorage.clear();
  setLocale('zh-CN');
  const defaults = createDefaultDesktopConfig();
  useDesktopStore.setState({
    pages: [{ id: 'p-test', name: '主页', items: [] }],
    currentPage: 0,
    dock: [],
    searchEngines: defaults.searchEngines,
    activeEngineId: defaults.searchEngines[0]?.id ?? 'baidu',
    searchHistory: [],
    settings: {
      ...defaults.settings,
      layout: { ...defaults.settings.layout, mode: 'widget' },
      wallpaper: {
        ...defaults.settings.wallpaper,
        type: 'gradient',
        value: 'linear-gradient(135deg, #1d4ed8 0%, #7c3aed 100%)',
        autoRotateBing: false,
      },
    },
    favoriteWallpapers: [],
    widgetData: defaults.widgetData,
    isPreviewMode: false,
    cloudSyncEnabled: false,
    boundUserId: null,
  });
  useAuthStore.setState({
    isAuthenticated: false,
    user: null,
    isLoading: false,
    isInitialized: true,
    error: null,
    pendingMerge: null,
  });
  useModalStore.setState({
    activeModal: null,
    authInitialTab: 'login',
    authPrefillInviteCode: '',
    openFolderId: null,
    contextMenu: null,
    iframePreview: null,
    confirmDialog: null,
    rescueModalOpen: false,
  });
}

describe('AuthModal registration policy modes & ?invite= direct link handoff', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    resetStores();
  });

  afterEach(() => {
    cleanup();
    window.history.replaceState({}, '', '/');
    localStorage.clear();
    setLocale('zh-CN');
    vi.restoreAllMocks();
  });

  it('hides invite code input in open mode and submits without inviteCode', async () => {
    vi.spyOn(authApi, 'getPolicy').mockResolvedValue({
      registrationMode: 'open',
      allowRegistration: true,
      inviteCodeRequired: false,
    });
    const registerSpy = vi.fn().mockResolvedValue({
      id: 'u-1',
      username: 'newuser',
      email: null,
      nickname: 'newuser',
      avatar: null,
      createdAt: '2026-12-09T00:00:00Z',
    });
    useAuthStore.setState({ register: registerSpy });

    const onClose = vi.fn();
    render(<AuthModal open onClose={onClose} initialMode="register" />);

    await waitFor(() => {
      expect(authApi.getPolicy).toHaveBeenCalled();
    });
    expect(screen.queryByLabelText('邀请码 *')).toBeNull();

    fireEvent.change(screen.getByLabelText('用户名 *'), { target: { value: 'newuser' } });
    fireEvent.change(screen.getByLabelText('设置密码 *'), { target: { value: 'secret123' } });
    fireEvent.change(screen.getByLabelText('确认密码 *'), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('button', { name: '注册并开启云同步' }));

    await waitFor(() => {
      expect(registerSpy).toHaveBeenCalledWith({
        username: 'newuser',
        email: null,
        password: 'secret123',
        nickname: 'newuser',
      });
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('shows required invite code input in invite_only mode, validates empty code, and normalizes input', async () => {
    vi.spyOn(authApi, 'getPolicy').mockResolvedValue({
      registrationMode: 'invite_only',
      allowRegistration: true,
      inviteCodeRequired: true,
    });
    const registerSpy = vi.fn().mockResolvedValue({
      id: 'u-2',
      username: 'invited',
      email: null,
      nickname: 'invited',
      avatar: null,
      createdAt: '2026-12-09T00:00:00Z',
    });
    useAuthStore.setState({ register: registerSpy });

    const onClose = vi.fn();
    render(<AuthModal open onClose={onClose} initialMode="register" />);

    const inviteInput = await screen.findByLabelText('邀请码 *');
    fireEvent.change(screen.getByLabelText('用户名 *'), { target: { value: 'invited' } });
    fireEvent.change(screen.getByLabelText('设置密码 *'), { target: { value: 'secret123' } });
    fireEvent.change(screen.getByLabelText('确认密码 *'), { target: { value: 'secret123' } });

    // Empty invite code triggers client validation
    fireEvent.click(screen.getByRole('button', { name: '注册并开启云同步' }));
    expect(await screen.findByText('请输入有效的邀请码')).toBeTruthy();
    expect(registerSpy).not.toHaveBeenCalled();

    // Lowercase + whitespace is normalized to uppercase
    fireEvent.change(inviteInput, { target: { value: '  wd-ab12-cd34-ef56 ' } });
    expect((inviteInput as HTMLInputElement).value).toBe('WD-AB12-CD34-EF56');

    fireEvent.click(screen.getByRole('button', { name: '注册并开启云同步' }));
    await waitFor(() => {
      expect(registerSpy).toHaveBeenCalledWith({
        username: 'invited',
        email: null,
        password: 'secret123',
        nickname: 'invited',
        inviteCode: 'WD-AB12-CD34-EF56',
      });
    });
  });

  it('displays paused registration banner and disables submit button in closed mode', async () => {
    vi.spyOn(authApi, 'getPolicy').mockResolvedValue({
      registrationMode: 'closed',
      allowRegistration: false,
      inviteCodeRequired: false,
    });

    render(<AuthModal open onClose={vi.fn()} initialMode="register" />);

    expect(await screen.findByText('当前已暂停新用户注册')).toBeTruthy();
    const submitBtn = screen.getByRole('button', {
      name: '注册并开启云同步',
    }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    expect(screen.queryByLabelText('邀请码 *')).toBeNull();
  });

  it('safely degrades to open registration if /auth/policy probe fails', async () => {
    vi.spyOn(authApi, 'getPolicy').mockRejectedValue(new Error('404 Not Found'));

    render(<AuthModal open onClose={vi.fn()} initialMode="register" />);

    await waitFor(() => {
      const submitBtn = screen.getByRole('button', {
        name: '注册并开启云同步',
      }) as HTMLButtonElement;
      expect(submitBtn.disabled).toBe(false);
    });
    expect(screen.queryByLabelText('邀请码 *')).toBeNull();
    expect(screen.queryByText('当前已暂停新用户注册')).toBeNull();
  });

  it('auto-opens register modal with prefilled invite code and cleans only ?invite= param when unauthenticated', async () => {
    window.history.replaceState({}, '', '/?invite=wd-ab12-cd34-ef56&keep=1#hero');
    vi.spyOn(useAuthStore.getState(), 'initAuth').mockResolvedValue(undefined);
    vi.spyOn(authApi, 'getPolicy').mockResolvedValue({
      registrationMode: 'invite_only',
      allowRegistration: true,
      inviteCodeRequired: true,
    });

    render(<App />);

    const inviteInput = (await screen.findByLabelText(
      '邀请码 *',
      {},
      { timeout: 5000 },
    )) as HTMLInputElement;
    expect(inviteInput.value).toBe('WD-AB12-CD34-EF56');
    expect(window.location.search).toBe('?keep=1');
    expect(window.location.hash).toBe('#hero');
  });

  it('strips ?invite= param and shows info toast without opening modal when already signed in', async () => {
    window.history.replaceState({}, '', '/?invite=WD-1111-2222-3333&tab=2');
    useAuthStore.setState({
      isAuthenticated: true,
      isInitialized: true,
      user: {
        id: 'u-me',
        username: 'alice',
        email: null,
        nickname: 'Alice',
        avatar: null,
        createdAt: '2026-01-01T00:00:00Z',
      },
    });
    vi.spyOn(useAuthStore.getState(), 'initAuth').mockResolvedValue(undefined);
    const toastInfoSpy = vi.spyOn(toast, 'info');

    render(<App />);

    await waitFor(() => {
      expect(window.location.search).toBe('?tab=2');
    });
    expect(toastInfoSpy).toHaveBeenCalledWith('当前已登录账号，无需重复使用邀请码');
    expect(useModalStore.getState().activeModal).toBeNull();
  });
});
