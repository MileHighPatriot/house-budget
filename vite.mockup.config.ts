// Builds the demo page (mockup.html: the whole app with the made-up sample
// household) as one self-contained file in dist-mockup/. The app's own build
// (vite.config.ts) never includes it.
//
//   npm run mockup          open the demo
//   npm run mockup:build    dist-mockup/mockup.html

import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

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
          // nothing is left to preload once everything is in one file
          const code = item.code.replace(/__VITE_PRELOAD__\w*/g, 'void 0').replace(/<\/script/g, '<\\/script');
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
  build: {
    target: 'es2022', outDir: 'dist-mockup', modulePreload: false,
    // fonts and every chunk go inside the one file
    assetsInlineLimit: 100000000,
    rollupOptions: { input: 'mockup.html', output: { inlineDynamicImports: true } },
  },
});
