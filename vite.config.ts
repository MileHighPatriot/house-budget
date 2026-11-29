import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';

// GitHub Pages serves the app under /<repo>/; the deploy workflow sets this.
// Left unset (local dev and preview) every path is relative, so it works anywhere.
const base = process.env.VITE_BASE_PATH || './';

/** Writes sw.js with the list of built files, so the app works offline. */
function offline(): Plugin {
  return {
    name: 'house-budget-offline',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const walk = (dir: string, prefix = ''): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
          e.isDirectory() ? walk(`${dir}/${e.name}`, `${prefix}${e.name}/`) : [`${prefix}${e.name}`],
        );
      const hash = createHash('sha256');
      const files = new Set<string>(['./', './index.html']);
      for (const [name, item] of Object.entries(bundle)) {
        files.add(`./${name}`);
        hash.update(name).update(item.type === 'chunk' ? item.code : item.source);
      }
      for (const name of walk('public')) {
        files.add(`./${name}`);
        hash.update(name).update(readFileSync(`public/${name}`));
      }
      // letters only, so a version can never look like a long number
      const version = [...hash.digest().subarray(0, 12)].map((b) => String.fromCharCode(97 + (b % 26))).join('');
      const source = readFileSync('src/sw-template.js', 'utf8')
        .replace('__VERSION__', version)
        .replace('__FILES__', JSON.stringify([...files].sort()));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  base,
  plugins: [react(), offline()],
  server: { host: true, allowedHosts: ['.local'] },
  preview: { host: true, port: 4173, strictPort: true, allowedHosts: ['.local'] },
  build: { target: 'es2022' },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
});
