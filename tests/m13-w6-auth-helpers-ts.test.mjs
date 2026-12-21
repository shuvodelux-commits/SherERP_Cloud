import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditMigratedM03GasRuntime } from '../scripts/audit-m03-forbidden-gas-runtime.mjs';
import * as turnstileVerifyTs from '../src/auth/turnstile-verify.ts';
import * as emailOtpTs from '../src/auth/platform-email-otp.ts';
import * as shopEntitlementsTs from '../src/auth/platform-shop-entitlements.ts';
import * as staffSimpleCodeTs from '../src/auth/platform-staff-simple-code.ts';
import * as ownerSessionDeadlineTs from '../src/auth/platform-owner-session-deadline.ts';
import * as turnstileVerifyShim from '../src/auth/turnstile-verify.js';
import * as emailOtpShim from '../src/auth/platform-email-otp.js';
import * as shopEntitlementsShim from '../src/auth/platform-shop-entitlements.js';
import * as staffSimpleCodeShim from '../src/auth/platform-staff-simple-code.js';
import * as ownerSessionDeadlineShim from '../src/auth/platform-owner-session-deadline.js';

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

test('M13-W6 RED/GREEN: tsconfig.json includes all 5 Wave 6 auth helpers and worker-env.d.ts declares Turnstile env keys', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const pattern of [
    'src/auth/turnstile-verify.ts',
    'src/auth/platform-email-otp.ts',
    'src/auth/platform-shop-entitlements.ts',
    'src/auth/platform-staff-simple-code.ts',
    'src/auth/platform-owner-session-deadline.ts',
  ]) {
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }

  const envTypesSrc = readRepoFile('src/types/worker-env.d.ts');
  for (const symbol of [
    'TURNSTILE_SECRET?: string;',
    'TURNSTILE_SITE_KEY?: string;',
    'TURNSTILE_HOSTNAMES?: string;',
  ]) {
    assert.ok(
      envTypesSrc.includes(symbol),
      `src/types/worker-env.d.ts must declare ${symbol}`,
    );
  }
});

test('M13-W6 RED/GREEN: all 5 Wave 6 auth helper modules are migrated to erasable strict .ts with 1-line .js shims preserving 100% export parity', () => {
  const pairs = [
    ['src/auth/turnstile-verify', turnstileVerifyTs, turnstileVerifyShim],
    ['src/auth/platform-email-otp', emailOtpTs, emailOtpShim],
    ['src/auth/platform-shop-entitlements', shopEntitlementsTs, shopEntitlementsShim],
    ['src/auth/platform-staff-simple-code', staffSimpleCodeTs, staffSimpleCodeShim],
    ['src/auth/platform-owner-session-deadline', ownerSessionDeadlineTs, ownerSessionDeadlineShim],
  ];

  for (const [basePath, tsMod, jsShim] of pairs) {
    assert.equal(existsSync(join(ROOT, `${basePath}.ts`)), true, `Missing migrated ${basePath}.ts`);
    const shimSrc = readRepoFile(`${basePath}.js`).trim();
    const baseName = basePath.split('/').pop();
    assert.equal(
      shimSrc,
      `export * from './${baseName}.ts';`,
      `${basePath}.js must be a pure 1-line ESM forwarding shim to ${baseName}.ts`,
    );

    const tsExports = Object.keys(tsMod).sort();
    const shimExports = Object.keys(jsShim).sort();
    assert.ok(tsExports.length > 0, `${basePath}.ts must export symbols`);
    assert.deepEqual(shimExports, tsExports, `${basePath}.js shim must match ${basePath}.ts exports`);
    for (const key of tsExports) {
      assert.equal(jsShim[key], tsMod[key], `${basePath} export ${key} must be identical reference`);
    }
  }
});

test('M13-W6 RED/GREEN: all 5 migrated auth helpers preserve exact fail-closed runtime contracts under Node 22 strip-types', async () => {
  // 1. turnstile-verify.ts
  assert.equal(turnstileVerifyTs.isTurnstileConfigured({}), false);
  assert.equal(turnstileVerifyTs.isTurnstileConfigured({ TURNSTILE_SECRET: 'secret-123' }), true);
  assert.equal(turnstileVerifyTs.resolveTurnstileSiteKey({ TURNSTILE_SITE_KEY: '0x4AAAAAA_validKey' }), '0x4AAAAAA_validKey');
  assert.equal(turnstileVerifyTs.resolveTurnstileSiteKey({ TURNSTILE_SITE_KEY: '<script>' }), '');
  const skipped = await turnstileVerifyTs.verifyTurnstileToken(
    { url: 'https://hisabiq.example.test/signup' },
    {},
    '',
  );
  assert.deepEqual(skipped, { ok: true, skipped: true });
  const missingToken = await turnstileVerifyTs.verifyTurnstileToken(
    { url: 'https://hisabiq.example.test/signup' },
    { TURNSTILE_SECRET: 'secret-123' },
    '',
  );
  assert.equal(missingToken.ok, false);
  assert.equal(missingToken.status, 400);
  const okTurnstile = await turnstileVerifyTs.verifyTurnstileToken(
    { url: 'https://hisabiq.example.test/signup', headers: { get: () => '203.0.113.10' } },
    { TURNSTILE_SECRET: 'secret-123' },
    'valid-token-value',
    {
      expectedAction: 'signup',
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ success: true, hostname: 'hisabiq.example.test', action: 'signup' }),
      }),
    },
  );
  assert.deepEqual(okTurnstile, {
    ok: true,
    skipped: false,
    hostname: 'hisabiq.example.test',
    action: 'signup',
  });
  const badHost = await turnstileVerifyTs.verifyTurnstileToken(
    { url: 'https://hisabiq.example.test/signup' },
    { TURNSTILE_SECRET: 'secret-123' },
    'valid-token-value',
    {
      expectedAction: 'signup',
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ success: true, hostname: 'evil.example.test', action: 'signup' }),
      }),
    },
  );
  assert.equal(badHost.ok, false);
  assert.equal(badHost.status, 403);

  // 2. platform-email-otp.ts
  assert.equal(emailOtpTs.EMAIL_OTP_LIMITS.maxPerDay, 5);
  assert.equal(emailOtpTs.normalizeGmail('  Owner.Test+shop@GMAIL.COM '), 'owner.test+shop@gmail.com');
  assert.equal(emailOtpTs.normalizeGmail('owner@yahoo.com'), null);
  assert.equal(emailOtpTs.canonicalGmailKey('O.w.n.e.r+alias@gmail.com'), 'owner@gmail.com');
  assert.equal(emailOtpTs.normalizeOtpCode('১২৩৪৫৬'), '123456');
  assert.equal(emailOtpTs.normalizeOtpCode('12345'), null);
  assert.equal((await emailOtpTs.issueEmailOtp(null, { gmail: 'owner@gmail.com' })).status, 503);
  assert.equal((await emailOtpTs.verifyEmailOtp(null, {})).status, 503);

  // 3. platform-shop-entitlements.ts
  assert.equal(shopEntitlementsTs.PREMIUM_INVOICE_FEATURE, 'invoices.premium');
  assert.equal((await shopEntitlementsTs.setPlatformShopFeatureGrant(null, 'tok', {})).status, 'unavailable');
  assert.equal((await shopEntitlementsTs.listPlatformShopFeatureGrants(null, 'tok')).status, 'unavailable');
  const closedEnt = await shopEntitlementsTs.readShopEntitlementsFromControlDb(null, 'bad-id');
  assert.deepEqual(closedEnt, {
    tableReady: false,
    premiumInvoiceUnlocked: false,
    grantType: null,
    expiresAtMs: null,
  });

  // 4. platform-staff-simple-code.ts
  assert.equal((await staffSimpleCodeTs.issueStaffActivationCode(null, {})).status, 503);
  assert.equal((await staffSimpleCodeTs.consumeStaffActivationCode(null, {})).status, 503);
  const dummyDb = { prepare() { throw new Error('should not execute'); } };
  assert.equal((await staffSimpleCodeTs.issueStaffActivationCode(dummyDb, { shopId: 'not-uuid', mobile: '01711223344' })).status, 400);
  assert.equal((await staffSimpleCodeTs.consumeStaffActivationCode(dummyDb, { shopId: 'not-uuid', mobile: '01711223344', code: '123456' })).status, 400);

  // 5. platform-owner-session-deadline.ts
  assert.equal(ownerSessionDeadlineTs.OWNER_SESSION_MAX_AGE_SECONDS, 43200);
  assert.match(ownerSessionDeadlineTs.OWNER_SESSION_FRESH_SQL, /unixepoch\('subsec'\)/);
  assert.match(ownerSessionDeadlineTs.OWNER_SESSION_FRESH_SQL, /43200000/);
});

test('M13-W6 RED/GREEN (M13-F02 & M13-F06): all 39+ backend src/**/*.ts modules pass Node 22 strip + GAS audit, and src/modules/*.ts has zero c.req.query calls', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 39, `Expected at least 39 migrated backend .ts files, found ${tsFiles.length}`);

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
