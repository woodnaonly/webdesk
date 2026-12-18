import { API_ERROR_REASON_CODES } from '@webdesk/shared';
import type { LoginRequest, UserProfile } from '@webdesk/shared/types';
import { create } from 'zustand';
import {
  ApiError,
  bumpApiSessionEpoch,
  registerSessionAuthStatusGetter,
  registerSessionExpiredHandler,
} from '../../api/client.ts';
import { authApi } from '../../api/endpoints.ts';
import { toast } from '../../utils/toastBus.ts';
import { adminApi } from '../api/adminApi.ts';
import { adminT } from '../i18n/index.ts';

export type AdminAuthStatus =
  | 'loading'
  | 'authenticated'
  | 'unauthenticated'
  | 'forbidden'
  | 'disabled'
  | 'error';

export interface AdminAuthState {
  status: AdminAuthStatus;
  user: UserProfile | null;
  serverVersion: string | null;
  error: string | null;
  errorCode: string | null;
  isSubmitting: boolean;

  checkAuth: () => Promise<void>;
  login: (req: LoginRequest) => Promise<boolean>;
  logout: () => Promise<void>;
  clearError: () => void;
}

let isSilentCheck = false;
let inFlightCheck: Promise<void> | null = null;
let sessionWired = false;

export function wireAdminSessionHandlers(): void {
  if (sessionWired) return;
  sessionWired = true;
  registerSessionAuthStatusGetter(() => useAdminAuthStore.getState().status === 'authenticated');
  registerSessionExpiredHandler((message) => {
    if (isSilentCheck) return;
    const prev = useAdminAuthStore.getState().status;
    useAdminAuthStore.setState({
      status: 'unauthenticated',
      user: null,
      serverVersion: null,
      error: message || adminT('auth.sessionExpired'),
      errorCode: API_ERROR_REASON_CODES.UNAUTHORIZED,
      isSubmitting: false,
    });
    if (prev === 'authenticated') {
      toast.error(message || adminT('auth.sessionExpired'));
    }
  });
}

export function resetAdminAuthStoreForTests(): void {
  isSilentCheck = false;
  inFlightCheck = null;
  sessionWired = false;
  useAdminAuthStore.setState({
    status: 'loading',
    user: null,
    serverVersion: null,
    error: null,
    errorCode: null,
    isSubmitting: false,
  });
}

export const useAdminAuthStore = create<AdminAuthState>((set) => ({
  status: 'loading',
  user: null,
  serverVersion: null,
  error: null,
  errorCode: null,
  isSubmitting: false,

  clearError: () => set({ error: null, errorCode: null }),

  checkAuth: async () => {
    if (inFlightCheck) return inFlightCheck;

    const task = (async () => {
      set((state) => ({
        status: state.status === 'authenticated' ? 'authenticated' : 'loading',
        error: null,
        errorCode: null,
      }));
      isSilentCheck = true;
      let shouldRefreshSession = false;
      try {
        const res = await adminApi.getMe(undefined, {
          onResponseHeaders: (headers) => {
            if (headers.get('x-session-refresh') === '1') {
              shouldRefreshSession = true;
            }
          },
        });
        set({
          status: 'authenticated',
          user: res.user,
          serverVersion: res.serverVersion,
          error: null,
          errorCode: null,
        });
        if (shouldRefreshSession) {
          void authApi.refresh().catch(() => {
            // Best-effort sliding session refresh; ignore transient/legacy errors
          });
        }
      } catch (err) {
        if (err instanceof ApiError) {
          if (err.status === 401) {
            set({
              status: 'unauthenticated',
              user: null,
              serverVersion: null,
              error: null,
              errorCode: err.errorCode ?? null,
            });
            return;
          }
          if (err.status === 403) {
            if (err.errorCode === API_ERROR_REASON_CODES.ACCOUNT_DISABLED) {
              set({
                status: 'disabled',
                user: null,
                serverVersion: null,
                error: err.message,
                errorCode: err.errorCode,
              });
              return;
            }
            // Fetch current non-admin user info best-effort so the 403 screen can display who is logged in
            let currentUser: UserProfile | null = null;
            try {
              currentUser = await authApi.me();
            } catch {
              currentUser = null;
            }
            set({
              status: 'forbidden',
              user: currentUser,
              serverVersion: null,
              error: err.message,
              errorCode: err.errorCode ?? API_ERROR_REASON_CODES.ADMIN_REQUIRED,
            });
            return;
          }
          set({
            status: 'error',
            user: null,
            serverVersion: null,
            error: err.message,
            errorCode: err.errorCode ?? null,
          });
          return;
        }
        set({
          status: 'error',
          user: null,
          serverVersion: null,
          error: err instanceof Error ? err.message : adminT('auth.networkErrorDesc'),
          errorCode: null,
        });
      } finally {
        isSilentCheck = false;
      }
    })().finally(() => {
      if (inFlightCheck === task) {
        inFlightCheck = null;
      }
    });

    inFlightCheck = task;
    return task;
  },

  login: async (req) => {
    set({ isSubmitting: true, error: null, errorCode: null });
    try {
      const authRes = await authApi.login(req);
      bumpApiSessionEpoch();
      // Verify admin authorization via /api/v1/admin/me so role/disabled checks always happen server-side
      isSilentCheck = true;
      try {
        const me = await adminApi.getMe();
        set({
          status: 'authenticated',
          user: me.user,
          serverVersion: me.serverVersion,
          error: null,
          errorCode: null,
          isSubmitting: false,
        });
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.status === 403) {
          if (err.errorCode === API_ERROR_REASON_CODES.ACCOUNT_DISABLED) {
            set({
              status: 'disabled',
              user: authRes.user,
              serverVersion: null,
              error: err.message,
              errorCode: err.errorCode,
              isSubmitting: false,
            });
            return false;
          }
          set({
            status: 'forbidden',
            user: authRes.user,
            serverVersion: null,
            error: err.message,
            errorCode: err.errorCode ?? API_ERROR_REASON_CODES.ADMIN_REQUIRED,
            isSubmitting: false,
          });
          return false;
        }
        throw err;
      } finally {
        isSilentCheck = false;
      }
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.status === 403 &&
        err.errorCode === API_ERROR_REASON_CODES.ACCOUNT_DISABLED
      ) {
        set({
          status: 'disabled',
          user: null,
          serverVersion: null,
          error: err.message,
          errorCode: err.errorCode,
          isSubmitting: false,
        });
        return false;
      }
      const message = err instanceof Error ? err.message : adminT('auth.networkErrorDesc');
      set({
        isSubmitting: false,
        error: message,
        errorCode: err instanceof ApiError ? (err.errorCode ?? null) : null,
      });
      return false;
    }
  },

  logout: async () => {
    try {
      await authApi.logout();
    } catch {
      // Clear local admin state even if network logout fails
    }
    bumpApiSessionEpoch();
    set({
      status: 'unauthenticated',
      user: null,
      serverVersion: null,
      error: null,
      errorCode: null,
      isSubmitting: false,
    });
    toast.info(adminT('auth.logoutSuccess'));
  },
}));
