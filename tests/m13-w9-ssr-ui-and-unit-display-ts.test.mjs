import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditMigratedM03GasRuntime } from '../scripts/audit-m03-forbidden-gas-runtime.mjs';
import * as demoGatePageTs from '../src/ui/demo-access-gate-page.ts';
import * as controlMvpPageTs from '../src/ui/platform-control-mvp-page.ts';
import * as publicSignupPageTs from '../src/ui/public-signup-page.ts';
import * as unitDisplayTs from '../src/modules/m05-product-unit-display.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

function readRepoFile(relPath) {
  return readFileSync(join(ROOT, relPath), 'utf8');
}

async function collectBackendTsFiles(dir, out = []) {
  const entries = (await readdir(dir, { withFileTypes: true }))
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectBackendTsFiles(abs, out);
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      out.push('src/' + relative(join(ROOT, 'src'), abs).split(sep).join('/'));
    }
  }
  return out;
}

test('M13-W9 RED/GREEN: tsconfig.json includes all 4 Wave 9 SSR UI & unit-display modules', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const pattern of [
    'src/ui/demo-access-gate-page.ts',
    'src/ui/platform-control-mvp-page.ts',
    'src/ui/public-signup-page.ts',
    'src/modules/m05-product-unit-display.ts',
  ]) {
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }
});

test('M13-W9 RED/GREEN: all 4 Wave 9 modules are migrated directly to strict erasable .ts with zero legacy .js files', () => {
  const modules = [
    ['src/ui/demo-access-gate-page', demoGatePageTs, ['renderDemoAccessGateHtml']],
    ['src/ui/platform-control-mvp-page', controlMvpPageTs, ['renderPlatformControlMvpHtml']],
    ['src/ui/public-signup-page', publicSignupPageTs, ['parseSignupPrefillParams', 'renderPublicSignupHtml']],
    ['src/modules/m05-product-unit-display', unitDisplayTs, ['DEFAULT_UNIT_OPTIONS', 'cleanSafeText', 'formatCompoundStock', 'normalizeUnitConfig', 'resolveCompoundQuantityToBase', 'resolveUnitDisplayMeta', 'validateUnitShortName']],
  ];

  for (const [basePath, tsMod, expectedExports] of modules) {
    assert.equal(existsSync(join(ROOT, `${basePath}.ts`)), true, `Missing migrated ${basePath}.ts`);
    assert.equal(existsSync(join(ROOT, `${basePath}.js`)), false, `Legacy ${basePath}.js must be removed`);
    assert.deepEqual(Object.keys(tsMod).sort(), expectedExports.slice().sort());
  }
});

test('M13-W9 RED/GREEN: all 4 migrated modules preserve exact runtime contracts under Node 22 strip-types', () => {
  const demoHtmlDefault = demoGatePageTs.renderDemoAccessGateHtml({ turnstileSiteKey: 'site-key-1' });
  assert.match(demoHtmlDefault, /data-demo-access-gate="true"/);
  assert.match(demoHtmlDefault, /value="hardware" checked/);
  const demoHtmlTiles = demoGatePageTs.renderDemoAccessGateHtml({ preselectedCategory: 'tiles' });
  assert.match(demoHtmlTiles, /value="tiles" checked/);

  const controlHtml = controlMvpPageTs.renderPlatformControlMvpHtml({ provisioningMode: 'pool', emailProvider: 'resend' });
  assert.match(controlHtml, /<html/i);

  const prefill = publicSignupPageTs.parseSignupPrefillParams('?category=tiles&trial=14&source=demo');
  assert.equal(prefill.category, 'Tiles & Ceramics');
  assert.equal(prefill.trialDays, 14);
  assert.equal(prefill.source, 'demo');
  const signupHtml = publicSignupPageTs.renderPublicSignupHtml({ prefill: '?category=tiles&trial=14&source=demo' });
  assert.match(signupHtml, /Tiles &amp; Ceramics|Tiles & Ceramics/);

  assert.equal(unitDisplayTs.cleanSafeText('  Hello  ', 20), 'Hello');
  assert.equal(unitDisplayTs.cleanSafeText('Hello\nWorld', 20), null);
  assert.equal(unitDisplayTs.validateUnitShortName('Box'), 'Box');
  assert.equal(unitDisplayTs.validateUnitShortName(''), '');
  assert.equal(unitDisplayTs.validateUnitShortName('too long name'), null);
  const meta = unitDisplayTs.resolveUnitDisplayMeta('Box');
  assert.equal(meta.shortName, 'Box');
  const unitConfig = unitDisplayTs.normalizeUnitConfig(
    { conversions: [{ unitName: 'Box', relationQty: 12, relationUnitName: 'pcs' }] },
    'pcs',
  );
  assert.equal(unitDisplayTs.formatCompoundStock(24, { baseUnit: 'pcs', unitConfig }), '2 Box');
  assert.equal(unitDisplayTs.resolveCompoundQuantityToBase({ Box: 2, pcs: 3 }, { baseUnit: 'pcs', unitConfig }), 27);
});

test('M13-W9 RED/GREEN (M13-F02 & M13-F06): all 57+ backend src/**/*.ts modules pass Node 22 strip + GAS audit, and src/modules/*.ts has zero c.req.query calls', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 57, `Expected at least 57 migrated backend .ts files, found ${tsFiles.length}`);

  const strippedSources = {};
  for (const relPath of tsFiles) {
    const raw = await readFile(join(ROOT, relPath), 'utf8');
    if (relPath.startsWith('src/modules/')) {
      assert.doesNotMatch(
        raw,
        /\bc\.req\.query\b/,
        `${relPath} must never call c.req.query (protectLogin rejects URL query strings fail-closed)`,
      );
    }
    const stripped = stripTypeScriptTypes(raw, { mode: 'strip' });
    const virtualJsPath = relPath.replace(/\.ts$/, '.ts-audit.js');
    strippedSources[virtualJsPath] = stripped;
  }

  const auditRes = auditMigratedM03GasRuntime(strippedSources);
  assert.equal(auditRes.status, 'MIGRATED_BACKEND_NO_DIRECT_GAS_RUNTIME');
  assert.equal(auditRes.files, tsFiles.length);
  assert.equal(auditRes.violations, 0);
});
