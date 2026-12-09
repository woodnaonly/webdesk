import { healStaleActionFeedbackBadge } from '../shared/extensionUx.ts';
import { createServiceWorkerController } from './handlers.ts';

const controller = createServiceWorkerController();

// Self-heal stale `'✓'` / `'!'` transient feedback badge if a previous SW instance suspended before
// clearing it, while respecting active timers and fresh session timestamps during cold wakeups.
void healStaleActionFeedbackBadge({
  hasActiveFeedbackTimer: () => controller.hasActiveFeedbackTimer(),
});

// Self-heal missing context menus on cold SW wakeup when no persisted menu signature exists.
void controller.ensureContextMenusOnWakeup().catch(() => undefined);

chrome.runtime?.onInstalled?.addListener(() => {
  void controller.handleLifecycleInit();
});

chrome.runtime?.onStartup?.addListener(() => {
  void controller.handleLifecycleInit();
});

chrome.storage?.onChanged?.addListener((changes, areaName) => {
  void controller.handleStorageChanged(changes, areaName);
});

chrome.contextMenus?.onClicked?.addListener((info, tab) => {
  void controller.handleContextMenuClick(info, tab);
});

chrome.commands?.onCommand?.addListener((command) => {
  void controller.handleCommand(command);
});
