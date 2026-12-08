import React, { useMemo, useState } from 'react';
import { Bot, Check, Copy, User } from 'lucide-react';
import type { AiRole } from '@/types';
import { sanitizeHttpUrl } from '@/utils/urlSafety';

interface CodeBlockProps {
  language: string;
  code: string;
}

const CodeBlock: React.FC<CodeBlockProps> = React.memo(({ language, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="my-2 rounded-xl overflow-hidden border border-black/12 dark:border-white/12 bg-[#161822] text-slate-100">
      <div className="flex items-center justify-between px-3 py-1.5 bg-white/6 border-b border-white/10 text-[11px] text-slate-300">
        <span className="font-mono lowercase">{language || 'text'}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 text-slate-300 hover:text-white transition cursor-pointer"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
          {copied ? '已复制' : '复制代码'}
        </button>
      </div>
      <pre className="p-3 overflow-x-auto mac-scrollbar font-mono text-xs leading-relaxed select-text">
        <code>{code}</code>
      </pre>
    </div>
  );
});

CodeBlock.displayName = 'CodeBlock';

/**
 * Pure JSX inline Markdown renderer (bold, inline code, and safe HTTP/HTTPS links
 * with balanced parentheses) — zero `dangerouslySetInnerHTML`.
 */
export function renderInlineMarkdown(text: string): React.ReactNode[] {
  const regex =
    /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/(?:[^\s()]+|\((?:[^\s()]+|\([^\s()]*\))*\))+\))/g;
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={keyIdx++}
          className="px-1.5 py-0.5 mx-0.5 rounded bg-black/8 dark:bg-white/12 font-mono text-[11px]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={keyIdx++} className="font-semibold">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(
        /^\[([^\]]+)\]\((https?:\/\/(?:[^\s()]+|\((?:[^\s()]+|\([^\s()]*\))*\))+)\)$/,
      );
      const safeHref = linkMatch ? sanitizeHttpUrl(linkMatch[2]) : '';
      if (linkMatch && safeHref) {
        nodes.push(
          <a
            key={keyIdx++}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#1890ff] underline underline-offset-2 hover:opacity-80"
          >
            {linkMatch[1]}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export interface MarkdownRendererProps {
  content: string;
  isStreaming?: boolean;
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = React.memo(
  ({ content, isStreaming }) => {
    const segments = useMemo(() => {
      const parts: Array<{ type: 'text' | 'code'; content: string; language?: string }> = [];
      const fenceRegex = /```([a-zA-Z0-9_+-]*)[ \t]*\r?\n([\s\S]*?)```/g;
      let lastIndex = 0;
      let match: RegExpExecArray | null;

      while ((match = fenceRegex.exec(content)) !== null) {
        if (match.index > lastIndex) {
          parts.push({ type: 'text', content: content.slice(lastIndex, match.index) });
        }
        parts.push({
          type: 'code',
          language: match[1] || 'text',
          content: match[2].replace(/\r?\n$/, ''),
        });
        lastIndex = fenceRegex.lastIndex;
      }

      if (lastIndex < content.length) {
        const remaining = content.slice(lastIndex);
        // Support live-streaming unclosed odd ``` code fence
        const openFenceMatch = /(?:^|\r?\n)```/.exec(remaining);
        if (openFenceMatch) {
          const matchPos = openFenceMatch.index;
          const prefixLen = remaining.startsWith('```')
            ? 0
            : remaining[matchPos] === '\r'
              ? 2
              : 1;
          const fenceStart = matchPos + prefixLen;
          if (fenceStart > 0) {
            parts.push({ type: 'text', content: remaining.slice(0, fenceStart) });
          }
          const afterFence = remaining.slice(fenceStart + 3);
          const nlIdx = afterFence.indexOf('\n');
          if (nlIdx === -1) {
            const langCandidate = afterFence.replace(/\r$/, '').trim();
            parts.push({
              type: 'code',
              language: /^[a-zA-Z0-9_+-]+$/.test(langCandidate) ? langCandidate : 'text',
              content: '',
            });
          } else {
            const rawLang = afterFence.slice(0, nlIdx).replace(/\r$/, '').trim();
            const codeBody = afterFence.slice(nlIdx + 1).replace(/\r?\n$/, '');
            parts.push({
              type: 'code',
              language: /^[a-zA-Z0-9_+-]+$/.test(rawLang) ? rawLang : 'text',
              content: codeBody,
            });
          }
        } else {
          parts.push({ type: 'text', content: remaining });
        }
      }
      return parts;
    }, [content]);

    return (
      <div className="text-[13px] leading-relaxed break-words space-y-1.5 select-text">
        {segments.map((seg, idx) => {
          if (seg.type === 'code') {
            return <CodeBlock key={idx} language={seg.language ?? 'text'} code={seg.content} />;
          }
          const lines = seg.content.split(/\r?\n/);
          return (
            <div key={idx} className="space-y-1">
              {lines.map((line, lIdx) => {
                if (!line.trim()) return <div key={lIdx} className="h-1.5" />;
                const h3 = line.match(/^###\s+(.*)/);
                if (h3) {
                  return (
                    <h4 key={lIdx} className="text-sm font-semibold pt-1">
                      {renderInlineMarkdown(h3[1])}
                    </h4>
                  );
                }
                const h2 = line.match(/^##\s+(.*)/);
                if (h2) {
                  return (
                    <h3 key={lIdx} className="text-sm font-bold pt-1">
                      {renderInlineMarkdown(h2[1])}
                    </h3>
                  );
                }
                const bullet = line.match(/^[-*]\s+(.*)/);
                if (bullet) {
                  return (
                    <div key={lIdx} className="flex items-start gap-1.5 pl-1">
                      <span className="mt-1.5 w-1 h-1 rounded-full bg-current opacity-60 shrink-0" />
                      <span className="flex-1">{renderInlineMarkdown(bullet[1])}</span>
                    </div>
                  );
                }
                return (
                  <p key={lIdx} className="whitespace-pre-wrap">
                    {renderInlineMarkdown(line)}
                  </p>
                );
              })}
            </div>
          );
        })}
        {isStreaming && (
          <span className="inline-block w-2 h-4 ml-0.5 align-middle bg-[#1890ff] animate-pulse rounded-xs" />
        )}
      </div>
    );
  },
);

MarkdownRenderer.displayName = 'MarkdownRenderer';

export interface ChatMessageBubbleProps {
  role: AiRole;
  content: string;
  isStreaming: boolean;
}

export const ChatMessageBubble: React.FC<ChatMessageBubbleProps> = React.memo(
  ({ role, content, isStreaming }) => {
    const [copied, setCopied] = useState(false);
    const isUser = role === 'user';

    const handleCopy = async () => {
      if (!content) return;
      try {
        await navigator.clipboard.writeText(content);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      } catch {
        // ignore clipboard errors
      }
    };

    return (
      <div className={`flex items-start gap-2.5 ${isUser ? 'flex-row-reverse' : 'flex-row'}`}>
        <div
          className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 mt-0.5 ${
            isUser
              ? 'bg-[#1890ff] text-white'
              : 'bg-gradient-to-br from-indigo-500 to-violet-600 text-white'
          }`}
        >
          {isUser ? <User className="w-3.5 h-3.5" /> : <Bot className="w-3.5 h-3.5" />}
        </div>

        <div
          className={`group relative max-w-[82%] rounded-2xl px-3.5 py-2.5 ${
            isUser
              ? 'bg-[#1890ff] text-white rounded-tr-sm'
              : 'bg-mac text-[var(--mac-text-primary)] rounded-tl-sm'
          }`}
        >
          {isUser ? (
            <div className="text-[13px] leading-relaxed whitespace-pre-wrap break-words select-text">
              {content}
            </div>
          ) : (
            <MarkdownRenderer
              content={content || (isStreaming ? '' : '（空回复）')}
              isStreaming={isStreaming}
            />
          )}

          {!isUser && content && !isStreaming && (
            <div className="mt-1.5 pt-1 border-t border-[var(--mac-divider)] flex items-center justify-end">
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex items-center gap-1 text-[10px] text-[var(--mac-text-secondary)] hover:text-[#1890ff] cursor-pointer"
              >
                {copied ? (
                  <Check className="w-3 h-3 text-emerald-500" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                {copied ? '已复制' : '复制全文'}
              </button>
            </div>
          )}
        </div>
      </div>
    );
  },
);

ChatMessageBubble.displayName = 'ChatMessageBubble';
