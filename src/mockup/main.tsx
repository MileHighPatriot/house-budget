// The mission control mockup: a separate page from the app (mockup.html).
// It never signs in, never saves and never talks to the database.

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './terminal.css';
import { build, load } from './model';
import { Terminal } from './Terminal';

const { data, today, source } = load();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Terminal model={build(data, today, source)} />
  </StrictMode>,
);
