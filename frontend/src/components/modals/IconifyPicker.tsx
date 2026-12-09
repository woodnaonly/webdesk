import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Search, Loader2, Sparkles, Palette, RefreshCw, Check } from 'lucide-react';
import { CUSTOM_ICON_BG_SWATCHES } from '@/data/constants';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { MacColorPicker } from './ModalShell';

const ICONIFY_API_BASE = 'https://api.iconify.design';
const ICONIFY_FETCH_TIMEOUT_MS = 10_000;
const ICONIFY_COLOR_DEBOUNCE_MS = 180;
const ICONIFY_TOKEN_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

const POPULAR_KEYWORDS: ReadonlyArray<{ label: string; query: string }> = [
  { label: 'GitHub', query: 'github' },
  { label: '星火', query: 'sparkles' },
  { label: '终端', query: 'terminal' },
  { label: '代码', query: 'code' },
  { label: '云服务', query: 'cloud' },
  { label: '文档', query: 'book' },
  { label: '设计', query: 'palette' },
  { label: '音乐', query: 'music' },
  { label: '视频', query: 'video' },
  { label: '邮箱', query: 'mail' },
  { label: '火箭', query: 'rocket' },
  { label: '数据库', query: 'database' },
];

const ICON_FOREGROUND_SWATCHES: readonly string[] = [
  '#ffffff',
  '#0f172a',
  '#1890ff',
  '#38bdf8',
  '#10b981',
  '#f59e0b',
  '#f97316',
  '#ef4444',
  '#ec4899',
  '#8b5cf6',
];

export interface IconifySelectionResult {
  /** Safe 128×128 (2x Retina) rasterized `data:image/webp;base64,...` or `data:image/png;base64,...` */
  dataUri: string;
  /** Iconify identifier e.g. `mdi:github` stored in `item.config.iconifyId` */
  iconifyId: string;
  /** Applied hex color e.g. `#ffffff` stored in `item.config.iconifyColor` */
  iconifyColor: string;
}

export interface IconifyPickerProps {
  initialIconifyId?: string;
  initialColor?: string;
  previewBgColor?: string;
  onPreviewBgColorChange?: (color: string) => void;
  onSelect: (result: IconifySelectionResult) => void;
  className?: string;
}

function parseIconifyId(iconifyId: string): { prefix: string; name: string } | null {
  const parts = iconifyId.trim().split(':');
  if (parts.length !== 2) return null;
  const [prefix, name] = parts;
  if (!ICONIFY_TOKEN_RE.test(prefix) || !ICONIFY_TOKEN_RE.test(name)) {
    return null;
  }
  return { prefix, name };
}

function normalizeHexColor(color: string | undefined, fallback = '#ffffff'): string {
  if (!color) return fallback;
  const trimmed = color.trim();
  if (HEX_COLOR_RE.test(trimmed)) return trimmed.toLowerCase();
  return fallback;
}

async function fetchIconifyWithTimeout(
  url: string,
  externalSignal?: AbortSignal,
  timeoutMs = ICONIFY_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } finally {
    window.clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Defense-in-depth SVG geometry sanitizer & offscreen 128×128 (2x Retina) Canvas rasterizer.
 * Never returns `data:image/svg+xml`; always outputs raster `data:image/webp;base64,...`
 * (or `data:image/png;base64,...` fallback) validated through `sanitizeHttpUrl(..., true)`.
 */
export async function rasterizeIconifySvgToDataUri(
  iconifyId: string,
  hexColor: string,
  signal?: AbortSignal,
): Promise<string> {
  const parsed = parseIconifyId(iconifyId);
  if (!parsed) {
    throw new Error('无效的 Iconify 图标标识符');
  }

  const safeColor = normalizeHexColor(hexColor, '#ffffff');
  const svgUrl = `${ICONIFY_API_BASE}/${encodeURIComponent(parsed.prefix)}/${encodeURIComponent(parsed.name)}.svg`;

  const response = await fetchIconifyWithTimeout(svgUrl, signal);
  if (!response.ok) {
    throw new Error(`拉取矢量图标失败 (HTTP ${response.status})`);
  }

  const rawSvg = await response.text();
  if (!rawSvg.includes('<svg') || !rawSvg.includes('</svg>')) {
    throw new Error('返回的图标格式无效');
  }

  // Strip any active tags, event handlers, or external references before isolated Blob image decode
  let cleanedSvg = rawSvg
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(?:xlink:)?href\s*=\s*(?:"(?!#)[^"]*"|'(?!#)[^']*')/gi, '')
    .replace(/currentColor/gi, safeColor);

  // Force explicit 128x128 pixel intrinsic dimensions on root <svg> so offscreen Image decodes crisply at 2x Retina
  cleanedSvg = cleanedSvg.replace(/<svg\b([^>]*)>/i, (_full, attrs: string) => {
    const strippedDims = attrs
      .replace(/\swidth\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
      .replace(/\sheight\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
    return `<svg${strippedDims} width="128" height="128">`;
  });

  const svgBlob = new Blob([cleanedSvg], { type: 'image/svg+xml;charset=utf-8' });
  const tempObjectUrl = URL.createObjectURL(svgBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.decoding = 'async';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('矢量图标光栅化解码失败'));
      el.src = tempObjectUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('浏览器不支持 2D Canvas 光栅化');
    }

    ctx.clearRect(0, 0, 128, 128);
    // Slight 8px inset padding keeps full-bleed vector glyphs crisp and centered
    ctx.drawImage(img, 8, 8, 112, 112);

    let dataUri = canvas.toDataURL('image/webp', 0.92);
    if (!dataUri.startsWith('data:image/webp;base64,')) {
      dataUri = canvas.toDataURL('image/png');
    }

    const validated = sanitizeHttpUrl(dataUri, true);
    if (!validated) {
      throw new Error('光栅化输出未通过安全图片校验');
    }
    return validated;
  } finally {
    URL.revokeObjectURL(tempObjectUrl);
  }
}

export const IconifyPicker: React.FC<IconifyPickerProps> = ({
  initialIconifyId,
  initialColor,
  previewBgColor = '#1890ff',
  onPreviewBgColorChange,
  onSelect,
  className = '',
}) => {
  const [query, setQuery] = useState(() => {
    if (initialIconifyId) {
      const parsed = parseIconifyId(initialIconifyId);
      return parsed?.name ?? '';
    }
    return 'sparkles';
  });
  const [iconColor, setIconColor] = useState(() => normalizeHexColor(initialColor, '#ffffff'));
  const [selectedId, setSelectedId] = useState<string>(initialIconifyId ?? '');
  const [icons, setIcons] = useState<string[]>(() =>
    initialIconifyId && parseIconifyId(initialIconifyId) ? [initialIconifyId] : [],
  );
  const [searching, setSearching] = useState(false);
  const [rasterizingId, setRasterizingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showBgPicker, setShowBgPicker] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  const selectedIdRef = useRef<string>(selectedId);
  const rasterAbortRef = useRef<AbortController | null>(null);
  const colorDebounceRef = useRef<number | null>(null);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  // Sync when editing target switches
  useEffect(() => {
    if (initialIconifyId && parseIconifyId(initialIconifyId)) {
      setSelectedId(initialIconifyId);
      setIcons((prev) => (prev.includes(initialIconifyId) ? prev : [initialIconifyId, ...prev]));
    }
    if (initialColor) {
      setIconColor(normalizeHexColor(initialColor, '#ffffff'));
    }
  }, [initialIconifyId, initialColor]);

  // Cleanup in-flight rasterization and pending color debounce on unmount
  useEffect(() => {
    return () => {
      if (colorDebounceRef.current !== null) {
        window.clearTimeout(colorDebounceRef.current);
        colorDebounceRef.current = null;
      }
      rasterAbortRef.current?.abort();
    };
  }, []);

  // Debounced 250ms Iconify online search
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setSearching(false);
      return;
    }
    // Reference retryCount so clicking Retry always re-triggers the search effect
    const currentRetryAttempt = retryCount;
    if (currentRetryAttempt < 0) return;

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearching(true);
      setError(null);
      try {
        const url = `${ICONIFY_API_BASE}/search?query=${encodeURIComponent(trimmed)}&limit=36`;
        const res = await fetchIconifyWithTimeout(url, controller.signal);
        if (!res.ok) {
          throw new Error(`搜索请求失败 (HTTP ${res.status})`);
        }
        const json = (await res.json()) as { icons?: unknown[] };
        const validIcons = Array.isArray(json.icons)
          ? json.icons.filter(
              (id): id is string => typeof id === 'string' && parseIconifyId(id) !== null,
            )
          : [];
        // Keep currently selected icon visible at front if user already had one
        const activeSelectedId = selectedIdRef.current;
        setIcons(() => {
          if (
            activeSelectedId &&
            parseIconifyId(activeSelectedId) &&
            !validIcons.includes(activeSelectedId)
          ) {
            return [activeSelectedId, ...validIcons.slice(0, 35)];
          }
          return validIcons;
        });
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        setError('在线图标库连接失败，请检查网络后重试');
      } finally {
        if (!controller.signal.aborted) {
          setSearching(false);
        }
      }
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, retryCount]);

  const applyIconAndColor = useCallback(
    async (targetIconId: string, targetColor: string) => {
      if (!parseIconifyId(targetIconId)) return;
      rasterAbortRef.current?.abort();
      const controller = new AbortController();
      rasterAbortRef.current = controller;

      setSelectedId(targetIconId);
      setRasterizingId(targetIconId);
      setError(null);

      try {
        const dataUri = await rasterizeIconifySvgToDataUri(
          targetIconId,
          targetColor,
          controller.signal,
        );
        if (!controller.signal.aborted) {
          onSelect({
            dataUri,
            iconifyId: targetIconId,
            iconifyColor: targetColor,
          });
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : '图标光栅化失败');
      } finally {
        if (!controller.signal.aborted) {
          setRasterizingId(null);
        }
      }
    },
    [onSelect],
  );

  const handleColorChange = (nextColor: string) => {
    const normalized = normalizeHexColor(nextColor, '#ffffff');
    setIconColor(normalized);
    if (colorDebounceRef.current !== null) {
      window.clearTimeout(colorDebounceRef.current);
      colorDebounceRef.current = null;
    }
    if (selectedId && parseIconifyId(selectedId)) {
      const targetId = selectedId;
      colorDebounceRef.current = window.setTimeout(() => {
        colorDebounceRef.current = null;
        void applyIconAndColor(targetId, normalized);
      }, ICONIFY_COLOR_DEBOUNCE_MS);
    }
  };

  return (
    <div className={`bg-mac p-3.5 space-y-3 ${className}`}>
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Sparkles className="w-3.5 h-3.5 text-[var(--p-c)]" />
          <span className="text-xs font-semibold text-[var(--mac-text-primary)]">
            Iconify 在线矢量图标库 (20万+)
          </span>
        </div>
        {selectedId && (
          <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[var(--p-c)]/12 text-[var(--p-c)] truncate max-w-[150px]">
            {selectedId}
          </span>
        )}
      </div>

      {/* Search Input */}
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-[var(--mac-text-secondary)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="输入英文关键词搜索（如 github, terminal, code, book...）"
          className="w-full pl-8 pr-8 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] placeholder:text-[var(--mac-text-secondary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
        />
        {searching && (
          <Loader2 className="w-3.5 h-3.5 text-[var(--p-c)] animate-spin absolute right-2.5 top-1/2 -translate-y-1/2" />
        )}
      </div>

      {/* Popular Keyword Recommendations */}
      <div className="flex flex-wrap items-center gap-1.5">
        {POPULAR_KEYWORDS.map((kw) => {
          const active = query.trim().toLowerCase() === kw.query;
          return (
            <button
              key={kw.query}
              type="button"
              onClick={() => setQuery(kw.query)}
              className={`px-2 py-0.5 rounded-md text-[11px] transition-colors cursor-pointer ${
                active
                  ? 'bg-[var(--p-c)] text-white font-medium'
                  : 'bg-black/5 dark:bg-white/8 text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)]'
              }`}
            >
              {kw.label}
            </button>
          );
        })}
      </div>

      {/* Icon Color & Optional Background Preview Controls */}
      <div className="pt-1 border-t border-[var(--mac-divider)] space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-[var(--mac-text-primary)]">
            图标着色（选中后实时重绘 2x Retina 位图）
          </span>
          {onPreviewBgColorChange && (
            <button
              type="button"
              onClick={() => setShowBgPicker((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] text-[var(--p-c)] hover:underline cursor-pointer"
            >
              <Palette className="w-3 h-3" />
              {showBgPicker ? '收起底色' : '圆角底色'}
            </button>
          )}
        </div>
        <MacColorPicker
          value={iconColor}
          swatches={ICON_FOREGROUND_SWATCHES}
          onChange={handleColorChange}
        />

        {showBgPicker && onPreviewBgColorChange && (
          <div className="pt-1.5 space-y-1">
            <span className="text-[11px] text-[var(--mac-text-secondary)]">圆角背景底色预览</span>
            <MacColorPicker
              value={previewBgColor}
              swatches={CUSTOM_ICON_BG_SWATCHES}
              onChange={onPreviewBgColorChange}
            />
          </div>
        )}
      </div>

      {/* Error Notice */}
      {error && (
        <div className="px-2.5 py-1.5 rounded-lg bg-red-500/12 border border-red-500/25 text-[11px] text-red-600 dark:text-red-300 flex items-center justify-between gap-2">
          <span>{error}</span>
          {query.trim() && (
            <button
              type="button"
              onClick={() => setRetryCount((c) => c + 1)}
              className="inline-flex items-center gap-1 underline cursor-pointer shrink-0"
            >
              <RefreshCw className="w-3 h-3" />
              重试
            </button>
          )}
        </div>
      )}

      {/* 36 Icons Preview Grid */}
      <div className="max-h-[208px] overflow-y-auto mac-scrollbar pr-0.5">
        {searching && icons.length === 0 ? (
          <div className="py-8 flex items-center justify-center gap-2 text-xs text-[var(--mac-text-secondary)]">
            <Loader2 className="w-4 h-4 animate-spin text-[var(--p-c)]" />
            正在检索矢量图标...
          </div>
        ) : icons.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--mac-text-secondary)]">
            未找到匹配图标，请尝试英文关键词（如 star, folder, globe）
          </div>
        ) : (
          <div className="grid grid-cols-6 gap-2">
            {icons.map((id) => {
              const parsed = parseIconifyId(id);
              if (!parsed) return null;
              const isSelected = selectedId === id;
              const isBusy = rasterizingId === id;
              const previewSvgSrc = `${ICONIFY_API_BASE}/${encodeURIComponent(parsed.prefix)}/${encodeURIComponent(parsed.name)}.svg?color=${encodeURIComponent(iconColor)}`;
              const tileBg =
                previewBgColor === 'transparent' ? 'rgba(15, 23, 42, 0.35)' : previewBgColor;

              return (
                <button
                  key={id}
                  type="button"
                  title={id}
                  onClick={() => void applyIconAndColor(id, iconColor)}
                  className={`group relative aspect-square rounded-xl flex items-center justify-center transition-all cursor-pointer border ${
                    isSelected
                      ? 'ring-2 ring-[var(--p-c)] border-[var(--p-c)] scale-[1.03]'
                      : 'border-black/10 dark:border-white/15 hover:scale-105'
                  }`}
                  style={{ backgroundColor: tileBg }}
                >
                  {isBusy ? (
                    <Loader2 className="w-4 h-4 text-white animate-spin" />
                  ) : (
                    <img
                      src={previewSvgSrc}
                      alt={id}
                      loading="lazy"
                      className="w-6 h-6 object-contain pointer-events-none select-none"
                    />
                  )}
                  {isSelected && !isBusy && (
                    <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-[var(--p-c)] text-white flex items-center justify-center shadow">
                      <Check className="w-2.5 h-2.5 stroke-[3]" />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
