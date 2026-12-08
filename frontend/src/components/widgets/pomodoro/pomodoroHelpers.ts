import type { PomodoroMode } from '@/utils/pomodoroSync';

export interface ModeMeta {
  label: string;
  shortLabel: string;
  strokeColor: string;
  pillBg: string;
  gradient: string;
}

export const MODE_META: Record<PomodoroMode, ModeMeta> = {
  focus: {
    label: '专注中',
    shortLabel: '专注',
    strokeColor: '#fb7185',
    pillBg: 'bg-rose-500 text-white',
    gradient: 'from-rose-600/75 via-red-700/72 to-slate-900/82',
  },
  shortBreak: {
    label: '短休息',
    shortLabel: '短休',
    strokeColor: '#34d399',
    pillBg: 'bg-emerald-500 text-white',
    gradient: 'from-emerald-600/75 via-teal-700/72 to-slate-900/82',
  },
  longBreak: {
    label: '长休息',
    shortLabel: '长休',
    strokeColor: '#38bdf8',
    pillBg: 'bg-sky-500 text-white',
    gradient: 'from-sky-600/75 via-blue-700/72 to-slate-900/82',
  },
};

/** WebAudio C5-E5-G5-C6 arpeggio completion chime synthesizer */
export function playCompletionChime(): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.13);
      gain.gain.setValueAtTime(0.001, now + idx * 0.13);
      gain.gain.exponentialRampToValueAtTime(0.15, now + idx * 0.13 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.13 + 0.58);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.13);
      osc.stop(now + idx * 0.13 + 0.62);
    });

    setTimeout(() => {
      void ctx.close();
    }, 1300);
  } catch {
    // Ignore audio autoplay policy errors
  }
}

export function formatSeconds(totalSec: number): string {
  const safe = Math.max(0, Math.ceil(totalSec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export interface PomodoroHistoryStats {
  todayCount: number;
  weekCount: number;
  monthCount: number;
  recent7Days: Array<{ key: string; label: string; count: number }>;
}

export function computeHistoryStats(
  dailyHistory: Record<string, number> | undefined,
): PomodoroHistoryStats {
  const map = dailyHistory ?? {};
  const now = new Date();
  const todayKey = formatDateKey(now);
  const monthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-`;

  const todayCount = Math.max(0, Math.round(map[todayKey] ?? 0));

  let weekCount = 0;
  const recent7Days: Array<{ key: string; label: string; count: number }> = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const key = formatDateKey(d);
    const count = Math.max(0, Math.round(map[key] ?? 0));
    weekCount += count;
    recent7Days.push({
      key,
      label: offset === 0 ? '今' : `${d.getDate()}日`,
      count,
    });
  }

  let monthCount = 0;
  for (const [k, v] of Object.entries(map)) {
    if (k.startsWith(monthPrefix) && typeof v === 'number' && Number.isFinite(v)) {
      monthCount += Math.max(0, Math.round(v));
    }
  }

  return { todayCount, weekCount, monthCount, recent7Days };
}
