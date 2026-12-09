import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';

export function shouldRegisterServiceWorker(
  loc: Pick<Location, 'protocol' | 'hostname'>,
  isProd: boolean,
  hasServiceWorker: boolean,
): boolean {
  if (!isProd || !hasServiceWorker) return false;
  const protocol = loc.protocol.toLowerCase();
  // Never register in browser extensions (chrome-extension:, moz-extension:, etc.) or file://
  if (protocol !== 'https:' && protocol !== 'http:') return false;
  const host = loc.hostname.toLowerCase();
  const isLocalhost = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  return protocol === 'https:' || isLocalhost;
}

function registerPwaServiceWorker(): void {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
  if (
    !shouldRegisterServiceWorker(
      window.location,
      Boolean(import.meta.env.PROD),
      'serviceWorker' in navigator,
    )
  ) {
    return;
  }

  const register = () => {
    void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // Ignore SW registration failures in restricted / private browsing contexts
    });
  };

  if (document.readyState === 'complete') {
    register();
  } else {
    window.addEventListener('load', register, { once: true });
  }
}

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root mount element #root not found');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

registerPwaServiceWorker();
