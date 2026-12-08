const USERNAME_PATTERN = /^[a-zA-Z0-9_\-.]+$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email: string): boolean {
  return EMAIL_PATTERN.test(email.trim());
}

export function validateLoginInput(account: string, password: string): string | null {
  if (!account.trim()) {
    return '请输入用户名或邮箱';
  }
  if (!password) {
    return '请输入登录密码';
  }
  return null;
}

export function validateRegisterInput(params: {
  username: string;
  email: string;
  password: string;
  confirmPassword: string;
}): string | null {
  const uname = params.username.trim();
  if (uname.length < 3 || uname.length > 32) {
    return '用户名长度需在 3 到 32 个字符之间';
  }
  if (!USERNAME_PATTERN.test(uname)) {
    return '用户名仅支持字母、数字、下划线、点或连字符';
  }
  if (params.email.trim() && !isValidEmail(params.email)) {
    return '请输入有效的电子邮箱地址';
  }
  if (params.password.length < 6) {
    return '密码长度至少为 6 位';
  }
  if (params.password !== params.confirmPassword) {
    return '两次输入的密码不一致';
  }
  return null;
}

export function validateProfileInput(email: string): string | null {
  const trimmedEmail = email.trim();
  if (trimmedEmail && !isValidEmail(trimmedEmail)) {
    return '请输入有效的邮箱格式';
  }
  return null;
}

export function validatePasswordChangeInput(
  currentPassword: string,
  newPassword: string,
): string | null {
  if (!currentPassword || newPassword.length < 6) {
    return '请输入当前密码，且新密码长度不少于 6 位';
  }
  return null;
}
