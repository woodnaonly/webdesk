import type React from 'react';
import { Check, Copy } from 'lucide-react';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { useAdminI18n } from '../../i18n/index.ts';
import { formatJsonPretty } from '../../utils/formatters.ts';

export interface JsonViewerProps {
  rawJson: string | null | undefined;
  title?: string;
  maxHeightClass?: string;
}

export const JsonViewer: React.FC<JsonViewerProps> = ({
  rawJson,
  title,
  maxHeightClass = 'max-h-80',
}) => {
  const { t } = useAdminI18n();
  const { copied, copy } = useCopyToClipboard();
  const formatted = formatJsonPretty(rawJson);

  return (
    <div className="admin-card overflow-hidden">
      <div className="px-3 py-2 border-b border-[var(--mac-divider)] flex items-center justify-between gap-2 bg-black/[0.02] dark:bg-white/[0.02]">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--mac-text-secondary)]">
          {title ?? 'JSON'}
        </span>
        <button
          type="button"
          onClick={() => void copy(formatted)}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] hover:bg-black/6 dark:hover:bg-white/10 transition-colors cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-emerald-500" />
              <span className="text-emerald-600 dark:text-emerald-400">{t('app.copied')}</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" />
              <span>{t('app.copy')}</span>
            </>
          )}
        </button>
      </div>
      <pre
        className={`p-3 text-[11px] leading-relaxed font-mono text-[var(--mac-text-primary)] overflow-auto mac-scrollbar whitespace-pre-wrap break-all ${maxHeightClass}`}
      >
        {formatted}
      </pre>
    </div>
  );
};
