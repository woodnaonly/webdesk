import { DEFAULT_DOCK } from '../data/defaultPresets.ts';
import type { DesktopConfig, DockItem } from '../types/index.ts';
import {
  canonicalUrlKey,
  mergeDesktopConfigsCore,
  normalizeFolderNameKey,
  normalizePageNameKey,
  normalizeTodoTextKey,
} from './configMergeCore.ts';

export {
  canonicalUrlKey,
  mergeDesktopConfigsCore,
  normalizeFolderNameKey,
  normalizePageNameKey,
  normalizeTodoTextKey,
};

/**
 * Losslessly merge guest/local desktop customizations into remote config using the
 * unified merge engine (`mergeDesktopConfigsCore`).
 *
 * When `lastSyncedSnapshot` is provided (e.g. multi-device 409 version conflict), performs
 * a 3-way merge respecting local deletions, local settings changes, and original page placement.
 * Without a baseline (e.g. first-time guest login), preserves page structure via safe union.
 */
export function buildMergedDesktopConfig(
  local: DesktopConfig,
  remote: DesktopConfig,
  defaultDock: readonly DockItem[] = DEFAULT_DOCK,
  lastSyncedSnapshot: DesktopConfig | null = null,
): DesktopConfig {
  return mergeDesktopConfigsCore({
    local,
    remote,
    base: lastSyncedSnapshot,
    defaultDock,
    skipUnmodifiedDefaultDock: lastSyncedSnapshot === null,
  }).merged;
}
