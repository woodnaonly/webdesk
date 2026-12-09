import type { DesktopConfig } from '../types/index.ts';

export const PREVIEW_SESSION_STORAGE_KEY = 'webdesk_preview_config_v1';

export type PreviewPresetId = 'zen' | 'developer' | 'efficiency' | 'creative';

export interface ParsedPreviewQuery {
  raw: string;
  kind: 'preset' | 'share';
  presetId?: PreviewPresetId;
  shareCode?: string;
  label: string;
}

interface PreviewPresetMeta {
  id: PreviewPresetId;
  aliases: readonly string[];
  name: string;
}

const PREVIEW_PRESET_META: readonly PreviewPresetMeta[] = [
  { id: 'zen', aliases: ['zen', 'preset-zen', 'minimal'], name: '极简禅意' },
  { id: 'developer', aliases: ['developer', 'preset-developer', 'dev'], name: '开发者工作台' },
  { id: 'efficiency', aliases: ['efficiency', 'preset-efficiency', 'focus'], name: '效率仪表盘' },
  { id: 'creative', aliases: ['creative', 'preset-creative', 'design'], name: '创意灵感舱' },
];

export function matchPreviewPresetMeta(rawId: string): PreviewPresetMeta | null {
  const key = rawId.trim().toLowerCase();
  if (!key) return null;
  return (
    PREVIEW_PRESET_META.find((preset) => preset.id === key || preset.aliases.includes(key)) ?? null
  );
}

/**
 * Parse `?preview=<codeOrPresetId>` or `?share=<shareCode>` from `window.location.search`
 * (or custom search string) without eagerly bundling the 4 heavy sandbox preset payloads
 * into the cold-boot chunk.
 */
export function parsePreviewQuery(search?: string): ParsedPreviewQuery | null {
  const rawSearch =
    search !== undefined ? search : typeof window !== 'undefined' ? window.location.search : '';
  if (!rawSearch) return null;

  try {
    const params = new URLSearchParams(rawSearch);
    const rawPreview = params.get('preview')?.trim() ?? '';
    if (rawPreview) {
      const preset = matchPreviewPresetMeta(rawPreview);
      if (preset) {
        return {
          raw: rawPreview,
          kind: 'preset',
          presetId: preset.id,
          label: `预设主题 · ${preset.name}`,
        };
      }

      if (/^[a-zA-Z0-9_-]{4,16}$/.test(rawPreview)) {
        const code = rawPreview.toUpperCase();
        return {
          raw: rawPreview,
          kind: 'share',
          shareCode: code,
          label: `分享桌面 · #${code}`,
        };
      }
    }

    const rawShare = params.get('share')?.trim() ?? '';
    if (rawShare && /^[a-zA-Z0-9_-]{4,16}$/.test(rawShare)) {
      const code = rawShare.toUpperCase();
      return {
        raw: rawShare,
        kind: 'share',
        shareCode: code,
        label: `分享桌面 · #${code}`,
      };
    }
  } catch {
    // Ignore malformed query string
  }
  return null;
}

/**
 * Read raw isolated preview `Partial<DesktopConfig>` from `sessionStorage['webdesk_preview_config_v1']`.
 */
export function readPreviewSessionRawConfig(): Partial<DesktopConfig> | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(PREVIEW_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const candidate =
      'config' in parsed &&
      parsed.config &&
      typeof parsed.config === 'object' &&
      !Array.isArray(parsed.config)
        ? (parsed.config as Partial<DesktopConfig>)
        : (parsed as Partial<DesktopConfig>);
    return candidate;
  } catch {
    return null;
  }
}

/**
 * Write isolated preview `DesktopConfig` to `sessionStorage['webdesk_preview_config_v1']`.
 */
export function writePreviewSessionConfig(config: DesktopConfig): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.sessionStorage.setItem(PREVIEW_SESSION_STORAGE_KEY, JSON.stringify(config));
    return true;
  } catch {
    // Ignore sessionStorage quota errors
    return false;
  }
}

/**
 * Clear isolated preview `DesktopConfig` from `sessionStorage`.
 */
export function clearPreviewSessionConfig(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(PREVIEW_SESSION_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

/**
 * Remove `?preview=...` and `?share=...` parameters from the current browser URL
 * via `history.replaceState` without triggering a full page reload.
 */
export function removePreviewQueryFromLocation(): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    let changed = false;
    if (url.searchParams.has('preview')) {
      url.searchParams.delete('preview');
      changed = true;
    }
    if (url.searchParams.has('share')) {
      url.searchParams.delete('share');
      changed = true;
    }
    if (changed) {
      window.history.replaceState(window.history.state, '', url.toString());
    }
  } catch {
    // Ignore URL errors
  }
}
