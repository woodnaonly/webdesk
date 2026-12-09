import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/extension.css';
import { applyDocumentLocale, readInitialExtensionLocale } from '../shared/i18n.ts';
import { applyExtensionDocumentTheme } from '../shared/themeSync.ts';
import PopupApp from './PopupApp';

applyExtensionDocumentTheme();
applyDocumentLocale(readInitialExtensionLocale());

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <PopupApp />
    </StrictMode>,
  );
}
