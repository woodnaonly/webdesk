import type React from 'react';
import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';

export const ModalSuspenseFallback: React.FC = () => {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 110);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="正在加载弹窗内容"
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-[2px] transition-opacity duration-200 ${
        visible ? 'opacity-100' : 'opacity-0 pointer-events-none'
      }`}
    >
      <div className="flex items-center gap-2.5 rounded-2xl border border-white/30 dark:border-white/15 bg-white/80 dark:bg-zinc-900/80 px-4 py-2.5 text-xs font-medium text-[var(--mac-text-primary)] shadow-xl backdrop-blur-xl">
        <Loader2 className="h-4 w-4 animate-spin text-[var(--p-c)]" />
        <span>正在加载...</span>
      </div>
    </div>
  );
};
