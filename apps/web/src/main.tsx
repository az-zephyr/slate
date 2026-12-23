import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AuthGate } from './AuthGate';
import { I18nProvider } from './i18n';
import './style.css';
import { initThemePreferences } from './theme';
import './theme-sticky.css';

initThemePreferences();

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <I18nProvider>
      <AuthGate>
        <App />
      </AuthGate>
    </I18nProvider>
  </React.StrictMode>,
);
