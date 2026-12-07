import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/extension.css';
import OptionsApp from './OptionsApp';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <OptionsApp />
  </StrictMode>,
);
