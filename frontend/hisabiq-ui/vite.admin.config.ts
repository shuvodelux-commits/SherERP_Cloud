import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Renames the emitted `admin.html` entry document to `index.html` inside
 * `dist-admin/control/` so the Admin Worker serves `/control` from `/control/index.html`.
 */
function renameAdminHtmlToIndex(): Plugin {
  return {
    name: 'rename-admin-html-to-index',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const entry = bundle['admin.html'];
      if (entry && entry.type === 'asset') {
        entry.fileName = 'index.html';
        bundle['index.html'] = entry;
        delete bundle['admin.html'];
      }
    },
  };
}

export default defineConfig({
  base: '/control/',
  publicDir: false,
  plugins: [react(), renameAdminHtmlToIndex()],
  build: {
    outDir: '../../dist-admin/control',
    emptyOutDir: true,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: resolve(__dirname, 'admin.html'),
    },
  },
});
