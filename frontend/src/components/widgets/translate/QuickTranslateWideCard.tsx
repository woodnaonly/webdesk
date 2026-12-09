import type React from 'react';
import {
  ArrowLeftRight,
  Check,
  Copy,
  ExternalLink,
  Languages,
  Loader2,
  Volume2,
} from 'lucide-react';
import { useI18n } from '@/i18n';
import type { TranslateProvider, TranslateResponse } from '@/types';
import { isImeComposing } from '@/utils/keyboard';
import { stopPointer } from '../widgetShared';
import type { ExternalTranslateLinkItem } from './QuickTranslatePopover';
import { LANG_OPTIONS, PROVIDERS } from './translateConstants';

export interface QuickTranslateWideCardProps {
  cardRef: React.RefObject<HTMLDivElement | null>;
  sourceText: string;
  onSourceTextChange: (value: string) => void;
  fromLang: string;
  onFromLangChange: (value: string) => void;
  toLang: string;
  onToLangChange: (value: string) => void;
  provider: TranslateProvider;
  onSelectProvider: (provider: TranslateProvider) => void;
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
}

export const QuickTranslateWideCard: React.FC<QuickTranslateWideCardProps> = ({
  cardRef,
  sourceText,
  onSourceTextChange,
  fromLang,
  onFromLangChange,
  toLang,
  onToLangChange,
  provider,
  onSelectProvider,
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
}) => {
  const { t } = useI18n();

  return (
    <div
      ref={cardRef}
      className="w-full h-full flex flex-col bg-slate-900/62 text-white p-2.5 select-none gap-2"
    >
      <div className="flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5">
          <Languages className="w-3.5 h-3.5 text-cyan-400" />
          <span className="text-xs font-semibold">{t('widget.translate')}</span>
        </div>

        <div className="flex items-center gap-1.5" onPointerDown={stopPointer}>
          <select
            value={fromLang}
            onChange={(e) => onFromLangChange(e.target.value)}
            className="bg-white/10 border border-white/15 rounded-md px-1.5 py-0.5 text-[10px] text-white focus:outline-none"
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
            className="p-1 rounded-md bg-white/10 hover:bg-white/20 cursor-pointer"
            title="互换语言"
          >
            <ArrowLeftRight className="w-3 h-3" />
          </button>
          <select
            value={toLang}
            onChange={(e) => onToLangChange(e.target.value)}
            className="bg-white/10 border border-white/15 rounded-md px-1.5 py-0.5 text-[10px] text-white focus:outline-none"
          >
            {LANG_OPTIONS.map((l) => (
              <option key={l.code} value={l.code} className="bg-slate-900">
                {l.code === 'auto' ? '中↔英' : l.label}
              </option>
            ))}
          </select>
          <select
            value={provider}
            onChange={(e) => onSelectProvider(e.target.value as TranslateProvider)}
            className="bg-white/10 border border-white/15 rounded-md px-1.5 py-0.5 text-[10px] text-cyan-200 focus:outline-none"
            title="首选翻译引擎"
          >
            {PROVIDERS.map((p) => (
              <option key={p.id} value={p.id} className="bg-slate-900">
                {p.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex-1 min-h-0 grid grid-cols-2 gap-2" onPointerDown={stopPointer}>
        <div className="relative flex flex-col bg-white/8 border border-white/12 rounded-xl p-2">
          <textarea
            value={sourceText}
            onChange={(e) => onSourceTextChange(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                onTranslate();
              }
            }}
            placeholder="输入文本，回车翻译..."
            className="flex-1 w-full resize-none bg-transparent text-[11px] leading-relaxed text-white placeholder:text-white/45 focus:outline-none mac-scrollbar"
          />
          <div className="flex items-center justify-between gap-1 pt-1">
            <div className="flex items-center gap-1.5 text-[10px] text-white/55">
              {externalLinks.map((ext) => (
                <a
                  key={ext.id}
                  href={ext.safeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-cyan-300 inline-flex items-center gap-0.5"
                >
                  {ext.id === 'baidu' ? '百度' : ext.label}
                  <ExternalLink className="w-2 h-2" />
                </a>
              ))}
            </div>
            <div className="flex items-center gap-1">
              {sourceText && (
                <button
                  type="button"
                  onClick={onClear}
                  className="text-[10px] text-white/50 hover:text-white px-1 cursor-pointer"
                >
                  清空
                </button>
              )}
              <button
                type="button"
                onClick={onTranslate}
                disabled={loading || !sourceText.trim()}
                className="px-2 py-0.5 rounded-md bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-[10px] font-medium flex items-center gap-1 cursor-pointer"
              >
                {loading && <Loader2 className="w-2.5 h-2.5 animate-spin" />}
                翻译
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-col justify-between bg-black/20 border border-white/10 rounded-xl p-2 min-h-0">
          <div className="flex-1 overflow-y-auto mac-scrollbar text-[11px] leading-relaxed text-cyan-100 whitespace-pre-wrap break-words space-y-1">
            {errorMsg ? (
              <span className="text-rose-300">{errorMsg}</span>
            ) : result?.translatedText ? (
              <>
                <div>{result.translatedText}</div>
                {result.phonetic && (
                  <div className="text-[10px] font-mono text-cyan-200/75">/{result.phonetic}/</div>
                )}
                {Array.isArray(result.definitions) && result.definitions.length > 0 && (
                  <div className="pt-1 border-t border-white/10 space-y-0.5 text-[10px]">
                    {result.definitions.slice(0, 3).map((def) => (
                      <div key={`${def.pos}-${def.terms.join(',')}`} className="text-white/75">
                        <span className="text-cyan-300 mr-1">{def.pos}</span>
                        <span>{def.terms.slice(0, 4).join('；')}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <span className="text-white/40">译文将显示在这里</span>
            )}
          </div>
          <div className="flex items-center justify-between pt-1 text-[10px] text-white/55">
            <span>{result ? `${result.provider}` : ''}</span>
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
                  className="flex items-center gap-0.5 text-cyan-300 hover:text-cyan-200 cursor-pointer"
                >
                  {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  {copied ? t('common.copied') : t('common.copy')}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
