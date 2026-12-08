import type React from 'react';
import {
  ArrowRightLeft,
  Check,
  Copy,
  ExternalLink,
  Languages,
  Loader2,
} from 'lucide-react';
import {
  buildExternalTranslateUrl,
  buildSortedExternalTranslateLinks,
} from '@/hooks/useQuickTranslate';
import type { TranslateEngine, TranslateResponse } from '@/types';
import { openUrl } from '@/utils/layout';
import { TRANSLATE_ENGINE_CHIPS } from './searchHelpers';

export interface QuickTranslatePanelProps {
  trimmedQuery: string;
  preferredTranslateEngine: TranslateEngine;
  translateTarget: 'auto' | 'en' | 'zh' | 'ja';
  resolvedTranslateTo: 'en' | 'zh' | 'ja';
  translateLoading: boolean;
  translateResult: TranslateResponse | null;
  translateError: string | null;
  copiedTranslate: boolean;
  onSelectTranslateEngine: (engineId: TranslateEngine) => void;
  onChangeTargetLang: (target: 'auto' | 'en' | 'zh' | 'ja') => void;
  onRunTranslate: () => void;
  onCopyTranslation: () => void;
}

export const QuickTranslatePanel: React.FC<QuickTranslatePanelProps> = ({
  trimmedQuery,
  preferredTranslateEngine,
  translateTarget,
  resolvedTranslateTo,
  translateLoading,
  translateResult,
  translateError,
  copiedTranslate,
  onSelectTranslateEngine,
  onChangeTargetLang,
  onRunTranslate,
  onCopyTranslation,
}) => (
  <div className="glass-suggest animate-modal-in absolute top-[calc(100%+10px)] left-0 w-full rounded-[20px] p-4 text-slate-800 dark:text-zinc-100">
    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-1.5 text-xs font-semibold">
        <Languages className="h-4 w-4 text-[#1890ff]" />
        <span>快捷翻译</span>
      </div>

      {/* Preferred Translate Engine Selector (synced with settings.searchBar.preferredTranslateEngine) */}
      <div className="flex flex-wrap items-center gap-1">
        {TRANSLATE_ENGINE_CHIPS.map((eng) => (
          <button
            key={eng.id}
            type="button"
            onClick={() => onSelectTranslateEngine(eng.id)}
            className={`rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
              preferredTranslateEngine === eng.id
                ? 'bg-[#1890ff]/18 text-[#1890ff] ring-1 ring-[#1890ff]/45 dark:bg-[#1890ff]/30 dark:text-sky-200'
                : 'bg-white/35 text-slate-600 hover:bg-white/65 dark:bg-white/8 dark:text-zinc-400 dark:hover:bg-white/16'
            }`}
          >
            {eng.label}
          </button>
        ))}
      </div>
    </div>

    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-1">
        {(
          [
            { id: 'auto', label: '自动互译' },
            { id: 'en', label: '译为英文' },
            { id: 'zh', label: '译为中文' },
            { id: 'ja', label: '译为日文' },
          ] as const
        ).map((opt) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => onChangeTargetLang(opt.id)}
            className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
              translateTarget === opt.id
                ? 'bg-[#1890ff] text-white'
                : 'bg-white/45 text-slate-700 hover:bg-white/75 dark:bg-white/10 dark:text-zinc-300 dark:hover:bg-white/20'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>

      <div className="flex items-center gap-1.5">
        {(preferredTranslateEngine === 'baidu' || preferredTranslateEngine === 'deepl') &&
          trimmedQuery && (
            <button
              type="button"
              onClick={() => {
                const extUrl = buildExternalTranslateUrl(
                  preferredTranslateEngine,
                  trimmedQuery,
                  resolvedTranslateTo,
                  translateResult?.externalLinks,
                );
                openUrl(extUrl, true);
              }}
              className="flex items-center gap-1 rounded-full border border-[#1890ff]/40 bg-[#1890ff]/12 px-2.5 py-1 text-[11px] font-medium text-[#1890ff] transition-colors hover:bg-[#1890ff] hover:text-white dark:text-sky-300"
            >
              <span>打开{preferredTranslateEngine === 'baidu' ? '百度翻译' : 'DeepL'}</span>
              <ExternalLink className="h-3 w-3" />
            </button>
          )}
        <button
          type="button"
          onClick={onRunTranslate}
          disabled={!trimmedQuery || translateLoading}
          className="flex items-center gap-1 rounded-full bg-[#1890ff] px-3 py-1 text-[11px] font-medium text-white transition-colors hover:bg-[#1677ff] disabled:opacity-50"
        >
          {translateLoading ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <ArrowRightLeft className="h-3 w-3" />
          )}
          <span>内联翻译</span>
        </button>
      </div>
    </div>

    <div className="min-h-[64px] rounded-xl border border-white/30 bg-white/50 p-3 text-[14px] leading-relaxed select-text dark:border-white/10 dark:bg-black/25">
      {translateLoading ? (
        <div className="flex items-center gap-2 text-slate-500 dark:text-zinc-400">
          <Loader2 className="h-4 w-4 animate-spin text-[#1890ff]" />
          <span>正在翻译中...</span>
        </div>
      ) : translateResult?.translatedText ? (
        <div className="flex items-start justify-between gap-3">
          <p className="break-words whitespace-pre-wrap">{translateResult.translatedText}</p>
          <button
            type="button"
            onClick={onCopyTranslation}
            className="flex shrink-0 items-center gap-1 rounded-lg bg-black/6 px-2 py-1 text-xs text-slate-600 transition-colors hover:bg-black/12 dark:bg-white/10 dark:text-zinc-200 dark:hover:bg-white/20"
          >
            {copiedTranslate ? (
              <Check className="h-3.5 w-3.5 text-emerald-500" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            <span>{copiedTranslate ? '已复制' : '复制'}</span>
          </button>
        </div>
      ) : translateError ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-amber-700 dark:text-amber-300">{translateError}</p>
          {trimmedQuery && (
            <button
              type="button"
              onClick={() => {
                const extUrl = buildExternalTranslateUrl(
                  preferredTranslateEngine,
                  trimmedQuery,
                  resolvedTranslateTo,
                  translateResult?.externalLinks,
                );
                openUrl(extUrl, true);
              }}
              className="flex items-center gap-1 rounded-full bg-[#1890ff] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#1677ff]"
            >
              <span>在首选引擎查看</span>
              <ExternalLink className="h-3 w-3" />
            </button>
          )}
        </div>
      ) : (
        <p className="text-xs text-slate-500 dark:text-zinc-400">
          在上方搜索框输入任意词语或句子，按 Enter 立即内联翻译，Shift+Enter 在外部翻译页打开。
        </p>
      )}
    </div>

    {trimmedQuery && (
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="text-slate-500 dark:text-zinc-400">在外部翻译器中查看：</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {buildSortedExternalTranslateLinks(
            trimmedQuery,
            preferredTranslateEngine,
            resolvedTranslateTo,
            translateResult?.externalLinks,
          ).map((ext) => {
            const isPreferred = ext.id === preferredTranslateEngine;
            return (
              <a
                key={ext.id}
                href={ext.safeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 transition-colors ${
                  isPreferred
                    ? 'bg-[#1890ff] font-medium text-white hover:bg-[#1677ff]'
                    : 'bg-white/55 text-slate-700 hover:bg-white/85 dark:bg-white/10 dark:text-zinc-200 dark:hover:bg-white/20'
                }`}
              >
                <span>{ext.fullLabel}</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            );
          })}
        </div>
      </div>
    )}
  </div>
);
