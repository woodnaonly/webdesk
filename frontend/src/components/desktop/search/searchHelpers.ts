import type { OmniSearchHit } from '@/hooks/useOmniSearch';
import { buildExternalTranslateUrl } from '@/hooks/useQuickTranslate';
import type { SearchEngine, TranslateEngine } from '@/types';

export { buildExternalTranslateUrl };

export const TRANSLATE_ENGINE_CHIPS: ReadonlyArray<{ id: TranslateEngine; label: string }> = [
  { id: 'google', label: 'Google' },
  { id: 'mymemory', label: 'MyMemory' },
  { id: 'baidu', label: '百度' },
  { id: 'deepl', label: 'DeepL' },
];

export type NavigableRow =
  | { kind: 'direct-url'; key: string; url: string }
  | { kind: 'web-search'; key: string; query: string }
  | { kind: 'local'; key: string; hit: OmniSearchHit }
  | { kind: 'suggestion'; key: string; text: string }
  | { kind: 'history'; key: string; text: string };

export function buildSearchUrl(engine: SearchEngine, query: string): string {
  const encoded = encodeURIComponent(query.trim());
  if (engine.url.includes('{query}')) {
    return engine.url.replace(/\{query\}/g, encoded);
  }
  return `${engine.url}${encoded}`;
}
