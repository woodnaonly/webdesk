import type React from 'react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Braces,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Download,
  FileJson,
  FolderTree,
  Minimize2,
  Quote,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { useModalStackLayer } from '@/components/modals/modalStack';
import { useFocusTrap } from '@/components/modals/useFocusTrap';
import { downloadTextFile } from '@/utils/bookmarks';

export interface JsonFormatterModalProps {
  onClose: () => void;
}

const SAMPLE_JSON = JSON.stringify(
  {
    app: 'WebDesk 云桌面',
    version: '1.0.0',
    features: ['多尺寸磁贴', '必应每日壁纸', 'AI 快捷对话', 'AES-256-GCM 加密同步'],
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

type OutputView = 'code' | 'tree';

/** Above 100 KB formatted string length, degrade syntax highlighting to instant plain-text `<pre>`. */
const LARGE_JSON_HIGHLIGHT_CHAR_LIMIT = 100 * 1024;
/** Above 1,500 JSON AST nodes, cap "Expand All" depth to prevent main-thread DOM freeze. */
const LARGE_JSON_TREE_NODE_THRESHOLD = 1500;
const LARGE_TREE_MAX_AUTO_EXPAND_DEPTH = 2;
/** Cap initial rendered direct children per object/array branch in tree view, with click-to-expand-more. */
const TREE_BRANCH_PAGE_SIZE = 100;

interface ParseResult {
  valid: boolean;
  value?: unknown;
  error?: string;
  line?: number;
  column?: number;
  nodeCount?: number;
  sizeBytes: number;
}

/** Iterative node counter safe against deep nesting stack overflow. */
function countNodes(root: unknown): number {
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

function parseJsonWithDetails(raw: string): ParseResult {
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
      nodeCount: countNodes(value),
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

interface JsonTreeNodeProps {
  name?: string;
  value: unknown;
  depth: number;
  expandAllSignal: number;
  maxAutoExpandDepth: number;
  defaultExpanded: boolean;
  onCopyValue: (val: string) => void;
}

const JsonTreeNode: React.FC<JsonTreeNodeProps> = ({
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
const HighlightedJsonCode: React.FC<{ code: string }> = ({ code }) => {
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

export const JsonFormatterModal: React.FC<JsonFormatterModalProps> = ({ onClose }) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const tipTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const isTopModal = useModalStackLayer(true);
  useFocusTrap(dialogRef, isTopModal);

  const [input, setInput] = useState(SAMPLE_JSON);
  const [indent, setIndent] = useState<2 | 4>(2);
  const [view, setView] = useState<OutputView>('code');
  const [customOutput, setCustomOutput] = useState<string | null>(null);
  const [statusTip, setStatusTip] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [expandAllSignal, setExpandAllSignal] = useState(0);

  useEffect(() => {
    return () => {
      if (tipTimerRef.current !== null) window.clearTimeout(tipTimerRef.current);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!isTopModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isTopModal, onClose]);

  const parsed = useMemo(() => parseJsonWithDetails(input), [input]);
  const isLargeTree = (parsed.nodeCount ?? 0) > LARGE_JSON_TREE_NODE_THRESHOLD;
  const maxAutoExpandDepth = isLargeTree
    ? LARGE_TREE_MAX_AUTO_EXPAND_DEPTH
    : Number.POSITIVE_INFINITY;

  const formattedOutput = useMemo(() => {
    if (customOutput !== null) return customOutput;
    if (!parsed.valid) return '';
    return JSON.stringify(parsed.value, null, indent);
  }, [customOutput, parsed, indent]);

  const flashTip = (msg: string) => {
    setStatusTip(msg);
    if (tipTimerRef.current !== null) window.clearTimeout(tipTimerRef.current);
    tipTimerRef.current = window.setTimeout(() => {
      tipTimerRef.current = null;
      setStatusTip(null);
    }, 2000);
  };

  const handleFormat = () => {
    if (!parsed.valid) return;
    const formatted = JSON.stringify(parsed.value, null, indent);
    setInput(formatted);
    setCustomOutput(null);
    flashTip(`已按 ${indent} 空格格式化`);
  };

  const handleMinify = () => {
    if (!parsed.valid) return;
    const minified = JSON.stringify(parsed.value);
    setCustomOutput(minified);
    setView('code');
    flashTip('已压缩为单行 JSON');
  };

  const handleEscape = () => {
    if (!input.trim()) return;
    const escaped = JSON.stringify(input);
    setCustomOutput(escaped);
    setView('code');
    flashTip('已转义为 JSON 字符串');
  };

  const handleUnescape = () => {
    const trimmed = input.trim();
    if (!trimmed) return;
    try {
      const candidate = trimmed.startsWith('"') ? trimmed : `"${trimmed}"`;
      const unescaped: unknown = JSON.parse(candidate);
      if (typeof unescaped === 'string') {
        setInput(unescaped);
        setCustomOutput(null);
        flashTip('已去除转义');
      } else {
        flashTip('当前内容不是转义字符串');
      }
    } catch {
      flashTip('无法去转义：请检查字符串格式');
    }
  };

  const handleCopy = async (text?: string) => {
    const target = text ?? (formattedOutput || input);
    if (!target) return;
    try {
      await navigator.clipboard.writeText(target);
      setCopied(true);
      flashTip('已复制到剪贴板');
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1600);
    } catch {
      flashTip('复制失败，请手动选中复制');
    }
  };

  const handleDownload = () => {
    const content = formattedOutput || input;
    if (!content.trim()) return;
    downloadTextFile('formatted.json', content, 'application/json;charset=utf-8');
    flashTip('已导出 formatted.json');
  };

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label="JSON 格式化与校验工具"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[3px] p-4 outline-none"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="w-[1000px] h-[640px] max-w-[95vw] max-h-[88vh] rounded-2xl overflow-hidden glass-modal-shadow animate-modal-in border border-white/25 dark:border-white/12 flex flex-col mac-window-content"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Titlebar */}
        <div className="h-12 px-4 flex items-center justify-between border-b border-[var(--mac-divider)] mac-sidebar shrink-0">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="mac-traffic-close"
              aria-label="关闭 JSON 工具"
              title="关闭 (Esc)"
            >
              <X className="w-2.5 h-2.5" />
            </button>
            <div className="flex items-center gap-1.5 ml-1">
              <div className="w-6 h-6 rounded-lg bg-emerald-500/18 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                <Braces className="w-3.5 h-3.5" />
              </div>
              <span className="text-sm font-semibold">JSON 格式化与校验工具</span>
            </div>
          </div>

          {/* Validation Status Pill */}
          <div className="flex items-center gap-2">
            {statusTip && (
              <span className="text-xs px-2.5 py-1 rounded-full bg-sky-500/15 text-sky-600 dark:text-sky-300 font-medium">
                {statusTip}
              </span>
            )}
            {parsed.valid ? (
              <span className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-medium">
                <CheckCircle2 className="w-3.5 h-3.5" />
                语法有效 · {parsed.nodeCount} 节点 · {parsed.sizeBytes} B
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-300 font-medium max-w-[340px] truncate">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  {parsed.line ? `第 ${parsed.line} 行第 ${parsed.column} 列：` : ''}
                  {parsed.error}
                </span>
              </span>
            )}
          </div>
        </div>

        {/* Toolbar */}
        <div className="px-4 py-2.5 border-b border-[var(--mac-divider)] flex flex-wrap items-center justify-between gap-2 bg-black/[0.02] dark:bg-white/[0.02] shrink-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={handleFormat}
              disabled={!parsed.valid}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#1890ff] hover:bg-[#1677ff] disabled:opacity-45 text-white text-xs font-medium transition cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              格式化
            </button>
            <button
              type="button"
              onClick={handleMinify}
              disabled={!parsed.valid}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-mac hover:brightness-95 dark:hover:brightness-110 disabled:opacity-45 text-xs font-medium transition cursor-pointer"
            >
              <Minimize2 className="w-3.5 h-3.5" />
              压缩
            </button>
            <button
              type="button"
              onClick={handleEscape}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-mac hover:brightness-95 dark:hover:brightness-110 text-xs transition cursor-pointer"
            >
              <Quote className="w-3.5 h-3.5" />
              转义
            </button>
            <button
              type="button"
              onClick={handleUnescape}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-mac hover:brightness-95 dark:hover:brightness-110 text-xs transition cursor-pointer"
            >
              去转义
            </button>

            <div className="h-4 w-px bg-[var(--mac-divider)] mx-1" />

            <div className="inline-flex items-center rounded-lg bg-mac p-0.5 text-xs">
              {([2, 4] as const).map((sp) => (
                <button
                  key={sp}
                  type="button"
                  onClick={() => {
                    setIndent(sp);
                    setCustomOutput(null);
                  }}
                  className={`px-2 py-1 rounded-md transition cursor-pointer ${
                    indent === sp
                      ? 'bg-[#1890ff] text-white font-medium'
                      : 'text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)]'
                  }`}
                >
                  {sp} 空格
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => {
                setInput(SAMPLE_JSON);
                setCustomOutput(null);
                flashTip('已加载示例 JSON');
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-mac hover:brightness-95 dark:hover:brightness-110 text-xs transition cursor-pointer"
            >
              <FileJson className="w-3.5 h-3.5" />
              示例
            </button>
            <button
              type="button"
              onClick={() => {
                setInput('');
                setCustomOutput(null);
              }}
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg hover:bg-rose-500/12 text-[var(--mac-text-secondary)] hover:text-rose-500 text-xs transition cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              清空
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <div className="inline-flex items-center rounded-lg bg-mac p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setView('code')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md transition cursor-pointer ${
                  view === 'code'
                    ? 'bg-[#1890ff] text-white font-medium'
                    : 'text-[var(--mac-text-secondary)]'
                }`}
              >
                <Code2 className="w-3.5 h-3.5" />
                代码
              </button>
              <button
                type="button"
                onClick={() => {
                  setCustomOutput(null);
                  setView('tree');
                }}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md transition cursor-pointer ${
                  view === 'tree'
                    ? 'bg-[#1890ff] text-white font-medium'
                    : 'text-[var(--mac-text-secondary)]'
                }`}
              >
                <FolderTree className="w-3.5 h-3.5" />
                树形
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-mac hover:brightness-95 dark:hover:brightness-110 text-xs font-medium transition cursor-pointer"
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-emerald-500" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              {copied ? '已复制' : '复制'}
            </button>
            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-mac hover:brightness-95 dark:hover:brightness-110 text-xs transition cursor-pointer"
              title="下载 JSON 文件"
            >
              <Download className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Dual Pane Editor & Preview */}
        <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-[var(--mac-divider)]">
          {/* Left Raw Input */}
          <div className="flex flex-col min-h-0 p-3">
            <div className="flex items-center justify-between text-[11px] text-[var(--mac-text-secondary)] mb-1.5 px-1">
              <span>原始 JSON 输入</span>
              <span>{input ? input.split('\n').length : 0} 行</span>
            </div>
            <textarea
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                setCustomOutput(null);
              }}
              spellCheck={false}
              placeholder='粘贴或输入 JSON，例如 {"name": "WebDesk"}'
              className="flex-1 w-full resize-none rounded-xl bg-mac p-3 font-mono text-xs leading-relaxed text-[var(--mac-text-primary)] placeholder:text-[var(--mac-text-secondary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/40 mac-scrollbar"
            />
          </div>

          {/* Right Formatted / Tree Preview */}
          <div className="flex flex-col min-h-0 p-3">
            <div className="flex items-center justify-between text-[11px] text-[var(--mac-text-secondary)] mb-1.5 px-1">
              <span>
                {view === 'tree'
                  ? '交互式树形视图（点击节点可折叠或复制）'
                  : customOutput !== null
                    ? '转换结果预览'
                    : '高亮格式化预览'}
              </span>
              {view === 'tree' && parsed.valid && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setExpandAllSignal((s) => (s > 0 ? s + 1 : 1));
                      if (isLargeTree) {
                        flashTip(
                          `节点较多 (${parsed.nodeCount} 个)，已自动展开前 ${LARGE_TREE_MAX_AUTO_EXPAND_DEPTH} 层，可点击分支继续展开`,
                        );
                      }
                    }}
                    className="hover:text-[#1890ff] cursor-pointer"
                  >
                    {isLargeTree ? `展开前 ${LARGE_TREE_MAX_AUTO_EXPAND_DEPTH} 层` : '全部展开'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setExpandAllSignal((s) => (s < 0 ? s - 1 : -1))}
                    className="hover:text-[#1890ff] cursor-pointer"
                  >
                    全部折叠
                  </button>
                </div>
              )}
            </div>

            <div className="flex-1 min-h-0 overflow-auto rounded-xl bg-mac p-3 mac-scrollbar">
              {customOutput !== null && view === 'code' ? (
                <pre className="font-mono text-xs leading-relaxed whitespace-pre-wrap break-all text-[var(--mac-text-primary)] select-text">
                  {customOutput}
                </pre>
              ) : !parsed.valid ? (
                <div className="h-full flex flex-col items-center justify-center text-center gap-2 px-6 text-[var(--mac-text-secondary)]">
                  <AlertCircle className="w-8 h-8 text-rose-500/80" />
                  <div className="text-xs font-medium text-rose-600 dark:text-rose-400">
                    {parsed.error}
                  </div>
                  {parsed.line && (
                    <div className="text-[11px]">
                      定位：第 {parsed.line} 行，第 {parsed.column} 列
                    </div>
                  )}
                </div>
              ) : view === 'code' ? (
                <HighlightedJsonCode code={formattedOutput} />
              ) : (
                <div className="space-y-2">
                  {isLargeTree && (
                    <div className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/25 bg-sky-500/12 px-2.5 py-1 text-[11px] font-medium text-sky-700 dark:text-sky-300">
                      <Zap className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        大节点树保护已启用（共 {parsed.nodeCount} 个节点）：自动展开深度限制为{' '}
                        {LARGE_TREE_MAX_AUTO_EXPAND_DEPTH} 层，点击任意分支可按需展开
                      </span>
                    </div>
                  )}
                  <JsonTreeNode
                    value={parsed.value}
                    depth={0}
                    expandAllSignal={expandAllSignal}
                    maxAutoExpandDepth={maxAutoExpandDepth}
                    defaultExpanded={false}
                    onCopyValue={(val) => void handleCopy(val)}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
