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

export const QuickTranslateController: React.FC<QuickTranslateControllerProps> = ({
  query,
  trimmedQuery,
  autoRunOnMount = false,
  controllerRef,
}) => {
  const [translateTarget, setTranslateTarget] = useState<'auto' | 'en' | 'zh' | 'ja'>('auto');
  const { copied: copiedTranslate, copy: copyToClipboard } = useCopyToClipboard(1800);
  const autoRanRef = useRef(false);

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

  const resolvedTranslateTo = resolveTranslateTargetLang(trimmedQuery, translateTarget) as
    | 'en'
    | 'zh'
    | 'ja';

  const runTranslate = useCallback(
    async (
      textToTranslate: string,
      targetLang: 'auto' | 'en' | 'zh' | 'ja' = translateTarget,
      engineOverride?: TranslateEngine,
    ) => {
      await executeQuickTranslate({
        text: textToTranslate,
        fromLang: 'auto',
        toLang: targetLang,
        providerOverride: engineOverride ?? preferredTranslateEngine,
      });
    },
    [executeQuickTranslate, preferredTranslateEngine, translateTarget],
  );

  const openExternal = useCallback(() => {
    const extUrl = buildExternalTranslateUrl(
      preferredTranslateEngine,
      trimmedQuery,
      resolvedTranslateTo,
      translateResult?.externalLinks,
    );
    openUrl(extUrl, true);
  }, [preferredTranslateEngine, resolvedTranslateTo, translateResult?.externalLinks, trimmedQuery]);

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
      void runTranslate(query);
    }
  }, [autoRunOnMount, query, runTranslate]);

  const handleSelectTranslateEngine = (engineId: TranslateEngine) => {
    selectPreferredEngine(engineId);
    if (query.trim()) {
      void runTranslate(query, translateTarget, engineId);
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

  return (
    <QuickTranslatePanel
      trimmedQuery={trimmedQuery}
      preferredTranslateEngine={preferredTranslateEngine}
      translateTarget={translateTarget}
      resolvedTranslateTo={resolvedTranslateTo}
      translateLoading={translateLoading}
      translateResult={translateResult}
      translateError={translateError}
      copiedTranslate={copiedTranslate}
      onSelectTranslateEngine={handleSelectTranslateEngine}
      onChangeTargetLang={(target) => {
        setTranslateTarget(target);
        if (trimmedQuery) void runTranslate(query, target);
      }}
      onRunTranslate={() => void runTranslate(query)}
      onCopyTranslation={() => void handleCopyTranslation()}
    />
  );
};

export default QuickTranslateController;
