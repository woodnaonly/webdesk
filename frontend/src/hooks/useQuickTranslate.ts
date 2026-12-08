import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { searchApi } from '@/api/endpoints';
import { useDesktopStore } from '@/store/useDesktopStore';
import type {
  TranslateEngine,
  TranslateExternalLinks,
  TranslateProvider,
  TranslateRequest,
  TranslateResponse,
} from '@/types';
import { sanitizeHttpUrl } from '@/utils/urlSafety';

/**
 * Deprecated standalone localStorage key from early versions.
 * Read-once migrated into `settings.searchBar.preferredTranslateEngine` and deleted;
 * never written again.
 */
export const LEGACY_TRANSLATE_ENGINE_STORAGE_KEY = 'webdesk_translate_engine';

export const TRANSLATE_ENGINE_CHANGE_EVENT = 'webdesk:translate-engine-change';

export type ExternalJumpTranslateEngine = 'google' | 'baidu' | 'deepl';

export const TRANSLATE_ENGINE_LABELS: Record<TranslateEngine, string> = {
  google: 'Google 翻译',
  deepl: 'DeepL',
  baidu: '百度翻译',
  mymemory: 'MyMemory',
};

export const EXTERNAL_TRANSLATE_ENGINES: ReadonlyArray<{
  id: ExternalJumpTranslateEngine;
  label: string;
  fullLabel: string;
}> = [
  { id: 'google', label: 'Google', fullLabel: 'Google 翻译' },
  { id: 'baidu', label: '百度翻译', fullLabel: '百度翻译' },
  { id: 'deepl', label: 'DeepL', fullLabel: 'DeepL' },
];

export function isValidTranslateEngine(val: unknown): val is TranslateEngine {
  return val === 'google' || val === 'mymemory' || val === 'baidu' || val === 'deepl';
}

export function isValidTranslateProvider(val: unknown): val is TranslateProvider {
  return val === 'auto' || isValidTranslateEngine(val);
}

export function containsCjk(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

/**
 * Resolve concrete target language code (`zh`, `en`, `ja`, etc.) from input text and user selection.
 */
export function resolveTranslateTargetLang(
  text: string,
  toLang = 'auto',
  fromLang = 'auto',
): string {
  if (toLang && toLang !== 'auto') return toLang;
  if (fromLang === 'zh') return 'en';
  if (fromLang === 'en') return 'zh';
  return containsCjk(text) ? 'en' : 'zh';
}

/**
 * Map UI provider selection to backend inline proxy provider (`baidu` / `deepl` -> `'auto'`).
 */
export function resolveBackendTranslateProvider(
  provider: TranslateProvider,
): 'auto' | 'google' | 'mymemory' {
  if (provider === 'baidu' || provider === 'deepl') {
    return 'auto';
  }
  return provider;
}

/**
 * Build a sanitized external translator URL for Google / Baidu / DeepL (falling back to Google for MyMemory).
 */
export function buildExternalTranslateUrl(
  engine: TranslateEngine,
  rawText: string,
  targetLang = 'auto',
  links?: Partial<TranslateExternalLinks> | null,
  fromLang = 'auto',
): string {
  const trimmed = rawText.trim();
  const encoded = encodeURIComponent(trimmed);
  const target = resolveTranslateTargetLang(trimmed || 'hello', targetLang, fromLang);

  if (engine === 'baidu') {
    const candidate =
      (trimmed && sanitizeHttpUrl(links?.baidu)) ||
      (trimmed
        ? `https://fanyi.baidu.com/#auto/${target === 'ja' ? 'jp' : target}/${encoded}`
        : 'https://fanyi.baidu.com/');
    return sanitizeHttpUrl(candidate);
  }

  if (engine === 'deepl') {
    const candidate =
      (trimmed && sanitizeHttpUrl(links?.deepl)) ||
      (trimmed
        ? `https://www.deepl.com/translator#auto/${target}/${encoded}`
        : 'https://www.deepl.com/translator');
    return sanitizeHttpUrl(candidate);
  }

  const candidate =
    (trimmed && sanitizeHttpUrl(links?.google)) ||
    (trimmed
      ? `https://translate.google.com/?sl=auto&tl=${target === 'zh' ? 'zh-CN' : target}&text=${encoded}`
      : 'https://translate.google.com/');
  return sanitizeHttpUrl(candidate);
}

export function buildFallbackExternalLinks(
  rawText: string,
  targetLang = 'auto',
  fromLang = 'auto',
): TranslateExternalLinks {
  return {
    baidu: buildExternalTranslateUrl('baidu', rawText, targetLang, null, fromLang),
    google: buildExternalTranslateUrl('google', rawText, targetLang, null, fromLang),
    deepl: buildExternalTranslateUrl('deepl', rawText, targetLang, null, fromLang),
    youdao: 'https://fanyi.youdao.com/',
  };
}

export interface SafeExternalTranslateLink {
  id: ExternalJumpTranslateEngine;
  label: string;
  fullLabel: string;
  safeUrl: string;
}

export function buildSortedExternalTranslateLinks(
  rawText: string,
  activeEngine: TranslateEngine,
  targetLang = 'auto',
  links?: Partial<TranslateExternalLinks> | null,
  fromLang = 'auto',
): SafeExternalTranslateLink[] {
  return EXTERNAL_TRANSLATE_ENGINES.map((entry) => ({
    ...entry,
    safeUrl: buildExternalTranslateUrl(entry.id, rawText, targetLang, links, fromLang),
  }))
    .filter((entry) => Boolean(entry.safeUrl))
    .sort((a, b) => {
      if (a.id === activeEngine) return -1;
      if (b.id === activeEngine) return 1;
      return 0;
    });
}

function peekLegacyTranslateEngine(): TranslateEngine | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(LEGACY_TRANSLATE_ENGINE_STORAGE_KEY);
    return isValidTranslateEngine(raw) ? raw : null;
  } catch {
    return null;
  }
}

function removeLegacyTranslateEngineKey(): void {
  if (typeof window === 'undefined') return;
  try {
    if (window.localStorage.getItem(LEGACY_TRANSLATE_ENGINE_STORAGE_KEY) !== null) {
      window.localStorage.removeItem(LEGACY_TRANSLATE_ENGINE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
}

function createTranslateAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Translate request aborted', 'AbortError');
  }
  const err = new Error('Translate request aborted');
  err.name = 'AbortError';
  return err;
}

function isAbortError(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError',
  );
}

async function requestTranslateWithAbort(
  req: TranslateRequest,
  signal: AbortSignal,
): Promise<TranslateResponse> {
  if (signal.aborted) {
    throw createTranslateAbortError();
  }

  const invokeTranslate = searchApi.translate as (
    payload: TranslateRequest,
    options?: { signal?: AbortSignal },
  ) => Promise<TranslateResponse>;

  let onAbort: (() => void) | null = null;
  const abortPromise = new Promise<never>((_, reject) => {
    onAbort = () => reject(createTranslateAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
  });

  try {
    return await Promise.race([invokeTranslate(req, { signal }), abortPromise]);
  } finally {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

export interface UseQuickTranslateOptions {
  /** Optional widget instance-level provider override (`item.config?.provider`). */
  configProvider?: unknown;
  /** Optional initial target language (`'auto'` by default). */
  initialTargetLang?: string;
  /** Default fallback error message when inline proxy fails. */
  fallbackErrorMessage?: string;
  /** Populate fallback `result` containing `externalLinks` on request error. */
  populateFallbackResultOnError?: boolean;
}

export interface RunTranslateParams {
  text?: string;
  fromLang?: string;
  toLang?: string;
  providerOverride?: TranslateProvider;
}

export function useQuickTranslate(options: UseQuickTranslateOptions = {}) {
  const {
    configProvider: rawConfigProvider,
    initialTargetLang = 'auto',
    fallbackErrorMessage = '内置翻译暂不可用，可点击下方引擎一键外跳查看',
    populateFallbackResultOnError = false,
  } = options;

  const storePreferredEngine = useDesktopStore(
    (s) => s.settings.searchBar.preferredTranslateEngine,
  );
  const updateSettings = useDesktopStore((s) => s.updateSettings);

  const configProvider: TranslateProvider | null = isValidTranslateProvider(rawConfigProvider)
    ? rawConfigProvider
    : null;

  const normalizedInitialTarget =
    typeof initialTargetLang === 'string' && initialTargetLang.trim()
      ? initialTargetLang.trim()
      : 'auto';

  const preferredEngine: TranslateEngine = useMemo(() => {
    if (isValidTranslateEngine(storePreferredEngine)) {
      return storePreferredEngine;
    }
    return peekLegacyTranslateEngine() ?? 'google';
  }, [storePreferredEngine]);

  const [sourceText, setSourceText] = useState('');
  const [fromLang, setFromLang] = useState('auto');
  const [toLang, setToLang] = useState<string>(normalizedInitialTarget);
  const [provider, setProvider] = useState<TranslateProvider>(() => {
    if (configProvider && configProvider !== 'auto') return configProvider;
    if (isValidTranslateEngine(storePreferredEngine)) return storePreferredEngine;
    const legacy = peekLegacyTranslateEngine();
    if (legacy) return legacy;
    return 'auto';
  });
  const [result, setResult] = useState<TranslateResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const reqSeqRef = useRef(0);

  // One-time migration & cleanup of deprecated `localStorage['webdesk_translate_engine']`
  useEffect(() => {
    const legacy = peekLegacyTranslateEngine();
    if (legacy && !isValidTranslateEngine(storePreferredEngine)) {
      updateSettings({ searchBar: { preferredTranslateEngine: legacy } });
    }
    removeLegacyTranslateEngineKey();
  }, [storePreferredEngine, updateSettings]);

  // Keep provider synced with widget config override or global preferred engine
  useEffect(() => {
    if (configProvider && configProvider !== 'auto') {
      setProvider(configProvider);
    } else if (isValidTranslateEngine(storePreferredEngine)) {
      setProvider(storePreferredEngine);
    }
  }, [configProvider, storePreferredEngine]);

  // Keep target language synced when widget config targetLang changes
  useEffect(() => {
    setToLang(normalizedInitialTarget);
  }, [normalizedInitialTarget]);

  // Cross-component event sync (`webdesk:translate-engine-change`) + cleanup if legacy writer fired
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onEngineChange = (evt: Event) => {
      const detail = (evt as CustomEvent<unknown>).detail;
      const candidate = isValidTranslateEngine(detail) ? detail : peekLegacyTranslateEngine();
      removeLegacyTranslateEngineKey();
      if (!candidate) return;
      if (!configProvider || configProvider === 'auto') {
        setProvider(candidate);
      }
      if (storePreferredEngine !== candidate) {
        updateSettings({ searchBar: { preferredTranslateEngine: candidate } });
      }
    };
    window.addEventListener(TRANSLATE_ENGINE_CHANGE_EVENT, onEngineChange);
    return () => {
      window.removeEventListener(TRANSLATE_ENGINE_CHANGE_EVENT, onEngineChange);
    };
  }, [configProvider, storePreferredEngine, updateSettings]);

  const cancelTranslate = useCallback(() => {
    if (abortRef.current !== null) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      if (abortRef.current !== null) {
        abortRef.current.abort();
        abortRef.current = null;
      }
    };
  }, []);

  const clearTranslate = useCallback(() => {
    cancelTranslate();
    reqSeqRef.current += 1;
    setLoading(false);
    setResult(null);
    setErrorMsg(null);
  }, [cancelTranslate]);

  const selectProvider = useCallback(
    (next: TranslateProvider) => {
      setProvider(next);
      removeLegacyTranslateEngineKey();
      if (isValidTranslateEngine(next) && (!configProvider || configProvider === 'auto')) {
        updateSettings({ searchBar: { preferredTranslateEngine: next } });
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent<TranslateEngine>(TRANSLATE_ENGINE_CHANGE_EVENT, { detail: next }),
          );
        }
      }
    },
    [configProvider, updateSettings],
  );

  const selectPreferredEngine = useCallback(
    (engineId: TranslateEngine) => {
      setProvider(engineId);
      removeLegacyTranslateEngineKey();
      updateSettings({ searchBar: { preferredTranslateEngine: engineId } });
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent<TranslateEngine>(TRANSLATE_ENGINE_CHANGE_EVENT, { detail: engineId }),
        );
      }
    },
    [updateSettings],
  );

  const resolveTargetForText = useCallback(
    (text: string, targetOverride?: string, fromOverride?: string): string =>
      resolveTranslateTargetLang(text, targetOverride ?? toLang, fromOverride ?? fromLang),
    [fromLang, toLang],
  );

  const runTranslate = useCallback(
    async (params: RunTranslateParams = {}): Promise<TranslateResponse | null> => {
      const rawText = params.text !== undefined ? params.text : sourceText;
      const trimmed = rawText.trim();
      cancelTranslate();

      if (!trimmed) {
        reqSeqRef.current += 1;
        setLoading(false);
        setResult(null);
        setErrorMsg(null);
        return null;
      }

      const effectiveFrom = params.fromLang ?? fromLang;
      const effectiveToSetting = params.toLang ?? toLang;
      const resolvedTo = resolveTranslateTargetLang(trimmed, effectiveToSetting, effectiveFrom);
      const chosenProvider = params.providerOverride ?? provider;
      const proxyProvider = resolveBackendTranslateProvider(chosenProvider);

      const reqId = ++reqSeqRef.current;
      const controller = new AbortController();
      abortRef.current = controller;

      setLoading(true);
      setErrorMsg(null);

      try {
        const res = await requestTranslateWithAbort(
          {
            text: trimmed,
            from: effectiveFrom,
            to: resolvedTo,
            provider: proxyProvider,
          },
          controller.signal,
        );
        if (controller.signal.aborted || reqSeqRef.current !== reqId) {
          return null;
        }
        setResult(res);
        if (res.fallbackUsed && !res.translatedText.trim()) {
          setErrorMsg(fallbackErrorMessage);
        }
        return res;
      } catch (err) {
        if (controller.signal.aborted || isAbortError(err) || reqSeqRef.current !== reqId) {
          return null;
        }
        setErrorMsg(err instanceof Error && err.message ? err.message : fallbackErrorMessage);
        if (populateFallbackResultOnError) {
          setResult({
            text: trimmed,
            translatedText: '',
            detectedLang: 'auto',
            targetLang: resolvedTo,
            provider: proxyProvider,
            fallbackUsed: true,
            externalLinks: buildFallbackExternalLinks(trimmed, resolvedTo, effectiveFrom),
          });
        }
        return null;
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        if (reqSeqRef.current === reqId) {
          setLoading(false);
        }
      }
    },
    [
      cancelTranslate,
      fallbackErrorMessage,
      fromLang,
      populateFallbackResultOnError,
      provider,
      sourceText,
      toLang,
    ],
  );

  const swapLanguages = useCallback(() => {
    if (fromLang === 'auto' && toLang === 'auto') {
      if (result?.detectedLang && result?.targetLang) {
        setFromLang(result.targetLang);
        setToLang(result.detectedLang);
      } else {
        setFromLang('en');
        setToLang('zh');
      }
    } else {
      const prevFrom = fromLang === 'auto' ? (result?.detectedLang ?? 'zh') : fromLang;
      const prevTo = toLang === 'auto' ? (result?.targetLang ?? 'en') : toLang;
      setFromLang(prevTo);
      setToLang(prevFrom);
    }
    if (result?.translatedText) {
      cancelTranslate();
      setSourceText(result.translatedText);
      setResult(null);
      setErrorMsg(null);
    }
  }, [cancelTranslate, fromLang, result, toLang]);

  const activeEngine: TranslateEngine = isValidTranslateEngine(provider)
    ? provider
    : preferredEngine;

  const externalJumpEngine: 'baidu' | 'deepl' | null =
    provider === 'baidu' || provider === 'deepl'
      ? provider
      : preferredEngine === 'baidu' || preferredEngine === 'deepl'
        ? preferredEngine
        : null;

  const buildExternalUrlForEngine = useCallback(
    (engine: ExternalJumpTranslateEngine, rawText = sourceText, targetOverride?: string): string =>
      buildExternalTranslateUrl(
        engine,
        rawText,
        targetOverride ?? toLang,
        result?.externalLinks,
        fromLang,
      ),
    [fromLang, result?.externalLinks, sourceText, toLang],
  );

  const getSortedExternalLinks = useCallback(
    (rawText = sourceText, targetOverride?: string): SafeExternalTranslateLink[] =>
      buildSortedExternalTranslateLinks(
        rawText,
        activeEngine,
        targetOverride ?? toLang,
        result?.externalLinks,
        fromLang,
      ),
    [activeEngine, fromLang, result?.externalLinks, sourceText, toLang],
  );

  return {
    sourceText,
    setSourceText,
    fromLang,
    setFromLang,
    toLang,
    setToLang,
    provider,
    preferredEngine,
    activeEngine,
    externalJumpEngine,
    result,
    setResult,
    errorMsg,
    setErrorMsg,
    loading,
    selectProvider,
    selectPreferredEngine,
    resolveTargetForText,
    runTranslate,
    cancelTranslate,
    clearTranslate,
    swapLanguages,
    buildExternalUrlForEngine,
    getSortedExternalLinks,
  };
}
