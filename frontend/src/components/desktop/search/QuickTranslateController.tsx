import type React from 'react';
import { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import {
  buildExternalTranslateUrl,
  resolveTranslateTargetLang,
  useQuickTranslate,
} from '@/hooks/useQuickTranslate';
import type { TranslateEngine } from '@/types';
import { openUrl } from '@/utils/layout';
import { toast } from '../ToastContainer';
import { QuickTranslatePanel } from './QuickTranslatePanel';

export interface QuickTranslateControllerHandle {
  runTranslate: (textOverride?: string) => void;
  openExternal: () => void;
  clear: () => void;
}

export interface QuickTranslateControllerProps {
  query: string;
  trimmedQuery: string;
  autoRunOnMount?: boolean;
  controllerRef: React.RefObject<QuickTranslateControllerHandle | null>;
}

export type TranslateLangChoice = 'auto' | 'en' | 'zh' | 'ja';

export const QuickTranslateController: React.FC<QuickTranslateControllerProps> = ({
  query,
  trimmedQuery,
  autoRunOnMount = false,
  controllerRef,
}) => {
  const [translateFrom, setTranslateFrom] = useState<TranslateLangChoice>('auto');
  const [translateTarget, setTranslateTarget] = useState<TranslateLangChoice>('auto');
  const [autoTranslate, setAutoTranslate] = useState(false);
  const { copied: copiedTranslate, copy: copyToClipboard } = useCopyToClipboard(1800);
  const autoRanRef = useRef(false);
  const lastAutoTranslatedRef = useRef('');

  const speechSupported =
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.SpeechSynthesisUtterance === 'function';

  const {
    preferredEngine: preferredTranslateEngine,
    loading: translateLoading,
    result: translateResult,
    errorMsg: translateError,
    selectPreferredEngine,
    runTranslate: executeQuickTranslate,
    clearTranslate,
  } = useQuickTranslate({
    fallbackErrorMessage: '内置翻译暂不可用，可点击下方引擎一键外跳查看',
    populateFallbackResultOnError: true,
  });

  const resolvedTranslateTo = resolveTranslateTargetLang(
    trimmedQuery,
    translateTarget,
    translateFrom,
  ) as 'en' | 'zh' | 'ja';

  const runTranslate = useCallback(
    async (
      textToTranslate: string,
      targetLang: TranslateLangChoice = translateTarget,
      engineOverride?: TranslateEngine,
      fromLang: TranslateLangChoice = translateFrom,
    ) => {
      await executeQuickTranslate({
        text: textToTranslate,
        fromLang,
        toLang: targetLang,
        providerOverride: engineOverride ?? preferredTranslateEngine,
      });
    },
    [executeQuickTranslate, preferredTranslateEngine, translateFrom, translateTarget],
  );

  const openExternal = useCallback(() => {
    const extUrl = buildExternalTranslateUrl(
      preferredTranslateEngine,
      trimmedQuery,
      resolvedTranslateTo,
      translateResult?.externalLinks,
      translateFrom,
    );
    openUrl(extUrl, true);
  }, [
    preferredTranslateEngine,
    resolvedTranslateTo,
    translateFrom,
    translateResult?.externalLinks,
    trimmedQuery,
  ]);

  useImperativeHandle(
    controllerRef,
    () => ({
      runTranslate: (textOverride?: string) => {
        const targetText = textOverride ?? query;
        if (targetText.trim()) {
          void runTranslate(targetText);
        }
      },
      openExternal,
      clear: clearTranslate,
    }),
    [clearTranslate, openExternal, query, runTranslate],
  );

  useEffect(() => {
    if (autoRunOnMount && !autoRanRef.current && query.trim()) {
      autoRanRef.current = true;
      lastAutoTranslatedRef.current = query.trim();
      void runTranslate(query);
    }
  }, [autoRunOnMount, query, runTranslate]);

  useEffect(() => {
    if (!autoTranslate) return;
    if (!trimmedQuery) {
      lastAutoTranslatedRef.current = '';
      clearTranslate();
      return;
    }
    const key = `${trimmedQuery}|${translateFrom}|${translateTarget}|${preferredTranslateEngine}`;
    if (lastAutoTranslatedRef.current === key) return;
    const timer = window.setTimeout(() => {
      lastAutoTranslatedRef.current = key;
      void runTranslate(trimmedQuery, translateTarget, preferredTranslateEngine, translateFrom);
    }, 550);
    return () => window.clearTimeout(timer);
  }, [
    autoTranslate,
    clearTranslate,
    preferredTranslateEngine,
    runTranslate,
    translateFrom,
    translateTarget,
    trimmedQuery,
  ]);

  const handleSelectTranslateEngine = (engineId: TranslateEngine) => {
    selectPreferredEngine(engineId);
    if (query.trim()) {
      void runTranslate(query, translateTarget, engineId, translateFrom);
    }
  };

  const handleCopyTranslation = async () => {
    if (!translateResult?.translatedText) return;
    const ok = await copyToClipboard(translateResult.translatedText);
    if (ok) {
      toast.success('译文已复制');
    } else {
      toast.error('复制失败');
    }
  };

  const handleSpeakTranslation = useCallback(() => {
    if (!speechSupported || !translateResult?.translatedText) return;
    try {
      window.speechSynthesis.cancel();
      const utterance = new window.SpeechSynthesisUtterance(translateResult.translatedText);
      const lang = translateResult.targetLang || resolvedTranslateTo;
      utterance.lang = lang === 'zh' ? 'zh-CN' : lang === 'ja' ? 'ja-JP' : 'en-US';
      window.speechSynthesis.speak(utterance);
    } catch {
      toast.error('当前浏览器暂不支持语音朗读');
    }
  }, [resolvedTranslateTo, speechSupported, translateResult]);

  return (
    <QuickTranslatePanel
      trimmedQuery={trimmedQuery}
      preferredTranslateEngine={preferredTranslateEngine}
      translateFrom={translateFrom}
      translateTarget={translateTarget}
      resolvedTranslateTo={resolvedTranslateTo}
      autoTranslate={autoTranslate}
      speechSupported={speechSupported}
      translateLoading={translateLoading}
      translateResult={translateResult}
      translateError={translateError}
      copiedTranslate={copiedTranslate}
      onSelectTranslateEngine={handleSelectTranslateEngine}
      onChangeFromLang={(from) => {
        setTranslateFrom(from);
        if (trimmedQuery) void runTranslate(query, translateTarget, undefined, from);
      }}
      onChangeTargetLang={(target) => {
        setTranslateTarget(target);
        if (trimmedQuery) void runTranslate(query, target, undefined, translateFrom);
      }}
      onToggleAutoTranslate={() => setAutoTranslate((prev) => !prev)}
      onRunTranslate={() => void runTranslate(query)}
      onCopyTranslation={() => void handleCopyTranslation()}
      onSpeakTranslation={handleSpeakTranslation}
    />
  );
};

export default QuickTranslateController;
