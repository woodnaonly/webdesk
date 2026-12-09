import type React from 'react';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Zap } from 'lucide-react';
import { LARGE_JSON_HIGHLIGHT_CHAR_LIMIT, TREE_BRANCH_PAGE_SIZE } from './jsonParser';

export interface JsonTreeNodeProps {
  name?: string;
  value: unknown;
  depth: number;
  expandAllSignal: number;
  maxAutoExpandDepth: number;
  defaultExpanded: boolean;
  onCopyValue: (val: string) => void;
}

export const JsonTreeNode: React.FC<JsonTreeNodeProps> = ({
  name,
  value,
  depth,
  expandAllSignal,
  maxAutoExpandDepth,
  defaultExpanded,
  onCopyValue,
}) => {
  const initialOpenDepth = Number.isFinite(maxAutoExpandDepth)
    ? Math.min(1, maxAutoExpandDepth)
    : 2;
  const [expanded, setExpanded] = useState(defaultExpanded || depth < initialOpenDepth);
  const [childLimit, setChildLimit] = useState(TREE_BRANCH_PAGE_SIZE);

  useEffect(() => {
    if (expandAllSignal > 0) {
      setExpanded(depth < maxAutoExpandDepth);
    } else if (expandAllSignal < 0) {
      setExpanded(depth === 0);
      setChildLimit(TREE_BRANCH_PAGE_SIZE);
    }
  }, [expandAllSignal, depth, maxAutoExpandDepth]);

  const isArray = Array.isArray(value);
  const isObject = value !== null && typeof value === 'object' && !isArray;

  if (isArray || isObject) {
    const entries = isArray
      ? (value as unknown[]).map((v, i) => [String(i), v] as const)
      : Object.entries(value as Record<string, unknown>);
    const openBracket = isArray ? '[' : '{';
    const closeBracket = isArray ? ']' : '}';
    const visibleEntries = entries.length > childLimit ? entries.slice(0, childLimit) : entries;
    const remainingEntriesCount = Math.max(0, entries.length - visibleEntries.length);

    return (
      <div className="font-mono text-xs leading-6">
        <div
          className="group flex items-center gap-1 rounded px-1 hover:bg-black/5 dark:hover:bg-white/8 cursor-pointer select-none"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-[var(--mac-text-secondary)] shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-[var(--mac-text-secondary)] shrink-0" />
          )}
          {name !== undefined && (
            <span className="text-sky-600 dark:text-sky-400">
              {isArray ? name : `"${name}"`}
              <span className="text-[var(--mac-text-secondary)]">: </span>
            </span>
          )}
          <span className="text-[var(--mac-text-secondary)]">{openBracket}</span>
          {!expanded && (
            <span className="text-[11px] px-1.5 py-0 rounded bg-black/6 dark:bg-white/10 text-[var(--mac-text-secondary)]">
              {entries.length} {isArray ? '项' : '键'}
            </span>
          )}
          {!expanded && <span className="text-[var(--mac-text-secondary)]">{closeBracket}</span>}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onCopyValue(JSON.stringify(value, null, 2));
            }}
            className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 ml-auto text-[10px] px-1.5 rounded bg-black/8 dark:bg-white/12 text-[var(--mac-text-secondary)] hover:text-[var(--p-c)] transition cursor-pointer"
          >
            复制
          </button>
        </div>

        {expanded && (
          <div className="pl-4 border-l border-black/10 dark:border-white/10 ml-2">
            {visibleEntries.map(([k, v]) => (
              <JsonTreeNode
                key={k}
                name={k}
                value={v}
                depth={depth + 1}
                expandAllSignal={expandAllSignal}
                maxAutoExpandDepth={maxAutoExpandDepth}
                defaultExpanded={defaultExpanded}
                onCopyValue={onCopyValue}
              />
            ))}
            {remainingEntriesCount > 0 && (
              <button
                type="button"
                onClick={() => setChildLimit((prev) => prev + TREE_BRANCH_PAGE_SIZE)}
                className="my-1 ml-1 inline-flex items-center gap-1 rounded-md bg-[#1890ff]/12 px-2.5 py-0.5 text-[11px] font-sans font-medium text-[#1890ff] hover:bg-[#1890ff]/20 transition cursor-pointer"
              >
                展开更多子节点（剩余 {remainingEntriesCount} {isArray ? '项' : '键'}）
              </button>
            )}
            <div className="text-[var(--mac-text-secondary)] pl-1">{closeBracket}</div>
          </div>
        )}
      </div>
    );
  }

  let valueNode: React.ReactNode;
  if (typeof value === 'string') {
    valueNode = <span className="text-emerald-600 dark:text-emerald-400 break-all">"{value}"</span>;
  } else if (typeof value === 'number') {
    valueNode = <span className="text-amber-600 dark:text-amber-400">{String(value)}</span>;
  } else if (typeof value === 'boolean') {
    valueNode = <span className="text-purple-600 dark:text-purple-400">{String(value)}</span>;
  } else {
    valueNode = <span className="text-rose-500 dark:text-rose-400 italic">null</span>;
  }

  return (
    <div className="group flex items-start gap-1 font-mono text-xs leading-6 rounded px-1 pl-5 hover:bg-black/5 dark:hover:bg-white/8">
      {name !== undefined && (
        <span className="text-sky-600 dark:text-sky-400 shrink-0">
          "{name}"<span className="text-[var(--mac-text-secondary)]">: </span>
        </span>
      )}
      <span className="flex-1 min-w-0">{valueNode}</span>
      <button
        type="button"
        onClick={() => onCopyValue(typeof value === 'string' ? value : String(value))}
        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 ml-1 text-[10px] px-1.5 rounded bg-black/8 dark:bg-white/12 text-[var(--mac-text-secondary)] hover:text-[var(--p-c)] transition cursor-pointer shrink-0"
      >
        复制
      </button>
    </div>
  );
};

/** Lightweight token highlighter for formatted JSON string with >100KB fast-render circuit breaker */
export const HighlightedJsonCode: React.FC<{ code: string }> = ({ code }) => {
  const isFastPlainMode = code.length > LARGE_JSON_HIGHLIGHT_CHAR_LIMIT;

  const parts = useMemo(() => {
    if (isFastPlainMode) return null;
    const regex =
      /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(?:\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g;
    const tokens: Array<{ text: string; cls?: string }> = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(code)) !== null) {
      if (match.index > lastIndex) {
        tokens.push({ text: code.slice(lastIndex, match.index) });
      }
      const token = match[0];
      let cls = 'text-amber-600 dark:text-amber-400'; // number
      if (token.startsWith('"')) {
        cls = token.endsWith(':')
          ? 'text-sky-600 dark:text-sky-400 font-medium'
          : 'text-emerald-600 dark:text-emerald-400';
      } else if (token === 'true' || token === 'false') {
        cls = 'text-purple-600 dark:text-purple-400 font-medium';
      } else if (token === 'null') {
        cls = 'text-rose-500 dark:text-rose-400 italic';
      }
      tokens.push({ text: token, cls });
      lastIndex = regex.lastIndex;
    }

    if (lastIndex < code.length) {
      tokens.push({ text: code.slice(lastIndex) });
    }
    return tokens;
  }, [code, isFastPlainMode]);

  if (isFastPlainMode || !parts) {
    return (
      <div className="space-y-2">
        <div className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/25 bg-amber-500/12 px-2.5 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
          <Zap className="h-3.5 w-3.5 shrink-0" />
          <span>
            大文本已启用极速渲染模式（{(code.length / 1024).toFixed(1)}{' '}
            KB，已跳过全量语法高亮以保障流畅度）
          </span>
        </div>
        <pre className="font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-[var(--mac-text-primary)] select-text">
          {code}
        </pre>
      </div>
    );
  }

  return (
    <pre className="font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-[var(--mac-text-primary)] select-text">
      {parts.map((part, idx) =>
        part.cls ? (
          <span key={idx} className={part.cls}>
            {part.text}
          </span>
        ) : (
          <Fragment key={idx}>{part.text}</Fragment>
        ),
      )}
    </pre>
  );
};
