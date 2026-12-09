import type React from 'react';
import {
  ArrowLeftRight,
  Check,
  Copy,
  ExternalLink,
  Languages,
  Loader2,
  Send,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import {
  TRANSLATE_ENGINE_LABELS,
  type ExternalJumpTranslateEngine,
} from '@/hooks/useQuickTranslate';
import { useI18n } from '@/i18n';
import type { TranslateProvider, TranslateResponse } from '@/types';
import { isImeComposing } from '@/utils/keyboard';
import { ActionPopover } from '../ActionPopover';
import { LANG_OPTIONS, PROVIDERS } from './translateConstants';

export interface ExternalTranslateLinkItem {
  id: string;
  label: string;
  safeUrl: string;
}

export interface QuickTranslatePopoverProps {
  open: boolean;
  onClose: () => void;
  anchorEl: HTMLElement | null;
  sourceText: string;
  onSourceTextChange: (value: string) => void;
  fromLang: string;
  onFromLangChange: (value: string) => void;
  toLang: string;
  onToLangChange: (value: string) => void;
  provider: TranslateProvider;
  onSelectProvider: (provider: TranslateProvider) => void;
  preferredEngine: keyof typeof TRANSLATE_ENGINE_LABELS;
  activeEngine: string;
  externalJumpEngine: ExternalJumpTranslateEngine | null;
  externalLinks: readonly ExternalTranslateLinkItem[];
  result: TranslateResponse | null;
  errorMsg: string | null;
  loading: boolean;
  copied: boolean;
  onSwap: () => void;
  onClear: () => void;
  onTranslate: () => void;
  onCopy: () => void;
  onSpeak: () => void;
  onOpenExternalEngine: (engine: ExternalJumpTranslateEngine) => void;
}

export const QuickTranslatePopover: React.FC<QuickTranslatePopoverProps> = ({
  open,
  onClose,
  anchorEl,
  sourceText,
  onSourceTextChange,
  fromLang,
  onFromLangChange,
  toLang,
  onToLangChange,
  provider,
  onSelectProvider,
  preferredEngine,
  activeEngine,
  externalJumpEngine,
  externalLinks,
  result,
  errorMsg,
  loading,
  copied,
  onSwap,
  onClear,
  onTranslate,
  onCopy,
  onSpeak,
  onOpenExternalEngine,
}) => {
  const { t } = useI18n();

  return (
    <ActionPopover open={open} onClose={onClose} anchorEl={anchorEl} width={520} maxHeight={500}>
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/12 shrink-0">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Languages className="w-4 h-4 text-cyan-400" />
          <span>{t('widget.translate')}</span>
          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-cyan-500/20 text-cyan-200 border border-cyan-400/25 font-normal">
            首选：{TRANSLATE_ENGINE_LABELS[preferredEngine]}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="mac-traffic-close"
          aria-label="关闭翻译浮层"
        >
          <X className="w-2.5 h-2.5" />
        </button>
      </div>

      <div className="p-4 space-y-3 overflow-y-auto mac-scrollbar">
        {/* Controls Row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <select
              value={fromLang}
              onChange={(e) => onFromLangChange(e.target.value)}
              className="bg-white/10 border border-white/15 rounded-lg px-2 py-1 text-xs text-white focus:outline-none"
            >
              {LANG_OPTIONS.map((l) => (
                <option key={l.code} value={l.code} className="bg-slate-900">
                  {l.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={onSwap}
              className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 transition cursor-pointer"
              title="互换语言"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
            </button>
            <select
              value={toLang}
              onChange={(e) => onToLangChange(e.target.value)}
              className="bg-white/10 border border-white/15 rounded-lg px-2 py-1 text-xs text-white focus:outline-none"
            >
              {LANG_OPTIONS.map((l) => (
                <option key={l.code} value={l.code} className="bg-slate-900">
                  {l.code === 'auto' ? '中↔英自动' : l.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-0.5 bg-white/8 rounded-lg p-0.5">
            {PROVIDERS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => onSelectProvider(p.id)}
                className={`px-2 py-0.5 rounded-md text-[11px] transition cursor-pointer ${
                  provider === p.id
                    ? 'bg-cyan-500 text-white font-medium'
                    : 'text-white/65 hover:text-white'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <textarea
          value={sourceText}
          onChange={(e) => onSourceTextChange(e.target.value)}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || !e.shiftKey)) {
              e.preventDefault();
              onTranslate();
            }
          }}
          rows={3}
          placeholder="输入要翻译的文本（Enter 内联秒译，Shift+Enter 换行）..."
          className="w-full resize-none bg-white/10 border border-white/15 rounded-xl p-2.5 text-xs text-white placeholder:text-white/45 focus:outline-none focus:border-cyan-400"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-white/65">
            {externalLinks.map((ext) => (
              <a
                key={ext.id}
                href={ext.safeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md border transition ${
                  ext.id === activeEngine
                    ? 'bg-cyan-500/20 border-cyan-400/35 text-cyan-200 font-medium hover:bg-cyan-500/30'
                    : 'bg-white/5 border-white/10 hover:text-cyan-300 hover:border-cyan-400/25'
                }`}
              >
                {ext.label} <ExternalLink className="w-2.5 h-2.5" />
              </a>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            {sourceText && (
              <button
                type="button"
                onClick={onClear}
                className="px-2 py-1.5 rounded-lg bg-white/8 hover:bg-white/16 text-xs text-white/75 hover:text-white flex items-center gap-1 transition cursor-pointer"
                title="清空输入与结果"
                aria-label="清空翻译"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>清空</span>
              </button>
            )}
            {externalJumpEngine && sourceText.trim() && (
              <button
                type="button"
                onClick={() => onOpenExternalEngine(externalJumpEngine)}
                className="px-2.5 py-1.5 rounded-lg bg-white/12 hover:bg-white/22 text-xs text-cyan-200 flex items-center gap-1 transition cursor-pointer"
                title={`在新标签页打开 ${TRANSLATE_ENGINE_LABELS[externalJumpEngine]}`}
              >
                <span>{externalJumpEngine === 'baidu' ? '百度精翻' : 'DeepL 精翻'}</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            )}
            <button
              type="button"
              onClick={onTranslate}
              disabled={loading || !sourceText.trim()}
              className="px-3.5 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
            >
              {loading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              内联翻译
            </button>
          </div>
        </div>

        {(result || errorMsg) && (
          <div className="rounded-xl bg-white/8 border border-white/12 p-3 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-white/60">
              <span>
                {errorMsg
                  ? '提示'
                  : `${result?.provider ?? provider} · ${result?.detectedLang ?? ''} → ${result?.targetLang ?? ''}`}
              </span>
              {result?.translatedText && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onSpeak}
                    className="flex items-center gap-0.5 text-cyan-300 hover:text-cyan-200 cursor-pointer"
                    title="朗读译文"
                    aria-label="朗读译文"
                  >
                    <Volume2 className="w-3 h-3" />
                    <span>朗读</span>
                  </button>
                  <button
                    type="button"
                    onClick={onCopy}
                    className="flex items-center gap-1 text-cyan-300 hover:text-cyan-200 cursor-pointer"
                  >
                    {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copied ? t('common.copied') : t('common.copy')}
                  </button>
                </div>
              )}
            </div>
            {result?.phonetic && (
              <div className="text-[11px] font-mono text-cyan-200/80">/{result.phonetic}/</div>
            )}
            <div className="text-xs leading-relaxed text-white/95 whitespace-pre-wrap break-words max-h-36 overflow-y-auto mac-scrollbar">
              {errorMsg ?? result?.translatedText}
            </div>
            {Array.isArray(result?.definitions) && result.definitions.length > 0 && (
              <div className="pt-1.5 border-t border-white/10 space-y-1 text-[11px]">
                {result.definitions.slice(0, 4).map((def) => (
                  <div
                    key={`${def.pos}-${def.terms.join(',')}`}
                    className="flex items-start gap-1.5"
                  >
                    <span className="px-1 py-0.2 rounded bg-cyan-500/20 text-cyan-200 text-[10px] shrink-0">
                      {def.pos}
                    </span>
                    <span className="text-white/80 leading-snug">
                      {def.terms.slice(0, 5).join('；')}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </ActionPopover>
  );
};
