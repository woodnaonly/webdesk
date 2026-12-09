import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/newtab.css';
import { hydrateExtensionStorage } from '@/utils/extensionBridge/hydrationAndSync';
import { healStaleActionFeedbackBadge, syncPendingQueueActionBadge } from '../shared/tabFocus.ts';
import {
  type DesktopStoreBootModule,
  HYDRATION_BOOT_TIMEOUT_MS,
  runNewTabBootstrap,
} from './bootstrap.ts';

export { HYDRATION_BOOT_TIMEOUT_MS };

export function bootstrapNewTab() {
  // Explicitly set defer flag synchronously before parallel `@/App` evaluation.
  (globalThis as Record<string, unknown>).__WEBDESK_DEFER_STORE_INIT__ = true;

  return runNewTabBootstrap({
    hydrateStorage: () => hydrateExtensionStorage(),
    importApp: () => import('@/App'),
    importDesktopStore: () => import('@/store/useDesktopStore') as Promise<DesktopStoreBootModule>,
    onPostHydrate: () => {
      void healStaleActionFeedbackBadge().then((healed) => {
        if (!healed) {
          void syncPendingQueueActionBadge();
        }
      });
    },
    renderApp: (App) => {
      const rootEl = document.getElementById('root');
      if (!rootEl) return;

      createRoot(rootEl).render(
        <StrictMode>
          <App />
        </StrictMode>,
      );
    },
  });
}

if (typeof document !== 'undefined' && document.getElementById('root')) {
  void bootstrapNewTab();
}
