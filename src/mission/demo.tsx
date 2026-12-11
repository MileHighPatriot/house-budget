// The demo page (mockup.html): the whole app, filled with the made-up sample
// household so every screen can be clicked through. It is a separate page from
// the app. It has no sign-in and never reaches the database; edits made here
// stay in this browser, under the demo's own copy of the sample data.

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-700.css';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '../tokens.css';
import '../styles.css';
import { isEmpty } from '../lib/empty';
import { deviceStorage } from '../lib/storage';
import { sampleData } from './sample';

async function start() {
  // the app reads its saved data as it loads, so the sample goes in first
  try {
    const saved = await deviceStorage.load();
    if (!saved || isEmpty(saved)) await deviceStorage.save(sampleData());
  } catch { /* storage is unavailable: the app opens on its set-up screen */ }
  const { App } = await import('../App');
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
}
void start();
