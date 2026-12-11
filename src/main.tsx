import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-700.css';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import './tokens.css';
import './styles.css';
import { App } from './App';
import { watchForUpdate } from './lib/update';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Offline support and install. Only in the built app, and only where the
// browser allows it (https or localhost).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    const hadWorker = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.register('./sw.js').then((registration) => {
      watchForUpdate({
        hadWorker,
        check: () => { registration.update().catch(() => undefined); },
        onNewVersion: (cb) => navigator.serviceWorker.addEventListener('controllerchange', cb),
        onVisible: (cb) => document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') cb(); }),
        busy: () => Boolean(document.querySelector('[role="dialog"]')),
        reload: () => window.location.reload(),
        lastReload: () => { try { return Number(sessionStorage.getItem('house-budget-reloaded')) || 0; } catch { return 0; } },
        noteReload: (at) => { try { sessionStorage.setItem('house-budget-reloaded', String(at)); } catch { /* private window */ } },
      });
    }).catch(() => undefined);
  });
}
// Ask the browser to keep this device's data even when storage runs low.
navigator.storage?.persist?.().catch(() => undefined);
