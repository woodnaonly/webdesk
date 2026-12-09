import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpDown,
  Braces,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  FileJson,
  FolderTree,
  Minimize2,
  Quote,
  Search,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { MacCloseButton, ModalShell } from '@/components/modals/ModalShell';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { downloadTextFile } from '@/utils/bookmarks';
import {
  LARGE_JSON_TREE_NODE_THRESHOLD,
  LARGE_TREE_MAX_AUTO_EXPAND_DEPTH,
  SAMPLE_JSON,
  countTextMatches,
  parseJsonWithDetails,
  readSessionJsonInput,
  sortJsonKeysRecursively,
  writeSessionJsonInput,
} from './json-formatter/jsonParser';
import { HighlightedJsonCode, JsonTreeNode } from './json-formatter/JsonPreviewViews';

export interface JsonFormatterModalProps {
  onClose: () => void;
}

type OutputView = 'code' | 'tree';

export const JsonFormatterModal: React.FC<JsonFormatterModalProps> = ({ onClose }) => {
  const tipTimerRef = useRef<number | null>(null);
  const { copied, copy: copyToClipboard } = useCopyToClipboard(1600);

  const [input, setInput] = useState<string>(() => {
    const saved = readSessionJsonInput();
    return saved !== null ? saved : SAMPLE_JSON;
  });
  const [indent, setIndent] = useState<2 | 4>(2);
  const [view, setView] = useState<OutputView>('code');
  const [customOutput, setCustomOutput] = useState<string | null>(null);
  const [statusTip, setStatusTip] = useState<string | null>(null);
  const [expandAllSignal, setExpandAllSignal] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    writeSessionJsonInput(input);
  }, [input]);

  useEffect(() => {
    return () => {
      if (tipTimerRef.current !== null) window.clearTimeout(tipTimerRef.current);
    };
  }, []);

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

  const searchMatchCount = useMemo(
    () => (searchQuery.trim() ? countTextMatches(formattedOutput, searchQuery) : 0),
    [formattedOutput, searchQuery],
  );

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

  const handleSortKeys = () => {
    if (!parsed.valid) return;
    const sorted = sortJsonKeysRecursively(parsed.value);
    const formatted = JSON.stringify(sorted, null, indent);
    setInput(formatted);
    setCustomOutput(null);
    flashTip('已按 Key 递归排序');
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
    const ok = await copyToClipboard(target);
    flashTip(ok ? '已复制到剪贴板' : '复制失败，请手动选中复制');
  };

  const handleDownload = () => {
    const content = formattedOutput || input;
    if (!content.trim()) return;
    downloadTextFile('formatted.json', content, 'application/json;charset=utf-8');
    flashTip('已导出 formatted.json');
  };

  return (
    <ModalShell
      open
      onClose={onClose}
      ariaLabel="JSON 格式化与校验工具"
      className="w-[1000px] h-[640px] max-w-[95vw] max-h-[88vh] rounded-2xl flex flex-col mac-window-content"
    >
      {/* Titlebar */}
      <div className="h-12 px-4 flex items-center justify-between border-b border-[var(--mac-divider)] mac-sidebar shrink-0">
        <div className="flex items-center gap-2.5">
          <MacCloseButton onClick={onClose} title="关闭 JSON 工具" />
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
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[var(--p-c)] hover:brightness-95 disabled:opacity-45 text-white text-xs font-medium transition cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            格式化
          </button>
          <button
            type="button"
            onClick={handleSortKeys}
            disabled={!parsed.valid}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-mac hover:brightness-95 dark:hover:brightness-110 disabled:opacity-45 text-xs font-medium transition cursor-pointer"
          >
            <ArrowUpDown className="w-3.5 h-3.5" />按 Key 排序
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
                    ? 'bg-[var(--p-c)] text-white font-medium'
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
                  ? 'bg-[var(--p-c)] text-white font-medium'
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
                  ? 'bg-[var(--p-c)] text-white font-medium'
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
            className="flex-1 w-full resize-none rounded-xl bg-mac p-3 font-mono text-xs leading-relaxed text-[var(--mac-text-primary)] placeholder:text-[var(--mac-text-secondary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/40 mac-scrollbar"
          />
        </div>

        {/* Right Formatted / Tree Preview */}
        <div className="flex flex-col min-h-0 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--mac-text-secondary)] mb-1.5 px-1">
            <span>
              {view === 'tree'
                ? '交互式树形视图（点击节点可折叠或复制）'
                : customOutput !== null
                  ? '转换结果预览'
                  : '高亮格式化预览'}
            </span>
            <div className="flex items-center gap-2">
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
                    className="hover:text-[var(--p-c)] cursor-pointer"
                  >
                    {isLargeTree ? `展开前 ${LARGE_TREE_MAX_AUTO_EXPAND_DEPTH} 层` : '全部展开'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setExpandAllSignal((s) => (s < 0 ? s - 1 : -1))}
                    className="hover:text-[var(--p-c)] cursor-pointer"
                  >
                    全部折叠
                  </button>
                </div>
              )}
              <div className="relative flex items-center">
                <Search className="w-3 h-3 text-[var(--mac-text-secondary)] absolute left-2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索高亮..."
                  aria-label="搜索 JSON 内容"
                  className="w-32 sm:w-40 rounded-lg bg-mac border border-[var(--mac-divider)] pl-6 pr-6 py-0.5 text-[11px] text-[var(--mac-text-primary)] placeholder:text-[var(--mac-text-secondary)] focus:outline-none focus:ring-1 focus:ring-[var(--p-c)]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-1.5 text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] cursor-pointer"
                    aria-label="清除 JSON 搜索"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
              {searchQuery.trim() && (
                <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 tabular-nums">
                  {searchMatchCount} 处匹配
                </span>
              )}
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-auto rounded-xl bg-mac p-3 mac-scrollbar">
            {customOutput !== null && view === 'code' ? (
              <HighlightedJsonCode code={customOutput} searchQuery={searchQuery} />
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
              <HighlightedJsonCode code={formattedOutput} searchQuery={searchQuery} />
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
                  searchQuery={searchQuery}
                  onCopyValue={(val) => void handleCopy(val)}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </ModalShell>
  );
};
