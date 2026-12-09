import { useEffect, useLayoutEffect } from 'react';
import { create } from 'zustand';
import { aiApi } from '../api/endpoints.ts';
import type { AiCloudSettings, AiMessage, LocalAiConfig } from '../types/index.ts';
import {
  clearAccountScopedAiData,
  clearAccountScopedSessionAiKey,
  normalizeBoundUserId,
  readAccountScopedAiConfig,
  readAccountScopedAiSessions,
  readPersistedBoundUserId,
  saveAccountScopedAiConfig,
  saveAccountScopedAiSessions,
  type BoundUserId,
} from '../utils/accountStorage.ts';
import { isChromeExtension } from '../utils/extensionBridge.ts';
import { getAuthStorageMode } from '../utils/extensionBridge/authAndServer.ts';
import { createId } from '../utils/layout.ts';
import { registerAiStoreInstance } from './aiStoreBridge.ts';

const STREAM_PERSIST_INTERVAL_MS = 1500;
const STREAM_FALLBACK_THROTTLE_MS = 40;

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
  persistKeyLocally: false,
};

function createEmptySession(): AiChatSession {
  return {
    id: createId('chat'),
    title: '新对话',
    messages: [],
    updatedAt: new Date().toISOString(),
  };
}

function loadLocalAiConfig(boundUserId: BoundUserId | null): LocalAiConfig {
  return readAccountScopedAiConfig(boundUserId, DEFAULT_AI_CONFIG);
}

function saveLocalAiConfig(config: LocalAiConfig, boundUserId: BoundUserId | null): void {
  saveAccountScopedAiConfig(config, boundUserId);
}

function loadLocalSessions(boundUserId: BoundUserId | null): AiChatSession[] {
  const valid = readAccountScopedAiSessions(boundUserId);
  return valid.length > 0 ? valid : [createEmptySession()];
}

function saveLocalSessions(sessions: AiChatSession[], boundUserId: BoundUserId | null): void {
  saveAccountScopedAiSessions(sessions, boundUserId);
}

let activeAbortController: AbortController | null = null;

export interface AiStoreState {
  boundUserId: BoundUserId | null;
  isHydrated: boolean;
  sessions: AiChatSession[];
  activeSessionId: string;
  config: LocalAiConfig;
  cloudSettings: AiCloudSettings | null;
  isStreaming: boolean;
  isSavingSettings: boolean;
  error: string | null;

  hydrateFromStorage: () => void;
  bindAccount: (userId: BoundUserId | null) => void;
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
  resetOnLogout: (options?: { purgeAccountData?: boolean }) => void;
}

// Lazy-init placeholder: NEVER read localStorage or JSON.parse chat history at module import time.
const initialPlaceholderSession = createEmptySession();

const useAiStoreBase = create<AiStoreState>((set, get) => {
  const ensureHydrated = () => {
    const state = get();
    if (state.isHydrated) return;
    const resolvedBound =
      state.boundUserId !== null ? state.boundUserId : readPersistedBoundUserId();
    const nextSessions = loadLocalSessions(resolvedBound);
    const nextConfig = loadLocalAiConfig(resolvedBound);
    set({
      boundUserId: resolvedBound,
      isHydrated: true,
      sessions: nextSessions,
      activeSessionId: nextSessions[0].id,
      config: nextConfig,
    });
  };

  return {
    boundUserId: null,
    isHydrated: false,
    sessions: [initialPlaceholderSession],
    activeSessionId: initialPlaceholderSession.id,
    config: { ...DEFAULT_AI_CONFIG },
    cloudSettings: null,
    isStreaming: false,
    isSavingSettings: false,
    error: null,

    hydrateFromStorage: () => {
      ensureHydrated();
    },

    clearError: () => set({ error: null }),

    bindAccount: (userId) => {
      const nextBound = normalizeBoundUserId(userId);
      const state = get();
      if (state.isHydrated && String(state.boundUserId ?? '') === String(nextBound ?? '')) {
        return;
      }

      if (activeAbortController) {
        activeAbortController.abort();
        activeAbortController = null;
      }

      const nextSessions = loadLocalSessions(nextBound);
      const nextConfig = loadLocalAiConfig(nextBound);

      set({
        boundUserId: nextBound,
        isHydrated: true,
        sessions: nextSessions,
        activeSessionId: nextSessions[0].id,
        config: nextConfig,
        cloudSettings: null,
        isStreaming: false,
        isSavingSettings: false,
        error: null,
      });
    },

    createSession: () => {
      ensureHydrated();
      const created = createEmptySession();
      set((state) => {
        const sessions = [created, ...state.sessions];
        saveLocalSessions(sessions, state.boundUserId);
        return { sessions, activeSessionId: created.id, error: null };
      });
      return created.id;
    },

    selectSession: (id) => {
      ensureHydrated();
      if (get().isStreaming) get().stopStreaming();
      set({ activeSessionId: id, error: null });
    },

    deleteSession: (id: string) => {
      ensureHydrated();
      if (get().isStreaming && get().activeSessionId === id) {
        get().stopStreaming();
      }
      set((state) => {
        const remaining = state.sessions.filter((s) => s.id !== id);
        const nextSessions = remaining.length > 0 ? remaining : [createEmptySession()];
        const nextActive =
          state.activeSessionId === id ? nextSessions[0].id : state.activeSessionId;
        saveLocalSessions(nextSessions, state.boundUserId);
        return { sessions: nextSessions, activeSessionId: nextActive };
      });
    },

    clearActiveSession: () => {
      ensureHydrated();
      if (get().isStreaming) {
        get().stopStreaming();
      }
      const activeId = get().activeSessionId;
      set((state) => {
        const sessions = state.sessions.map((s) =>
          s.id === activeId
            ? { ...s, title: '新对话', messages: [], updatedAt: new Date().toISOString() }
            : s,
        );
        saveLocalSessions(sessions, state.boundUserId);
        return { sessions, error: null };
      });
    },

    updateConfig: (patch) => {
      ensureHydrated();
      set((state) => {
        const config = { ...state.config, ...patch };
        saveLocalAiConfig(config, state.boundUserId);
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
      ensureHydrated();
      const trimmed = content.trim();
      if (!trimmed || get().isStreaming) return;

      const { config, cloudSettings, activeSessionId, boundUserId: requestBoundUserId } = get();
      const useCloudKey = Boolean(
        config.syncEnabled && cloudSettings?.hasCloudKey && !config.apiKey.trim(),
      );

      if (!useCloudKey && !config.apiKey.trim()) {
        set({ error: '请先在右上角设置中填写 API Key，或登录并开启云端加密 Key 同步' });
        return;
      }

      const userMsg: AiMessage = { role: 'user', content: trimmed };
      const assistantPlaceholder: AiMessage = { role: 'assistant', content: '' };

      set((state) => {
        const idx = state.sessions.findIndex((s) => s.id === activeSessionId);
        if (idx === -1) return state;
        const target = state.sessions[idx];
        const nextMessages = [...target.messages, userMsg, assistantPlaceholder];
        const nextTitle = target.messages.length === 0 ? trimmed.slice(0, 20) : target.title;
        const sessions = state.sessions.slice();
        sessions[idx] = {
          ...target,
          title: nextTitle,
          messages: nextMessages,
          updatedAt: new Date().toISOString(),
        };
        saveLocalSessions(sessions, state.boundUserId);
        return { sessions, isStreaming: true, error: null };
      });

      const currentSession = get().sessions.find((s) => s.id === activeSessionId);
      const historyMessages = (currentSession?.messages ?? []).slice(0, -1); // exclude empty assistant placeholder
      const requestMessages: AiMessage[] = config.systemPrompt?.trim()
        ? [{ role: 'system', content: config.systemPrompt.trim() }, ...historyMessages]
        : historyMessages;

      const currentController = new AbortController();
      activeAbortController = currentController;

      let pendingDelta = '';
      let rafId: number | null = null;
      let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
      let lastPersistAt = Date.now();

      const isStillSameAccount = () =>
        String(get().boundUserId ?? '') === String(requestBoundUserId ?? '');

      const cancelScheduledFrame = () => {
        if (
          rafId !== null &&
          typeof window !== 'undefined' &&
          typeof window.cancelAnimationFrame === 'function'
        ) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        if (fallbackTimer !== null) {
          clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
      };

      const flushPendingDelta = (forcePersist: boolean) => {
        cancelScheduledFrame();
        if (!isStillSameAccount()) {
          pendingDelta = '';
          return;
        }

        if (pendingDelta) {
          const chunkToApply = pendingDelta;
          pendingDelta = '';
          const nowIso = new Date().toISOString();

          set((state) => {
            const idx = state.sessions.findIndex((s) => s.id === activeSessionId);
            if (idx === -1) return state;
            const target = state.sessions[idx];
            const msgs = target.messages;
            const lastIdx = msgs.length - 1;
            if (lastIdx < 0 || msgs[lastIdx].role !== 'assistant') return state;

            const nextMsgs = msgs.slice();
            nextMsgs[lastIdx] = {
              ...msgs[lastIdx],
              content: msgs[lastIdx].content + chunkToApply,
            };

            const nextSessions = state.sessions.slice();
            nextSessions[idx] = {
              ...target,
              messages: nextMsgs,
              updatedAt: nowIso,
            };
            return { sessions: nextSessions };
          });
        }

        const now = Date.now();
        if (forcePersist || now - lastPersistAt >= STREAM_PERSIST_INTERVAL_MS) {
          lastPersistAt = now;
          saveLocalSessions(get().sessions, requestBoundUserId);
        }
      };

      const scheduleDeltaFlush = () => {
        if (rafId !== null || fallbackTimer !== null) return;
        if (
          typeof window !== 'undefined' &&
          typeof window.requestAnimationFrame === 'function' &&
          (typeof document === 'undefined' || !document.hidden)
        ) {
          rafId = window.requestAnimationFrame(() => {
            rafId = null;
            flushPendingDelta(false);
          });
        } else {
          fallbackTimer = setTimeout(() => {
            fallbackTimer = null;
            flushPendingDelta(false);
          }, STREAM_FALLBACK_THROTTLE_MS);
        }
      };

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
          if (!isStillSameAccount()) return;
          pendingDelta += delta;
          scheduleDeltaFlush();
        },
        () => {
          if (activeAbortController === currentController) {
            activeAbortController = null;
          }
          if (!isStillSameAccount()) return;
          flushPendingDelta(true);
          set({ isStreaming: false });
        },
        (err) => {
          if (activeAbortController === currentController) {
            activeAbortController = null;
          }
          if (!isStillSameAccount()) return;
          flushPendingDelta(false);
          // Remove empty assistant placeholder if nothing streamed
          set((state) => {
            const idx = state.sessions.findIndex((s) => s.id === activeSessionId);
            if (idx === -1) {
              return {
                isStreaming: false,
                error: err.message || 'AI 对话请求失败',
              };
            }
            const target = state.sessions[idx];
            const msgs = target.messages.slice();
            const last = msgs[msgs.length - 1];
            if (last && last.role === 'assistant' && !last.content) {
              msgs.pop();
            }
            const sessions = state.sessions.slice();
            sessions[idx] = { ...target, messages: msgs };
            saveLocalSessions(sessions, state.boundUserId);
            return {
              sessions,
              isStreaming: false,
              error: err.message || 'AI 对话请求失败',
            };
          });
        },
        currentController.signal,
      );
    },

    loadCloudSettings: async () => {
      ensureHydrated();
      const targetUser = get().boundUserId;
      try {
        const cloud = await aiApi.getSettings();
        if (String(get().boundUserId ?? '') !== String(targetUser ?? '')) {
          return null;
        }
        set((state) => {
          const nextConfig: LocalAiConfig = {
            ...state.config,
            syncEnabled: cloud.syncEnabled,
            baseUrl: cloud.baseUrl || state.config.baseUrl,
            model: cloud.model || state.config.model,
          };
          saveLocalAiConfig(nextConfig, state.boundUserId);
          return { cloudSettings: cloud, config: nextConfig };
        });
        return cloud;
      } catch {
        return null;
      }
    },

    syncCloudSettings: async (override) => {
      ensureHydrated();
      const targetUser = get().boundUserId;
      const prevConfig = get().config;
      const merged = { ...prevConfig, ...(override ?? {}) };
      const keyToUpload =
        merged.syncEnabled && merged.apiKey.trim() ? merged.apiKey.trim() : undefined;

      set({ config: merged, isSavingSettings: true, error: null });

      try {
        const saved = await aiApi.saveSettings({
          syncEnabled: merged.syncEnabled,
          baseUrl: merged.baseUrl,
          model: merged.model,
          apiKey: keyToUpload,
        });

        // Once apiKey is encrypted and persisted in the cloud, wipe plaintext key from localStorage
        const nextLocalConfig: LocalAiConfig =
          saved.syncEnabled && saved.hasCloudKey
            ? {
                ...merged,
                syncEnabled: saved.syncEnabled,
                baseUrl: saved.baseUrl || merged.baseUrl,
                model: saved.model || merged.model,
                apiKey: '',
              }
            : {
                ...merged,
                syncEnabled: saved.syncEnabled,
                baseUrl: saved.baseUrl || merged.baseUrl,
                model: saved.model || merged.model,
              };

        if (String(get().boundUserId ?? '') === String(targetUser ?? '')) {
          saveLocalAiConfig(nextLocalConfig, targetUser);
          set({
            config: nextLocalConfig,
            cloudSettings: saved,
            isSavingSettings: false,
          });
        }
        return saved;
      } catch (err) {
        const msg = err instanceof Error ? err.message : '保存云端 AI 设置失败';
        if (String(get().boundUserId ?? '') === String(targetUser ?? '')) {
          set({ config: prevConfig, isSavingSettings: false, error: msg });
        }
        throw err;
      }
    },

    clearCloudSettings: async () => {
      ensureHydrated();
      const targetUser = get().boundUserId;
      set({ isSavingSettings: true, error: null });
      try {
        await aiApi.deleteSettings();
        if (String(get().boundUserId ?? '') === String(targetUser ?? '')) {
          set((state) => {
            const config = { ...state.config, syncEnabled: false };
            saveLocalAiConfig(config, state.boundUserId);
            return { cloudSettings: null, config, isSavingSettings: false };
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '清除云端 AI 设置失败';
        if (String(get().boundUserId ?? '') === String(targetUser ?? '')) {
          set({ isSavingSettings: false, error: msg });
        }
        throw err;
      }
    },

    resetOnLogout: (options) => {
      if (activeAbortController) {
        activeAbortController.abort();
        activeAbortController = null;
      }

      const prevState = get();
      const outgoingBound = prevState.boundUserId ?? readPersistedBoundUserId();
      if (outgoingBound !== null) {
        const shouldPurge =
          Boolean(options?.purgeAccountData) ||
          (isChromeExtension() && getAuthStorageMode() === 'session');
        if (shouldPurge) {
          clearAccountScopedAiData(outgoingBound);
        } else {
          // Wipe unmanaged local plaintext apiKey and disable cloud sync flag for the outgoing account cache on logout
          clearAccountScopedSessionAiKey(outgoingBound);
          const outgoingConfig = prevState.isHydrated
            ? prevState.config
            : loadLocalAiConfig(outgoingBound);
          const scrubbedAccountConfig: LocalAiConfig = {
            ...outgoingConfig,
            syncEnabled: false,
            apiKey: '',
          };
          saveLocalAiConfig(scrubbedAccountConfig, outgoingBound);
        }
      }

      // Switch back to a clean guest namespace: fresh empty session and zero leaked apiKey in memory or guest storage
      clearAccountScopedSessionAiKey(null);
      const freshGuestSession = createEmptySession();
      const cleanGuestConfig: LocalAiConfig = {
        ...DEFAULT_AI_CONFIG,
        syncEnabled: false,
        apiKey: '',
      };
      saveLocalAiConfig(cleanGuestConfig, null);
      saveLocalSessions([freshGuestSession], null);

      set({
        boundUserId: null,
        isHydrated: true,
        sessions: [freshGuestSession],
        activeSessionId: freshGuestSession.id,
        config: cleanGuestConfig,
        cloudSettings: null,
        isStreaming: false,
        isSavingSettings: false,
        error: null,
      });
    },
  };
});

/**
 * Lazy-hydrating wrapper over the Zustand AI store hook:
 * - Importing this module never synchronously reads or JSON.parses localStorage chat sessions.
 * - First React component subscription (`useAiStore(selector)`) or any store action lazily hydrates
 *   local sessions & config on demand.
 */
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const identityAiSelector = (state: AiStoreState): AiStoreState => state;

function useAiStoreHook(): AiStoreState;
function useAiStoreHook<T>(selector: (state: AiStoreState) => T): T;
function useAiStoreHook<T>(selector?: (state: AiStoreState) => T): T | AiStoreState {
  useIsomorphicLayoutEffect(() => {
    if (!useAiStoreBase.getState().isHydrated) {
      useAiStoreBase.getState().hydrateFromStorage();
    }
  }, []);
  const effectiveSelector = (selector ?? identityAiSelector) as (state: AiStoreState) => T;
  return useAiStoreBase(effectiveSelector);
}

export const useAiStore = Object.assign(useAiStoreHook, useAiStoreBase);

registerAiStoreInstance(useAiStore);
