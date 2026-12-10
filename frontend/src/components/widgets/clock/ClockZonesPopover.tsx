import type React from 'react';
import { Globe2, Settings, X } from 'lucide-react';
import { ActionPopover } from '@/components/widgets/ActionPopover';
import { useI18n } from '@/i18n';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import { MAX_CLOCK_ZONES } from '@/types';
import { ClockZonesEditor } from './ClockZonesEditor';

export interface ClockZonesPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorEl: HTMLElement | null;
}

export const ClockZonesPopover: React.FC<ClockZonesPopoverProps> = ({
  open,
  onClose,
  anchorEl,
}) => {
  const { t } = useI18n();
  const zoneCount = useDesktopStore((s) =>
    Array.isArray(s.settings.clock.zones) && s.settings.clock.zones.length > 0
      ? s.settings.clock.zones.length
      : 1,
  );
  const openModal = useModalStore((s) => s.openModal);

  return (
    <ActionPopover
      open={open}
      onClose={onClose}
      anchorEl={anchorEl}
      width={440}
      maxHeight={560}
      preferPlacement="bottom-center"
      offset={14}
    >
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/12 bg-white/[0.03] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Globe2 className="w-4 h-4 text-sky-400 shrink-0" />
          <span className="text-sm font-semibold truncate">{t('clock.zones.title')}</span>
          <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-white/10 text-white/75 tabular-nums shrink-0">
            {zoneCount}/{MAX_CLOCK_ZONES}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="mac-traffic-close"
          aria-label={t('common.close')}
        >
          <X className="w-2.5 h-2.5" />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar p-3.5">
        <ClockZonesEditor variant="popover" />
      </div>

      <div className="flex items-center justify-between px-4 py-2.5 border-t border-white/10 bg-black/15 shrink-0">
        <span className="text-[11px] text-white/55 truncate">
          {t('clock.zones.desc', { max: MAX_CLOCK_ZONES })}
        </span>
        <button
          type="button"
          onClick={() => {
            onClose();
            openModal('settings', { settingsTab: 'clock' });
          }}
          className="inline-flex items-center gap-1 rounded-lg bg-white/10 hover:bg-white/18 px-2.5 py-1 text-[11px] font-medium text-white/90 transition cursor-pointer shrink-0 ml-2"
        >
          <Settings className="w-3 h-3" />
          <span>{t('clock.zones.moreSettings')}</span>
        </button>
      </div>
    </ActionPopover>
  );
};
