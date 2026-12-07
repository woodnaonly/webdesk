import { create } from 'zustand';
import { aiApi } from '@/api/endpoints';
import type { AiCloudSettings, AiMessage, LocalAiConfig } from '@/types';
import { createId } from '@/utils/layout';

const AI_CONFIG_STORAGE_KEY = 'webdesk_ai_config_v1';
const AI_SESSIONS_STORAGE_KEY = 'webdesk_ai_sessions_v1';

export interface AiChatSession {
  id: string;
  title: string;
  messages: AiMessage[];
  updatedAt: string;
}

const DEFAULT_AI_CONFIG: LocalAiConfig = {
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-4o-mini',
  syncEnabled: false,
  systemPrompt: '你是 WebDesk 云桌面内置的 AI 助手，请用简洁、清晰、准确的中文回答问题。',
};

function createEmptySession(): AiChatSession {
  return {
    id: createId('chat'),
    title: '新对话',
    messages: [],
    updatedAt: new Date().toISOString(),
  };
}

function loadLocalAiConfig(): LocalAiConfig {
  if (typeof window === 'undefined') return DEFAULT_AI_CONFIG;
  try {
    const raw = window.localStorage.getItem(AI_CONFIG_STORAGE_KEY);
    if (!raw) return DEFAULT_AI_CONFIG;
    return { ...DEFAULT_AI_CONFIG, ...(JSON.parse(raw) as Partial<LocalAiConfig>) };
  } catch {
    return DEFAULT_AI_CONFIG;
  }
}

function saveLocalAiConfig(config: LocalAiConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AI_CONFIG_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore quota errors
  }
}

function loadLocalSessions(): AiChatSession[] {
  if (typeof window === 'undefined') return [createEmptySession()];
  try {
    const raw = window.localStorage.getItem(AI_SESSIONS_STORAGE_KEY);
    if (!raw) return [createEmptySession()];
    const parsed = JSON.parse(raw) as AiChatSession[];
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : [createEmptySession()];
  } catch {
    return [createEmptySession()];
  }
}

function saveLocalSessions(sessions: AiChatSession[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AI_SESSIONS_STORAGE_KEY, JSON.stringify(sessions.slice(0, 30)));
  } catch {
    // Ignore quota errors
  }
}

let activeAbortController: AbortController | null = null;

export interface AiStoreState {
  sessions: AiChatSession[];
  activeSessionId: string;
  config: LocalAiConfig;
  cloudSettings: AiCloudSettings | null;
  isStreaming: boolean;
  isSavingSettings: boolean;
  error: string | null;

  createSession: () => string;
  selectSession: (id: string) => void;
  deleteSession: (id: string) => void;
  clearActiveSession: () => void;
  updateConfig: (patch: Partial<LocalAiConfig>) => void;
  clearError: () => void;

  sendMessage: (content: string) => Promise<void>;
  stopStreaming: () => void;

  loadCloudSettings: () => Promise<AiCloudSettings | null>;
  syncCloudSettings: (override?: Partial<LocalAiConfig>) => Promise<AiCloudSettings>;
  clearCloudSettings: () => Promise<void>;
}

const initialSessions = loadLocalSessions();

export const useAiStore = create<AiStoreState>((set, get) => ({
  sessions: initialSessions,
  activeSessionId: initialSessions[0].id,
  config: loadLocalAiConfig(),
  cloudSettings: null,
  isStreaming: false,
  isSavingSettings: false,
  error: null,

  clearError: () => set({ error: null }),

  createSession: () => {
    const created = createEmptySession();
    set((state) => {
      const sessions = [created, ...state.sessions];
      saveLocalSessions(sessions);
      return { sessions, activeSessionId: created.id, error: null };
    });
    return created.id;
  },

  selectSession: (id) => {
    if (get().isStreaming) get().stopStreaming();
    set({ activeSessionId: id, error: null });
  },

  deleteSession: (id) => {
    set((state) => {
      const remaining = state.sessions.filter((s) => s.id !== id);
      const nextSessions = remaining.length > 0 ? remaining : [createEmptySession()];
      const nextActive =
        state.activeSessionId === id ? nextSessions[0].id : state.activeSessionId;
      saveLocalSessions(nextSessions);
      return { sessions: nextSessions, activeSessionId: nextActive };
    });
  },

  clearActiveSession: () => {
    const activeId = get().activeSessionId;
    set((state) => {
      const sessions = state.sessions.map((s) =>
        s.id === activeId
          ? { ...s, title: '新对话', messages: [], updatedAt: new Date().toISOString() }
          : s,
      );
      saveLocalSessions(sessions);
      return { sessions, error: null };
    });
  },

  updateConfig: (patch) => {
    set((state) => {
      const config = { ...state.config, ...patch };
      saveLocalAiConfig(config);
      return { config };
    });
  },

  stopStreaming: () => {
    if (activeAbortController) {
      activeAbortController.abort();
      activeAbortController = null;
    }
    set({ isStreaming: false });
  },

  sendMessage: async (content) => {
    const trimmed = content.trim();
    if (!trimmed || get().isStreaming) return;

    const { config, cloudSettings, activeSessionId } = get();
    const useCloudKey = Boolean(config.syncEnabled && cloudSettings?.hasCloudKey && !config.apiKey.trim());

    if (!useCloudKey && !config.apiKey.trim()) {
      set({ error: '请先在右上角设置中填写 API Key，或登录并开启云端加密 Key 同步' });
      return;
    }

    const userMsg: AiMessage = { role: 'user', content: trimmed };
    const assistantPlaceholder: AiMessage = { role: 'assistant', content: '' };

    set((state) => {
      const sessions = state.sessions.map((s) => {
        if (s.id !== activeSessionId) return s;
        const nextMessages = [...s.messages, userMsg, assistantPlaceholder];
        const nextTitle = s.messages.length === 0 ? trimmed.slice(0, 20) : s.title;
        return {
          ...s,
          title: nextTitle,
          messages: nextMessages,
          updatedAt: new Date().toISOString(),
        };
      });
      saveLocalSessions(sessions);
      return { sessions, isStreaming: true, error: null };
    });

    const currentSession = get().sessions.find((s) => s.id === activeSessionId);
    const historyMessages = (currentSession?.messages ?? []).slice(0, -1); // exclude empty assistant placeholder
    const requestMessages: AiMessage[] = config.systemPrompt?.trim()
      ? [{ role: 'system', content: config.systemPrompt.trim() }, ...historyMessages]
      : historyMessages;

    activeAbortController = new AbortController();

    await aiApi.streamChat(
      {
        baseUrl: config.baseUrl,
        apiKey: useCloudKey ? undefined : config.apiKey,
        model: config.model,
        messages: requestMessages,
        stream: true,
        useCloudKey,
      },
      (delta) => {
        set((state) => {
          const sessions = state.sessions.map((s) => {
            if (s.id !== activeSessionId) return s;
            const msgs = [...s.messages];
            const last = msgs[msgs.length - 1];
            if (last && last.role === 'assistant') {
              msgs[msgs.length - 1] = { ...last, content: last.content + delta };
            }
            return { ...s, messages: msgs, updatedAt: new Date().toISOString() };
          });
          return { sessions };
        });
      },
      () => {
        activeAbortController = null;
        saveLocalSessions(get().sessions);
        set({ isStreaming: false });
      },
      (err) => {
        activeAbortController = null;
        // Remove empty assistant placeholder if nothing streamed
        set((state) => {
          const sessions = state.sessions.map((s) => {
            if (s.id !== activeSessionId) return s;
            const msgs = [...s.messages];
            const last = msgs[msgs.length - 1];
            if (last && last.role === 'assistant' && !last.content) {
              msgs.pop();
            }
            return { ...s, messages: msgs };
          });
          saveLocalSessions(sessions);
          return {
            sessions,
            isStreaming: false,
            error: err.message || 'AI 对话请求失败',
          };
        });
      },
      activeAbortController.signal,
    );
  },

  loadCloudSettings: async () => {
    try {
      const cloud = await aiApi.getSettings();
      set((state) => {
        const nextConfig: LocalAiConfig = {
          ...state.config,
          syncEnabled: cloud.syncEnabled,
          baseUrl: cloud.baseUrl || state.config.baseUrl,
          model: cloud.model || state.config.model,
        };
        saveLocalAiConfig(nextConfig);
        return { cloudSettings: cloud, config: nextConfig };
      });
      return cloud;
    } catch {
      return null;
    }
  },

  syncCloudSettings: async (override) => {
    const merged = { ...get().config, ...(override ?? {}) };
    saveLocalAiConfig(merged);
    set({ config: merged, isSavingSettings: true, error: null });

    try {
      const saved = await aiApi.saveSettings({
        syncEnabled: merged.syncEnabled,
        baseUrl: merged.baseUrl,
        model: merged.model,
        apiKey: merged.syncEnabled && merged.apiKey.trim() ? merged.apiKey.trim() : undefined,
      });
      set({ cloudSettings: saved, isSavingSettings: false });
      return saved;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存云端 AI 设置失败';
      set({ isSavingSettings: false, error: msg });
      throw err;
    }
  },

  clearCloudSettings: async () => {
    set({ isSavingSettings: true, error: null });
    try {
      await aiApi.deleteSettings();
      set((state) => {
        const config = { ...state.config, syncEnabled: false };
        saveLocalAiConfig(config);
        return { cloudSettings: null, config, isSavingSettings: false };
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '清除云端 AI 设置失败';
      set({ isSavingSettings: false, error: msg });
      throw err;
    }
  },
}));
