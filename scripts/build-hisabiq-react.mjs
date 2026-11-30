#!/usr/bin/env node
/**
 * Builds the HisabIQ React UI (frontend/hisabiq-ui) into dist-owner/hisabiq/
 * with deterministic PWA offline precaching (manifest.webmanifest + sw.js + asset-manifest.json).
 * Never modifies frozen legacy/source/.
 */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function generateHisabiqManifest() {
  return JSON.stringify({
    name: 'HisabIQ — SherERP Cloud',
    short_name: 'HisabIQ',
    description: 'Bilingual offline-capable ERP workspace for Bangladeshi shops',
    start_url: '/hisabiq',
    scope: '/hisabiq',
    display: 'standalone',
    background_color: '#f8fafc',
    theme_color: '#0f766e',
    lang: 'en',
  }, null, 2) + '\n';
}

export function generateHisabiqServiceWorker({ version, precachePaths }) {
  const safeVersion = String(version || 'v1').replace(/[^A-Za-z0-9._-]/g, '');
  const list = Array.isArray(precachePaths) ? precachePaths : ['/hisabiq'];
  return `/* SherERP HisabIQ Offline Service Worker (${safeVersion}) */
const CACHE_NAME = 'shererp-hisabiq-${safeVersion}';
const PRECACHE_URLS = ${JSON.stringify(list, null, 2)};

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k.startsWith('shererp-hisabiq-') && k !== CACHE_NAME).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SHERERP_CLEAR_CACHES') {
    event.waitUntil(
      caches.keys().then(keys => Promise.all(
        keys.filter(k => k.startsWith('shererp-hisabiq-')).map(k => caches.delete(k))
      ))
    );
  }
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never cache /api/ responses in HTTP CacheStorage; offline reads/writes use IndexedDB.
  if (url.pathname.startsWith('/api/')) return;

  // Navigation requests to /hisabiq: Network-First with cached app-shell fallback.
  if (req.mode === 'navigate' && (url.pathname === '/hisabiq' || url.pathname === '/hisabiq/')) {
    event.respondWith(
      fetch(req)
        .then(res => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then(c => c.put('/hisabiq', copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match('/hisabiq'))
    );
    return;
  }

  // Hashed static assets & manifest under /hisabiq/: Cache-First with network fallback.
  if (url.pathname.startsWith('/hisabiq/assets/') || url.pathname === '/hisabiq/manifest.webmanifest') {
    event.respondWith(
      caches.match(req).then(cached => cached || fetch(req).then(res => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(req, copy)).catch(() => {});
        }
        return res;
      }))
    );
  }
});
`;
}

export async function buildHisabiqReact({
  frontendDir = 'frontend/hisabiq-ui',
  outputDir = 'dist-owner/hisabiq',
} = {}) {
  const srcRoot = resolve(frontendDir);
  const outRoot = resolve(outputDir);
  await rm(outRoot, { recursive: true, force: true });
  await mkdir(outRoot, { recursive: true });

  const viteBin = join(srcRoot, 'node_modules', '.bin', 'vite');
  await execFileAsync(viteBin, ['build', '--base=/hisabiq/', `--outDir=${outRoot}`, '--emptyOutDir'], {
    cwd: srcRoot,
    env: {
      ...process.env,
      VITE_HISABIQ_INTEGRATION_MODE: 'shererp',
    },
    maxBuffer: 16 * 1024 * 1024,
  });

  const assetsDir = join(outRoot, 'assets');
  const assetFiles = (await readdir(assetsDir)).sort();
  let indexHtml = await readFile(join(outRoot, 'index.html'), 'utf8');
  if (!indexHtml.includes('/hisabiq/manifest.webmanifest')) {
    indexHtml = indexHtml.replace(
      '</head>',
      '    <link rel="manifest" href="/hisabiq/manifest.webmanifest" />\n    <meta name="theme-color" content="#0f766e" />\n  </head>',
    );
    await writeFile(join(outRoot, 'index.html'), indexHtml, 'utf8');
  }
  const hash = createHash('sha256');
  hash.update(indexHtml);
  for (const file of assetFiles) {
    hash.update(file);
  }
  const version = hash.digest('hex').slice(0, 12);

  // Only precache core boot assets (entry JS/CSS + manifest + shell); lazy chunks cache on demand in SW.
  const entryRefs = new Set(['/hisabiq', '/hisabiq/manifest.webmanifest']);
  for (const m of indexHtml.matchAll(/["'](\/hisabiq\/assets\/[A-Za-z0-9._-]+)["']/g)) {
    entryRefs.add(m[1]);
  }
  const precachePaths = Array.from(entryRefs).sort();

  const manifestJson = generateHisabiqManifest();
  const swSource = generateHisabiqServiceWorker({ version, precachePaths });
  const assetManifest = JSON.stringify({
    version,
    precachePaths,
    assets: assetFiles,
  }, null, 2) + '\n';

  await Promise.all([
    writeFile(join(outRoot, 'manifest.webmanifest'), manifestJson, 'utf8'),
    writeFile(join(outRoot, 'sw.js'), swSource, 'utf8'),
    writeFile(join(outRoot, 'asset-manifest.json'), assetManifest, 'utf8'),
  ]);

  return {
    outputDir: outRoot,
    version,
    assetCount: assetFiles.length,
    precachePaths,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  buildHisabiqReact({
    frontendDir: process.argv[2] || 'frontend/hisabiq-ui',
    outputDir: process.argv[3] || 'dist-owner/hisabiq',
  })
    .then(res => {
      console.log(`HisabIQ React UI built (${res.version}): ${res.assetCount} assets -> ${res.outputDir}`);
    })
    .catch(err => {
      console.error('HisabIQ React UI build failed:', err.message);
      process.exitCode = 1;
    });
}
