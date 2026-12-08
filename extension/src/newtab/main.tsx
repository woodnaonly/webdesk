import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/newtab.css';
import { hydrateExtensionStorage } from '@/utils/extensionBridge';

async function bootstrapNewTab() {
  await Promise.race([
    hydrateExtensionStorage().catch(() => undefined),
    new Promise((r) => setTimeout(r, 250)),
  ]);

  const { default: App } = await import('../../../frontend/src/App');

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void bootstrapNewTab();
