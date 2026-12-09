import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { t } from './i18n/core';
import { toast } from './utils/toastBus';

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

  let activationRequested = false;
  let reloading = false;
  let promptedWorker: ServiceWorker | null = null;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!activationRequested || reloading) return;
    reloading = true;
    window.location.reload();
  });

  const promptUpdateForWaitingWorker = (worker: ServiceWorker | null) => {
    if (!worker || !navigator.serviceWorker.controller || promptedWorker === worker) return;
    promptedWorker = worker;
    toast.info(t('pwa.updateAvailable'), {
      duration: 0,
      action: {
        label: t('pwa.updateNow'),
        onClick: () => {
          activationRequested = true;
          worker.postMessage({ type: 'SKIP_WAITING' });
        },
      },
    });
  };

  const register = () => {
    void navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((registration) => {
        if (registration.waiting) {
          promptUpdateForWaitingWorker(registration.waiting);
        }
        registration.addEventListener('updatefound', () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              promptUpdateForWaitingWorker(registration.waiting ?? installing);
            }
          });
        });
      })
      .catch(() => {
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
