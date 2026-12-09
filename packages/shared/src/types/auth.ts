export type UserRole = 'user' | 'admin';

export type RegistrationMode = 'open' | 'invite_only' | 'closed';

export interface AuthPolicyResponse {
  registrationMode: RegistrationMode;
  allowRegistration: boolean;
  inviteCodeRequired: boolean;
}

export interface UserProfile {
  id: string;
  username: string;
  email: string | null;
  nickname: string;
  avatar: string | null;
  role?: UserRole;
  createdAt: string;
}

export interface RegisterRequest {
  username: string;
  email?: string | null;
  password: string;
  nickname?: string;
  inviteCode?: string;
}

export interface LoginRequest {
  /** Username or email */
  account: string;
  password: string;
}

export interface AuthResponse {
  token: string;
  user: UserProfile;
}

export interface UpdateProfileRequest {
  nickname?: string;
  email?: string | null;
  avatar?: string | null;
}

export interface UpdatePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

export interface UserSessionItem {
  id: string;
  deviceLabel: string;
  userAgent: string;
  ipPrefix: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

export interface UserSessionsResponse {
  items: UserSessionItem[];
}

export interface RevokeOtherSessionsResponse {
  revokedCount: number;
}
