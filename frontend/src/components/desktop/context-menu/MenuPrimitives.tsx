import type React from 'react';
import { useState } from 'react';
import { ArrowRight, Check, ChevronRight, Plus } from 'lucide-react';
import { toast } from '@/components/desktop/ToastContainer';
import { useI18n } from '@/i18n';
import type { DesktopPage, ItemSize } from '@/types';
import { ITEM_SIZES } from '@/utils/layout';

export interface MenuButtonProps {
  icon: React.ReactNode;
  label: string;
  badge?: React.ReactNode;
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
  onClick: () => void;
}

export const MenuButton: React.FC<MenuButtonProps> = ({
  icon,
  label,
  badge,
  checked,
  disabled = false,
  danger = false,
  onClick,
}) => {
  const buttonClassName = `flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] font-medium transition-colors outline-none focus-visible:ring-1 focus-visible:ring-[var(--p-c)]/60 disabled:cursor-not-allowed disabled:opacity-40 ${
    danger
      ? 'text-rose-600 hover:bg-rose-500/15 focus:bg-rose-500/15 dark:text-rose-400'
      : 'text-slate-800 hover:bg-black/8 focus:bg-black/8 dark:text-zinc-100 dark:hover:bg-white/12 dark:focus:bg-white/12'
  }`;

  const content = (
    <>
      <span className="flex min-w-0 items-center gap-2.5">
        <span className="flex h-4 w-4 shrink-0 items-center justify-center opacity-80">{icon}</span>
        <span className="truncate">{label}</span>
      </span>
      {checked !== undefined ? (
        <span
          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${
            checked ? 'text-[var(--p-c)] dark:text-sky-400' : 'opacity-0'
          }`}
        >
          <Check className="h-3.5 w-3.5 stroke-[2.5]" />
        </span>
      ) : badge ? (
        <span className="shrink-0 text-[11px] text-slate-500 dark:text-zinc-400">{badge}</span>
      ) : null}
    </>
  );

  if (checked !== undefined) {
    return (
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={checked}
        disabled={disabled}
        onClick={onClick}
        className={buttonClassName}
      >
        {content}
      </button>
    );
  }

  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={buttonClassName}
    >
      {content}
    </button>
  );
};

export const MenuDivider: React.FC = () => (
  <div role="separator" className="my-1.5 h-px w-full bg-black/10 dark:bg-white/12" />
);

export const MenuSectionTitle: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="px-2.5 pt-1 pb-0.5 text-[11px] font-semibold tracking-wide text-slate-500 dark:text-zinc-400">
    {children}
  </div>
);

export interface SizeSelectorSectionProps {
  currentSize: ItemSize;
  allowedSizes?: readonly ItemSize[];
  onSelect: (size: ItemSize) => void;
  onCloseMenu: () => void;
}

export const SizeSelectorSection: React.FC<SizeSelectorSectionProps> = ({
  currentSize,
  allowedSizes = ITEM_SIZES,
  onSelect,
  onCloseMenu,
}) => {
  const { t } = useI18n();
  return (
    <div className="px-2 py-1.5">
      <div className="mb-1.5 text-[11px] font-medium text-slate-500 dark:text-zinc-400">
        {t('contextMenu.tileSize')}
      </div>
      <div className="grid grid-cols-5 gap-1">
        {allowedSizes.map((sz) => {
          const active = sz === currentSize;
          return (
            <button
              key={sz}
              type="button"
              role="menuitem"
              onClick={() => {
                onSelect(sz);
                onCloseMenu();
              }}
              className={`rounded-md py-1 text-center text-[11px] font-semibold transition-colors outline-none focus-visible:ring-1 focus-visible:ring-[var(--p-c)] ${
                active
                  ? 'bg-[var(--p-c)] text-white shadow-sm'
                  : 'bg-black/6 text-slate-700 hover:bg-black/14 focus:bg-black/14 dark:bg-white/10 dark:text-zinc-200 dark:hover:bg-white/20 dark:focus:bg-white/20'
              }`}
            >
              {sz}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export interface MoveToPageSubmenuProps {
  itemId: string;
  currentPageIndex: number;
  inFolder?: boolean;
  pages: readonly DesktopPage[];
  onMoveItemToPage: (itemId: string, pageIndex: number) => void;
  onAddPage: () => number;
  onCloseMenu: () => void;
  onLayoutChange?: () => void;
}

export const MoveToPageSubmenu: React.FC<MoveToPageSubmenuProps> = ({
  itemId,
  currentPageIndex,
  inFolder = false,
  pages,
  onMoveItemToPage,
  onAddPage,
  onCloseMenu,
  onLayoutChange,
}) => {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);

  const toggleOpen = () => {
    setOpen((prev) => !prev);
    onLayoutChange?.();
  };

  return (
    <div>
      <button
        type="button"
        role="menuitem"
        aria-expanded={open}
        onClick={toggleOpen}
        className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] font-medium text-slate-800 transition-colors outline-none hover:bg-black/8 focus:bg-black/8 dark:text-zinc-100 dark:hover:bg-white/12 dark:focus:bg-white/12"
      >
        <span className="flex items-center gap-2.5">
          <ArrowRight className="h-4 w-4 shrink-0 opacity-80" />
          <span>{t('contextMenu.moveToPage')}</span>
        </span>
        <ChevronRight
          className={`h-3.5 w-3.5 opacity-65 transition-transform ${open ? 'rotate-90' : ''}`}
        />
      </button>

      {open && (
        <div className="mt-1 space-y-0.5 rounded-lg bg-black/5 p-1 dark:bg-white/8">
          {pages.map((p, idx) => {
            const isSamePage = !inFolder && idx === currentPageIndex;
            const label = p.name || t('contextMenu.pageLabel', { index: idx + 1 });
            return (
              <button
                key={p.id}
                type="button"
                role="menuitem"
                disabled={isSamePage}
                onClick={() => {
                  onMoveItemToPage(itemId, idx);
                  toast.success(t('contextMenu.toastMovedPage', { label }));
                  onCloseMenu();
                }}
                className="flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs text-slate-700 transition-colors outline-none hover:bg-black/8 focus:bg-black/8 disabled:cursor-not-allowed disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-white/12 dark:focus:bg-white/12"
              >
                <span className="truncate">
                  {p.pinned ? '📌 ' : ''}
                  {idx + 1}. {label}
                </span>
                {isSamePage && (
                  <span className="text-[10px] opacity-60">
                    {t('contextMenu.currentPageBadge')}
                  </span>
                )}
              </button>
            );
          })}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const newIdx = onAddPage();
              onMoveItemToPage(itemId, newIdx);
              toast.success(t('contextMenu.toastNewPageMoved', { index: newIdx + 1 }));
              onCloseMenu();
            }}
            className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs font-medium text-[var(--p-c)] transition-colors outline-none hover:bg-[var(--p-c)]/12 focus:bg-[var(--p-c)]/12 dark:text-sky-300"
          >
            <Plus className="h-3 w-3" />
            <span>{t('contextMenu.newPageAndMove')}</span>
          </button>
        </div>
      )}
    </div>
  );
};
