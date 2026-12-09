export interface FontCandidate {
  id: string;
  label: string;
  family: string;
  aliases?: readonly string[];
  category: 'sans' | 'serif' | 'mono' | 'handwriting';
}

export interface DetectedFontOption extends FontCandidate {
  available: boolean;
  matchedFamily: string;
}

export const CURATED_LOCAL_FONTS: readonly FontCandidate[] = [
  {
    id: 'lxgw-wenkai',
    label: '霞鹜文楷 (LXGW WenKai)',
    family: 'LXGW WenKai',
    aliases: ['LXGW WenKai Screen', 'LXGW WenKai Mono'],
    category: 'handwriting',
  },
  {
    id: 'harmonyos-sans',
    label: 'HarmonyOS Sans (鸿蒙黑体)',
    family: 'HarmonyOS Sans SC',
    aliases: ['HarmonyOS Sans'],
    category: 'sans',
  },
  {
    id: 'misans',
    label: 'MiSans (小米兰亭)',
    family: 'MiSans',
    aliases: ['MiSans VF'],
    category: 'sans',
  },
  {
    id: 'alibaba-puhuiti',
    label: '阿里巴巴普惠体',
    family: 'Alibaba PuHuiTi 3.0',
    aliases: ['Alibaba PuHuiTi 2.0', 'Alibaba PuHuiTi'],
    category: 'sans',
  },
  {
    id: 'source-han-sans',
    label: '思源黑体 (Source Han Sans)',
    family: 'Source Han Sans SC',
    aliases: ['Noto Sans CJK SC', 'Noto Sans SC'],
    category: 'sans',
  },
  {
    id: 'source-han-serif',
    label: '思源宋体 (Source Han Serif)',
    family: 'Source Han Serif SC',
    aliases: ['Noto Serif CJK SC', 'Noto Serif SC'],
    category: 'serif',
  },
  {
    id: 'pingfang-yahei',
    label: '苹方 / 微软雅黑',
    family: 'PingFang SC',
    aliases: ['Microsoft YaHei UI', 'Microsoft YaHei'],
    category: 'sans',
  },
  {
    id: 'inter',
    label: 'Inter',
    family: 'Inter',
    aliases: ['Inter Variable'],
    category: 'sans',
  },
  {
    id: 'jetbrains-mono',
    label: 'JetBrains Mono',
    family: 'JetBrains Mono',
    aliases: ['JetBrains Mono NL'],
    category: 'mono',
  },
  {
    id: 'fira-code',
    label: 'Fira Code',
    family: 'Fira Code',
    aliases: ['FiraCode Nerd Font'],
    category: 'mono',
  },
];

const CUSTOM_FONT_LINK_ID = 'webdesk-custom-font-link';
const CUSTOM_FONT_STYLE_ID = 'webdesk-custom-font-face';
const WEBFONT_FAMILY_ALIAS = 'WebDeskCustomWebFont';

/**
 * Strict allowlist of trusted dedicated font stylesheet CDN hosts.
 * Arbitrary third-party `<link rel="stylesheet">` URLs are rejected to prevent
 * external CSS injection / UI redressing / data exfiltration via CSS selectors.
 */
export const TRUSTED_FONT_STYLESHEET_HOSTS: ReadonlySet<string> = new Set([
  'fonts.googleapis.com',
  'fonts.bunny.net',
  'fonts.loli.net',
  'fonts.font.im',
  'use.typekit.net',
  'fontsapi.zeoseven.com',
]);

const JSDELIVR_FONT_CDN_HOSTS: ReadonlySet<string> = new Set([
  'cdn.jsdelivr.net',
  'fastly.jsdelivr.net',
]);

const UNPKG_FONT_CDN_HOSTS: ReadonlySet<string> = new Set(['unpkg.com']);

const VETTED_NPM_FONT_PACKAGES_SEGMENT =
  '(?:@fontsource(?:-variable)?\\/[a-z0-9._-]+|@chinese-fonts\\/[a-z0-9._-]+|lxgw-wenkai(?:-screen|-lite)?-webfont|misans|harmonyos-sans|alibaba-puhuiti)(?:@[a-z0-9._+-]+)?\\/';

/**
 * Strict allowlist for package CDN font stylesheets.
 * Forbids `/gh/` arbitrary GitHub repos and untrusted npm packages; only permits
 * `/npm/@fontsource/*`, `/npm/@fontsource-variable/*`, and explicitly vetted font packages.
 */
export const PACKAGE_FONT_CDN_PATH_RE = new RegExp(
  `^\\/npm\\/${VETTED_NPM_FONT_PACKAGES_SEGMENT}[a-z0-9._/@+-]+\\.css$`,
  'i',
);

const UNPKG_FONT_CDN_PATH_RE = new RegExp(
  `^\\/${VETTED_NPM_FONT_PACKAGES_SEGMENT}[a-z0-9._/@+-]+\\.css$`,
  'i',
);

const UNSAFE_CDN_PATH_RE = /\.\.|%2e|\\/i;

const PROBE_BASELINES = ['monospace', 'sans-serif', 'serif'] as const;
const PROBE_SAMPLE_TEXT = 'mmmmmmmmmmlli0123456789永和九年霞鹜鸿蒙普惠';
const PROBE_FONT_SIZE = '72px';

let cachedDetectedFonts: DetectedFontOption[] | null = null;
const singleFontAvailCache = new Map<string, boolean>();

function sanitizeFontFamilyName(raw: string): string {
  return raw.replace(/[\u0000-\u001F\u007F"';{}<>\\]/g, '').trim();
}

function sanitizeHttpsFontUrl(rawUrl: string | undefined | null): string {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001F\u007F"'()<>\\]/.test(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

export function isTrustedFontStylesheetUrl(rawUrl: string | undefined | null): boolean {
  const safeUrl = sanitizeHttpsFontUrl(rawUrl);
  if (!safeUrl) return false;
  try {
    const parsed = new URL(safeUrl);
    const host = parsed.hostname.toLowerCase();
    if (TRUSTED_FONT_STYLESHEET_HOSTS.has(host)) {
      return true;
    }
    if (JSDELIVR_FONT_CDN_HOSTS.has(host)) {
      const lowerPath = parsed.pathname.toLowerCase();
      if (UNSAFE_CDN_PATH_RE.test(lowerPath)) return false;
      return PACKAGE_FONT_CDN_PATH_RE.test(lowerPath);
    }
    if (UNPKG_FONT_CDN_HOSTS.has(host)) {
      const lowerPath = parsed.pathname.toLowerCase();
      if (UNSAFE_CDN_PATH_RE.test(lowerPath)) return false;
      return UNPKG_FONT_CDN_PATH_RE.test(lowerPath);
    }
    return false;
  } catch {
    return false;
  }
}

export interface CustomFontUrlValidation {
  ok: boolean;
  kind: 'empty' | 'direct' | 'stylesheet' | 'rejected';
  normalizedUrl: string;
}

export function validateCustomFontUrl(rawUrl: string | undefined | null): CustomFontUrlValidation {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: true, kind: 'empty', normalizedUrl: '' };
  }
  const safeUrl = sanitizeHttpsFontUrl(rawUrl);
  if (!safeUrl) {
    return { ok: false, kind: 'rejected', normalizedUrl: '' };
  }
  if (detectDirectFontFormat(safeUrl)) {
    return { ok: true, kind: 'direct', normalizedUrl: safeUrl };
  }
  if (isTrustedFontStylesheetUrl(safeUrl)) {
    return { ok: true, kind: 'stylesheet', normalizedUrl: safeUrl };
  }
  return { ok: false, kind: 'rejected', normalizedUrl: '' };
}

/**
 * Zero-permission local font sniffer using offscreen Canvas `measureText` width delta
 * against standard CSS generic font baselines (`monospace`, `sans-serif`, `serif`).
 */
export function isLocalFontAvailable(fontFamily: string): boolean {
  const clean = sanitizeFontFamilyName(fontFamily);
  if (!clean) return false;
  const cached = singleFontAvailCache.get(clean);
  if (cached !== undefined) return cached;

  if (typeof document === 'undefined') return false;

  let available = false;
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;

    const baselineWidths = PROBE_BASELINES.map((base) => {
      ctx.font = `${PROBE_FONT_SIZE} ${base}`;
      return ctx.measureText(PROBE_SAMPLE_TEXT).width;
    });

    for (let idx = 0; idx < PROBE_BASELINES.length; idx += 1) {
      const base = PROBE_BASELINES[idx];
      ctx.font = `${PROBE_FONT_SIZE} "${clean}", ${base}`;
      const width = ctx.measureText(PROBE_SAMPLE_TEXT).width;
      if (Math.abs(width - baselineWidths[idx]) > 0.05) {
        available = true;
        break;
      }
    }
  } catch {
    available = false;
  }

  singleFontAvailCache.set(clean, available);
  return available;
}

/**
 * Detect availability across all curated Chinese & English desktop fonts.
 */
export function detectAvailableLocalFonts(forceRefresh = false): DetectedFontOption[] {
  if (!forceRefresh && cachedDetectedFonts) {
    return cachedDetectedFonts;
  }
  if (forceRefresh) {
    singleFontAvailCache.clear();
  }

  const detected = CURATED_LOCAL_FONTS.map((candidate): DetectedFontOption => {
    const familiesToTry = [candidate.family, ...(candidate.aliases ?? [])];
    for (const fam of familiesToTry) {
      if (isLocalFontAvailable(fam)) {
        return {
          ...candidate,
          available: true,
          matchedFamily: fam,
        };
      }
    }
    return {
      ...candidate,
      available: false,
      matchedFamily: candidate.family,
    };
  });

  cachedDetectedFonts = detected;
  return detected;
}

function detectDirectFontFormat(httpsUrl: string): string | null {
  try {
    const pathname = new URL(httpsUrl).pathname.toLowerCase();
    if (pathname.endsWith('.woff2')) return 'woff2';
    if (pathname.endsWith('.woff')) return 'woff';
    if (pathname.endsWith('.ttf')) return 'truetype';
    if (pathname.endsWith('.otf')) return 'opentype';
  } catch {
    // ignore
  }
  return null;
}

function cleanupInjectedWebFontNodes(keepLink: boolean, keepStyle: boolean): void {
  if (typeof document === 'undefined') return;
  if (!keepLink) {
    document.getElementById(CUSTOM_FONT_LINK_ID)?.remove();
  }
  if (!keepStyle) {
    document.getElementById(CUSTOM_FONT_STYLE_ID)?.remove();
  }
}

/**
 * Safely inject an HTTPS WebFont (`<link rel="stylesheet">` or `@font-face` for `.woff2/.woff/.ttf/.otf`)
 * and apply `--custom-font-family` on `document.documentElement`.
 */
export function applyCustomFont(
  customFontFamily?: string | null,
  customFontUrl?: string | null,
): void {
  if (typeof document === 'undefined') return;

  const cleanFamily = customFontFamily ? sanitizeFontFamilyName(customFontFamily) : '';
  const safeUrl = sanitizeHttpsFontUrl(customFontUrl);
  const root = document.documentElement;

  let injectedFamily = '';

  if (safeUrl) {
    const directFormat = detectDirectFontFormat(safeUrl);
    if (directFormat) {
      cleanupInjectedWebFontNodes(false, true);
      const targetFamily = cleanFamily || WEBFONT_FAMILY_ALIAS;
      injectedFamily = targetFamily;

      const existingStyle = document.getElementById(
        CUSTOM_FONT_STYLE_ID,
      ) as HTMLStyleElement | null;
      const styleEl = existingStyle ?? document.createElement('style');
      if (!existingStyle) {
        styleEl.id = CUSTOM_FONT_STYLE_ID;
        document.head.appendChild(styleEl);
      }
      const cssRule = `@font-face { font-family: "${targetFamily}"; src: url("${safeUrl}") format("${directFormat}"); font-display: swap; }`;
      if (styleEl.textContent !== cssRule) {
        styleEl.textContent = cssRule;
      }
    } else if (isTrustedFontStylesheetUrl(safeUrl)) {
      cleanupInjectedWebFontNodes(true, false);
      const existingLink = document.getElementById(CUSTOM_FONT_LINK_ID) as HTMLLinkElement | null;
      const linkEl = existingLink ?? document.createElement('link');
      if (!existingLink) {
        linkEl.id = CUSTOM_FONT_LINK_ID;
        linkEl.rel = 'stylesheet';
        linkEl.crossOrigin = 'anonymous';
        linkEl.referrerPolicy = 'no-referrer';
        document.head.appendChild(linkEl);
      }
      if (linkEl.href !== safeUrl) {
        linkEl.href = safeUrl;
      }
    } else {
      // Untrusted third-party stylesheet URL: refuse injection and clean up any prior nodes
      cleanupInjectedWebFontNodes(false, false);
    }
  } else {
    cleanupInjectedWebFontNodes(false, false);
  }

  const effectiveFamily = cleanFamily || injectedFamily;
  if (effectiveFamily) {
    const stack = `"${effectiveFamily}", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`;
    root.style.setProperty('--custom-font-family', stack);
    if (document.body) {
      document.body.style.fontFamily = 'var(--custom-font-family)';
    }
  } else {
    root.style.removeProperty('--custom-font-family');
    if (document.body) {
      document.body.style.removeProperty('font-family');
    }
  }
}
