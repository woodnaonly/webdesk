import type React from 'react';

/**
 * Stop pointer/mouse propagation so interactive controls inside desktop widgets
 * do not trigger dnd-kit drag activation on the parent tile.
 */
export const stopPointer = (e: React.PointerEvent | React.MouseEvent): void => {
  e.stopPropagation();
};

/**
 * Trigger an activation callback on Enter or Space keydown for non-button
 * elements with `role="button"`.
 */
export function handleRoleButtonKeyDown(
  e: React.KeyboardEvent,
  onActivate: () => void,
): void {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    onActivate();
  }
}
