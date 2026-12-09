import type React from 'react';
import { useRef, useState } from 'react';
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
} from 'lucide-react';
import { toast } from '@/components/desktop/ToastContainer';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import {
  TRANSLATE_ENGINE_LABELS,
  type ExternalJumpTranslateEngine,
  useQuickTranslate,
} from '@/hooks/useQuickTranslate';
import { useI18n } from '@/i18n';
import type { DesktopItem, TranslateProvider } from '@/types';
import { isImeComposing } from '@/utils/keyboard';
import { QuickTranslatePopover } from './translate/QuickTranslatePopover';
import { QuickTranslateWideCard } from './translate/QuickTranslateWideCard';
import { LANG_OPTIONS, PROVIDERS, speakText } from './translate/translateConstants';
import { stopPointer } from './widgetShared';

export interface QuickTranslateWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

export const QuickTranslateWidget: React.FC<QuickTranslateWidgetProps> = ({ item }) => {
  const { t } = useI18n();
  const configTargetLang =
    typeof item.config?.targetLang === 'string' && item.config.targetLang.trim()
      ? item.config.targetLang.trim()
      : 'auto';

  const {
    sourceText,
    setSourceText,
    fromLang,
    setFromLang,
    toLang,
    setToLang,
    provider,
    preferredEngine,
    activeEngine,
    externalJumpEngine,
    result,
    errorMsg,
    loading,
    selectProvider: handleSelectProvider,
    runTranslate,
    clearTranslate,
    swapLanguages: handleSwap,
    buildExternalUrlForEngine,
    getSortedExternalLinks,
  } = useQuickTranslate({
    configProvider: item.config?.provider,
    initialTargetLang: configTargetLang,
    fallbackErrorMessage: '内联翻译请求失败，可一键打开下方外部精翻',
  });

  const { copied, copy: copyText } = useCopyToClipboard(1600);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [popoverAnchorEl, setPopoverAnchorEl] = useState<HTMLElement | null>(null);

  const cardRef = useRef<HTMLDivElement | null>(null);

  const openPopover = () => {
    setPopoverAnchorEl(cardRef.current);
    setPopoverOpen(true);
  };

  const openExternalEngine = (engine: ExternalJumpTranslateEngine) => {
    const safeUrl = buildExternalUrlForEngine(engine, sourceText);
    if (!safeUrl || typeof window === 'undefined') return;
    window.open(safeUrl, '_blank', 'noopener,noreferrer');
  };

  const handleTranslate = async () => {
    await runTranslate();
  };

  const handleCopy = async () => {
    const text = result?.translatedText;
    if (!text) return;
    await copyText(text);
  };

  const handleClear = () => {
    setSourceText('');
    clearTranslate();
  };

  const handleSpeak = () => {
    const text = result?.translatedText;
    if (!text) return;
    const spoken = speakText(text, result?.targetLang ?? toLang);
    if (!spoken) {
      toast.info('当前浏览器暂不支持语音朗读');
    }
  };

  const isCompactSize = item.size === '1x1' || item.size === '2x1' || item.size === '1x2';
  const externalLinks =
    (isCompactSize && popoverOpen) || item.size === '4x2' ? getSortedExternalLinks(sourceText) : [];

  const popoverNode = isCompactSize ? (
    <QuickTranslatePopover
      open={popoverOpen}
      onClose={() => setPopoverOpen(false)}
      anchorEl={popoverAnchorEl}
      sourceText={sourceText}
      onSourceTextChange={setSourceText}
      fromLang={fromLang}
      onFromLangChange={setFromLang}
      toLang={toLang}
      onToLangChange={setToLang}
      provider={provider}
      onSelectProvider={handleSelectProvider}
      preferredEngine={preferredEngine}
      activeEngine={activeEngine}
      externalJumpEngine={externalJumpEngine}
      externalLinks={externalLinks}
      result={result}
      errorMsg={errorMsg}
      loading={loading}
      copied={copied}
      onSwap={handleSwap}
      onClear={handleClear}
      onTranslate={() => void handleTranslate()}
      onCopy={() => void handleCopy()}
      onSpeak={handleSpeak}
      onOpenExternalEngine={openExternalEngine}
    />
  ) : null;

  // 1x1: Compact translate launcher -> ActionPopover
  if (item.size === '1x1') {
    return (
      <>
        <div
          ref={cardRef}
          role="button"
          tabIndex={0}
          onPointerDown={stopPointer}
          onClick={openPopover}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openPopover();
            }
          }}
          className="w-full h-full flex flex-col items-center justify-center gap-0.5 bg-gradient-to-br from-cyan-500/80 to-blue-700/85 text-white hover:brightness-110 transition cursor-pointer p-1"
          title={`${t('widget.translate')} · 首选 ${TRANSLATE_ENGINE_LABELS[preferredEngine]}`}
        >
          <Languages className="w-6 h-6 drop-shadow-sm" />
          <span className="text-[10px] font-medium">中↔英</span>
        </div>
        {popoverNode}
      </>
    );
  }

  // 2x1: Compact single-line quick translator
  if (item.size === '2x1') {
    return (
      <>
        <div
          ref={cardRef}
          className="w-full h-full flex flex-col justify-between bg-slate-900/60 text-white px-2.5 py-2 select-none"
        >
          <div className="flex items-center justify-between">
            <button
              type="button"
              onPointerDown={stopPointer}
              onClick={openPopover}
              className="flex items-center gap-1 text-[11px] font-semibold text-cyan-300 hover:text-cyan-200 cursor-pointer"
            >
              <Languages className="w-3.5 h-3.5" />
              <span>{t('widget.translate')}</span>
            </button>
            <div className="flex items-center gap-1.5" onPointerDown={stopPointer}>
              {externalJumpEngine && sourceText.trim() && (
                <button
                  type="button"
                  onClick={() => openExternalEngine(externalJumpEngine)}
                  className="text-[9px] text-cyan-300 hover:text-cyan-200 flex items-center gap-0.5 cursor-pointer"
                  title={`跳转 ${TRANSLATE_ENGINE_LABELS[externalJumpEngine]}`}
                >
                  <span>{externalJumpEngine === 'baidu' ? '百度' : 'DeepL'}</span>
                  <ExternalLink className="w-2.5 h-2.5" />
                </button>
              )}
              <button
                type="button"
                onClick={handleSwap}
                className="text-[10px] text-white/70 hover:text-white flex items-center gap-0.5 cursor-pointer"
                title="互换方向"
              >
                <span>{fromLang === 'auto' ? '自动' : fromLang.toUpperCase()}</span>
                <ArrowLeftRight className="w-2.5 h-2.5" />
                <span>{toLang === 'auto' ? '中/英' : toLang.toUpperCase()}</span>
              </button>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleTranslate();
            }}
            onPointerDown={stopPointer}
            className="flex items-center gap-1"
          >
            <input
              type="text"
              value={sourceText}
              onChange={(e) => setSourceText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && isImeComposing(e)) {
                  e.preventDefault();
                }
              }}
              placeholder={result?.translatedText ? result.translatedText : '输入文本回车翻译...'}
              className="flex-1 min-w-0 bg-white/10 border border-white/15 rounded-md px-2 py-0.5 text-[11px] text-white placeholder:text-white/50 focus:outline-none focus:border-cyan-400"
            />
            <button
              type="submit"
              disabled={loading}
              className="p-1 rounded-md bg-cyan-500 hover:bg-cyan-400 text-white transition cursor-pointer shrink-0"
              aria-label="翻译"
            >
              {loading ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Send className="w-3 h-3" />
              )}
            </button>
          </form>

          {result?.translatedText && (
            <button
              type="button"
              onPointerDown={stopPointer}
              onClick={() => void handleCopy()}
              className="text-left text-[10px] text-cyan-200 truncate hover:underline cursor-pointer"
              title={`点击复制：${result.translatedText}`}
            >
              {copied ? '已复制译文' : result.translatedText}
            </button>
          )}
        </div>
        {popoverNode}
      </>
    );
  }

  // 1x2: Compact vertical translator
  if (item.size === '1x2') {
    return (
      <>
        <div
          ref={cardRef}
          className="w-full h-full flex flex-col justify-between bg-slate-900/60 text-white p-2 select-none gap-1"
        >
          <button
            type="button"
            onPointerDown={stopPointer}
            onClick={openPopover}
            className="flex items-center justify-center gap-1 text-[10px] font-semibold text-cyan-300 cursor-pointer"
          >
            <Languages className="w-3.5 h-3.5" />
            <span>翻译</span>
          </button>

          <textarea
            value={sourceText}
            onPointerDown={stopPointer}
            onChange={(e) => setSourceText(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleTranslate();
              }
            }}
            placeholder="输入..."
            className="flex-1 w-full resize-none bg-white/10 rounded-md p-1.5 text-[10px] text-white placeholder:text-white/45 focus:outline-none desktop-scrollbar"
          />

          <button
            type="button"
            onPointerDown={stopPointer}
            onClick={() => void handleTranslate()}
            disabled={loading || !sourceText.trim()}
            className="py-1 rounded-md bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-[10px] font-medium cursor-pointer"
          >
            {loading ? '...' : '翻译'}
          </button>

          {result?.translatedText && (
            <button
              type="button"
              onPointerDown={stopPointer}
              onClick={() => void handleCopy()}
              className="text-left text-[10px] text-cyan-200 bg-white/8 rounded p-1 line-clamp-2 cursor-pointer"
              title={result.translatedText}
            >
              {copied ? t('common.copied') : result.translatedText}
            </button>
          )}
        </div>
        {popoverNode}
      </>
    );
  }

  // 4x2: Wide side-by-side translator
  if (item.size === '4x2') {
    return (
      <QuickTranslateWideCard
        cardRef={cardRef}
        sourceText={sourceText}
        onSourceTextChange={setSourceText}
        fromLang={fromLang}
        onFromLangChange={setFromLang}
        toLang={toLang}
        onToLangChange={setToLang}
        provider={provider}
        onSelectProvider={handleSelectProvider}
        externalLinks={externalLinks}
        result={result}
        errorMsg={errorMsg}
        loading={loading}
        copied={copied}
        onSwap={handleSwap}
        onClear={handleClear}
        onTranslate={() => void handleTranslate()}
        onCopy={() => void handleCopy()}
        onSpeak={handleSpeak}
      />
    );
  }

  // 2x2: Standard full quick translator card
  return (
    <div
      ref={cardRef}
      className="w-full h-full flex flex-col bg-slate-900/62 text-white p-2.5 select-none gap-1.5"
    >
      <div className="flex items-center justify-between gap-1 shrink-0">
        <div className="flex items-center gap-1 min-w-0">
          <Languages className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
          <span className="text-[11px] font-semibold truncate">{t('widget.translate')}</span>
        </div>

        <div className="flex items-center gap-1 shrink-0" onPointerDown={stopPointer}>
          <button
            type="button"
            onClick={handleSwap}
            className="flex items-center gap-0.5 px-1 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[10px] cursor-pointer"
            title="互换语言"
            aria-label="互换语言"
          >
            <ArrowLeftRight className="w-2.5 h-2.5" />
          </button>
          <select
            value={toLang}
            onChange={(e) => setToLang(e.target.value)}
            aria-label="目标语言"
            title="目标语言"
            className="bg-white/10 rounded px-1 py-0.5 text-[10px] text-white focus:outline-none max-w-[56px]"
          >
            {LANG_OPTIONS.map((l) => (
              <option key={l.code} value={l.code} className="bg-slate-900">
                {l.code === 'auto' ? '中/英' : l.label}
              </option>
            ))}
          </select>
          <select
            value={provider}
            onChange={(e) => handleSelectProvider(e.target.value as TranslateProvider)}
            aria-label="首选翻译引擎"
            className="bg-white/10 rounded px-1 py-0.5 text-[10px] text-cyan-200 focus:outline-none max-w-[58px]"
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

      <div className="relative flex-1 min-h-0 flex flex-col gap-1" onPointerDown={stopPointer}>
        <textarea
          value={sourceText}
          onChange={(e) => setSourceText(e.target.value)}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void handleTranslate();
            }
          }}
          placeholder="输入中文或英文，回车翻译..."
          className="w-full h-[44%] resize-none bg-white/10 border border-white/12 rounded-lg p-1.5 text-[11px] leading-snug text-white placeholder:text-white/45 focus:outline-none focus:border-cyan-400/80 mac-scrollbar"
        />

        <div className="flex-1 min-h-0 bg-black/22 border border-white/10 rounded-lg p-1.5 flex flex-col justify-between">
          <div className="flex-1 overflow-y-auto mac-scrollbar text-[11px] leading-snug text-cyan-100 break-words space-y-0.5">
            {loading ? (
              <span className="inline-flex items-center gap-1 text-white/60">
                <Loader2 className="w-3 h-3 animate-spin" /> 翻译中...
              </span>
            ) : errorMsg ? (
              <span className="text-rose-300 text-[10px]">{errorMsg}</span>
            ) : result?.translatedText ? (
              <>
                <div>{result.translatedText}</div>
                {result.phonetic && (
                  <div className="text-[9px] font-mono text-cyan-200/75">/{result.phonetic}/</div>
                )}
                {Array.isArray(result.definitions) && result.definitions.length > 0 && (
                  <div className="text-[9px] text-white/75 space-y-0.5 pt-0.5 border-t border-white/10">
                    {result.definitions.slice(0, 2).map((def) => (
                      <div key={`${def.pos}-${def.terms.join(',')}`} className="truncate">
                        <span className="text-cyan-300 mr-1">{def.pos}</span>
                        <span>{def.terms.slice(0, 3).join('；')}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <span className="text-white/40 text-[10px]">等待翻译结果...</span>
            )}
          </div>
          <div className="flex items-center justify-between gap-1 pt-0.5">
            <div className="flex items-center gap-1.5 text-[9px] text-white/55">
              {(['baidu', 'deepl', 'google'] as const).map((eng) => (
                <button
                  key={eng}
                  type="button"
                  onClick={() => openExternalEngine(eng)}
                  className={`hover:text-cyan-300 cursor-pointer ${
                    activeEngine === eng ? 'text-cyan-300 font-medium' : ''
                  }`}
                  title={`用 ${TRANSLATE_ENGINE_LABELS[eng]} 打开`}
                >
                  {eng === 'baidu' ? '百度↗' : eng === 'deepl' ? 'DeepL↗' : 'Google↗'}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-0.5">
              {(sourceText || result) && (
                <button
                  type="button"
                  onClick={handleClear}
                  className="p-0.5 rounded hover:bg-white/15 text-white/60 hover:text-white cursor-pointer"
                  title="清空"
                  aria-label="清空翻译"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
              {result?.translatedText && (
                <>
                  <button
                    type="button"
                    onClick={handleSpeak}
                    className="p-0.5 rounded hover:bg-white/15 text-cyan-300 cursor-pointer"
                    title="朗读译文"
                    aria-label="朗读译文"
                  >
                    <Volume2 className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopy()}
                    className="p-0.5 rounded hover:bg-white/15 text-cyan-300 cursor-pointer"
                    title="复制译文"
                    aria-label="复制译文"
                  >
                    {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => void handleTranslate()}
                disabled={loading || !sourceText.trim()}
                className="px-1.5 py-0.5 rounded bg-cyan-500 hover:bg-cyan-400 disabled:opacity-45 text-[10px] font-medium cursor-pointer"
              >
                译
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default QuickTranslateWidget;
