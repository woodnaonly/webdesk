import {
  type ServerUrlValidationResult,
  type ValidateServerUrlInputOptions,
  validateServerUrlInput,
} from '@webdesk/shared/chrome';
import {
  type AppLocale,
  DEFAULT_OFFICIAL_SERVER_URL,
  type ExtensionMetadata,
} from '@webdesk/shared/contracts';
import {
  type ServerConnectionTestResult,
  testServerConnection,
} from '@webdesk/shared/server-probe';
import { isNonLoopbackHttpUrl, normalizeServerBaseUrl } from '@webdesk/shared/url';
import type React from 'react';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  hasExtensionHostPermission,
  readLocalServerBaseUrl,
  requestServerHostPermission,
  runWithTemporaryHostPermission,
  switchServerEndpointWithCleanup,
} from '../shared/extensionRuntime.ts';

export interface OptionsServerSwitchOutcome {
  previousUrl: string;
  persistedUrl: string;
  originChanged: boolean;
  hadActiveSession: boolean;
  hostPermissionRemoved: boolean;
  clearedMeta: ExtensionMetadata | null;
}

export interface UseOptionsServerFormOptions {
  initialServerUrl?: string;
  locale: AppLocale;
  getCurrentAuthToken?: () => string | null;
  onBeforeTest?: (targetUrl: string) => Promise<void> | void;
  onAfterTest?: () => void;
  onSwitched?: (outcome: OptionsServerSwitchOutcome, action: 'save' | 'reset') => void;
  formatSaveNotice?: (outcome: OptionsServerSwitchOutcome) => string;
  formatResetNotice?: (outcome: OptionsServerSwitchOutcome) => string;
}

function isInputDirty(
  serverInput: string,
  savedServerUrl: string,
  options: ValidateServerUrlInputOptions,
): boolean {
  const validated = validateServerUrlInput(serverInput, options);
  if (!validated.ok) return true;
  const fallback = options.emptyFallbackUrl ?? '';
  const savedNormalized = normalizeServerBaseUrl(savedServerUrl) || fallback;
  return validated.url !== savedNormalized;
}

function buildDefaultSwitchNotice(
  action: 'save' | 'reset',
  switched: OptionsServerSwitchOutcome,
  locale: AppLocale,
): string {
  const isEn = locale === 'en-US';
  if (!switched.originChanged) {
    if (action === 'reset') {
      return isEn
        ? `Restored default server (${DEFAULT_OFFICIAL_SERVER_URL}).`
        : `已恢复默认地址 (${DEFAULT_OFFICIAL_SERVER_URL})`;
    }
    return isEn
      ? 'Backend server URL saved and synced across all WebDesk tabs.'
      : '后端服务器地址已保存，已自动同步至所有 WebDesk 标签页';
  }

  const { hadActiveSession, hostPermissionRemoved } = switched;
  if (action === 'reset') {
    if (hadActiveSession && hostPermissionRemoved) {
      return isEn
        ? `Restored default server (${DEFAULT_OFFICIAL_SERVER_URL}). Previous session signed out and custom host permission revoked.`
        : `已恢复默认地址 (${DEFAULT_OFFICIAL_SERVER_URL})，原服务器会话已安全退出并回收旧自定义域名权限。`;
    }
    if (hadActiveSession) {
      return isEn
        ? `Restored default server (${DEFAULT_OFFICIAL_SERVER_URL}). Previous session signed out.`
        : `已恢复默认地址 (${DEFAULT_OFFICIAL_SERVER_URL})，原服务器会话已安全退出。`;
    }
    if (hostPermissionRemoved) {
      return isEn
        ? `Restored default server (${DEFAULT_OFFICIAL_SERVER_URL}) and revoked old custom host permission.`
        : `已恢复默认地址 (${DEFAULT_OFFICIAL_SERVER_URL})，已自动回收旧自定义域名权限。`;
    }
    return isEn
      ? `Restored default server (${DEFAULT_OFFICIAL_SERVER_URL}).`
      : `已恢复默认地址 (${DEFAULT_OFFICIAL_SERVER_URL})。`;
  }

  if (hadActiveSession && hostPermissionRemoved) {
    return isEn
      ? 'Backend server switched and synced across tabs. Previous session was signed out and old host permission revoked; please sign in again on the new server.'
      : '后端服务器地址已切换并同步至所有 WebDesk 标签页；原账号会话已安全退出并回收旧域名权限，请在新服务器重新登录。';
  }
  if (hadActiveSession) {
    return isEn
      ? 'Backend server switched and synced across tabs. Previous session was signed out; please sign in again on the new server.'
      : '后端服务器地址已切换并同步至所有 WebDesk 标签页；原账号会话已安全退出，请在新服务器重新登录。';
  }
  if (hostPermissionRemoved) {
    return isEn
      ? 'Backend server switched and synced across tabs. Old custom host permission was revoked.'
      : '后端服务器地址已切换并同步至所有 WebDesk 标签页；已自动回收旧自定义域名权限。';
  }
  return isEn
    ? 'Backend server switched and synced across all WebDesk tabs.'
    : '后端服务器地址已切换并同步至所有 WebDesk 标签页。';
}

export function useOptionsServerForm(options: UseOptionsServerFormOptions) {
  const { initialServerUrl = DEFAULT_OFFICIAL_SERVER_URL } = options;

  const [serverInput, setServerInput] = useState<string>(initialServerUrl);
  const [savedServerUrl, setSavedServerUrl] = useState<string>(initialServerUrl);
  const [insecureHttpConfirmed, setInsecureHttpConfirmed] = useState<boolean>(() =>
    isNonLoopbackHttpUrl(initialServerUrl),
  );
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<ServerConnectionTestResult | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const testSeqRef = useRef(0);

  const serverInputRef = useRef<string>(initialServerUrl);
  serverInputRef.current = serverInput;

  const savedServerUrlRef = useRef<string>(initialServerUrl);
  savedServerUrlRef.current = savedServerUrl;

  const callbacksRef = useRef(options);
  callbacksRef.current = options;

  const validationOptions = useMemo<ValidateServerUrlInputOptions>(
    () => ({
      emptyFallbackUrl: DEFAULT_OFFICIAL_SERVER_URL,
      checkExtensionHostPermission: true,
    }),
    [],
  );

  const draftValidation: ServerUrlValidationResult = useMemo(
    () => validateServerUrlInput(serverInput, validationOptions),
    [serverInput, validationOptions],
  );

  const requiresInsecureHttpConfirm = draftValidation.ok
    ? draftValidation.requiresInsecureHttpConfirm
    : false;

  const isDirty = useMemo(
    () => isInputDirty(serverInput, savedServerUrl, validationOptions),
    [serverInput, savedServerUrl, validationOptions],
  );

  const canSave = !saving && !(requiresInsecureHttpConfirm && !insecureHttpConfirmed);

  const syncExternalServerUrl = useCallback(
    (nextUrl: string, syncOptions?: { preserveDirtyDraft?: boolean }) => {
      const preserveDirtyDraft = syncOptions?.preserveDirtyDraft ?? false;
      const prevSaved = savedServerUrlRef.current;
      const shouldSyncDraft =
        !preserveDirtyDraft ||
        normalizeServerBaseUrl(serverInputRef.current) === normalizeServerBaseUrl(prevSaved);

      savedServerUrlRef.current = nextUrl;
      setSavedServerUrl(nextUrl);

      if (shouldSyncDraft) {
        serverInputRef.current = nextUrl;
        setServerInput(nextUrl);
        setInsecureHttpConfirmed(isNonLoopbackHttpUrl(nextUrl));
      }
    },
    [],
  );

  const setServerInputValue = useCallback((nextVal: string) => {
    serverInputRef.current = nextVal;
    setServerInput(nextVal);
    setInsecureHttpConfirmed(false);
    setNoticeMsg(null);
    setErrorMsg(null);
  }, []);

  const setInsecureHttpConfirmedValue = useCallback((checked: boolean) => {
    setInsecureHttpConfirmed(checked);
    if (checked) {
      setErrorMsg(null);
    }
  }, []);

  const runPassiveConnectionTest = useCallback(
    async (targetUrl: string) => {
      const seq = ++testSeqRef.current;
      const validated = validateServerUrlInput(targetUrl, validationOptions);
      if (!validated.ok) {
        if (testSeqRef.current === seq) {
          setTestResult({
            ok: false,
            latencyMs: 0,
            error: validated.error,
          });
        }
        return;
      }

      const clean = validated.url;
      if (clean) {
        // Always check actual runtime host permission (even for DEFAULT_OFFICIAL_SERVER_URL
        // because Firefox MV3 users can revoke manifest host_permissions at runtime).
        const hasPerm = await hasExtensionHostPermission(clean);
        if (testSeqRef.current !== seq) return;
        if (!hasPerm) {
          setTestResult({
            ok: false,
            latencyMs: 0,
            error:
              callbacksRef.current.locale === 'en-US'
                ? 'Host permission has not been granted for this server yet. Click "Test Connection" or "Save" to authorize.'
                : '尚未授予该服务器地址访问权限，请点击「测试连接」或「保存」一键完成浏览器授权',
          });
          return;
        }
      }

      try {
        const res = await testServerConnection(clean);
        if (testSeqRef.current !== seq) return;
        setTestResult(res);
      } catch {
        // Passive background probes never surface unhandled rejections
      }
    },
    [validationOptions],
  );

  const handleTestConnection = useCallback(async () => {
    const seq = ++testSeqRef.current;
    setErrorMsg(null);

    const validated = validateServerUrlInput(serverInput, validationOptions);
    if (!validated.ok) {
      if (testSeqRef.current === seq) {
        setTestResult({
          ok: false,
          latencyMs: 0,
          error: validated.error,
        });
        setTesting(false);
      }
      return;
    }

    const target = validated.url;
    const currentLocale = callbacksRef.current.locale;

    // Request temporary host permission synchronously on the click stack before any await
    const testPromise = runWithTemporaryHostPermission(
      target,
      async () => {
        await callbacksRef.current.onBeforeTest?.(target);
        return testServerConnection(target);
      },
      {
        getSavedServerUrl: () => savedServerUrlRef.current || readLocalServerBaseUrl(),
        locale: currentLocale,
      },
    );

    setTesting(true);
    try {
      const outcome = await testPromise;
      if (testSeqRef.current !== seq) return;
      if (!outcome.granted) {
        setTestResult({
          ok: false,
          latencyMs: 0,
          error:
            outcome.error ||
            (currentLocale === 'en-US'
              ? 'Host permission was not granted. Please click "Allow" and try again.'
              : '未授予该服务器域名的访问权限，请在权限弹窗中点击「允许」后再试'),
        });
        return;
      }
      if (outcome.result) {
        setTestResult(outcome.result);
      }
    } finally {
      if (testSeqRef.current === seq) {
        setTesting(false);
      }
      callbacksRef.current.onAfterTest?.();
    }
  }, [serverInput, validationOptions]);

  const handleSaveServer = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      if (saving) return;
      setNoticeMsg(null);
      setErrorMsg(null);

      const currentLocale = callbacksRef.current.locale;
      const validated = validateServerUrlInput(serverInput, validationOptions);
      if (!validated.ok) {
        setErrorMsg(validated.error);
        return;
      }

      const targetUrl = validated.url;
      if (validated.requiresInsecureHttpConfirm && !insecureHttpConfirmed) {
        setErrorMsg(
          currentLocale === 'en-US'
            ? 'Plaintext HTTP on non-loopback hosts can expose credentials. Please check the risk acknowledgment box before saving.'
            : '非本机回环的明文 HTTP 地址存在凭证泄露风险，请先勾选下方安全风险确认项后再保存。',
        );
        return;
      }

      // Request host permission synchronously before any await (including DEFAULT_OFFICIAL_SERVER_URL
      // so Firefox users who revoked default domain access can re-authorize cleanly).
      const permissionPromise = targetUrl
        ? requestServerHostPermission(targetUrl, currentLocale)
        : Promise.resolve({ granted: true } as { granted: boolean; error?: string });

      setSaving(true);
      try {
        const permResult = await permissionPromise;
        if (!permResult.granted) {
          setErrorMsg(
            permResult.error ||
              (currentLocale === 'en-US'
                ? 'Host permission was not granted. Please click "Allow" before saving.'
                : '未获得该服务器域名的访问权限，请在浏览器授权弹窗中点击「允许」后再保存。'),
          );
          return;
        }

        const prevUrl = savedServerUrlRef.current || readLocalServerBaseUrl();
        const switched = await switchServerEndpointWithCleanup(targetUrl, {
          previousServerUrl: prevUrl,
          currentAuthToken: callbacksRef.current.getCurrentAuthToken?.(),
        });

        serverInputRef.current = switched.persistedUrl;
        setServerInput(switched.persistedUrl);
        setSavedServerUrl(switched.persistedUrl);
        savedServerUrlRef.current = switched.persistedUrl;
        setInsecureHttpConfirmed(isNonLoopbackHttpUrl(switched.persistedUrl));

        const defaultNotice = buildDefaultSwitchNotice('save', switched, currentLocale);

        setNoticeMsg(
          callbacksRef.current.formatSaveNotice
            ? callbacksRef.current.formatSaveNotice(switched)
            : defaultNotice,
        );
        callbacksRef.current.onSwitched?.(switched, 'save');
      } finally {
        setSaving(false);
      }
    },
    [insecureHttpConfirmed, saving, serverInput, validationOptions],
  );

  const handleResetDefault = useCallback(async () => {
    if (saving) return;
    setNoticeMsg(null);
    setErrorMsg(null);
    setInsecureHttpConfirmed(false);

    const currentLocale = callbacksRef.current.locale;
    // Request host permission synchronously before any await so Firefox users who revoked
    // default domain host permissions can re-authorize on "Restore Default".
    const permissionPromise = requestServerHostPermission(
      DEFAULT_OFFICIAL_SERVER_URL,
      currentLocale,
    );

    const prevUrl = savedServerUrlRef.current || readLocalServerBaseUrl();
    setSaving(true);
    try {
      const permResult = await permissionPromise;
      if (!permResult.granted) {
        setErrorMsg(
          permResult.error ||
            (currentLocale === 'en-US'
              ? 'Host permission for the default server was not granted. Please click "Allow" and try again.'
              : '未获得默认服务器域名的访问权限，请在浏览器授权弹窗中点击「允许」后再试。'),
        );
        return;
      }

      const switched = await switchServerEndpointWithCleanup(DEFAULT_OFFICIAL_SERVER_URL, {
        previousServerUrl: prevUrl,
        currentAuthToken: callbacksRef.current.getCurrentAuthToken?.(),
      });

      serverInputRef.current = switched.persistedUrl;
      setServerInput(switched.persistedUrl);
      setSavedServerUrl(switched.persistedUrl);
      savedServerUrlRef.current = switched.persistedUrl;
      setInsecureHttpConfirmed(isNonLoopbackHttpUrl(switched.persistedUrl));

      const defaultNotice = buildDefaultSwitchNotice('reset', switched, currentLocale);

      setNoticeMsg(
        callbacksRef.current.formatResetNotice
          ? callbacksRef.current.formatResetNotice(switched)
          : defaultNotice,
      );
      callbacksRef.current.onSwitched?.(switched, 'reset');
    } finally {
      setSaving(false);
    }
  }, [saving]);

  return {
    serverInput,
    savedServerUrl,
    insecureHttpConfirmed,
    testing,
    saving,
    testResult,
    noticeMsg,
    errorMsg,
    draftValidation,
    requiresInsecureHttpConfirm,
    isDirty,
    canSave,
    setServerInputValue,
    setInsecureHttpConfirmedValue,
    syncExternalServerUrl,
    runPassiveConnectionTest,
    handleTestConnection,
    handleSaveServer,
    handleResetDefault,
  };
}
