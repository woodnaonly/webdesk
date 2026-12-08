import type React from 'react';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import type { SearchEngine } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { getFallbackColor, getFallbackIconText } from '@/utils/layout';
import { sanitizeHttpUrl } from '@/utils/urlSafety';

export const EngineIcon: React.FC<{ engine: SearchEngine; size?: number }> = ({
  engine,
  size = 18,
}) => {
  const iconSrc = sanitizeHttpUrl(resolveAssetUrl(engine.icon), true);
  const [imgState, setImgState] = useState<{ src: string; failed: boolean; loaded: boolean }>({
    src: iconSrc,
    failed: false,
    loaded: false,
  });

  const failed = imgState.src === iconSrc && imgState.failed;
  const loaded = imgState.src === iconSrc && imgState.loaded;
  const showImg = Boolean(iconSrc) && !failed && loaded;

  return (
    <span
      className="relative flex shrink-0 items-center justify-center overflow-hidden rounded-[4px] text-[10px] font-bold text-white"
      style={{
        width: size,
        height: size,
        backgroundColor: showImg ? 'transparent' : getFallbackColor(engine.id || engine.name),
      }}
    >
      {!showImg && <span>{getFallbackIconText(engine.name).slice(0, 1)}</span>}
      {iconSrc && !failed && (
        <img
          src={iconSrc}
          alt={engine.name}
          width={size}
          height={size}
          onLoad={(e) => {
            if (e.currentTarget.naturalWidth > 0) {
              setImgState({ src: iconSrc, failed: false, loaded: true });
            } else {
              setImgState({ src: iconSrc, failed: true, loaded: false });
            }
          }}
          onError={() => setImgState({ src: iconSrc, failed: true, loaded: false })}
          className={`shrink-0 rounded-[4px] object-contain ${
            showImg ? 'opacity-100' : 'pointer-events-none absolute opacity-0'
          }`}
          style={{ width: size, height: size }}
        />
      )}
    </span>
  );
};

export interface EngineSwitcherDropdownProps {
  enabledEngines: SearchEngine[];
  activeEngineId?: string;
  onSelectEngine: (engineId: string) => void;
  onOpenManageModal: () => void;
}

export const EngineSwitcherDropdown: React.FC<EngineSwitcherDropdownProps> = ({
  enabledEngines,
  activeEngineId,
  onSelectEngine,
  onOpenManageModal,
}) => (
  <div className="glass-suggest animate-modal-in absolute top-[calc(100%+10px)] left-0 w-full rounded-[20px] p-3">
    <div className="mb-2 flex items-center justify-between px-2">
      <span className="text-xs font-medium text-slate-600 dark:text-zinc-300">
        切换搜索引擎（Tab / Shift+Tab 双向轮换）
      </span>
      <button
        type="button"
        onClick={onOpenManageModal}
        className="flex items-center gap-1 rounded-full bg-[#1890ff]/12 px-2.5 py-1 text-xs font-medium text-[#1890ff] transition-colors hover:bg-[#1890ff] hover:text-white"
      >
        <Plus className="h-3.5 w-3.5" />
        <span>添加 / 管理</span>
      </button>
    </div>
    <div className="grid grid-cols-2 gap-1.5 min-[420px]:grid-cols-3 sm:grid-cols-4">
      {enabledEngines.map((engine) => {
        const isSelected = engine.id === activeEngineId;
        return (
          <button
            key={engine.id}
            type="button"
            onClick={() => onSelectEngine(engine.id)}
            className={`flex items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] font-medium transition-all ${
              isSelected
                ? 'bg-[#1890ff] text-white shadow-sm'
                : 'text-slate-800 hover:bg-white/55 dark:text-zinc-100 dark:hover:bg-white/12'
            }`}
          >
            <EngineIcon engine={engine} size={18} />
            <span className="truncate">{engine.name}</span>
          </button>
        );
      })}
      <button
        type="button"
        onClick={onOpenManageModal}
        className="flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-400/50 px-2.5 py-2 text-[13px] font-medium text-slate-600 transition-colors hover:border-[#1890ff] hover:text-[#1890ff] dark:border-white/20 dark:text-zinc-300"
      >
        <Plus className="h-4 w-4" />
        <span>添加</span>
      </button>
    </div>
  </div>
);
