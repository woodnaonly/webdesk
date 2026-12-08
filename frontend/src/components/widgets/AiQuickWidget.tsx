import React, { useState } from 'react';
import { Send, Sparkles } from 'lucide-react';
import { useAiStore } from '@/store/useAiStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem } from '@/types';

export interface AiQuickWidgetProps {
  item: DesktopItem;
  width: number;
  height: number;
}

const stopPointer = (e: React.PointerEvent) => {
  e.stopPropagation();
};

export const AiQuickWidget: React.FC<AiQuickWidgetProps> = ({ item }) => {
  const openModal = useModalStore((s) => s.openModal);
  const sendMessage = useAiStore((s) => s.sendMessage);
  const model = useAiStore((s) => s.config.model);
  const [prompt, setPrompt] = useState('');

  const cardTitle =
    typeof item.config?.title === 'string' && item.config.title.trim()
      ? item.config.title.trim()
      : 'AI 快捷助手';
  const inputPlaceholder =
    typeof item.config?.placeholder === 'string' && item.config.placeholder.trim()
      ? item.config.placeholder.trim()
      : '输入问题，回车对话...';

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
        title={`打开 ${cardTitle}`}
      >
        <Sparkles className="w-6 h-6 drop-shadow-sm" />
        <span className="text-[10px] font-medium truncate max-w-full">AI 助手</span>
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
          <span className="flex items-center gap-1 min-w-0">
            <Sparkles className="w-3.5 h-3.5 text-violet-200 shrink-0" />
            <span className="truncate">{cardTitle}</span>
          </span>
          <span className="text-[9px] text-white/65 truncate max-w-[72px] shrink-0">{model}</span>
        </button>
        <form onSubmit={handleAsk} onPointerDown={stopPointer} className="flex items-center gap-1">
          <input
            type="text"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={inputPlaceholder}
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

  if (item.size === '1x2') {
    return (
      <div className="w-full h-full flex flex-col items-center justify-between p-2 bg-gradient-to-b from-indigo-600/82 via-violet-700/78 to-slate-900/88 text-white select-none">
        <Sparkles className="w-5 h-5 text-violet-200" />
        <div className="text-center">
          <div className="text-[11px] font-semibold leading-tight">{cardTitle}</div>
          <div className="text-[9px] text-white/65 truncate max-w-full mt-0.5">{model}</div>
        </div>
        <button
          type="button"
          onPointerDown={stopPointer}
          onClick={() => openModal('aiChat')}
          className="w-full py-1 rounded-lg bg-violet-500 hover:bg-violet-400 text-[10px] font-medium transition cursor-pointer"
        >
          开启对话
        </button>
      </div>
    );
  }

  return (
    <div className="w-full h-full flex flex-col justify-between p-2.5 bg-gradient-to-br from-indigo-600/82 via-violet-700/78 to-slate-900/88 text-white select-none">
      <div className="flex items-center justify-between gap-1">
        <div className="flex items-center gap-1.5 min-w-0">
          <Sparkles className="w-4 h-4 text-violet-200 shrink-0" />
          <span className="text-xs font-semibold truncate">{cardTitle}</span>
        </div>
        <button
          type="button"
          onPointerDown={stopPointer}
          onClick={() => openModal('aiChat')}
          className="text-[10px] px-1.5 py-0.5 rounded-md bg-white/15 hover:bg-white/25 transition cursor-pointer shrink-0"
        >
          展开对话
        </button>
      </div>

      <div className="text-[11px] text-white/80 leading-relaxed line-clamp-2 my-1">
        支持 OpenAI / DeepSeek / 本地 Ollama 流式对话，随时提问（当前模型：{model}）。
      </div>

      <form onSubmit={handleAsk} onPointerDown={stopPointer} className="flex items-center gap-1">
        <input
          type="text"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={inputPlaceholder}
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

export default AiQuickWidget;
