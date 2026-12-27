// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

/**
 * Which packages ended up in the pages, and where they lie here. scripts/licenses.mjs reads their licenses
 * for THIRD_PARTY_NOTICES.md. What the build tool adds by itself (names that start with a zero byte) is there
 * under the tool's name.
 */
const bundledPackages = (): Plugin => ({
  name: 'bundled-packages',
  generateBundle(_options, bundle) {
    const found = new Map<string, string>();
    const vite = realpathSync(fileURLToPath(new URL('./node_modules/vite', import.meta.url)));
    for (const part of Object.values(bundle)) {
      if (part.type !== 'chunk') continue;
      for (const id of Object.keys(part.modules)) {
        const from = /^(.*\/node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(id.replace(/^\0/, ''));
        const tool = /^\0(?:commonjsHelpers|vite|rolldown)/.exec(id);
        if (from) found.set(from[2]!, from[1]!);
        else if (tool)
          if (id.startsWith('\0rolldown')) found.set('rolldown', join(dirname(vite), 'rolldown'));
          else found.set('vite', vite);
      }
    }
    const list = [...found]
      .map(([name, dir]) => ({ name, dir }))
      .sort((a, b) => a.name.localeCompare(b.name));
    writeFileSync(
      fileURLToPath(new URL('./.bundled.json', import.meta.url)),
      `${JSON.stringify(list, null, 2)}\n`,
    );
  },
});

// The platform serves index.html at /app and files only from /app/assets (see cloud-pages.ts).
export default defineConfig({
  base: '/app/',
  // The client's public folder, copied into vendor/: its assets/theme.v1.js (each page loads it
  // before the stylesheet) lands in dist/assets, so it is served at /app/assets/theme.v1.js.
  publicDir: '../../vendor/mypi-client/apps/web/public',
  // The copied theme lives outside this package; its React imports resolve from here. The client's
  // page imports @mypi/shared, which here is the shim beside the computer's page (as in tsconfig).
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      '@mypi/shared': fileURLToPath(new URL('./src/computer/shared-types.ts', import.meta.url)),
    },
  },
  oxc: { jsx: { runtime: 'automatic' } },
  plugins: [bundledPackages()],
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    emptyOutDir: true,
    sourcemap: false,
    // Fonts stay files: the page's CSP has no data: fonts.
    assetsInlineLimit: 0,
    // The dashboard (index.html, at /app), the public guides (docs.html, at /docs), a computer's
    // page (computer.html, at /app/computer/ID) and pairing a browser (pair.html, at /app/pair).
    rollupOptions: {
      input: { app: 'index.html', docs: 'docs.html', computer: 'computer.html', pair: 'pair.html' },
    },
  },
});
