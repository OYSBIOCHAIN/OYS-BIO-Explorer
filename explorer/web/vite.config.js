import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { seoPages } from './seo-build.mjs';

// OYS-756: after the build, the sha256 of every file under dist/assets is written into dist/sw.js, which serves a stored
// copy offline only when it has that hash (a script of the page can write the store, not the worker).
function swManifest() {
  return {
    name: 'oysbio-sw-manifest',
    apply: 'build',
    closeBundle() {
      const dist = fileURLToPath(new URL('./dist', import.meta.url));
      const sw = path.join(dist, 'sw.js');
      if (!fs.existsSync(sw)) return;
      const out = {};
      for (const f of fs.readdirSync(path.join(dist, 'assets')).sort().filter((x) => fs.statSync(path.join(dist, 'assets', x)).isFile())) {
        out['assets/' + f] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dist, 'assets', f))).digest('hex');
      }
      // audit AH-2 (26 Dec 2026): the offline page and its style and icon too (sw.js KEEP), served offline only with these hashes
      for (const f of ['offline.html', 'offline.css', 'favicon/favicon.svg']) {
        if (!fs.existsSync(path.join(dist, f))) throw new Error(`${f} is missing from the build`);
        out[f] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dist, f))).digest('hex');
      }
      const src = fs.readFileSync(sw, 'utf8');
      const mark = '/*__OYSBIO_SW_MANIFEST__*/null';
      if (!src.includes(mark)) throw new Error('sw.js has no manifest mark');
      fs.writeFileSync(sw, src.replace(mark, JSON.stringify(out)));
    },
  };
}

export default defineConfig({
  plugins: [vue(), seoPages(), swManifest()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks: { three: ['three'], viem: ['viem'] },
      },
    },
  },
  server: {
    proxy: {
      '/api': { target: 'http://127.0.0.1:4000', changeOrigin: false },
      '^/[a-z0-9-]+/api/': { target: 'http://127.0.0.1:4000', changeOrigin: false },
    },
  },
});
