import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

test('SB-06 RED/GREEN: post-login redirect targets /hisabiq, Worker serves HisabIQ React PWA on /app and /hisabiq, and obsolete transitional wrappers & Classic ERP links are removed', async () => {
  // 1. Post-login redirect in owner-auth.js targets /hisabiq
  const authJs = await readFile(resolve('frontend/owner-auth/owner-auth.js'), 'utf8');
  assert.match(authJs, /window\.location\.replace\('\/hisabiq'\)/, 'owner-auth.js must redirect authenticated Owners to /hisabiq');
  assert.doesNotMatch(authJs, /window\.location\.replace\('\/app'\)/, 'owner-auth.js must not redirect to legacy /app');

  // 2. Worker serves /hisabiq/index.html on /app when React build exists and redirects /index.html to /hisabiq
  const workerSrc = await readFile(resolve('src/m03-owner-redemption-worker.js'), 'utf8');
  assert.match(workerSrc, /app\.get\('\/app'[\s\S]*?\/hisabiq\/index\.html/, 'GET /app must serve HisabIQ React PWA when present');
  assert.match(workerSrc, /app\.get\('\/index\.html'[\s\S]*?c\.redirect\('\/hisabiq',302\)/, 'GET /index.html must redirect authenticated Owners to /hisabiq');

  // 3. SherErpAppShell.tsx has zero legacy Classic ERP (/app) fallback links
  const shellSrc = await readFile(resolve('frontend/hisabiq-ui/src/integration/SherErpAppShell.tsx'), 'utf8');
  assert.doesNotMatch(shellSrc, /Classic ERP/i, 'SherErpAppShell.tsx must not contain Classic ERP links');
  assert.doesNotMatch(shellSrc, /href="\/app"/, 'SherErpAppShell.tsx must not link back to legacy /app');

  // 4. Obsolete transitional SherErp*Workspace.tsx files removed
  const obsoleteFiles = [
    'frontend/hisabiq-ui/src/integration/SherErpProductsWorkspace.tsx',
    'frontend/hisabiq-ui/src/integration/SherErpSalesWorkspace.tsx',
    'frontend/hisabiq-ui/src/integration/SherErpPartiesWorkspace.tsx',
    'frontend/hisabiq-ui/src/integration/SherErpPurchasesWorkspace.tsx',
    'frontend/hisabiq-ui/src/integration/SherErpFinanceWorkspace.tsx',
    'frontend/hisabiq-ui/src/integration/SherErpSettingsWorkspace.tsx',
  ];
  for (const rel of obsoleteFiles) {
    assert.equal(existsSync(resolve(rel)), false, `Obsolete transitional wrapper must be removed: ${rel}`);
  }
});
