export const SAMPLE_JSON = JSON.stringify(
  {
    app: 'WebDesk 云桌面',
    version: '1.2.0',
    features: ['多尺寸磁贴', '必应每日壁纸', '多实例小组件', '6 位短码快传与云端多版本同步'],
    layout: {
      mode: 'widget',
      theme: 'auto',
      iconSize: 64,
      borderRadius: 16,
    },
    shortcuts: [
      { key: '/', action: '聚焦搜索框' },
      { key: 'Esc', action: '关闭当前弹窗' },
      { key: 'DoubleClick Clock', action: '切换极简模式' },
    ],
    cloudSync: true,
    pendingErrors: null,
  },
  null,
  2,
);

/** Above 100 KB formatted string length, degrade syntax highlighting to instant plain-text `<pre>`. */
export const LARGE_JSON_HIGHLIGHT_CHAR_LIMIT = 100 * 1024;
/** Above 1,500 JSON AST nodes, cap "Expand All" depth to prevent main-thread DOM freeze. */
export const LARGE_JSON_TREE_NODE_THRESHOLD = 1500;
export const LARGE_TREE_MAX_AUTO_EXPAND_DEPTH = 2;
/** Cap initial rendered direct children per object/array branch in tree view, with click-to-expand-more. */
export const TREE_BRANCH_PAGE_SIZE = 100;

export const JSON_TOOL_SESSION_STORAGE_KEY = 'webdesk_json_tool_last_input_v1';
const MAX_SESSION_PERSIST_CHARS = 512 * 1024;

export function readSessionJsonInput(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(JSON_TOOL_SESSION_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function writeSessionJsonInput(raw: string): void {
  if (typeof window === 'undefined' || raw.length > MAX_SESSION_PERSIST_CHARS) return;
  try {
    window.sessionStorage.setItem(JSON_TOOL_SESSION_STORAGE_KEY, raw);
  } catch {
    // Ignore sessionStorage quota / privacy mode errors
  }
}

/**
 * Recursively sort all plain object keys lexicographically while preserving array order.
 */
export function sortJsonKeysRecursively(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortJsonKeysRecursively(item));
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sortedKeys = Object.keys(record).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const out: Record<string, unknown> = {};
    for (const key of sortedKeys) {
      out[key] = sortJsonKeysRecursively(record[key]);
    }
    return out;
  }
  return value;
}

/** Iterative check whether a JSON value subtree or its key contains `needle` (lowercased). */
export function jsonSubtreeMatchesQuery(
  name: string | undefined,
  value: unknown,
  needleLower: string,
): boolean {
  if (!needleLower) return true;
  if (name?.toLowerCase().includes(needleLower)) {
    return true;
  }
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === null) {
      if ('null'.includes(needleLower)) return true;
    } else if (typeof current === 'string') {
      if (current.toLowerCase().includes(needleLower)) return true;
    } else if (typeof current === 'number' || typeof current === 'boolean') {
      if (String(current).toLowerCase().includes(needleLower)) return true;
    } else if (Array.isArray(current)) {
      for (let i = 0; i < current.length; i += 1) {
        stack.push(current[i]);
      }
    } else if (typeof current === 'object') {
      for (const [k, v] of Object.entries(current as Record<string, unknown>)) {
        if (k.toLowerCase().includes(needleLower)) return true;
        stack.push(v);
      }
    }
  }
  return false;
}

export function countTextMatches(haystack: string, query: string): number {
  const needle = query.trim().toLowerCase();
  if (!needle || !haystack) return 0;
  const lower = haystack.toLowerCase();
  let count = 0;
  let pos = 0;
  while ((pos = lower.indexOf(needle, pos)) !== -1) {
    count += 1;
    pos += needle.length;
  }
  return count;
}

export interface JsonParseResult {
  valid: boolean;
  value?: unknown;
  error?: string;
  line?: number;
  column?: number;
  nodeCount?: number;
  sizeBytes: number;
}

/** Iterative node counter safe against deep nesting stack overflow. */
export function countJsonNodes(root: unknown): number {
  let count = 0;
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    count += 1;
    if (current !== null && typeof current === 'object') {
      if (Array.isArray(current)) {
        for (let i = 0; i < current.length; i += 1) {
          stack.push(current[i]);
        }
      } else {
        const values = Object.values(current as Record<string, unknown>);
        for (let i = 0; i < values.length; i += 1) {
          stack.push(values[i]);
        }
      }
    }
  }
  return count;
}

export function parseJsonWithDetails(raw: string): JsonParseResult {
  const sizeBytes = new Blob([raw]).size;
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, error: '请输入 JSON 内容', sizeBytes: 0 };
  }
  try {
    const value: unknown = JSON.parse(trimmed);
    return {
      valid: true,
      value,
      nodeCount: countJsonNodes(value),
      sizeBytes,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'JSON 解析失败';
    let line: number | undefined;
    let column: number | undefined;
    const posMatch = message.match(/position\s+(\d+)/i);
    if (posMatch) {
      const pos = Number(posMatch[1]);
      const prefix = trimmed.slice(0, pos);
      const lines = prefix.split('\n');
      line = lines.length;
      column = lines[lines.length - 1].length + 1;
    }
    return { valid: false, error: message, line, column, sizeBytes };
  }
}
