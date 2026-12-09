import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  Globe,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import { directoryApi } from '@/api/endpoints';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { useI18n } from '@/i18n';
import type { IframePreviewTarget } from '@/store/useModalStore';
import { isChromeExtension } from '@/utils/extensionBridge';
import { extractDomain, getFaviconUrl, normalizeUrl } from '@/utils/layout';
import {
  isSameOriginPreviewUrl,
  resolveIframeSandboxAttr,
  sanitizeHttpUrl,
} from '@/utils/urlSafety';
import { FaviconBadge, MacCloseButton, ModalShell } from './ModalShell';

export { isSameOriginPreviewUrl, resolveIframeSandboxAttr };

export interface IframeModalProps {
  target: IframePreviewTarget | null;
  onClose: () => void;
}

type EmbedCheckState =
  | { status: 'checking' }
  | { status: 'allowed'; offlineFallback?: boolean }
  | { status: 'blocked'; reason: string; isHttpBlocked?: boolean }
  | { status: 'invalid' };

export const IframeModal: React.FC<IframeModalProps> = ({ target, onClose }) => {
  const { t } = useI18n();
  const [checkState, setCheckState] = useState<EmbedCheckState>({ status: 'checking' });
  const [iframeLoading, setIframeLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [overrideUrl, setOverrideUrl] = useState<string | null>(null);
  const [urlInput, setUrlInput] = useState(target?.url ?? '');
  const { copied, copy } = useCopyToClipboard(1800);

  useEffect(() => {
    setOverrideUrl(null);
    setUrlInput(target?.url ?? '');
  }, [target?.url]);

  const activeRawUrl = overrideUrl ?? target?.url ?? '';

  const safeUrl = useMemo(() => {
    if (!activeRawUrl) return '';
    return sanitizeHttpUrl(normalizeUrl(activeRawUrl), false);
  }, [activeRawUrl]);

  const iframeSandbox = useMemo(() => resolveIframeSandboxAttr(safeUrl), [safeUrl]);

  const domain = useMemo(() => (safeUrl ? extractDomain(safeUrl) : ''), [safeUrl]);
  const displayTitle = overrideUrl
    ? domain || '网页速览'
    : target?.title?.trim() || domain || '网页速览';

  const handleNavigateUrl = (e: React.FormEvent) => {
    e.preventDefault();
    const candidate = sanitizeHttpUrl(normalizeUrl(urlInput), false);
    if (!candidate) {
      setCheckState({ status: 'invalid' });
      setIframeLoading(false);
      return;
    }
    setOverrideUrl(candidate);
    setUrlInput(candidate);
    setReloadKey((k) => k + 1);
  };

  useEffect(() => {
    if (!target) return;

    if (!safeUrl) {
      setCheckState({ status: 'invalid' });
      setIframeLoading(false);
      return;
    }

    // Extension MV3 CSP tightens `frame-src https:`: refuse plaintext http:// iframe embedding
    // and guide the user to open in a new tab instead.
    if (isChromeExtension() && /^http:\/\//i.test(safeUrl)) {
      setCheckState({
        status: 'blocked',
        reason: t('iframe.httpBlockedDesc'),
        isHttpBlocked: true,
      });
      setIframeLoading(false);
      return;
    }

    let cancelled = false;
    setCheckState({ status: 'checking' });
    setIframeLoading(true);

    directoryApi
      .checkEmbed(safeUrl)
      .then((res) => {
        if (cancelled) return;
        if (res.embeddable) {
          setCheckState({ status: 'allowed' });
        } else {
          setCheckState({
            status: 'blocked',
            reason:
              res.reason?.trim() ||
              '目标站点设置了安全响应头（X-Frame-Options 或 Content-Security-Policy: frame-ancestors），出于浏览器安全策略禁止在页内小窗嵌套展示。',
          });
          setIframeLoading(false);
        }
      })
      .catch(() => {
        if (cancelled) return;
        // Graceful offline fallback when backend precheck service is unreachable
        setCheckState({ status: 'allowed', offlineFallback: true });
      });

    return () => {
      cancelled = true;
    };
  }, [target, safeUrl, t]);

  // Safety timeout so progress bar never hangs indefinitely on slow sub-resources
  useEffect(() => {
    if (checkState.status !== 'allowed' || !iframeLoading || reloadKey < 0) return;
    const timer = window.setTimeout(() => {
      setIframeLoading(false);
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [checkState.status, iframeLoading, reloadKey]);

  const handleOpenInNewTab = useCallback(() => {
    if (!safeUrl) return;
    window.open(safeUrl, '_blank', 'noopener,noreferrer');
  }, [safeUrl]);

  const handleCopyUrl = () => {
    if (!safeUrl) return;
    void copy(safeUrl);
  };

  const handleRefresh = () => {
    if (checkState.status !== 'allowed') return;
    setIframeLoading(true);
    setReloadKey((k) => k + 1);
  };

  if (!target) return null;

  const isChecking = checkState.status === 'checking';
  const showProgressBar = isChecking || (checkState.status === 'allowed' && iframeLoading);

  const windowSizeClass = isFullscreen
    ? 'w-[97vw] h-[94vh] max-w-[98vw] max-h-[95vh]'
    : 'w-[1060px] h-[700px] max-w-[95vw] max-h-[88vh]';

  return (
    <ModalShell
      open={Boolean(target)}
      onClose={onClose}
      ariaLabel={`页内速览 · ${displayTitle}`}
      zIndexClass="z-[60]"
      className={`${windowSizeClass} mac-window-content flex flex-col transition-[width,height] duration-200`}
    >
      {/* Top macOS Browser Titlebar */}
      <header className="relative h-12 shrink-0 px-4 border-b border-[var(--mac-divider)] mac-sidebar flex items-center justify-between gap-3">
        {/* Left: Close + Site Identity */}
        <div className="flex items-center gap-2 min-w-0 shrink-0">
          <MacCloseButton onClick={onClose} />
          <div className="flex items-center gap-2 min-w-0 ml-1">
            {safeUrl ? (
              <FaviconBadge
                src={getFaviconUrl(safeUrl)}
                name={displayTitle}
                url={safeUrl}
                sizeClass="w-6 h-6"
                roundedClass="rounded-md"
                textClass="text-[10px] font-bold"
              />
            ) : (
              <Globe className="w-4 h-4 text-[var(--mac-text-secondary)] shrink-0" />
            )}
            <span className="hidden md:inline text-xs font-semibold text-[var(--mac-text-primary)] truncate max-w-[160px]">
              {displayTitle}
            </span>
          </div>
        </div>

        {/* Center: Editable Sanitized URL Bar */}
        <form
          onSubmit={handleNavigateUrl}
          className="flex-1 min-w-0 max-w-[460px] flex items-center gap-1"
        >
          <input
            type="text"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="输入 https:// 网址后按回车跳转..."
            aria-label="页内速览网址栏"
            className="w-full min-w-0 px-2.5 py-1 rounded-lg text-[11px] font-mono bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/45"
          />
          <button
            type="submit"
            title="前往该网址"
            aria-label="前往该网址"
            className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-[var(--p-c)] hover:bg-black/6 dark:hover:bg-white/10 transition-colors cursor-pointer shrink-0"
          >
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </form>

        {/* Right: Refresh, Copy Link, Fullscreen Toggle, Open in New Tab, Close */}
        <div className="flex items-center gap-1.5 shrink-0">
          {checkState.status === 'allowed' && (
            <button
              type="button"
              onClick={handleRefresh}
              title="刷新小窗网页"
              aria-label="刷新小窗网页"
              className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] hover:bg-black/6 dark:hover:bg-white/10 transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${iframeLoading ? 'animate-spin' : ''}`} />
            </button>
          )}

          {safeUrl && (
            <button
              type="button"
              onClick={handleCopyUrl}
              title="复制网页链接"
              aria-label={copied ? '已复制网页链接' : '复制网页链接'}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-[var(--mac-text-primary)] hover:bg-black/6 dark:hover:bg-white/10 transition-colors cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                  <span className="hidden md:inline text-emerald-600 dark:text-emerald-300">
                    已复制
                  </span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span className="hidden md:inline">复制链接</span>
                </>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsFullscreen((v) => !v)}
            title={isFullscreen ? '退出全屏小窗' : '放大至全屏预览'}
            aria-label={isFullscreen ? '退出全屏小窗' : '放大至全屏预览'}
            className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] hover:bg-black/6 dark:hover:bg-white/10 transition-colors cursor-pointer"
          >
            {isFullscreen ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
          </button>

          {safeUrl && (
            <button
              type="button"
              onClick={handleOpenInNewTab}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--p-c)] hover:brightness-95 text-white shadow-sm transition-all cursor-pointer"
            >
              <span>{t('iframe.openExternalBtn')}</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            title="关闭速览窗 (Esc)"
            aria-label="关闭速览窗"
            className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Loading Progress Indicator */}
        {showProgressBar && (
          <div className="absolute inset-x-0 bottom-0 h-[2px] overflow-hidden bg-[var(--p-c)]/15">
            <div className="h-full w-2/5 bg-[var(--p-c)] rounded-full animate-pulse" />
          </div>
        )}
      </header>

      {/* Main Content Area */}
      <div className="flex-1 min-h-0 relative bg-white dark:bg-slate-900 flex flex-col">
        {checkState.status === 'checking' && (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 p-6 mac-window-content">
            <Loader2 className="w-7 h-7 text-[var(--p-c)] animate-spin" />
            <div className="text-xs font-medium text-[var(--mac-text-secondary)]">
              正在检测目标站点安全嵌套策略...
            </div>
          </div>
        )}

        {checkState.status === 'invalid' && (
          <div className="flex-1 flex items-center justify-center p-6 mac-window-content">
            <div className="max-w-md w-full bg-mac p-6 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-red-500/15 text-red-500 flex items-center justify-center mx-auto">
                <ShieldAlert className="w-6 h-6" />
              </div>
              <h3 className="text-sm font-semibold text-[var(--mac-text-primary)]">
                链接地址无效或不受支持
              </h3>
              <p className="text-xs text-[var(--mac-text-secondary)] leading-relaxed">
                出于安全保护，页内速览小窗仅支持合法的 HTTP / HTTPS 网页地址。
              </p>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] cursor-pointer"
              >
                {t('common.back')}
              </button>
            </div>
          </div>
        )}

        {checkState.status === 'blocked' && (
          <div className="flex-1 flex items-center justify-center p-6 mac-window-content">
            <div className="max-w-md w-full bg-mac p-6 text-center space-y-4">
              <div className="flex flex-col items-center gap-2.5">
                <div className="relative">
                  <FaviconBadge
                    src={getFaviconUrl(safeUrl)}
                    name={displayTitle}
                    url={safeUrl}
                    sizeClass="w-14 h-14"
                    roundedClass="rounded-2xl"
                    textClass="text-base font-bold"
                  />
                  <span className="absolute -bottom-1 -right-1 w-6 h-6 rounded-full bg-amber-500 text-white flex items-center justify-center shadow">
                    <ShieldAlert className="w-3.5 h-3.5" />
                  </span>
                </div>
                <div>
                  <h3 className="text-base font-semibold text-[var(--mac-text-primary)]">
                    {checkState.isHttpBlocked
                      ? t('iframe.httpBlockedTitle')
                      : '该网站不支持在页内小窗打开'}
                  </h3>
                  <div className="text-xs font-mono text-[var(--mac-text-secondary)] mt-0.5 truncate max-w-[340px]">
                    {domain}
                  </div>
                </div>
              </div>

              <div className="px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-800 dark:text-amber-200 leading-relaxed text-left">
                {checkState.reason}
              </div>

              <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    handleOpenInNewTab();
                    onClose();
                  }}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-xl text-xs font-semibold bg-[var(--p-c)] hover:brightness-95 text-white shadow-md transition-all cursor-pointer"
                >
                  <span>{t('iframe.openExternalBtn')} ↗</span>
                </button>
                <button
                  type="button"
                  onClick={handleCopyUrl}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] cursor-pointer"
                >
                  {copied ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copied ? '已复制链接' : '复制网址'}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {checkState.status === 'allowed' && safeUrl && (
          <>
            {checkState.offlineFallback && (
              <div className="shrink-0 px-4 py-1.5 bg-amber-500/12 border-b border-amber-500/25 flex items-center justify-between gap-2 text-[11px] text-amber-800 dark:text-amber-200">
                <span>
                  当前处于离线或无后端预检模式；若目标站点因自身安全头呈现空白，请直接点击右上角「在新标签页打开」。
                </span>
              </div>
            )}
            <iframe
              key={`${safeUrl}::${reloadKey}`}
              src={safeUrl}
              title={displayTitle}
              sandbox={iframeSandbox}
              allow="fullscreen"
              referrerPolicy="no-referrer"
              onLoad={() => setIframeLoading(false)}
              onError={() => setIframeLoading(false)}
              className="w-full flex-1 border-0 bg-white"
            />
          </>
        )}
      </div>
    </ModalShell>
  );
};
