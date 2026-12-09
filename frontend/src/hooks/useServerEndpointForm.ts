import {
  DEFAULT_OFFICIAL_SERVER_URL,
  normalizeServerBaseUrl,
  type ServerUrlValidationResult,
  type ValidateServerUrlInputOptions,
  validateServerUrlInput,
} from '@webdesk/shared';
import {
  type ServerConnectionTestResult,
  testServerConnection,
} from '@webdesk/shared/server-probe';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type ExtensionMetadata,
  getServerBaseUrl,
  hasExtensionHostPermission,
  isNonLoopbackHttpServerUrl,
  requestServerHostPermission,
  runWithTemporaryHostPermission,
  subscribeExtensionStorageChanges,
  switchServerEndpointWithCleanup,
  type TemporaryHostPermissionResult,
} from '@/utils/extensionBridge';

export interface ServerEndpointSwitchOutcome {
  previousUrl: string;
  persistedUrl: string;
  originChanged: boolean;
  hostPermissionRemoved: boolean;
  clearedMeta: ExtensionMetadata | null;
}

export interface UseServerEndpointFormOptions {
  /** Whether the form is operating in browser extension mode. */
  inExtension: boolean;
  /** Optional initial server URL (defaults to `getServerBaseUrl()` or official URL in extension). */
  initialServerUrl?: string;
  /** Subscribe automatically to `subscribeExtensionStorageChanges` for `SERVER_URL` updates. */
  subscribeExtensionStorage?: boolean;
  /** Where to surface validation/permission errors triggered during interactive test connection. */
  testFailureTarget?: 'testResult' | 'errorMsg';
  /** Clear previous test result banner when starting a new test or reset. */
  clearTestResultOnAction?: boolean;
  /** Provide current auth token when running in standalone extension pages (e.g. OptionsApp). */
  getCurrentAuthToken?: () => string | null;
  /** Provide web cookie auth status when running in standard Web mode (e.g. ServerConfigSection). */
  getIsWebCookieAuthenticated?: () => boolean;
  /** Optional hook executed right before `testServerConnection` (e.g. clear popup health cache). */
  onBeforeTest?: (targetUrl: string) => Promise<void> | void;
  /** Optional hook executed in `finally` after interactive connection testing completes. */
  onAfterTest?: () => void;
  /** Optional callback fired after saving or resetting the server endpoint succeeds. */
  onSwitched?: (outcome: ServerEndpointSwitchOutcome, action: 'save' | 'reset') => void;
  /** Customize save success message. */
  formatSaveNotice?: (outcome: ServerEndpointSwitchOutcome) => string;
  /** Customize reset success message. */
  formatResetNotice?: (outcome: ServerEndpointSwitchOutcome) => string;
}

export interface UseServerEndpointFormResult {
  serverInput: string;
  savedServerUrl: string;
  insecureHttpConfirmed: boolean;
  testing: boolean;
  saving: boolean;
  testResult: ServerConnectionTestResult | null;
  noticeMsg: string | null;
  errorMsg: string | null;
  draftValidation: ServerUrlValidationResult;
  requiresInsecureHttpConfirm: boolean;
  isDirty: boolean;
  canSave: boolean;
  setServerInputValue: (nextVal: string) => void;
  setInsecureHttpConfirmedValue: (checked: boolean) => void;
  syncExternalServerUrl: (nextUrl: string, options?: { preserveDirtyDraft?: boolean }) => void;
  runPassiveConnectionTest: (targetUrl: string) => Promise<void>;
  handleTestConnection: () => Promise<void>;
  handleSaveServer: (e?: React.FormEvent) => Promise<void>;
  handleResetDefault: () => Promise<void>;
}

/**
 * Compute whether `serverInput` differs from `savedServerUrl` under the given validation options.
 * Non-empty invalid inputs are always treated as dirty so callers surface unsaved/invalid state.
 */
export function isServerEndpointInputDirty(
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

/**
 * Headless state machine shared by `OptionsApp` and `ServerConfigSection` for managing
 * the Rust backend server endpoint:
 * - Synchronous URL validation & plaintext non-loopback HTTP risk confirmation;
 * - Zero-await `runWithTemporaryHostPermission` test connection preserving User Activation;
 * - Zero-await `requestServerHostPermission` save & `switchServerEndpointWithCleanup`;
 * - Safe restore-to-default with old session revocation and custom host permission cleanup.
 */
export function useServerEndpointForm(
  options: UseServerEndpointFormOptions,
): UseServerEndpointFormResult {
  const {
    inExtension,
    initialServerUrl,
    subscribeExtensionStorage = false,
    testFailureTarget = 'errorMsg',
    clearTestResultOnAction = true,
  } = options;

  const resolvedInitial =
    initialServerUrl !== undefined
      ? initialServerUrl
      : inExtension
        ? getServerBaseUrl() || DEFAULT_OFFICIAL_SERVER_URL
        : getServerBaseUrl();

  const [serverInput, setServerInput] = useState<string>(resolvedInitial);
  const [savedServerUrl, setSavedServerUrl] = useState<string>(resolvedInitial);
  const [insecureHttpConfirmed, setInsecureHttpConfirmed] = useState<boolean>(() =>
    isNonLoopbackHttpServerUrl(resolvedInitial),
  );
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<ServerConnectionTestResult | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const serverInputRef = useRef<string>(resolvedInitial);
  serverInputRef.current = serverInput;

  const savedServerUrlRef = useRef<string>(resolvedInitial);
  savedServerUrlRef.current = savedServerUrl;

  const callbacksRef = useRef(options);
  callbacksRef.current = options;

  const validationOptions = useMemo<ValidateServerUrlInputOptions>(
    () => ({
      emptyFallbackUrl: inExtension ? DEFAULT_OFFICIAL_SERVER_URL : '',
      checkExtensionHostPermission: inExtension,
    }),
    [inExtension],
  );

  const draftValidation = useMemo(
    () => validateServerUrlInput(serverInput, validationOptions),
    [serverInput, validationOptions],
  );

  const requiresInsecureHttpConfirm = draftValidation.ok
    ? draftValidation.requiresInsecureHttpConfirm
    : false;

  const isDirty = useMemo(
    () => isServerEndpointInputDirty(serverInput, savedServerUrl, validationOptions),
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
        setInsecureHttpConfirmed(isNonLoopbackHttpServerUrl(nextUrl));
      }
    },
    [],
  );

  useEffect(() => {
    if (!subscribeExtensionStorage || !inExtension) return;
    return subscribeExtensionStorageChanges({
      onServerUrlChange: (nextUrl) => {
        syncExternalServerUrl(nextUrl, { preserveDirtyDraft: false });
      },
    });
  }, [inExtension, subscribeExtensionStorage, syncExternalServerUrl]);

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
      const validated = validateServerUrlInput(targetUrl, validationOptions);
      if (!validated.ok) {
        setTestResult({
          ok: false,
          latencyMs: 0,
          error: validated.error,
        });
        return;
      }

      const clean = validated.url;
      if (inExtension && clean) {
        const hasPerm = await hasExtensionHostPermission(clean);
        if (!hasPerm) {
          setTestResult({
            ok: false,
            latencyMs: 0,
            error: '尚未授予该服务器地址访问权限，请点击「测试连接」或「保存」一键完成浏览器授权',
          });
          return;
        }
      }

      setTesting(true);
      try {
        const res = await testServerConnection(clean);
        setTestResult(res);
      } finally {
        setTesting(false);
      }
    },
    [inExtension, validationOptions],
  );

  const handleTestConnection = useCallback(async () => {
    if (clearTestResultOnAction) {
      setTestResult(null);
      setNoticeMsg(null);
    }
    setErrorMsg(null);

    const validated = validateServerUrlInput(serverInput, validationOptions);
    if (!validated.ok) {
      if (testFailureTarget === 'testResult') {
        setTestResult({
          ok: false,
          latencyMs: 0,
          error: validated.error,
        });
      } else {
        setErrorMsg(validated.error);
      }
      return;
    }

    const target = validated.url;

    // CRITICAL: Request temporary host permission synchronously on the click stack before any
    // `await` so Chromium/Firefox Transient User Activation is preserved, and automatically
    // revoke any test-only grant inside `finally`.
    const testPromise: Promise<TemporaryHostPermissionResult<ServerConnectionTestResult>> =
      inExtension && target
        ? runWithTemporaryHostPermission(
            target,
            async () => {
              await callbacksRef.current.onBeforeTest?.(target);
              return testServerConnection(target);
            },
            {
              getSavedServerUrl: () => savedServerUrlRef.current || getServerBaseUrl(),
            },
          )
        : Promise.resolve()
            .then(async () => {
              await callbacksRef.current.onBeforeTest?.(target);
              return testServerConnection(target);
            })
            .then((result) => ({
              granted: true,
              result,
              temporaryGrantRevoked: false,
            }));

    setTesting(true);
    try {
      const outcome = await testPromise;
      if (!outcome.granted) {
        const deniedMsg =
          outcome.error ||
          (testFailureTarget === 'testResult'
            ? '未授予该服务器域名的访问权限，请在权限弹窗中点击「允许」后再试'
            : '测试连接前需在浏览器弹窗中允许访问该服务器域名');
        if (testFailureTarget === 'testResult') {
          setTestResult({
            ok: false,
            latencyMs: 0,
            error: deniedMsg,
          });
        } else {
          setErrorMsg(deniedMsg);
        }
        return;
      }

      if (outcome.result) {
        setTestResult(outcome.result);
      }
    } finally {
      setTesting(false);
      callbacksRef.current.onAfterTest?.();
    }
  }, [clearTestResultOnAction, inExtension, serverInput, testFailureTarget, validationOptions]);

  const handleSaveServer = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      if (saving) return;
      setNoticeMsg(null);
      setErrorMsg(null);

      const validated = validateServerUrlInput(serverInput, validationOptions);
      if (!validated.ok) {
        setErrorMsg(validated.error);
        return;
      }

      const targetUrl = validated.url;

      if (validated.requiresInsecureHttpConfirm && !insecureHttpConfirmed) {
        setErrorMsg(
          '非本机回环的明文 HTTP 地址存在凭证泄露风险，请先勾选下方安全风险确认项后再保存。',
        );
        return;
      }

      // CRITICAL: Request host permission synchronously on click/submit stack before any `await`
      // Never exempt default official server origin (Firefox users may revoke host permissions at any time).
      const permissionPromise =
        inExtension && targetUrl
          ? requestServerHostPermission(targetUrl)
          : Promise.resolve({ granted: true } as { granted: boolean; error?: string });

      setSaving(true);
      try {
        const permResult = await permissionPromise;
        if (!permResult.granted) {
          setErrorMsg(
            permResult.error ||
              '未获得该服务器域名的访问权限，请在浏览器授权弹窗中点击「允许」后再保存。',
          );
          return;
        }

        const prevUrl = savedServerUrlRef.current || getServerBaseUrl();
        const switched = await switchServerEndpointWithCleanup(targetUrl, {
          previousServerUrl: prevUrl,
          currentAuthToken: callbacksRef.current.getCurrentAuthToken?.(),
          isWebCookieAuthenticated:
            !inExtension && Boolean(callbacksRef.current.getIsWebCookieAuthenticated?.()),
        });

        serverInputRef.current = switched.persistedUrl;
        setServerInput(switched.persistedUrl);
        setSavedServerUrl(switched.persistedUrl);
        savedServerUrlRef.current = switched.persistedUrl;
        setInsecureHttpConfirmed(isNonLoopbackHttpServerUrl(switched.persistedUrl));

        const defaultNotice = switched.originChanged
          ? `已切换后端地址为 ${switched.persistedUrl || '当前站点同源 API'}，原服务器会话已安全退出${
              inExtension ? '并回收旧自定义域名权限' : ''
            }，请重新登录`
          : switched.persistedUrl
            ? `已保存后端地址：${switched.persistedUrl}`
            : '已恢复使用当前站点同源 API';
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
    [inExtension, insecureHttpConfirmed, saving, serverInput, validationOptions],
  );

  const handleResetDefault = useCallback(async () => {
    if (saving) return;
    if (clearTestResultOnAction) {
      setTestResult(null);
    }
    setNoticeMsg(null);
    setErrorMsg(null);
    setInsecureHttpConfirmed(false);

    const prevUrl = savedServerUrlRef.current || getServerBaseUrl();
    const defaultUrl = inExtension ? DEFAULT_OFFICIAL_SERVER_URL : '';

    // CRITICAL: Re-request default official server host permission synchronously on the click stack
    // before any `await` so Firefox users who revoked default origin access can re-grant it cleanly.
    const permissionPromise =
      inExtension && defaultUrl
        ? requestServerHostPermission(defaultUrl)
        : Promise.resolve({ granted: true } as { granted: boolean; error?: string });

    setSaving(true);
    try {
      const permResult = await permissionPromise;
      if (!permResult.granted) {
        setErrorMsg(
          permResult.error ||
            '未获得默认服务器域名的访问权限，请在浏览器授权弹窗中点击「允许」后再试。',
        );
        return;
      }

      const switched = await switchServerEndpointWithCleanup(defaultUrl, {
        previousServerUrl: prevUrl,
        currentAuthToken: callbacksRef.current.getCurrentAuthToken?.(),
        isWebCookieAuthenticated:
          !inExtension && Boolean(callbacksRef.current.getIsWebCookieAuthenticated?.()),
      });

      serverInputRef.current = switched.persistedUrl;
      setServerInput(switched.persistedUrl);
      setSavedServerUrl(switched.persistedUrl);
      savedServerUrlRef.current = switched.persistedUrl;
      setInsecureHttpConfirmed(isNonLoopbackHttpServerUrl(switched.persistedUrl));

      const defaultNotice = switched.originChanged
        ? inExtension
          ? `已恢复默认地址 (${DEFAULT_OFFICIAL_SERVER_URL})，原服务器会话已安全退出并回收旧自定义域名权限。`
          : '已恢复默认同源地址，原自定义服务器会话已安全退出'
        : inExtension
          ? `已恢复默认地址 (${DEFAULT_OFFICIAL_SERVER_URL})`
          : '已恢复默认同源地址';
      setNoticeMsg(
        callbacksRef.current.formatResetNotice
          ? callbacksRef.current.formatResetNotice(switched)
          : defaultNotice,
      );
      callbacksRef.current.onSwitched?.(switched, 'reset');
    } finally {
      setSaving(false);
    }
  }, [clearTestResultOnAction, inExtension, saving]);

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
