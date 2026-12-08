import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/newtab.css';
import { hydrateExtensionStorage } from '@/utils/extensionBridge';

const HYDRATION_BOOT_TIMEOUT_MS = 250;

async function bootstrapNewTab() {
  // hydrateExtensionStorage() caches its in-flight singleton Promise, so even if the 250ms
  // first-paint guard resolves early on slow storage I/O, useAuthStore.refreshAuth() joins
  // the exact same hydration Promise without issuing a duplicate chrome.storage.local.get.
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      hydrateExtensionStorage().catch(() => undefined),
      new Promise<void>((resolve) => {
        timeoutId = setTimeout(resolve, HYDRATION_BOOT_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
  }

  const { default: App } = await import('../../../frontend/src/App');

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void bootstrapNewTab();
