export interface UserProfile {
  id: string;
  username: string;
  email: string | null;
  nickname: string;
  avatar: string | null;
  createdAt: string;
}

export interface RegisterRequest {
  username: string;
  email?: string | null;
  password: string;
  nickname?: string;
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
