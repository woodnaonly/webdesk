import { t } from '../../../i18n/core.ts';
import { normalizeInviteCode } from '../../../utils/inviteLink.ts';

const USERNAME_PATTERN = /^[a-zA-Z0-9_\-.]+$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email: string): boolean {
  return EMAIL_PATTERN.test(email.trim());
}

export function validateLoginInput(account: string, password: string): string | null {
  if (!account.trim()) {
    return t('auth.validation.accountRequired');
  }
  if (!password) {
    return t('auth.validation.passwordRequired');
  }
  return null;
}

export function validateRegisterInput(params: {
  username: string;
  email: string;
  password: string;
  confirmPassword: string;
  inviteCode?: string;
  inviteCodeRequired?: boolean;
}): string | null {
  const uname = params.username.trim();
  if (uname.length < 3 || uname.length > 32) {
    return t('auth.validation.usernameLength');
  }
  if (!USERNAME_PATTERN.test(uname)) {
    return t('auth.validation.usernamePattern');
  }
  if (params.email.trim() && !isValidEmail(params.email)) {
    return t('auth.validation.emailInvalid');
  }
  if (params.password.length < 6) {
    return t('auth.validation.passwordMin');
  }
  if (params.password !== params.confirmPassword) {
    return t('auth.validation.passwordMismatch');
  }
  if (params.inviteCodeRequired && !normalizeInviteCode(params.inviteCode ?? '')) {
    return t('auth.validation.inviteCodeRequired');
  }
  return null;
}

export function validateProfileInput(email: string): string | null {
  const trimmedEmail = email.trim();
  if (trimmedEmail && !isValidEmail(trimmedEmail)) {
    return t('auth.validation.emailFormat');
  }
  return null;
}

export function validatePasswordChangeInput(
  currentPassword: string,
  newPassword: string,
): string | null {
  if (!currentPassword || newPassword.length < 6) {
    return t('auth.validation.passwordChangeInvalid');
  }
  return null;
}
