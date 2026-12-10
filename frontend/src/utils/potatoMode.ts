import type { PotatoModePref } from '../types/index.ts';

export const POTATO_DETECT_CACHE_KEY = 'webdesk_potato_detect_v1';
const POTATO_CACHE_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours

const SOFTWARE_RENDERER_RE = /SwiftShader|Software|llvmpipe|Basic Render/i;

interface PotatoCacheRecord {
  isSoftware: boolean;
  renderer: string;
  checkedAt: number;
}

let memoryPotatoCache: PotatoCacheRecord | null = null;

function readCachedDetection(): PotatoCacheRecord | null {
  const now = Date.now();
  if (memoryPotatoCache && now - memoryPotatoCache.checkedAt < POTATO_CACHE_TTL_MS) {
    return memoryPotatoCache;
  }
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(POTATO_DETECT_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PotatoCacheRecord>;
    if (
      typeof parsed.isSoftware === 'boolean' &&
      typeof parsed.checkedAt === 'number' &&
      now - parsed.checkedAt < POTATO_CACHE_TTL_MS
    ) {
      const record: PotatoCacheRecord = {
        isSoftware: parsed.isSoftware,
        renderer: typeof parsed.renderer === 'string' ? parsed.renderer : '',
        checkedAt: parsed.checkedAt,
      };
      memoryPotatoCache = record;
      return record;
    }
  } catch {
    // Ignore storage read/JSON errors
  }
  return null;
}

function writeCachedDetection(record: PotatoCacheRecord): void {
  memoryPotatoCache = record;
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(POTATO_DETECT_CACHE_KEY, JSON.stringify(record));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Probe offscreen WebGL renderer to detect software rasterizers
 * (`SwiftShader`, `Software`, `llvmpipe`, `Basic Render`) or unavailable WebGL.
 * Immediately releases the WebGL context via `WEBGL_lose_context` and caches result for 4h.
 */
export function detectSoftwareRenderer(forceRefresh = false): boolean {
  if (!forceRefresh) {
    const cached = readCachedDetection();
    if (cached) return cached.isSoftware;
  }

  if (typeof document === 'undefined') {
    return false;
  }

  let isSoftware = false;
  let renderer = '';
  let gl: WebGLRenderingContext | null = null;

  try {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;

    gl =
      (canvas.getContext('webgl', {
        failIfMajorPerformanceCaveat: false,
        powerPreference: 'low-power',
      }) as WebGLRenderingContext | null) ||
      (canvas.getContext('experimental-webgl') as WebGLRenderingContext | null);

    if (!gl) {
      isSoftware = true;
      renderer = 'unavailable';
    } else {
      const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
      const rawRenderer = debugInfo
        ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)
        : gl.getParameter(gl.RENDERER);
      renderer = typeof rawRenderer === 'string' ? rawRenderer : '';
      isSoftware = SOFTWARE_RENDERER_RE.test(renderer);
    }
  } catch {
    isSoftware = true;
    renderer = 'error';
  } finally {
    try {
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
      // Ignore context release error
    }
  }

  writeCachedDetection({
    isSoftware,
    renderer,
    checkedAt: Date.now(),
  });

  return isSoftware;
}

export const DEFAULT_POTATO_MODE: PotatoModePref = 'off';

/**
 * Resolve effective potato mode boolean from user preference (`'auto' | 'on' | 'off'`).
 * Defaults to `'off'` (always disabled) so standard GPU / integrated GPU environments
 * never unexpectedly lose glassmorphism or animations unless explicitly enabled.
 */
export function resolvePotatoMode(pref: PotatoModePref = DEFAULT_POTATO_MODE): boolean {
  if (pref === 'on') return true;
  if (pref === 'off') return false;
  return detectSoftwareRenderer(false);
}

/**
 * Apply or remove `.potato` class on `<html>` (`document.documentElement`)
 * and return whether potato mode is currently active.
 */
export function applyPotatoMode(pref: PotatoModePref = DEFAULT_POTATO_MODE): boolean {
  const enabled = resolvePotatoMode(pref);
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('potato', enabled);
  }
  return enabled;
}
