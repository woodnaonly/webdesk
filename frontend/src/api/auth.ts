import type {
  AuthResponse,
  RevokeOtherSessionsResponse,
  UserSessionsResponse,
} from '../types/index.ts';
import { type ApiCallOptions, authApi } from './endpoints.ts';

export function refreshSession(options?: ApiCallOptions): Promise<AuthResponse> {
  return authApi.refresh(options);
}

export function getSessions(options?: ApiCallOptions): Promise<UserSessionsResponse> {
  return authApi.getSessions(options);
}

export function revokeSession(
  id: string,
): Promise<{ revoked?: boolean; deleted?: boolean; id?: string }> {
  return authApi.revokeSession(id);
}

export function revokeOtherSessions(): Promise<RevokeOtherSessionsResponse> {
  return authApi.revokeOtherSessions();
}

export { authApi };
