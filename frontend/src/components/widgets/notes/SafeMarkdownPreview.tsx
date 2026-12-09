import type React from 'react';
import { Fragment } from 'react';

const CHECKBOX_LINE_RE = /^(\s*[-*+]\s+\[)([ xX])(\]\s*)(.*)$/;
const BULLET_LINE_RE = /^\s*[-*+]\s+(.*)$/;
const HEADING_RE = /^(#{1,3})\s+(.*)$/;

/**
 * Pure helper: toggle `- [ ]` <-> `- [x]` at the specified 0-based line index
 * without touching any other line in the note.
 */
export function toggleMarkdownCheckboxAtLine(content: string, lineIndex: number): string {
  const lines = content.split('\n');
  const target = lines[lineIndex];
  if (target === undefined) return content;
  const match = CHECKBOX_LINE_RE.exec(target);
  if (!match) return content;
  const nextMark = match[2].toLowerCase() === 'x' ? ' ' : 'x';
  lines[lineIndex] = `${match[1]}${nextMark}${match[3]}${match[4]}`;
  return lines.join('\n');
}

/**
 * Pure React inline markdown tokenizer (inline code, bold, italic, strikethrough).
 * Never uses `dangerouslySetInnerHTML`; all text is safely escaped by React.
 */
function renderInlineMarkdown(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let keyCounter = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(
        <Fragment key={`t-${keyCounter++}`}>{text.slice(lastIndex, match.index)}</Fragment>,
      );
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={`c-${keyCounter++}`}
          className="px-1 py-0.2 rounded bg-black/25 font-mono text-[0.92em] text-amber-100"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (
      (token.startsWith('**') && token.endsWith('**')) ||
      (token.startsWith('__') && token.endsWith('__'))
    ) {
      nodes.push(
        <strong key={`b-${keyCounter++}`} className="font-semibold text-white">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      nodes.push(
        <del key={`d-${keyCounter++}`} className="line-through text-white/60">
          {token.slice(2, -2)}
        </del>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={`i-${keyCounter++}`} className="italic text-white/95">
          {token.slice(1, -1)}
        </em>,
      );
    } else {
      nodes.push(<Fragment key={`r-${keyCounter++}`}>{token}</Fragment>);
    }
    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(<Fragment key={`e-${keyCounter++}`}>{text.slice(lastIndex)}</Fragment>);
  }

  return nodes;
}

export interface SafeMarkdownPreviewProps {
  content: string;
  onToggleCheckbox?: (lineIndex: number, nextChecked: boolean) => void;
  compact?: boolean;
  className?: string;
}

export const SafeMarkdownPreview: React.FC<SafeMarkdownPreviewProps> = ({
  content,
  onToggleCheckbox,
  compact = false,
  className = '',
}) => {
  if (!content.trim()) {
    return (
      <div className={`text-white/50 ${compact ? 'text-[11px]' : 'text-xs'} ${className}`}>
        暂无内容，切换至编辑模式开始记录（支持标题、加粗、代码块与 `- [ ]` 清单）
      </div>
    );
  }

  const lines = content.split('\n');
  const blocks: React.ReactNode[] = [];
  let idx = 0;

  while (idx < lines.length) {
    const line = lines[idx];

    // Fenced code block
    if (line.trimStart().startsWith('```')) {
      const startIdx = idx;
      const codeLines: string[] = [];
      idx += 1;
      while (idx < lines.length && !lines[idx].trimStart().startsWith('```')) {
        codeLines.push(lines[idx]);
        idx += 1;
      }
      if (idx < lines.length) {
        idx += 1; // skip closing fence
      }
      blocks.push(
        <pre
          key={`code-${startIdx}`}
          className="rounded-lg bg-black/30 border border-white/12 px-2.5 py-2 overflow-x-auto mac-scrollbar font-mono text-[11px] leading-relaxed text-white/90 my-1"
        >
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      blocks.push(<div key={`sp-${idx}`} className={compact ? 'h-1' : 'h-1.5'} />);
      idx += 1;
      continue;
    }

    // Heading (# / ## / ###)
    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingContent = renderInlineMarkdown(headingMatch[2]);
      if (level === 1) {
        blocks.push(
          <h1
            key={`h1-${idx}`}
            className={`${compact ? 'text-xs' : 'text-sm'} font-bold text-white leading-snug pt-0.5`}
          >
            {headingContent}
          </h1>,
        );
      } else if (level === 2) {
        blocks.push(
          <h2
            key={`h2-${idx}`}
            className={`${compact ? 'text-[11px]' : 'text-[13px]'} font-semibold text-white leading-snug pt-0.5`}
          >
            {headingContent}
          </h2>,
        );
      } else {
        blocks.push(
          <h3
            key={`h3-${idx}`}
            className={`${compact ? 'text-[11px]' : 'text-xs'} font-semibold text-white/95 leading-snug`}
          >
            {headingContent}
          </h3>,
        );
      }
      idx += 1;
      continue;
    }

    // Interactive Task Checkbox (- [ ] / - [x])
    const checkboxMatch = CHECKBOX_LINE_RE.exec(line);
    if (checkboxMatch) {
      const lineIndex = idx;
      const checked = checkboxMatch[2].toLowerCase() === 'x';
      const labelText = checkboxMatch[4];
      blocks.push(
        <label
          key={`chk-${lineIndex}`}
          className="flex items-start gap-1.5 cursor-pointer select-none py-0.5"
        >
          <input
            type="checkbox"
            checked={checked}
            onChange={() => onToggleCheckbox?.(lineIndex, !checked)}
            className="mt-0.5 rounded accent-emerald-400 cursor-pointer shrink-0"
          />
          <span
            className={`flex-1 break-words ${
              checked ? 'line-through text-white/55' : 'text-white/95'
            }`}
          >
            {renderInlineMarkdown(labelText)}
          </span>
        </label>,
      );
      idx += 1;
      continue;
    }

    // Unordered list item (- / * / +)
    const bulletMatch = BULLET_LINE_RE.exec(line);
    if (bulletMatch) {
      const listItems: Array<{ lineIndex: number; text: string }> = [];
      while (idx < lines.length) {
        const current = lines[idx];
        if (CHECKBOX_LINE_RE.test(current)) break;
        const m = BULLET_LINE_RE.exec(current);
        if (!m) break;
        listItems.push({ lineIndex: idx, text: m[1] });
        idx += 1;
      }
      blocks.push(
        <ul
          key={`ul-${listItems[0].lineIndex}`}
          className="list-disc pl-4 space-y-0.5 text-white/95"
        >
          {listItems.map((entry) => (
            <li key={entry.lineIndex} className="break-words">
              {renderInlineMarkdown(entry.text)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // Regular paragraph line
    blocks.push(
      <p key={`p-${idx}`} className="text-white/95 break-words leading-relaxed">
        {renderInlineMarkdown(line)}
      </p>,
    );
    idx += 1;
  }

  return (
    <div
      className={`space-y-1 ${compact ? 'text-[11px] leading-relaxed' : 'text-xs leading-relaxed'} ${className}`}
    >
      {blocks}
    </div>
  );
};
