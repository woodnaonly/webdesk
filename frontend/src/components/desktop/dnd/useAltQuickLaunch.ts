import { useCallback, useEffect, useRef, useState } from 'react';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem } from '@/types';
import { openUrl } from '@/utils/layout';
import { isEditableElement } from '../desktopHelpers';
import { triggerSystemAction } from '../TileVisual';

const ALT_BADGE_HOLD_MS = 120;

export function parseAltDigitKey(e: Pick<KeyboardEvent, 'code' | 'key'>): number | null {
  if (e.code && /^Digit([1-9])$/.test(e.code)) {
    return Number(e.code.slice(5));
  }
  if (e.code && /^Numpad([1-9])$/.test(e.code)) {
    return Number(e.code.slice(6));
  }
  if (/^[1-9]$/.test(e.key)) {
    return Number(e.key);
  }
  return null;
}

/**
 * Global Alt hold (120ms) numeric badges + Alt + 1~9 instant trigger.
 */
export function useAltQuickLaunch() {
  const [altBadgesVisible, setAltBadgesVisible] = useState(false);
  const altHoldTimerRef = useRef<number | null>(null);

  const hideAltBadges = useCallback(() => {
    if (altHoldTimerRef.current !== null) {
      window.clearTimeout(altHoldTimerRef.current);
      altHoldTimerRef.current = null;
    }
    setAltBadgesVisible((prev) => (prev ? false : prev));
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const modalState = useModalStore.getState();
      if (
        isEditableElement(e.target) ||
        isEditableElement(document.activeElement) ||
        modalState.activeModal !== null ||
        modalState.rescueModalOpen ||
        modalState.iframePreview !== null
      ) {
        hideAltBadges();
        return;
      }

      if (e.ctrlKey || e.metaKey || e.shiftKey) {
        hideAltBadges();
        return;
      }

      if (e.key === 'Alt') {
        if (!e.repeat && altHoldTimerRef.current === null) {
          altHoldTimerRef.current = window.setTimeout(() => {
            altHoldTimerRef.current = null;
            setAltBadgesVisible(true);
          }, ALT_BADGE_HOLD_MS);
        }
        return;
      }

      if (e.altKey) {
        const digit = parseAltDigitKey(e);
        if (digit !== null) {
          const desktopState = useDesktopStore.getState();
          let targetList: DesktopItem[] = [];

          if (modalState.openFolderId) {
            for (const p of desktopState.pages) {
              const foundFolder = p.items.find(
                (it) => it.id === modalState.openFolderId && it.type === 'folder',
              );
              if (foundFolder) {
                targetList = foundFolder.children ?? [];
                break;
              }
            }
          } else if (desktopState.settings.layout.mode !== 'minimal') {
            const pIdx = Math.max(
              0,
              Math.min(desktopState.currentPage, Math.max(0, desktopState.pages.length - 1)),
            );
            targetList = desktopState.pages[pIdx]?.items ?? [];
          }

          const picked = targetList[digit - 1];
          if (picked) {
            e.preventDefault();
            hideAltBadges();

            if (picked.type === 'folder') {
              modalState.openFolder(picked.id);
            } else if (picked.type === 'system' || picked.type === 'tool') {
              if (modalState.openFolderId) {
                modalState.closeFolder();
              }
              const toolId =
                typeof picked.config?.toolId === 'string' ? picked.config.toolId : undefined;
              triggerSystemAction(picked.action, toolId);
            } else if (picked.type === 'link' && picked.url) {
              openUrl(picked.url, desktopState.settings.openMode.iconOpenInNewTab);
            } else if (picked.type === 'widget') {
              modalState.flashHighlightItem(picked.id, 1800);
            }
          }
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt' || !e.altKey) {
        hideAltBadges();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', hideAltBadges);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', hideAltBadges);
      if (altHoldTimerRef.current !== null) {
        window.clearTimeout(altHoldTimerRef.current);
        altHoldTimerRef.current = null;
      }
    };
  }, [hideAltBadges]);

  return {
    altBadgesVisible,
    hideAltBadges,
  };
}
