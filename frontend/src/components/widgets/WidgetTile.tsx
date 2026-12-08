import React, { useEffect, useState } from 'react';
import { Clock as ClockIcon, Send, Sparkles } from 'lucide-react';
import { useAiStore } from '@/store/useAiStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem } from '@/types';
import { formatClockTime, formatMonthDay, formatWeekday } from '@/utils/lunar';
import { WidgetErrorBoundary } from '@/components/ErrorBoundary';
import { NotesWidget } from './NotesWidget';
import { PomodoroWidget } from './PomodoroWidget';
import { QuickTranslateWidget } from './QuickTranslateWidget';
import { TodoWidget } from './TodoWidget';
import { WeatherWidget } from './WeatherWidget';

export interface WidgetTileProps {
  item: DesktopItem;
  width: number;
  height: number;
}

const stopPointer = (e: React.PointerEvent) => {
  e.stopPropagation();
};

/** Built-in AI quick-ask card for preset `widgetType === 'ai'` tiles */
const AiQuickCard: React.FC<{ item: DesktopItem }> = ({ item }) => {
  const openModal = useModalStore((s) => s.openModal);
  const sendMessage = useAiStore((s) => s.sendMessage);
  const model = useAiStore((s) => s.config.model);
  const [prompt, setPrompt] = useState('');

  const handleAsk = (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = prompt.trim();
    openModal('aiChat');
    if (trimmed) {
      setPrompt('');
      void sendMessage(trimmed);
    }
  };

  if (item.size === '1x1') {
    return (
      <button
        type="button"
        onPointerDown={stopPointer}
        onClick={() => openModal('aiChat')}
        className="w-full h-full flex flex-col items-center justify-center gap-0.5 bg-gradient-to-br from-indigo-500/85 via-violet-600/82 to-purple-700/85 text-white hover:brightness-110 transition cursor-pointer p-1"
        title="打开 AI 助手"
      >
        <Sparkles className="w-6 h-6 drop-shadow-sm" />
        <span className="text-[10px] font-medium">AI 助手</span>
      </button>
    );
  }

  if (item.size === '2x1') {
    return (
      <div className="w-full h-full flex flex-col justify-between px-2.5 py-2 bg-gradient-to-br from-indigo-600/80 via-violet-700/78 to-slate-900/85 text-white select-none">
        <button
          type="button"
          onPointerDown={stopPointer}
          onClick={() => openModal('aiChat')}
          className="flex items-center justify-between text-[11px] font-semibold cursor-pointer"
        >
          <span className="flex items-center gap-1">
            <Sparkles className="w-3.5 h-3.5 text-violet-200" />
            AI 助手
          </span>
          <span className="text-[9px] text-white/65 truncate max-w-[72px]">{model}</span>
        </button>
        <form onSubmit={handleAsk} onPointerDown={stopPointer} className="flex items-center gap-1">
          <input
            type="text"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="问点什么..."
            className="flex-1 min-w-0 bg-white/12 border border-white/15 rounded-md px-2 py-0.5 text-[11px] text-white placeholder:text-white/50 focus:outline-none focus:border-violet-300"
          />
          <button
            type="submit"
            className="p-1 rounded-md bg-violet-500 hover:bg-violet-400 cursor-pointer shrink-0"
            aria-label="提问"
          >
            <Send className="w-3 h-3" />
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="w-full h-full flex flex-col justify-between p-2.5 bg-gradient-to-br from-indigo-600/82 via-violet-700/78 to-slate-900/88 text-white select-none">
      <div className="flex items-center justify-between gap-1">
        <div className="flex items-center gap-1.5 min-w-0">
          <Sparkles className="w-4 h-4 text-violet-200 shrink-0" />
          <span className="text-xs font-semibold truncate">AI 快捷助手</span>
        </div>
        <button
          type="button"
          onPointerDown={stopPointer}
          onClick={() => openModal('aiChat')}
          className="text-[10px] px-1.5 py-0.5 rounded-md bg-white/15 hover:bg-white/25 transition cursor-pointer shrink-0"
        >
          展开
        </button>
      </div>

      <div className="text-[11px] text-white/80 leading-relaxed line-clamp-2 my-1">
        支持 OpenAI / DeepSeek / 本地 Ollama 流式对话，随时提问。
      </div>

      <form onSubmit={handleAsk} onPointerDown={stopPointer} className="flex items-center gap-1">
        <input
          type="text"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="输入问题，回车对话..."
          className="flex-1 min-w-0 bg-white/12 border border-white/18 rounded-lg px-2 py-1 text-[11px] text-white placeholder:text-white/50 focus:outline-none focus:border-violet-300"
        />
        <button
          type="submit"
          className="p-1.5 rounded-lg bg-violet-500 hover:bg-violet-400 text-white transition cursor-pointer shrink-0"
          aria-label="发送给 AI"
        >
          <Send className="w-3 h-3" />
        </button>
      </form>
    </div>
  );
};

/** Built-in mini live clock widget for `widgetType === 'clock'` */
const MiniClockCard: React.FC<{ item: DesktopItem }> = ({ item }) => {
  const showSeconds = item.size === '2x2' || item.size === '4x2';
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    let timerId: number | null = null;

    const clearTimer = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };

    const scheduleNext = () => {
      clearTimer();
      if (typeof document !== 'undefined' && document.hidden) {
        return;
      }
      const current = new Date();
      setNow(current);
      const delayMs = showSeconds
        ? 1000 - (current.getTime() % 1000) + 10
        : (60 - current.getSeconds()) * 1000 - current.getMilliseconds() + 20;
      timerId = window.setTimeout(scheduleNext, Math.max(200, delayMs));
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        clearTimer();
      } else {
        scheduleNext();
      }
    };

    scheduleNext();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      clearTimer();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [showSeconds]);

  const { time } = formatClockTime(now, true, showSeconds);
  const dateStr = `${formatMonthDay(now)} ${formatWeekday(now)}`;

  return (
    <div className="w-full h-full flex flex-col items-center justify-center bg-slate-900/62 text-white p-2 select-none">
      {item.size !== '1x1' && <ClockIcon className="w-3.5 h-3.5 text-sky-300 mb-0.5" />}
      <div
        className={`font-bold clock-tabular leading-none ${
          item.size === '1x1' ? 'text-sm' : item.size === '4x2' ? 'text-3xl' : 'text-xl'
        }`}
      >
        {time}
      </div>
      {item.size !== '1x1' && (
        <div className="text-[10px] text-white/75 mt-1 truncate max-w-full">{dateStr}</div>
      )}
    </div>
  );
};

export const WidgetTile: React.FC<WidgetTileProps> = ({ item, width, height }) => {
  const borderRadius = useDesktopStore((s) => s.settings.icon.borderRadius);
  const opacity = useDesktopStore((s) => s.settings.icon.opacity);

  const renderContent = () => {
    switch (item.widgetType) {
      case 'todo':
        return <TodoWidget item={item} width={width} height={height} />;
      case 'notes':
        return <NotesWidget item={item} width={width} height={height} />;
      case 'weather':
        return <WeatherWidget item={item} width={width} height={height} />;
      case 'pomodoro':
        return <PomodoroWidget item={item} width={width} height={height} />;
      case 'translate':
        return <QuickTranslateWidget item={item} width={width} height={height} />;
      case 'ai':
        return <AiQuickCard item={item} />;
      case 'clock':
        return <MiniClockCard item={item} />;
      default:
        return (
          <div className="w-full h-full flex items-center justify-center bg-slate-900/55 text-white/80 text-xs p-2">
            {item.name}
          </div>
        );
    }
  };

  return (
    <div
      className="glass-widget relative overflow-hidden transition-shadow duration-200 hover:shadow-[0_12px_30px_rgba(0,0,0,0.28)]"
      style={{
        width,
        height,
        borderRadius,
        opacity,
      }}
    >
      <WidgetErrorBoundary
        widgetId={item.id}
        widgetName={item.name}
        compact={item.size === '1x1'}
      >
        {renderContent()}
      </WidgetErrorBoundary>
    </div>
  );
};
