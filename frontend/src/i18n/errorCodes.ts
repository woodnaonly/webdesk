import { API_ERROR_REASON_CODES, type ApiErrorReasonCode, type AppLocale } from '@webdesk/shared';

/**
 * Exact business error codes whose backend messages should always be localized
 * through the bilingual dictionary.
 *
 * Generic HTTP/validation codes (`BAD_REQUEST`, `VALIDATION_FAILED`, `NOT_FOUND`,
 * `CONFLICT`, `PAYLOAD_TOO_LARGE`, `QUOTA_EXCEEDED`, `UNPROCESSABLE_ENTITY`) are
 * intentionally excluded here so specific backend messages (e.g. password policy,
 * remaining quota details, field errors) are preserved verbatim.
 */
const EXACT_ERROR_CODE_MESSAGES: Record<AppLocale, Partial<Record<ApiErrorReasonCode, string>>> = {
  'zh-CN': {
    [API_ERROR_REASON_CODES.UNAUTHORIZED]: '登录状态已失效，请重新登录',
    [API_ERROR_REASON_CODES.INVALID_CREDENTIALS]: '账号或密码错误，请重新输入',
    [API_ERROR_REASON_CODES.SESSION_REVOKED]: '当前会话已被其他设备或管理员下线，请重新登录',
    [API_ERROR_REASON_CODES.FORBIDDEN]: '您没有权限执行此操作',
    [API_ERROR_REASON_CODES.ADMIN_REQUIRED]: '需要管理员权限才能访问此功能',
    [API_ERROR_REASON_CODES.ACCOUNT_DISABLED]: '当前账号已被管理员禁用，无法继续使用',
    [API_ERROR_REASON_CODES.ADMIN_SELF_ACTION_FORBIDDEN]: '不能对当前登录的管理员账号执行此操作',
    [API_ERROR_REASON_CODES.LAST_ADMIN_PROTECTED]: '不能移除或禁用系统中最后一名活跃管理员',
    [API_ERROR_REASON_CODES.REGISTRATION_DISABLED]: '当前服务器已关闭新用户注册',
    [API_ERROR_REASON_CODES.INVITE_CODE_REQUIRED]: '当前站点需要邀请码才能注册',
    [API_ERROR_REASON_CODES.INVITE_CODE_INVALID]: '邀请码无效、已被使用或已过期',
    [API_ERROR_REASON_CODES.MAX_USERS_REACHED]: '当前服务器用户数已达上限',
    [API_ERROR_REASON_CODES.USER_ALREADY_EXISTS]: '该用户名或邮箱已被注册',
    [API_ERROR_REASON_CODES.CONFIG_VERSION_CONFLICT]:
      '检测到云端配置已在其他设备更新，请处理版本冲突',
    [API_ERROR_REASON_CODES.TOO_MANY_REQUESTS]: '操作过于频繁，请稍后再试',
    [API_ERROR_REASON_CODES.INTERNAL_SERVER_ERROR]: '服务器内部错误，请稍后重试',
    [API_ERROR_REASON_CODES.BAD_GATEWAY]: '上游服务暂时不可用，请稍后重试',
    [API_ERROR_REASON_CODES.SERVICE_UNAVAILABLE]: '服务暂时不可用，请稍后重试',
    [API_ERROR_REASON_CODES.DATABASE_BUSY]: '数据库正忙，请稍后重试',
  },
  'en-US': {
    [API_ERROR_REASON_CODES.UNAUTHORIZED]: 'Your session has expired. Please sign in again.',
    [API_ERROR_REASON_CODES.INVALID_CREDENTIALS]: 'Incorrect account or password.',
    [API_ERROR_REASON_CODES.SESSION_REVOKED]:
      'This session was revoked from another device. Please sign in again.',
    [API_ERROR_REASON_CODES.FORBIDDEN]: 'You do not have permission to perform this action.',
    [API_ERROR_REASON_CODES.ADMIN_REQUIRED]:
      'Administrator privileges are required for this action.',
    [API_ERROR_REASON_CODES.ACCOUNT_DISABLED]:
      'This account has been disabled by an administrator.',
    [API_ERROR_REASON_CODES.ADMIN_SELF_ACTION_FORBIDDEN]:
      'You cannot perform this action on your own administrator account.',
    [API_ERROR_REASON_CODES.LAST_ADMIN_PROTECTED]:
      'Cannot remove or disable the last active administrator.',
    [API_ERROR_REASON_CODES.REGISTRATION_DISABLED]:
      'New user registration is disabled on this server.',
    [API_ERROR_REASON_CODES.INVITE_CODE_REQUIRED]:
      'An invite code is required to register on this server.',
    [API_ERROR_REASON_CODES.INVITE_CODE_INVALID]:
      'The invite code is invalid, already used, or expired.',
    [API_ERROR_REASON_CODES.MAX_USERS_REACHED]: 'This server has reached its maximum user limit.',
    [API_ERROR_REASON_CODES.USER_ALREADY_EXISTS]: 'This username or email is already registered.',
    [API_ERROR_REASON_CODES.CONFIG_VERSION_CONFLICT]:
      'Cloud config was updated on another device. Please resolve the conflict.',
    [API_ERROR_REASON_CODES.TOO_MANY_REQUESTS]:
      'Too many requests. Please slow down and try again.',
    [API_ERROR_REASON_CODES.INTERNAL_SERVER_ERROR]:
      'Internal server error. Please try again later.',
    [API_ERROR_REASON_CODES.BAD_GATEWAY]:
      'Upstream service is temporarily unavailable. Please try again later.',
    [API_ERROR_REASON_CODES.SERVICE_UNAVAILABLE]:
      'Service is temporarily unavailable. Please try again later.',
    [API_ERROR_REASON_CODES.DATABASE_BUSY]: 'Database is currently busy. Please try again shortly.',
  },
};

const GENERIC_ERROR_FALLBACK_MESSAGES: Record<
  AppLocale,
  Partial<Record<ApiErrorReasonCode, string>>
> = {
  'zh-CN': {
    [API_ERROR_REASON_CODES.BAD_REQUEST]: '请求参数有误，请检查后重试',
    [API_ERROR_REASON_CODES.VALIDATION_FAILED]: '提交的数据格式不符合要求',
    [API_ERROR_REASON_CODES.NOT_FOUND]: '请求的资源不存在或已被删除',
    [API_ERROR_REASON_CODES.CONFLICT]: '数据冲突，请刷新后重试',
    [API_ERROR_REASON_CODES.PAYLOAD_TOO_LARGE]: '上传内容超出大小限制',
    [API_ERROR_REASON_CODES.QUOTA_EXCEEDED]: '存储配额已达上限，请清理旧文件后再试',
    [API_ERROR_REASON_CODES.UNPROCESSABLE_ENTITY]: '请求内容无法处理，请检查参数',
  },
  'en-US': {
    [API_ERROR_REASON_CODES.BAD_REQUEST]: 'Invalid request parameters. Please check and try again.',
    [API_ERROR_REASON_CODES.VALIDATION_FAILED]: 'Submitted data failed validation.',
    [API_ERROR_REASON_CODES.NOT_FOUND]: 'The requested resource was not found.',
    [API_ERROR_REASON_CODES.CONFLICT]: 'Data conflict occurred. Please refresh and try again.',
    [API_ERROR_REASON_CODES.PAYLOAD_TOO_LARGE]: 'Payload exceeds the maximum size limit.',
    [API_ERROR_REASON_CODES.QUOTA_EXCEEDED]:
      'Storage quota exceeded. Please delete unused files and try again.',
    [API_ERROR_REASON_CODES.UNPROCESSABLE_ENTITY]: 'Unable to process the submitted data.',
  },
};

export function translateApiErrorCode(
  errorCode: string | undefined | null,
  fallbackMessage: string,
  locale: AppLocale,
): string {
  if (typeof errorCode === 'string' && errorCode.trim()) {
    const normalized = errorCode.trim() as ApiErrorReasonCode;
    const exactDict = EXACT_ERROR_CODE_MESSAGES[locale] ?? EXACT_ERROR_CODE_MESSAGES['zh-CN'];
    const exactMessage = Object.hasOwn(exactDict, normalized) ? exactDict[normalized] : undefined;
    if (exactMessage) {
      return exactMessage;
    }

    if (!fallbackMessage.trim()) {
      const genericDict =
        GENERIC_ERROR_FALLBACK_MESSAGES[locale] ?? GENERIC_ERROR_FALLBACK_MESSAGES['zh-CN'];
      const genericMessage = Object.hasOwn(genericDict, normalized)
        ? genericDict[normalized]
        : undefined;
      if (genericMessage) {
        return genericMessage;
      }
    }
  }
  return fallbackMessage;
}
