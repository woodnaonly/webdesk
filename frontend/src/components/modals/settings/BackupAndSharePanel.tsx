import type React from 'react';
import { useState } from 'react';
import { useDesktopStore } from '@/store/useDesktopStore';
import { isChromeExtension } from '@/utils/extensionBridge';
import { CloudAndLocalBackupSection } from './backup/CloudAndLocalBackupSection';
import { ServerConfigSection } from './backup/ServerConfigSection';
import { ShareAndPresetsSection } from './backup/ShareAndPresetsSection';

export interface BackupAndSharePanelProps {
  onClose: () => void;
}

export const BackupAndSharePanel: React.FC<BackupAndSharePanelProps> = ({ onClose }) => {
  const showAdvanced = useDesktopStore((s) => Boolean(s.settings.layout.showAdvancedSettings));
  const inExtension = isChromeExtension();

  const [backupMessage, setBackupMessage] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  return (
    <div className="space-y-5">
      {backupMessage && (
        <div
          className={`px-3.5 py-2.5 rounded-xl text-xs font-medium flex items-center justify-between gap-2 ${
            backupMessage.type === 'ok'
              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
              : 'bg-red-500/15 text-red-700 dark:text-red-300 border border-red-500/25'
          }`}
        >
          <span>{backupMessage.text}</span>
          <button
            type="button"
            onClick={() => setBackupMessage(null)}
            className="text-[11px] opacity-75 hover:opacity-100 cursor-pointer"
          >
            关闭
          </button>
        </div>
      )}

      <ShareAndPresetsSection
        inExtension={inExtension}
        onClose={onClose}
        onNotify={setBackupMessage}
      />

      <CloudAndLocalBackupSection onNotify={setBackupMessage} />

      {(inExtension || showAdvanced) && <ServerConfigSection inExtension={inExtension} />}
    </div>
  );
};
