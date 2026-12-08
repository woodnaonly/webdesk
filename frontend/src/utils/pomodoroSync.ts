import { createId } from './layout.ts';

export const POMODORO_RUNTIME_STORAGE_KEY = 'webdesk_pomodoro_runtime_v1';
export const ACTIVE_TAB_STORAGE_KEY = 'webdesk_active_tab_id';
export const POMODORO_CHANNEL_NAME = 'webdesk_pomodoro_ch';

const ACTIVE_TAB_HEARTBEAT_KEY = 'webdesk_active_tab_heartbeat_v1';
const HEARTBEAT_INTERVAL_MS = 4000;
const HEARTBEAT_STALE_MS = 9000;
const FAILOVER_CLAIM_DELAY_MS = 400;

export type PomodoroMode = 'focus' | 'shortBreak' | 'longBreak';

export interface PomodoroRuntimeState {
  mode: PomodoroMode;
  isRunning: boolean;
  endTimestamp: number | null;
  pausedRemainingSec: number;
  /** Dedup token ensuring an elapsed `endTimestamp` only fires completion once across all tabs */
  lastCompletedEndTs?: number | null;
  updatedAt: number;
  updatedByTabId: string;
}

export interface PomodoroBroadcastMessage {
  type: 'state' | 'complete' | 'leader';
  tabId: string;
  state?: PomodoroRuntimeState;
  completedMode?: PomodoroMode;
  completedEndTs?: number;
}

export const TAB_ID: string = createId('tab');

let sharedChannel: BroadcastChannel | null = null;
let activeTabListenersInitialized = false;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

function getChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (!sharedChannel) {
    try {
      sharedChannel = new BroadcastChannel(POMODORO_CHANNEL_NAME);
    } catch {
      sharedChannel = null;
    }
  }
  return sharedChannel;
}

function writeHeartbeatNow(): void {
  if (typeof window === 'undefined') return;
  try {
    if (window.localStorage.getItem(ACTIVE_TAB_STORAGE_KEY) === TAB_ID) {
      window.localStorage.setItem(ACTIVE_TAB_HEARTBEAT_KEY, String(Date.now()));
    }
  } catch {
    // Ignore storage errors
  }
}

/**
 * Claim active Pomodoro leader tab ownership in `localStorage['webdesk_active_tab_id']`.
 */
export function claimActivePomodoroTab(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, TAB_ID);
    window.localStorage.setItem(ACTIVE_TAB_HEARTBEAT_KEY, String(Date.now()));
    getChannel()?.postMessage({
      type: 'leader',
      tabId: TAB_ID,
    } satisfies PomodoroBroadcastMessage);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Check if current tab is the active leader (or if previous leader's heartbeat is stale).
 */
export function isActivePomodoroTab(allowStaleTakeover = false): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const currentLeader = window.localStorage.getItem(ACTIVE_TAB_STORAGE_KEY);
    if (!currentLeader || currentLeader === TAB_ID) {
      if (!currentLeader) {
        claimActivePomodoroTab();
      }
      return true;
    }
    if (allowStaleTakeover) {
      const rawBeat = Number(window.localStorage.getItem(ACTIVE_TAB_HEARTBEAT_KEY) || '0');
      if (!Number.isFinite(rawBeat) || Date.now() - rawBeat > HEARTBEAT_STALE_MS) {
        claimActivePomodoroTab();
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

function ensureTabElectionLifecycle(): void {
  if (activeTabListenersInitialized || typeof window === 'undefined') return;
  activeTabListenersInitialized = true;

  if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
    claimActivePomodoroTab();
  } else if (!window.localStorage.getItem(ACTIVE_TAB_STORAGE_KEY)) {
    claimActivePomodoroTab();
  }

  const onVisibleOrFocus = () => {
    if (typeof document === 'undefined' || document.visibilityState === 'visible') {
      claimActivePomodoroTab();
    }
  };

  window.addEventListener('focus', onVisibleOrFocus);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibleOrFocus);
  }

  heartbeatTimer = setInterval(() => {
    writeHeartbeatNow();
  }, HEARTBEAT_INTERVAL_MS);

  window.addEventListener('pagehide', () => {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    try {
      if (window.localStorage.getItem(ACTIVE_TAB_STORAGE_KEY) === TAB_ID) {
        window.localStorage.removeItem(ACTIVE_TAB_STORAGE_KEY);
      }
    } catch {
      // Ignore
    }
  });
}

function isValidMode(mode: unknown): mode is PomodoroMode {
  return mode === 'focus' || mode === 'shortBreak' || mode === 'longBreak';
}

export function createDefaultPomodoroRuntime(focusMinutes = 25): PomodoroRuntimeState {
  const safeSec = Math.max(60, Math.round(focusMinutes) * 60);
  return {
    mode: 'focus',
    isRunning: false,
    endTimestamp: null,
    pausedRemainingSec: safeSec,
    lastCompletedEndTs: null,
    updatedAt: Date.now(),
    updatedByTabId: TAB_ID,
  };
}

export function readPomodoroRuntime(defaultFocusMinutes = 25): PomodoroRuntimeState {
  if (typeof window === 'undefined') {
    return createDefaultPomodoroRuntime(defaultFocusMinutes);
  }
  try {
    const raw = window.localStorage.getItem(POMODORO_RUNTIME_STORAGE_KEY);
    if (!raw) return createDefaultPomodoroRuntime(defaultFocusMinutes);
    const parsed = JSON.parse(raw) as Partial<PomodoroRuntimeState>;
    if (!parsed || typeof parsed !== 'object' || !isValidMode(parsed.mode)) {
      return createDefaultPomodoroRuntime(defaultFocusMinutes);
    }

    const isRunning = Boolean(parsed.isRunning);
    const endTimestamp =
      typeof parsed.endTimestamp === 'number' && Number.isFinite(parsed.endTimestamp)
        ? parsed.endTimestamp
        : null;
    const pausedRemainingSec =
      typeof parsed.pausedRemainingSec === 'number' && Number.isFinite(parsed.pausedRemainingSec)
        ? Math.max(0, Math.round(parsed.pausedRemainingSec))
        : Math.max(60, Math.round(defaultFocusMinutes) * 60);

    return {
      mode: parsed.mode,
      isRunning: isRunning && endTimestamp !== null,
      endTimestamp: isRunning ? endTimestamp : null,
      pausedRemainingSec,
      lastCompletedEndTs:
        typeof parsed.lastCompletedEndTs === 'number' ? parsed.lastCompletedEndTs : null,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      updatedByTabId:
        typeof parsed.updatedByTabId === 'string' ? parsed.updatedByTabId : TAB_ID,
    };
  } catch {
    return createDefaultPomodoroRuntime(defaultFocusMinutes);
  }
}

export function writePomodoroRuntime(
  state: PomodoroRuntimeState,
  broadcast = true,
): PomodoroRuntimeState {
  const normalized: PomodoroRuntimeState = {
    ...state,
    updatedAt: Date.now(),
    updatedByTabId: TAB_ID,
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(POMODORO_RUNTIME_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore storage write errors
    }
  }
  if (broadcast) {
    try {
      getChannel()?.postMessage({
        type: 'state',
        tabId: TAB_ID,
        state: normalized,
      } satisfies PomodoroBroadcastMessage);
    } catch {
      // Ignore broadcast errors
    }
  }
  return normalized;
}

/**
 * Drift-free remaining seconds calculation derived purely from `endTimestamp - now`.
 */
export function getPomodoroRemainingSeconds(
  state: PomodoroRuntimeState,
  nowMs = Date.now(),
): number {
  if (state.isRunning && state.endTimestamp !== null) {
    return Math.max(0, Math.ceil((state.endTimestamp - nowMs) / 1000));
  }
  return Math.max(0, Math.round(state.pausedRemainingSec));
}

export function startPomodoroRuntime(
  fallbackDurationSec = 25 * 60,
  modeOverride?: PomodoroMode,
): PomodoroRuntimeState {
  ensureTabElectionLifecycle();
  claimActivePomodoroTab();
  const current = readPomodoroRuntime(Math.round(fallbackDurationSec / 60));
  const mode = modeOverride ?? current.mode;
  const baseRemaining =
    modeOverride && modeOverride !== current.mode
      ? fallbackDurationSec
      : current.pausedRemainingSec > 0
        ? current.pausedRemainingSec
        : fallbackDurationSec;
  const now = Date.now();
  return writePomodoroRuntime({
    mode,
    isRunning: true,
    endTimestamp: now + Math.max(1, Math.round(baseRemaining)) * 1000,
    pausedRemainingSec: Math.max(1, Math.round(baseRemaining)),
    lastCompletedEndTs: current.lastCompletedEndTs ?? null,
    updatedAt: now,
    updatedByTabId: TAB_ID,
  });
}

export function pausePomodoroRuntime(defaultFocusMinutes = 25): PomodoroRuntimeState {
  ensureTabElectionLifecycle();
  claimActivePomodoroTab();
  const current = readPomodoroRuntime(defaultFocusMinutes);
  const remaining = getPomodoroRemainingSeconds(current);
  return writePomodoroRuntime({
    ...current,
    isRunning: false,
    endTimestamp: null,
    pausedRemainingSec: remaining,
  });
}

export function resetPomodoroRuntime(
  mode: PomodoroMode,
  durationSec: number,
): PomodoroRuntimeState {
  ensureTabElectionLifecycle();
  claimActivePomodoroTab();
  const current = readPomodoroRuntime();
  return writePomodoroRuntime({
    mode,
    isRunning: false,
    endTimestamp: null,
    pausedRemainingSec: Math.max(1, Math.round(durationSec)),
    lastCompletedEndTs: current.lastCompletedEndTs ?? null,
    updatedAt: Date.now(),
    updatedByTabId: TAB_ID,
  });
}

export interface PomodoroSyncSubscriptionOptions {
  defaultFocusMinutes?: number;
  /** Fired whenever runtime state changes locally or from another tab */
  onStateChange: (state: PomodoroRuntimeState) => void;
  /**
   * Determine next mode & duration when a running timer hits 0.
   * Defaults to resetting the completed mode to `pausedRemainingSec: 0, isRunning: false`.
   */
  resolveNextOnComplete?: (completedMode: PomodoroMode) => {
    nextMode: PomodoroMode;
    nextDurationSec: number;
  };
  /**
   * Invoked ONLY in the single elected active leader tab when a timer finishes!
   * Use this to ring audio bell, show notification, and call `recordPomodoroCompletion()`.
   */
  onLeaderComplete?: (completedMode: PomodoroMode, nextState: PomodoroRuntimeState) => void;
}

/**
 * Subscribe to cross-tab synchronized Pomodoro state (`localStorage` + `BroadcastChannel`)
 * with drift-free completion checking and single-active-tab bell/accounting guarantee.
 */
export function subscribePomodoroSync(options: PomodoroSyncSubscriptionOptions): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }

  ensureTabElectionLifecycle();
  const defaultFocus = options.defaultFocusMinutes ?? 25;
  let handledEndTs: number | null = null;
  let completionTimer: ReturnType<typeof setTimeout> | null = null;

  const clearCompletionTimer = () => {
    if (completionTimer !== null) {
      clearTimeout(completionTimer);
      completionTimer = null;
    }
  };

  const tryFinalizeElapsedTimer = (expectedEndTs: number) => {
    const latest = readPomodoroRuntime(defaultFocus);
    if (
      !latest.isRunning ||
      latest.endTimestamp !== expectedEndTs ||
      latest.lastCompletedEndTs === expectedEndTs ||
      handledEndTs === expectedEndTs
    ) {
      return;
    }
    if (Date.now() < expectedEndTs) {
      scheduleCompletionWatch(latest);
      return;
    }

    const isLeader = isActivePomodoroTab(true);
    if (!isLeader) {
      // Wait briefly in case the active leader tab was abruptly closed without pagehide
      if (Date.now() - expectedEndTs < FAILOVER_CLAIM_DELAY_MS) {
        clearCompletionTimer();
        completionTimer = setTimeout(
          () => tryFinalizeElapsedTimer(expectedEndTs),
          FAILOVER_CLAIM_DELAY_MS,
        );
        return;
      }
      claimActivePomodoroTab();
    }

    // Re-read storage immediately before writing to prevent narrow race across tabs
    const doubleCheck = readPomodoroRuntime(defaultFocus);
    if (!doubleCheck.isRunning || doubleCheck.lastCompletedEndTs === expectedEndTs) {
      options.onStateChange(doubleCheck);
      return;
    }

    handledEndTs = expectedEndTs;
    const completedMode = doubleCheck.mode;
    const nextSpec = options.resolveNextOnComplete?.(completedMode) ?? {
      nextMode: completedMode === 'focus' ? 'shortBreak' : 'focus',
      nextDurationSec: completedMode === 'focus' ? 5 * 60 : defaultFocus * 60,
    };

    const nextState = writePomodoroRuntime(
      {
        mode: nextSpec.nextMode,
        isRunning: false,
        endTimestamp: null,
        pausedRemainingSec: Math.max(1, Math.round(nextSpec.nextDurationSec)),
        lastCompletedEndTs: expectedEndTs,
        updatedAt: Date.now(),
        updatedByTabId: TAB_ID,
      },
      true,
    );

    try {
      getChannel()?.postMessage({
        type: 'complete',
        tabId: TAB_ID,
        state: nextState,
        completedMode,
        completedEndTs: expectedEndTs,
      } satisfies PomodoroBroadcastMessage);
    } catch {
      // Ignore
    }

    options.onStateChange(nextState);
    options.onLeaderComplete?.(completedMode, nextState);
  };

  function scheduleCompletionWatch(state: PomodoroRuntimeState): void {
    clearCompletionTimer();
    if (!state.isRunning || state.endTimestamp === null) return;

    const targetEndTs = state.endTimestamp;
    const isLeader = isActivePomodoroTab(false);
    const delayMs = Math.max(
      0,
      targetEndTs - Date.now() + (isLeader ? 15 : FAILOVER_CLAIM_DELAY_MS),
    );
    completionTimer = setTimeout(() => {
      tryFinalizeElapsedTimer(targetEndTs);
    }, delayMs);
  }

  const syncFromCurrent = (incoming?: PomodoroRuntimeState) => {
    const state = incoming ?? readPomodoroRuntime(defaultFocus);
    options.onStateChange(state);
    scheduleCompletionWatch(state);
  };

  // Initial hydrate & catch up if timer elapsed while all tabs were closed
  syncFromCurrent();

  const onStorage = (e: StorageEvent) => {
    if (e.key === POMODORO_RUNTIME_STORAGE_KEY || e.key === ACTIVE_TAB_STORAGE_KEY) {
      syncFromCurrent();
    }
  };

  window.addEventListener('storage', onStorage);

  let localBc: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      localBc = new BroadcastChannel(POMODORO_CHANNEL_NAME);
      localBc.onmessage = (event: MessageEvent<PomodoroBroadcastMessage>) => {
        const msg = event.data;
        if (!msg || msg.tabId === TAB_ID) return;
        if (msg.completedEndTs) {
          handledEndTs = msg.completedEndTs;
        }
        syncFromCurrent(msg.state);
      };
    } catch {
      localBc = null;
    }
  }

  return () => {
    clearCompletionTimer();
    window.removeEventListener('storage', onStorage);
    localBc?.close();
  };
}
