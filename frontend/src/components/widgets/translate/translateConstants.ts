import type { TranslateProvider } from '@/types';

export const LANG_OPTIONS = [
  { code: 'auto', label: '自动' },
  { code: 'zh', label: '中文' },
  { code: 'en', label: '英语' },
  { code: 'ja', label: '日语' },
  { code: 'ko', label: '韩语' },
  { code: 'fr', label: '法语' },
  { code: 'de', label: '德语' },
] as const;

export const PROVIDERS: ReadonlyArray<{ id: TranslateProvider; label: string }> = [
  { id: 'auto', label: '智能' },
  { id: 'google', label: 'Google' },
  { id: 'deepl', label: 'DeepL' },
  { id: 'baidu', label: '百度' },
  { id: 'mymemory', label: 'MyMemory' },
];

const TTS_LOCALE_MAP: Record<string, string> = {
  zh: 'zh-CN',
  'zh-cn': 'zh-CN',
  en: 'en-US',
  ja: 'ja-JP',
  ko: 'ko-KR',
  fr: 'fr-FR',
  de: 'de-DE',
};

export function resolveSpeechLocale(langCode: string | undefined, fallbackText: string): string {
  const normalized = (langCode ?? '').trim().toLowerCase();
  if (normalized && normalized !== 'auto' && TTS_LOCALE_MAP[normalized]) {
    return TTS_LOCALE_MAP[normalized];
  }
  return /[\u4e00-\u9fff]/.test(fallbackText) ? 'zh-CN' : 'en-US';
}

export function isSpeechSynthesisAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.speechSynthesis !== 'undefined' &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

export function speakText(text: string, langCode?: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || !isSpeechSynthesisAvailable()) return false;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(trimmed);
    utterance.lang = resolveSpeechLocale(langCode, trimmed);
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    return false;
  }
}
