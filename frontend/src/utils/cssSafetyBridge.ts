export const CUSTOM_CSS_STYLE_ID = 'webdesk-custom-css';
export const MAX_CUSTOM_CSS_LENGTH = 65_536;

export interface CssSafetyRuntime {
  sanitizeCustomCss: (rawCss: string) => string;
  applyCustomCssToDom: (rawCss: string | undefined | null, enabled?: boolean) => string;
}

let registeredRuntime: CssSafetyRuntime | null = null;
let pendingLoadPromise: Promise<CssSafetyRuntime> | null = null;
let cssApplySeq = 0;

export function registerCssSafetyRuntime(runtime: CssSafetyRuntime): void {
  registeredRuntime = runtime;
}

export function getRegisteredCssSafetyRuntime(): CssSafetyRuntime | null {
  return registeredRuntime;
}

export function loadCssSafetyModule(): Promise<CssSafetyRuntime> {
  if (registeredRuntime) {
    return Promise.resolve(registeredRuntime);
  }
  if (!pendingLoadPromise) {
    pendingLoadPromise = import('./cssSafety.ts')
      .then((mod) => {
        const runtime: CssSafetyRuntime = {
          sanitizeCustomCss: mod.sanitizeCustomCss,
          applyCustomCssToDom: mod.applyCustomCssToDom,
        };
        registeredRuntime = runtime;
        return runtime;
      })
      .finally(() => {
        pendingLoadPromise = null;
      });
  }
  return pendingLoadPromise;
}

export function removeCustomCssStyleNode(): void {
  if (typeof document === 'undefined') return;
  try {
    document.getElementById(CUSTOM_CSS_STYLE_ID)?.remove();
  } catch {
    // ignore DOM removal errors
  }
}

/**
 * Synchronously sanitize custom CSS when `cssSafety.ts` is already loaded.
 * Fail-closed: returns `''` when the sanitizer module has not loaded yet so raw,
 * unsanitized CSS can NEVER pass through into persisted storage or cloud sync.
 */
export function sanitizeCustomCssIfLoaded(rawCss: string | undefined): string | undefined {
  if (typeof rawCss !== 'string' || !rawCss.trim()) {
    return undefined;
  }
  if (registeredRuntime) {
    return registeredRuntime.sanitizeCustomCss(rawCss) || undefined;
  }
  return '';
}

/**
 * Apply or clear custom CSS on the document head.
 * Zero-cost synchronous removal when disabled/empty; lazy-imports `cssSafety.ts`
 * only when non-empty custom CSS is actually enabled.
 */
export function applyCustomCssLazy(
  rawCss: string | undefined | null,
  enabled = true,
  onLoadError?: (err: unknown) => void,
): void {
  const seq = ++cssApplySeq;
  const trimmed = enabled && typeof rawCss === 'string' ? rawCss.trim() : '';

  if (!trimmed) {
    removeCustomCssStyleNode();
    return;
  }

  if (registeredRuntime) {
    registeredRuntime.applyCustomCssToDom(rawCss, true);
    return;
  }

  void loadCssSafetyModule()
    .then((runtime) => {
      if (seq !== cssApplySeq) return;
      runtime.applyCustomCssToDom(rawCss, true);
    })
    .catch((err) => {
      if (seq !== cssApplySeq) return;
      onLoadError?.(err);
    });
}
