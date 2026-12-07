import React from 'react';
import { Plus } from 'lucide-react';
import { useDesktopStore } from '@/store/useDesktopStore';
import { toast } from './ToastContainer';

export const PageDots: React.FC = () => {
  const pages = useDesktopStore((s) => s.pages);
  const currentPage = useDesktopStore((s) => s.currentPage);
  const layout = useDesktopStore((s) => s.settings.layout);
  const setCurrentPage = useDesktopStore((s) => s.setCurrentPage);
  const addPage = useDesktopStore((s) => s.addPage);

  if (layout.mode === 'minimal' || !layout.showPageIndicator) {
    return null;
  }

  const handleAddPage = () => {
    const idx = addPage();
    toast.success(`已新建「第 ${idx + 1} 页」`);
  };

  return (
    <nav
      aria-label="桌面分页切换"
      className="fixed left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full border border-white/15 bg-black/18 px-3 py-1.5 backdrop-blur-md transition-all duration-200 select-none"
      style={{ bottom: 'var(--dots-bottom)' }}
    >
      {pages.map((page, index) => {
        const isActive = index === currentPage;
        return (
          <button
            key={page.id}
            type="button"
            onClick={() => setCurrentPage(index)}
            title={page.name || `第 ${index + 1} 页`}
            aria-label={`切换到 ${page.name || `第 ${index + 1} 页`}`}
            aria-current={isActive ? 'page' : undefined}
            className="group flex h-4 items-center justify-center px-0.5"
          >
            <span
              className={`block rounded-full transition-all duration-200 ${
                isActive
                  ? 'h-2 w-5 bg-white shadow-[0_0_8px_rgba(255,255,255,0.65)]'
                  : 'h-2 w-2 bg-white/45 group-hover:scale-125 group-hover:bg-white/80'
              }`}
            />
          </button>
        );
      })}

      <span className="mx-0.5 h-3 w-px bg-white/20" />

      <button
        type="button"
        onClick={handleAddPage}
        title="新建桌面分页"
        aria-label="新建桌面分页"
        className="flex h-4 w-4 items-center justify-center rounded-full text-white/75 transition-all duration-150 hover:scale-110 hover:bg-white/20 hover:text-white"
      >
        <Plus className="h-3 w-3" />
      </button>
    </nav>
  );
};
