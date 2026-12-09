import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './admin.css';
import { AdminApp } from './AdminApp.tsx';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Admin root mount element #root not found');
}

createRoot(rootElement).render(
  <StrictMode>
    <AdminApp />
  </StrictMode>,
);
