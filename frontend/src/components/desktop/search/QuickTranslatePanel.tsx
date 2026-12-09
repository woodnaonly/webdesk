import type React from 'react';
import {
  ArrowRightLeft,
  Check,
  Copy,
  ExternalLink,
  Languages,
  Loader2,
  Sparkles,
  Volume2,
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
  translateFrom?: 'auto' | 'en' | 'zh' | 'ja';
  translateTarget: 'auto' | 'en' | 'zh' | 'ja';
  resolvedTranslateTo: 'en' | 'zh' | 'ja';
  autoTranslate?: boolean;
  speechSupported?: boolean;
  translateLoading: boolean;
  translateResult: TranslateResponse | null;
  translateError: string | null;
  copiedTranslate: boolean;
  onSelectTranslateEngine: (engineId: TranslateEngine) => void;
  onChangeFromLang?: (from: 'auto' | 'en' | 'zh' | 'ja') => void;
  onChangeTargetLang: (target: 'auto' | 'en' | 'zh' | 'ja') => void;
  onToggleAutoTranslate?: () => void;
  onRunTranslate: () => void;
  onCopyTranslation: () => void;
  onSpeakTranslation?: () => void;
}

export const QuickTranslatePanel: React.FC<QuickTranslatePanelProps> = ({
  trimmedQuery,
  preferredTranslateEngine,
  translateFrom = 'auto',
  translateTarget,
  resolvedTranslateTo,
  autoTranslate = false,
  speechSupported = false,
  translateLoading,
  translateResult,
  translateError,
  copiedTranslate,
  onSelectTranslateEngine,
  onChangeFromLang,
  onChangeTargetLang,
  onToggleAutoTranslate,
  onRunTranslate,
  onCopyTranslation,
  onSpeakTranslation,
}) => (
  <div className="glass-suggest animate-modal-in absolute top-[calc(100%+10px)] left-0 w-full rounded-[20px] p-4 text-[var(--search-text-primary)]">
    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-1.5 text-xs font-semibold">
        <Languages className="h-4 w-4 text-[var(--p-c)]" />
        <span>快捷翻译</span>
      </div>

      {/* Preferred Translate Engine Selector (synced with settings.searchBar.preferredTranslateEngine) */}
      <div className="flex flex-wrap items-center gap-1">
        {TRANSLATE_ENGINE_CHIPS.map((eng) => (
          <button
            key={eng.id}
            type="button"
            onClick={() => onSelectTranslateEngine(eng.id)}
            className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
              preferredTranslateEngine === eng.id
                ? 'border-[var(--p-c)]/45 bg-[var(--p-c)]/16 text-[var(--p-c)] dark:bg-[var(--p-c)]/30 dark:text-sky-200'
                : 'border-[var(--search-item-border)] bg-[var(--search-item-bg)] text-[var(--search-text-secondary)] hover:bg-[var(--search-item-hover)] hover:text-[var(--search-text-primary)]'
            }`}
          >
            {eng.label}
          </button>
        ))}
      </div>
    </div>

    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {onChangeFromLang && (
          <select
            aria-label="源语言"
            value={translateFrom}
            onChange={(e) => onChangeFromLang(e.target.value as 'auto' | 'en' | 'zh' | 'ja')}
            className="rounded-full border border-[var(--search-item-border)] bg-[var(--search-item-bg)] px-2 py-1 text-[11px] font-medium text-[var(--search-text-primary)] outline-none focus:border-[var(--p-c)]"
          >
            <option value="auto">源：自动</option>
            <option value="zh">源：中文</option>
            <option value="en">源：英文</option>
            <option value="ja">源：日文</option>
          </select>
        )}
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
              className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                translateTarget === opt.id
                  ? 'border-transparent bg-[var(--p-c)] text-white shadow-sm'
                  : 'border-[var(--search-item-border)] bg-[var(--search-item-bg)] text-[var(--search-text-secondary)] hover:bg-[var(--search-item-hover)] hover:text-[var(--search-text-primary)]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        {onToggleAutoTranslate && (
          <button
            type="button"
            onClick={onToggleAutoTranslate}
            title="开启后输入停顿 0.5 秒自动翻译"
            className={`flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
              autoTranslate
                ? 'border-[var(--p-c)]/50 bg-[var(--p-c)]/16 text-[var(--p-c)] dark:bg-[var(--p-c)]/30 dark:text-sky-200'
                : 'border-[var(--search-item-border)] bg-[var(--search-item-bg)] text-[var(--search-text-secondary)] hover:bg-[var(--search-item-hover)]'
            }`}
          >
            <Sparkles className="h-3 w-3" />
            <span>自动翻译</span>
          </button>
        )}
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
              className="flex items-center gap-1 rounded-full border border-[var(--p-c)]/40 bg-[var(--p-c)]/12 px-2.5 py-1 text-[11px] font-medium text-[var(--p-c)] transition-colors hover:bg-[var(--p-c)] hover:text-white dark:text-sky-300"
            >
              <span>打开{preferredTranslateEngine === 'baidu' ? '百度翻译' : 'DeepL'}</span>
              <ExternalLink className="h-3 w-3" />
            </button>
          )}
        <button
          type="button"
          onClick={onRunTranslate}
          disabled={!trimmedQuery || translateLoading}
          className="flex items-center gap-1 rounded-full bg-[var(--p-c)] px-3 py-1 text-[11px] font-medium text-white shadow-sm transition-colors hover:brightness-95 disabled:opacity-50"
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

    <div className="min-h-[64px] rounded-xl border border-[var(--search-item-border)] bg-[var(--search-result-surface)] p-3 text-[14px] leading-relaxed select-text">
      {translateLoading ? (
        <div className="flex items-center gap-2 text-[var(--search-text-secondary)]">
          <Loader2 className="h-4 w-4 animate-spin text-[var(--p-c)]" />
          <span>正在翻译中...</span>
        </div>
      ) : translateResult?.translatedText ? (
        <div className="space-y-2">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <p className="break-words whitespace-pre-wrap">{translateResult.translatedText}</p>
              {translateResult.phonetic && (
                <div className="text-xs font-mono text-[var(--search-text-secondary)]">
                  /{translateResult.phonetic}/
                </div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {speechSupported && onSpeakTranslation && (
                <button
                  type="button"
                  onClick={onSpeakTranslation}
                  title="朗读译文"
                  aria-label="朗读译文"
                  className="flex shrink-0 items-center gap-1 rounded-lg bg-[var(--search-chip-bg)] px-2 py-1 text-xs text-[var(--search-text-secondary)] transition-colors hover:bg-[var(--search-item-hover)] hover:text-[var(--search-text-primary)]"
                >
                  <Volume2 className="h-3.5 w-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={onCopyTranslation}
                className="flex shrink-0 items-center gap-1 rounded-lg bg-[var(--search-chip-bg)] px-2 py-1 text-xs text-[var(--search-text-secondary)] transition-colors hover:bg-[var(--search-item-hover)] hover:text-[var(--search-text-primary)]"
              >
                {copiedTranslate ? (
                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copiedTranslate ? '已复制' : '复制'}</span>
              </button>
            </div>
          </div>
          {Array.isArray(translateResult.definitions) && translateResult.definitions.length > 0 && (
            <div className="space-y-1 border-t border-[var(--search-divider)] pt-2 text-xs">
              {translateResult.definitions.slice(0, 4).map((entry) => (
                <div
                  key={`${entry.pos}-${entry.terms.join(',')}`}
                  className="flex items-baseline gap-2"
                >
                  <span className="shrink-0 rounded bg-[var(--search-chip-bg)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--p-c)]">
                    {entry.pos}
                  </span>
                  <span className="text-[var(--search-text-secondary)]">
                    {entry.terms.slice(0, 6).join('；')}
                  </span>
                </div>
              ))}
            </div>
          )}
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
              className="flex items-center gap-1 rounded-full bg-[var(--p-c)] px-2.5 py-1 text-xs font-medium text-white hover:brightness-95"
            >
              <span>在首选引擎查看</span>
              <ExternalLink className="h-3 w-3" />
            </button>
          )}
        </div>
      ) : (
        <p className="text-xs text-[var(--search-text-secondary)]">
          在上方搜索框输入任意词语或句子，按 Enter 立即内联翻译，Shift+Enter 在外部翻译页打开。
        </p>
      )}
    </div>

    {trimmedQuery && (
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="text-[var(--search-text-secondary)]">在外部翻译器中查看：</span>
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
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 transition-colors ${
                  isPreferred
                    ? 'border-transparent bg-[var(--p-c)] font-medium text-white shadow-sm hover:brightness-95'
                    : 'border-[var(--search-item-border)] bg-[var(--search-item-bg)] text-[var(--search-text-secondary)] hover:bg-[var(--search-item-hover)] hover:text-[var(--search-text-primary)]'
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
