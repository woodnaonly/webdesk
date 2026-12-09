import type React from 'react';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { useI18n } from '@/i18n';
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
      aria-hidden="true"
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
          alt=""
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
  tabSwitchEngine?: boolean;
  onSelectEngine: (engineId: string) => void;
  onOpenManageModal: () => void;
}

export const EngineSwitcherDropdown: React.FC<EngineSwitcherDropdownProps> = ({
  enabledEngines,
  activeEngineId,
  tabSwitchEngine = false,
  onSelectEngine,
  onOpenManageModal,
}) => {
  const { t } = useI18n();
  const hint = tabSwitchEngine ? t('search.tabHintTab') : t('search.tabHintAlt');

  return (
    <div className="glass-suggest animate-modal-in absolute top-[calc(100%+10px)] left-0 w-full rounded-[20px] p-3.5">
      <div className="mb-2.5 flex items-center justify-between gap-2 px-1">
        <span className="text-xs font-medium text-[var(--search-text-secondary)]">
          {t('search.switchEngineHeader')} ({hint})
        </span>
        <button
          type="button"
          onClick={onOpenManageModal}
          className="flex items-center gap-1 rounded-full border border-[var(--p-c)]/30 bg-[var(--p-c)]/14 px-2.5 py-1 text-xs font-medium text-[var(--p-c)] transition-colors hover:bg-[var(--p-c)] hover:text-white dark:border-[var(--p-c)]/45 dark:bg-[var(--p-c)]/22 dark:text-sky-200 dark:hover:bg-[var(--p-c)] dark:hover:text-white"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>{t('search.manageEngines')}</span>
        </button>
      </div>
      <div className="grid grid-cols-2 gap-2 min-[420px]:grid-cols-3 sm:grid-cols-4">
        {enabledEngines.map((engine) => {
          const isSelected = engine.id === activeEngineId;
          return (
            <button
              key={engine.id}
              type="button"
              onClick={() => onSelectEngine(engine.id)}
              className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 text-left text-[13px] font-medium transition-all ${
                isSelected
                  ? 'border-transparent bg-[var(--p-c)] text-white shadow-sm'
                  : 'border-[var(--search-item-border)] bg-[var(--search-item-bg)] text-[var(--search-text-primary)] hover:border-[var(--p-c)]/45 hover:bg-[var(--search-item-hover)]'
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
          className="flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--search-item-border)] bg-[var(--search-item-bg)]/60 px-2.5 py-2 text-[13px] font-medium text-[var(--search-text-secondary)] transition-colors hover:border-[var(--p-c)] hover:bg-[var(--search-item-hover)] hover:text-[var(--p-c)]"
        >
          <Plus className="h-4 w-4" />
          <span>{t('common.add')}</span>
        </button>
      </div>
    </div>
  );
};
