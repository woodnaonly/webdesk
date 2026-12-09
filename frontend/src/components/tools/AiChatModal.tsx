import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Cloud,
  CloudOff,
  Eraser,
  MessageSquare,
  MessageSquarePlus,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { useModalStackLayer } from '@/components/modals/modalStack';
import { useFocusTrap } from '@/components/modals/useFocusTrap';
import { useAiStore } from '@/store/useAiStore';
import { useAuthStore } from '@/store/useAuthStore';
import { useModalStore } from '@/store/useModalStore';
import { AiSettingsPanel } from './ai-chat/AiSettingsPanel';
import { ChatMessageBubble } from './ai-chat/MarkdownRenderer';

export interface AiChatModalProps {
  onClose: () => void;
}

const STARTER_PROMPTS = [
  '帮我拟一份结构清晰的本周工作周报模板',
  '用通俗易懂的例子解释 Rust 的所有权与借用机制',
  '把这段中文润色成更专业自然的英文邮件',
  '给我 3 个提升日常专注力与时间管理的小技巧',
];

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

  const dialogRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const shouldAutoScrollRef = useRef(true);

  const isTopModal = useModalStackLayer(true);
  useFocusTrap(dialogRef, isTopModal);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? sessions[0],
    [sessions, activeSessionId],
  );
  const activeSessionKey = activeSession?.id ?? '';
  const activeMessagesCount = activeSession?.messages.length ?? 0;
  const lastMessageContent =
    activeMessagesCount > 0
      ? (activeSession?.messages[activeMessagesCount - 1]?.content ?? '')
      : '';

  useEffect(() => {
    if (isAuthenticated && !cloudSettings) {
      void loadCloudSettings();
    }
  }, [isAuthenticated, cloudSettings, loadCloudSettings]);

  useEffect(() => {
    if (!isTopModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        if (settingsOpen) {
          setSettingsOpen(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isTopModal, onClose, settingsOpen]);

  const handleMessagesScroll = useCallback(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    shouldAutoScrollRef.current = distanceFromBottom <= 80;
  }, []);

  // Reset auto-scroll when switching session
  useEffect(() => {
    if (!activeSessionKey) return;
    shouldAutoScrollRef.current = true;
    messagesEndRef.current?.scrollIntoView({ behavior: 'auto' });
  }, [activeSessionKey]);

  // Only auto-scroll during streaming / new messages when user is near the bottom
  useEffect(() => {
    if (!shouldAutoScrollRef.current) return;
    if (activeMessagesCount === 0 && !lastMessageContent) return;
    messagesEndRef.current?.scrollIntoView({ behavior: isStreaming ? 'auto' : 'smooth' });
  }, [activeMessagesCount, lastMessageContent, isStreaming]);

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? inputText).trim();
    if (!text || isStreaming) return;
    if (!overrideText) setInputText('');
    shouldAutoScrollRef.current = true;
    await sendMessage(text);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const hasValidKey = Boolean(
    config.apiKey.trim() || (config.syncEnabled && cloudSettings?.hasCloudKey),
  );

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label="AI 助手"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[3px] p-4 outline-none"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="w-[1040px] h-[660px] max-w-[95vw] max-h-[88vh] rounded-2xl overflow-hidden glass-modal-shadow animate-modal-in border border-white/25 dark:border-white/12 flex"
        onMouseDown={(e) => e.stopPropagation()}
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
              aria-label="新建对话"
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
          <ul
            aria-label="历史对话列表"
            className="flex-1 overflow-y-auto mac-scrollbar px-2 pb-2 space-y-1 list-none m-0"
          >
            {sessions.map((session) => {
              const isActive = session.id === activeSession?.id;
              const sessionTitle = session.title || '新对话';
              return (
                <li
                  key={session.id}
                  className={`group flex items-center gap-1 rounded-xl pr-1.5 transition ${
                    isActive
                      ? 'bg-[var(--mac-sidebar-active)] font-medium shadow-2xs'
                      : 'hover:bg-black/5 dark:hover:bg-white/8 text-[var(--mac-text-secondary)]'
                  }`}
                >
                  <button
                    type="button"
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => {
                      selectSession(session.id);
                      setSettingsOpen(false);
                    }}
                    className="flex flex-1 min-w-0 items-center gap-2 px-2.5 py-2 text-left rounded-xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1890ff]"
                  >
                    <MessageSquare className="w-3.5 h-3.5 shrink-0 opacity-70" />
                    <span className="flex-1 min-w-0">
                      <span className="block text-xs truncate text-[var(--mac-text-primary)]">
                        {sessionTitle}
                      </span>
                      <span className="block text-[10px] text-[var(--mac-text-secondary)]">
                        {session.messages.length} 条消息
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteSession(session.id)}
                    className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 p-1 rounded hover:bg-rose-500/15 hover:text-rose-500 transition cursor-pointer shrink-0"
                    title="删除对话"
                    aria-label={`删除对话 ${sessionTitle}`}
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </li>
              );
            })}
          </ul>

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

          {settingsOpen ? (
            <AiSettingsPanel
              config={config}
              cloudSettings={cloudSettings}
              isAuthenticated={isAuthenticated}
              user={user}
              isSavingSettings={isSavingSettings}
              error={error}
              onUpdateConfig={updateConfig}
              onSyncCloudSettings={syncCloudSettings}
              onClearCloudSettings={clearCloudSettings}
              onClearError={clearError}
              onOpenAuthModal={() => openModal('auth')}
              onBackToChat={() => setSettingsOpen(false)}
            />
          ) : (
            <>
              {/* Chat Messages Area */}
              <div
                ref={messagesContainerRef}
                onScroll={handleMessagesScroll}
                className="flex-1 overflow-y-auto mac-scrollbar p-4 space-y-4 select-text"
              >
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
                    <button
                      type="button"
                      onClick={clearError}
                      aria-label="关闭错误提示"
                      className="cursor-pointer"
                    >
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
