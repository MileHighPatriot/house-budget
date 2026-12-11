// Builds the mission control mockup (mockup.html) as one self-contained file
// in dist-mockup/. The app's own build (vite.config.ts) never includes it.
//
//   npm run mockup          the page with the made-up sample household
//   npm run mockup:build    dist-mockup/mockup.html
//
// MOCKUP_ROWS=<file> bakes a private export of database rows into the page,
// for a preview on your own machine. Never commit or deploy that build.

import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const rows = process.env.MOCKUP_ROWS ? JSON.parse(readFileSync(process.env.MOCKUP_ROWS, 'utf8')) : undefined;

/** Folds the script and the stylesheet into the page, so it is a single file. */
function singleFile(): Plugin {
  return {
    name: 'mockup-single-file',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const page = Object.values(bundle).find((item) => item.type === 'asset' && item.fileName.endsWith('.html'));
      if (!page || page.type !== 'asset') return;
      let html = String(page.source);
      for (const [name, item] of Object.entries(bundle)) {
        if (item.type === 'chunk') {
          const code = item.code.replace(/<\/script/g, '<\\/script');
          html = html.replace(/<script type="module"[^>]*src="[^"]*"[^>]*><\/script>/, () => `<script type="module">${code}</script>`);
          delete bundle[name];
        } else if (name.endsWith('.css')) {
          html = html.replace(/<link rel="stylesheet"[^>]*href="\.[^"]*"[^>]*>/, () => `<style>${String(item.source)}</style>`);
          delete bundle[name];
        }
      }
      page.source = html;
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), singleFile()],
  define: { __MOCKUP_ROWS__: JSON.stringify(rows) ?? 'undefined' },
  build: { target: 'es2022', outDir: 'dist-mockup', rollupOptions: { input: 'mockup.html' }, modulePreload: false },
});
