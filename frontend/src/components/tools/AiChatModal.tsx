import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bot,
  Check,
  Cloud,
  CloudOff,
  Copy,
  Eraser,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  LogIn,
  MessageSquare,
  MessageSquarePlus,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { useAiStore } from '@/store/useAiStore';
import { useAuthStore } from '@/store/useAuthStore';
import { useModalStore } from '@/store/useModalStore';
import type { AiRole } from '@/types';
import { sanitizeHttpUrl } from '@/utils/urlSafety';

export interface AiChatModalProps {
  onClose: () => void;
}

interface ProviderPreset {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  models: string[];
  hint: string;
}

const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4o', 'o3-mini'],
    hint: '官方接口或任意 OpenAI 兼容中转站',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    hint: '高性价比中文推理与对话模型',
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen2.5-7B-Instruct',
    models: ['Qwen/Qwen2.5-7B-Instruct', 'deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct'],
    hint: '国内高速聚合 Qwen / DeepSeek 等开源模型',
  },
  {
    id: 'ollama',
    name: 'Ollama 本地',
    baseUrl: 'http://localhost:11434/v1',
    model: 'llama3.2',
    models: ['llama3.2', 'qwen2.5:7b', 'deepseek-r1:8b'],
    hint: '本地部署模型（API Key 可填 ollama）',
  },
];

const STARTER_PROMPTS = [
  '帮我拟一份结构清晰的本周工作周报模板',
  '用通俗易懂的例子解释 Rust 的所有权与借用机制',
  '把这段中文润色成更专业自然的英文邮件',
  '给我 3 个提升日常专注力与时间管理的小技巧',
];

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
      <pre className="p-3 overflow-x-auto mac-scrollbar font-mono text-xs leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
});

CodeBlock.displayName = 'CodeBlock';

/**
 * Renders inline bold, inline code, and links (including URLs with balanced
 * parentheses such as Wikipedia articles) cleanly without external deps.
 */
function renderInlineMarkdown(text: string): React.ReactNode[] {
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

const MarkdownContent: React.FC<{ content: string; isStreaming?: boolean }> = React.memo(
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
      <div className="text-[13px] leading-relaxed break-words space-y-1.5">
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

MarkdownContent.displayName = 'MarkdownContent';

interface ChatMessageBubbleProps {
  role: AiRole;
  content: string;
  isStreaming: boolean;
}

const ChatMessageBubble: React.FC<ChatMessageBubbleProps> = React.memo(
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
            <div className="text-[13px] leading-relaxed whitespace-pre-wrap break-words">
              {content}
            </div>
          ) : (
            <MarkdownContent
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

export const AiChatModal: React.FC<AiChatModalProps> = ({ onClose }) => {
  const sessions = useAiStore((s) => s.sessions);
  const activeSessionId = useAiStore((s) => s.activeSessionId);
  const config = useAiStore((s) => s.config);
  const cloudSettings = useAiStore((s) => s.cloudSettings);
  const isStreaming = useAiStore((s) => s.isStreaming);
  const isSavingSettings = useAiStore((s) => s.isSavingSettings);
  const error = useAiStore((s) => s.error);

  const createSession = useAiStore((s) => s.createSession);
  const selectSession = useAiStore((s) => s.selectSession);
  const deleteSession = useAiStore((s) => s.deleteSession);
  const clearActiveSession = useAiStore((s) => s.clearActiveSession);
  const updateConfig = useAiStore((s) => s.updateConfig);
  const clearError = useAiStore((s) => s.clearError);
  const sendMessage = useAiStore((s) => s.sendMessage);
  const stopStreaming = useAiStore((s) => s.stopStreaming);
  const loadCloudSettings = useAiStore((s) => s.loadCloudSettings);
  const syncCloudSettings = useAiStore((s) => s.syncCloudSettings);
  const clearCloudSettings = useAiStore((s) => s.clearCloudSettings);

  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);
  const openModal = useModalStore((s) => s.openModal);

  const [inputText, setInputText] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showApiKey, setShowApiKey] = useState(false);
  const [guestLoginNotice, setGuestLoginNotice] = useState(false);
  const [saveSuccessTip, setSaveSuccessTip] = useState<string | null>(null);

  // Local draft fields for settings drawer
  const [draftBaseUrl, setDraftBaseUrl] = useState(config.baseUrl);
  const [draftApiKey, setDraftApiKey] = useState(config.apiKey);
  const [draftModel, setDraftModel] = useState(config.model);
  const [draftSystemPrompt, setDraftSystemPrompt] = useState(config.systemPrompt ?? '');
  const [draftSyncEnabled, setDraftSyncEnabled] = useState(config.syncEnabled);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? sessions[0],
    [sessions, activeSessionId],
  );

  // Hydrate cloud settings on open when authenticated
  useEffect(() => {
    if (isAuthenticated && !cloudSettings) {
      void loadCloudSettings();
    }
  }, [isAuthenticated, cloudSettings, loadCloudSettings]);

  // Keep draft fields synced when store config updates (e.g., after cloud load)
  useEffect(() => {
    setDraftBaseUrl(config.baseUrl);
    setDraftApiKey(config.apiKey);
    setDraftModel(config.model);
    setDraftSystemPrompt(config.systemPrompt ?? '');
    setDraftSyncEnabled(config.syncEnabled);
  }, [config]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (settingsOpen) {
          setSettingsOpen(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, settingsOpen]);

  // Auto-scroll chat to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: isStreaming ? 'auto' : 'smooth' });
  }, [activeSession?.messages, isStreaming]);

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? inputText).trim();
    if (!text || isStreaming) return;
    if (!overrideText) setInputText('');
    await sendMessage(text);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const handleApplyPreset = (preset: ProviderPreset) => {
    setDraftBaseUrl(preset.baseUrl);
    setDraftModel(preset.model);
    if (preset.id === 'ollama' && !draftApiKey.trim()) {
      setDraftApiKey('ollama');
    }
  };

  const handleToggleCloudSync = () => {
    if (!draftSyncEnabled) {
      if (!isAuthenticated) {
        setGuestLoginNotice(true);
        return;
      }
      setGuestLoginNotice(false);
      setDraftSyncEnabled(true);
    } else {
      setDraftSyncEnabled(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveSuccessTip(null);
    const nextConfig = {
      baseUrl: draftBaseUrl.trim() || 'https://api.openai.com/v1',
      apiKey: draftApiKey.trim(),
      model: draftModel.trim() || 'gpt-4o-mini',
      systemPrompt: draftSystemPrompt.trim(),
      syncEnabled: isAuthenticated ? draftSyncEnabled : false,
    };

    if (nextConfig.syncEnabled && isAuthenticated) {
      try {
        await syncCloudSettings(nextConfig);
        setSaveSuccessTip('已使用 AES-256-GCM 加密同步至云端');
      } catch {
        // Error is surfaced by store
      }
    } else {
      updateConfig(nextConfig);
      if (isAuthenticated && cloudSettings?.syncEnabled && !nextConfig.syncEnabled) {
        // User turned off cloud sync -> reflect disabled state on backend too
        try {
          await syncCloudSettings(nextConfig);
        } catch {
          // Local config already updated
        }
      }
      setSaveSuccessTip('已保存至本地浏览器（不上传服务器）');
    }

    window.setTimeout(() => setSaveSuccessTip(null), 3000);
  };

  const handleClearCloudKey = async () => {
    try {
      await clearCloudSettings();
      setDraftSyncEnabled(false);
      setSaveSuccessTip('已清除云端加密密钥，切换为仅本地存储');
      window.setTimeout(() => setSaveSuccessTip(null), 3000);
    } catch {
      // Handled by store error
    }
  };

  const hasValidKey = Boolean(
    config.apiKey.trim() || (config.syncEnabled && cloudSettings?.hasCloudKey),
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[3px] p-4"
      onClick={onClose}
    >
      <div
        className="w-[1040px] h-[660px] max-w-[95vw] max-h-[88vh] rounded-2xl overflow-hidden glass-modal-shadow animate-modal-in border border-white/25 dark:border-white/12 flex"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left Sidebar: Multi-session List */}
        <aside className="w-[232px] shrink-0 mac-sidebar border-r border-[var(--mac-divider)] flex flex-col">
          {/* Sidebar Header */}
          <div className="h-12 px-3.5 flex items-center justify-between border-b border-[var(--mac-divider)] shrink-0">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="mac-traffic-close"
                aria-label="关闭 AI 助手"
                title="关闭 (Esc)"
              >
                <X className="w-2.5 h-2.5" />
              </button>
              <span className="text-sm font-semibold flex items-center gap-1.5 ml-0.5">
                <Sparkles className="w-4 h-4 text-indigo-500" />
                AI 助手
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                createSession();
                setSettingsOpen(false);
              }}
              className="p-1.5 rounded-lg hover:bg-black/8 dark:hover:bg-white/10 transition cursor-pointer"
              title="新建对话"
            >
              <MessageSquarePlus className="w-4 h-4" />
            </button>
          </div>

          {/* New Chat CTA */}
          <div className="p-2.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                createSession();
                setSettingsOpen(false);
              }}
              className="w-full py-2 px-3 rounded-xl bg-[#1890ff] hover:bg-[#1677ff] text-white text-xs font-medium flex items-center justify-center gap-1.5 transition cursor-pointer shadow-xs"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" />
              新建对话
            </button>
          </div>

          {/* Sessions List */}
          <div className="flex-1 overflow-y-auto mac-scrollbar px-2 pb-2 space-y-1">
            {sessions.map((session) => {
              const isActive = session.id === activeSession?.id;
              return (
                <div
                  key={session.id}
                  onClick={() => {
                    selectSession(session.id);
                    setSettingsOpen(false);
                  }}
                  className={`group flex items-center gap-2 px-2.5 py-2 rounded-xl cursor-pointer transition ${
                    isActive
                      ? 'bg-[var(--mac-sidebar-active)] font-medium shadow-2xs'
                      : 'hover:bg-black/5 dark:hover:bg-white/8 text-[var(--mac-text-secondary)]'
                  }`}
                >
                  <MessageSquare className="w-3.5 h-3.5 shrink-0 opacity-70" />
                  <div className="flex-1 min-w-0">
                    <div className="text-xs truncate text-[var(--mac-text-primary)]">
                      {session.title || '新对话'}
                    </div>
                    <div className="text-[10px] text-[var(--mac-text-secondary)]">
                      {session.messages.length} 条消息
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteSession(session.id);
                    }}
                    className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-rose-500/15 hover:text-rose-500 transition cursor-pointer shrink-0"
                    title="删除对话"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
          </div>

          {/* Sidebar Footer: Model & Settings Status */}
          <div className="p-2.5 border-t border-[var(--mac-divider)] space-y-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setSettingsOpen((v) => !v)}
              className={`w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-xs transition cursor-pointer ${
                settingsOpen
                  ? 'bg-[#1890ff] text-white font-medium'
                  : 'bg-black/5 dark:bg-white/8 hover:bg-black/10 dark:hover:bg-white/14'
              }`}
            >
              <span className="flex items-center gap-1.5 truncate">
                <Settings className="w-3.5 h-3.5 shrink-0" />
                模型与 API 设置
              </span>
              {config.syncEnabled && cloudSettings?.hasCloudKey ? (
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              ) : null}
            </button>
            <div className="px-2 flex items-center justify-between text-[10px] text-[var(--mac-text-secondary)]">
              <span className="truncate max-w-[120px]" title={config.model}>
                {config.model}
              </span>
              <span className="inline-flex items-center gap-1 shrink-0">
                {config.syncEnabled && cloudSettings?.hasCloudKey ? (
                  <>
                    <Cloud className="w-3 h-3 text-emerald-500" />
                    云端加密
                  </>
                ) : (
                  <>
                    <CloudOff className="w-3 h-3 opacity-65" />
                    仅本地
                  </>
                )}
              </span>
            </div>
          </div>
        </aside>

        {/* Right Main Pane */}
        <main className="flex-1 min-w-0 mac-window-content flex flex-col relative">
          {/* Top Bar */}
          <div className="h-12 px-4 flex items-center justify-between border-b border-[var(--mac-divider)] shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-sm font-semibold truncate">
                {settingsOpen ? 'AI 模型与加密云同步设置' : activeSession?.title || '新对话'}
              </h2>
              {!settingsOpen && (
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-mac text-[var(--mac-text-secondary)] truncate max-w-[180px]">
                  {config.model}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {!settingsOpen && activeSession && activeSession.messages.length > 0 && (
                <button
                  type="button"
                  onClick={clearActiveSession}
                  disabled={isStreaming}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-mac hover:brightness-95 dark:hover:brightness-110 disabled:opacity-45 text-xs transition cursor-pointer"
                  title="清空当前对话消息"
                >
                  <Eraser className="w-3.5 h-3.5" />
                  清空
                </button>
              )}
              <button
                type="button"
                onClick={() => setSettingsOpen((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition cursor-pointer ${
                  settingsOpen
                    ? 'bg-[#1890ff] text-white'
                    : 'bg-mac hover:brightness-95 dark:hover:brightness-110'
                }`}
              >
                <Settings className="w-3.5 h-3.5" />
                {settingsOpen ? '返回对话' : '设置'}
              </button>
            </div>
          </div>

          {/* Settings Drawer / Tab View */}
          {settingsOpen ? (
            <div className="flex-1 overflow-y-auto mac-scrollbar p-5">
              <form onSubmit={handleSaveSettings} className="max-w-[640px] mx-auto space-y-4">
                {/* Quick Provider Presets */}
                <div className="bg-mac p-4 space-y-2.5">
                  <div className="text-xs font-semibold">快捷服务商预设（OpenAI 兼容接口）</div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {PROVIDER_PRESETS.map((preset) => {
                      const active = draftBaseUrl.trim() === preset.baseUrl;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => handleApplyPreset(preset)}
                          className={`px-3 py-2 rounded-xl text-left border transition cursor-pointer ${
                            active
                              ? 'bg-[#1890ff] text-white border-[#1890ff]'
                              : 'bg-black/4 dark:bg-white/6 border-transparent hover:border-[#1890ff]/50'
                          }`}
                        >
                          <div className="text-xs font-semibold">{preset.name}</div>
                          <div
                            className={`text-[10px] truncate mt-0.5 ${
                              active ? 'text-white/80' : 'text-[var(--mac-text-secondary)]'
                            }`}
                          >
                            {preset.model}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Endpoint, Key & Model */}
                <div className="bg-mac p-4 space-y-3.5">
                  <div className="space-y-1">
                    <label className="block text-xs font-medium">API Base URL</label>
                    <input
                      type="text"
                      value={draftBaseUrl}
                      onChange={(e) => setDraftBaseUrl(e.target.value)}
                      placeholder="https://api.openai.com/v1"
                      className="w-full rounded-lg bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] px-3 py-2 text-xs text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/40 font-mono"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-medium flex items-center gap-1">
                        <KeyRound className="w-3.5 h-3.5 text-[#1890ff]" />
                        API Key
                      </label>
                      {cloudSettings?.hasCloudKey && cloudSettings.maskedApiKey && (
                        <span className="text-[11px] text-emerald-600 dark:text-emerald-400">
                          云端已存：{cloudSettings.maskedApiKey}
                        </span>
                      )}
                    </div>
                    <div className="relative">
                      <input
                        type={showApiKey ? 'text' : 'password'}
                        value={draftApiKey}
                        onChange={(e) => setDraftApiKey(e.target.value)}
                        placeholder={
                          cloudSettings?.hasCloudKey
                            ? '留空则继续使用云端加密密钥，或输入新 Key 覆盖'
                            : 'sk-...'
                        }
                        autoComplete="off"
                        className="w-full rounded-lg bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] pl-3 pr-9 py-2 text-xs text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/40 font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => setShowApiKey((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] cursor-pointer"
                        aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                      >
                        {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs font-medium">模型名称 (Model)</label>
                    <input
                      type="text"
                      value={draftModel}
                      onChange={(e) => setDraftModel(e.target.value)}
                      placeholder="gpt-4o-mini / deepseek-chat"
                      className="w-full rounded-lg bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] px-3 py-2 text-xs text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/40 font-mono"
                    />
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {['gpt-4o-mini', 'gpt-4o', 'deepseek-chat', 'deepseek-reasoner', 'Qwen/Qwen2.5-7B-Instruct'].map(
                        (m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setDraftModel(m)}
                            className="px-2 py-0.5 rounded-md bg-black/6 dark:bg-white/8 hover:bg-[#1890ff]/15 hover:text-[#1890ff] text-[10px] font-mono transition cursor-pointer"
                          >
                            {m}
                          </button>
                        ),
                      )}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs font-medium">系统提示词（可选）</label>
                    <textarea
                      value={draftSystemPrompt}
                      onChange={(e) => setDraftSystemPrompt(e.target.value)}
                      rows={2}
                      placeholder="例如：你是我的高效工作助手，回答尽量简洁分点..."
                      className="w-full resize-none rounded-lg bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] px-3 py-2 text-xs text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/40"
                    />
                  </div>
                </div>

                {/* Encrypted Cloud Sync Toggle (AES-256-GCM) */}
                <div className="bg-mac p-4 space-y-2.5 border border-emerald-500/20">
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-1.5 text-xs font-semibold">
                        <Lock className="w-3.5 h-3.5 text-emerald-500" />
                        <span>加密同步到云端 (AES-256-GCM)</span>
                      </div>
                      <p className="text-[11px] leading-relaxed text-[var(--mac-text-secondary)]">
                        默认关闭（API Key 仅保存在本机浏览器 localStorage）。开启后，后端将使用{' '}
                        <code className="font-mono">AES-256-GCM</code> 加密存储您的 API Key，便于多设备安全漫游。
                      </p>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={draftSyncEnabled}
                      onClick={handleToggleCloudSync}
                      className={`relative shrink-0 w-11 h-6 rounded-full transition-colors cursor-pointer ${
                        draftSyncEnabled ? 'bg-emerald-500' : 'bg-black/20 dark:bg-white/20'
                      }`}
                    >
                      <span
                        className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${
                          draftSyncEnabled ? 'translate-x-5.5' : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </div>

                  {guestLoginNotice && !isAuthenticated && (
                    <div className="rounded-xl bg-amber-500/12 border border-amber-500/30 p-3 flex items-center justify-between gap-3">
                      <span className="text-xs text-amber-700 dark:text-amber-300">
                        当前为访客模式，登录后即可开启云端 AES-256-GCM 加密同步。
                      </span>
                      <button
                        type="button"
                        onClick={() => openModal('auth')}
                        className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#1890ff] hover:bg-[#1677ff] text-white text-xs font-medium transition cursor-pointer"
                      >
                        <LogIn className="w-3.5 h-3.5" />
                        立即登录
                      </button>
                    </div>
                  )}

                  {isAuthenticated && user && (
                    <div className="flex items-center justify-between text-[11px] text-[var(--mac-text-secondary)] pt-1">
                      <span>
                        已登录账号：{user.nickname || user.username}
                        {cloudSettings?.updatedAt ? ` · 上次同步 ${cloudSettings.updatedAt.slice(0, 16).replace('T', ' ')}` : ''}
                      </span>
                      {cloudSettings?.hasCloudKey && (
                        <button
                          type="button"
                          onClick={() => void handleClearCloudKey()}
                          disabled={isSavingSettings}
                          className="text-rose-500 hover:underline cursor-pointer"
                        >
                          清除云端加密密钥
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {error && (
                  <div className="rounded-xl bg-rose-500/12 border border-rose-500/30 px-3 py-2 text-xs text-rose-600 dark:text-rose-300 flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      {error}
                    </span>
                    <button type="button" onClick={clearError} className="cursor-pointer">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {saveSuccessTip && (
                  <div className="rounded-xl bg-emerald-500/12 border border-emerald-500/30 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                    <Check className="w-4 h-4 shrink-0" />
                    {saveSuccessTip}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setSettingsOpen(false)}
                    className="px-4 py-2 rounded-xl bg-mac text-xs font-medium hover:brightness-95 dark:hover:brightness-110 transition cursor-pointer"
                  >
                    返回对话
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingSettings}
                    className="px-4 py-2 rounded-xl bg-[#1890ff] hover:bg-[#1677ff] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer shadow-xs"
                  >
                    {isSavingSettings && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {draftSyncEnabled && isAuthenticated ? '保存并加密同步至云端' : '保存本地设置'}
                  </button>
                </div>
              </form>
            </div>
          ) : (
            <>
              {/* Chat Messages Area */}
              <div className="flex-1 overflow-y-auto mac-scrollbar p-4 space-y-4">
                {!hasValidKey && (
                  <div className="max-w-[680px] mx-auto rounded-xl bg-amber-500/12 border border-amber-500/25 px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                    <span className="text-amber-700 dark:text-amber-300">
                      尚未配置 API Key，请先配置 OpenAI / DeepSeek / 硅基流动 / 本地 Ollama。
                    </span>
                    <button
                      type="button"
                      onClick={() => setSettingsOpen(true)}
                      className="shrink-0 px-2.5 py-1 rounded-lg bg-[#1890ff] text-white font-medium hover:bg-[#1677ff] cursor-pointer"
                    >
                      去配置
                    </button>
                  </div>
                )}

                {activeSession && activeSession.messages.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center max-w-[560px] mx-auto text-center py-8 space-y-5">
                    <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white flex items-center justify-center shadow-lg">
                      <Sparkles className="w-7 h-7" />
                    </div>
                    <div className="space-y-1.5">
                      <h3 className="text-base font-semibold">你好，我是 WebDesk AI 助手</h3>
                      <p className="text-xs text-[var(--mac-text-secondary)]">
                        支持 OpenAI 兼容流式输出、多会话管理与可选 AES-256-GCM 密钥云同步
                      </p>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 w-full">
                      {STARTER_PROMPTS.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          onClick={() => void handleSend(prompt)}
                          className="text-left p-3 rounded-xl bg-mac hover:border-[#1890ff]/60 text-xs leading-relaxed transition cursor-pointer"
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="max-w-[760px] mx-auto space-y-4">
                    {(activeSession?.messages ?? []).map((msg, idx) => {
                      const isLastAssistant =
                        msg.role !== 'user' && idx === (activeSession?.messages.length ?? 0) - 1;
                      return (
                        <ChatMessageBubble
                          key={idx}
                          role={msg.role}
                          content={msg.content}
                          isStreaming={Boolean(isStreaming && isLastAssistant)}
                        />
                      );
                    })}
                    <div ref={messagesEndRef} />
                  </div>
                )}
              </div>

              {/* Error Banner */}
              {error && (
                <div className="mx-4 mb-2 rounded-xl bg-rose-500/12 border border-rose-500/30 px-3 py-2 text-xs text-rose-600 dark:text-rose-300 flex items-center justify-between gap-2 shrink-0">
                  <span className="flex items-center gap-1.5 min-w-0">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span className="truncate">{error}</span>
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    {error.includes('API Key') && (
                      <button
                        type="button"
                        onClick={() => {
                          clearError();
                          setSettingsOpen(true);
                        }}
                        className="underline font-medium cursor-pointer"
                      >
                        打开设置
                      </button>
                    )}
                    <button type="button" onClick={clearError} className="cursor-pointer">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {/* Bottom Input Composer */}
              <div className="p-3.5 border-t border-[var(--mac-divider)] shrink-0">
                <div className="max-w-[760px] mx-auto flex items-end gap-2 rounded-2xl bg-mac p-2 focus-within:ring-2 focus-within:ring-[#1890ff]/40">
                  <textarea
                    ref={textareaRef}
                    value={inputText}
                    onChange={(e) => setInputText(e.target.value)}
                    onKeyDown={handleKeyDown}
                    rows={2}
                    placeholder="输入消息...（Enter 发送，Shift + Enter 换行）"
                    className="flex-1 resize-none bg-transparent px-2 py-1 text-xs leading-relaxed text-[var(--mac-text-primary)] placeholder:text-[var(--mac-text-secondary)] focus:outline-none mac-scrollbar max-h-32"
                  />

                  {isStreaming ? (
                    <button
                      type="button"
                      onClick={stopStreaming}
                      className="shrink-0 h-9 px-3.5 rounded-xl bg-rose-500 hover:bg-rose-600 text-white text-xs font-medium inline-flex items-center gap-1.5 transition cursor-pointer"
                    >
                      <Square className="w-3.5 h-3.5 fill-current" />
                      停止
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleSend()}
                      disabled={!inputText.trim()}
                      className="shrink-0 h-9 px-3.5 rounded-xl bg-[#1890ff] hover:bg-[#1677ff] disabled:opacity-45 text-white text-xs font-medium inline-flex items-center gap-1.5 transition cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                      发送
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  );
};
