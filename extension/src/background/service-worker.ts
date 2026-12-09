import { healStaleActionFeedbackBadge } from '../shared/tabFocus.ts';
import { createServiceWorkerController, isFlushCloudSyncMessage } from './handlers.ts';

const controller = createServiceWorkerController();
let lifecycleInitTriggered = false;

const triggerLifecycleInitOnce = () => {
  if (lifecycleInitTriggered) return;
  lifecycleInitTriggered = true;
  void controller.handleLifecycleInit();
};

// Register all MV3 event listeners synchronously at top level before scheduling wakeup self-heal.
chrome.runtime?.onInstalled?.addListener(triggerLifecycleInitOnce);
chrome.runtime?.onStartup?.addListener(triggerLifecycleInitOnce);

chrome.storage?.onChanged?.addListener((changes, areaName) => {
  void controller.handleStorageChanged(changes, areaName);
});

chrome.contextMenus?.onClicked?.addListener((info, tab) => {
  void controller.handleContextMenuClick(info, tab);
});

chrome.commands?.onCommand?.addListener((command) => {
  void controller.handleCommand(command);
});

chrome.runtime?.onMessage?.addListener((message, sender, sendResponse) => {
  if (!isFlushCloudSyncMessage(message)) {
    return false;
  }
  void controller
    .handleFlushCloudSyncMessage(message, sender)
    .then((outcome) => sendResponse(outcome))
    .catch(() => sendResponse({ ok: false, reason: 'network-error' }));
  return true;
});

// Self-heal stale `'✓'` / `'!'` transient feedback badge if a previous SW instance suspended before
// clearing it, while respecting active timers and fresh session timestamps during cold wakeups.
void healStaleActionFeedbackBadge({
  hasActiveFeedbackTimer: () => controller.hasActiveFeedbackTimer(),
});

// Defer cold-wakeup context-menu self-heal by a microtask (and pair with controller-level dedup)
// so `onInstalled` / `onStartup` wakeups never execute two back-to-back `removeAll` + full rebuilds.
queueMicrotask(() => {
  if (lifecycleInitTriggered) return;
  void controller.ensureContextMenusOnWakeup().catch(() => undefined);
});
