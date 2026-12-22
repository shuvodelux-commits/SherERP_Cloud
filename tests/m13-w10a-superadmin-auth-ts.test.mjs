import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditMigratedM03GasRuntime } from '../scripts/audit-m03-forbidden-gas-runtime.mjs';
import * as trustedSessionTs from '../src/auth/platform-admin-trusted-session.ts';
import * as superAdminSessionTs from '../src/auth/platform-superadmin-session.ts';
import * as superAdminBootstrapTs from '../src/auth/platform-superadmin-bootstrap.ts';
import * as firstAdminEnrollmentTs from '../src/auth/browser-first-admin-enrollment.ts';
import * as firstAdminSetupTs from '../src/auth/browser-first-admin-setup.ts';
import * as adminRecoveryTs from '../src/auth/platform-admin-recovery.ts';
import * as shopReservationsTs from '../src/auth/platform-shop-reservations.ts';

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

test('M13-W10a RED/GREEN: tsconfig.json includes all 7 Wave 10a Super Admin auth modules and worker-env.d.ts declares PLATFORM_* keys', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const pattern of [
    'src/auth/platform-admin-trusted-session.ts',
    'src/auth/platform-superadmin-session.ts',
    'src/auth/platform-superadmin-bootstrap.ts',
    'src/auth/browser-first-admin-enrollment.ts',
    'src/auth/browser-first-admin-setup.ts',
    'src/auth/platform-admin-recovery.ts',
    'src/auth/platform-shop-reservations.ts',
  ]) {
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }

  const envTypesSrc = readRepoFile('src/types/worker-env.d.ts');
  for (const symbol of [
    'PLATFORM_BOOTSTRAP_CODE?: string;',
    'PLATFORM_BROWSER_SETUP?: string;',
    'PLATFORM_CLIENT_ID?: string;',
    'PLATFORM_FACTOR_ENCRYPTION_KEY?: string;',
  ]) {
    assert.ok(
      envTypesSrc.includes(symbol),
      `src/types/worker-env.d.ts must declare ${symbol}`,
    );
  }
});

test('M13-W10a RED/GREEN: all 7 Wave 10a Super Admin modules are migrated directly to strict erasable .ts with zero legacy .js files', () => {
  const modules = [
    ['src/auth/platform-admin-trusted-session', trustedSessionTs, ['PLATFORM_ADMIN_TRUSTED_SESSION_DAYS', 'PLATFORM_ADMIN_TRUSTED_SESSION_MS', 'PLATFORM_ADMIN_TRUSTED_SESSION_SECONDS']],
    ['src/auth/platform-superadmin-session', superAdminSessionTs, ['CURRENT_PLATFORM_ADMIN_FROM', 'issuePlatformSuperAdminSession', 'matchingStep', 'revokePlatformSuperAdminSession', 'signOutPlatformBrowser', 'validatePlatformSuperAdminSession']],
    ['src/auth/platform-superadmin-bootstrap', superAdminBootstrapTs, ['bootstrapPlatformSuperAdmin', 'readPlatformSetupNonce']],
    ['src/auth/browser-first-admin-enrollment', firstAdminEnrollmentTs, ['commitFirstAdminEnrollment']],
    ['src/auth/browser-first-admin-setup', firstAdminSetupTs, ['beginBrowserSetup', 'browserSetupConfigured', 'decryptBrowserAdminFactor', 'finishBrowserSetup', 'generateEncryptedBrowserAdminFactor', 'readBrowserAdminFactor', 'readBrowserAdminFactorRecord', 'verifyBrowserSetupGoogle']],
    ['src/auth/platform-admin-recovery', adminRecoveryTs, ['beginAdminMfaRecovery', 'finishAdminMfaRecovery', 'issueAdminRecoveryCodes']],
    ['src/auth/platform-shop-reservations', shopReservationsTs, ['reservePlatformShop']],
  ];

  for (const [basePath, tsMod, expectedExports] of modules) {
    assert.equal(existsSync(join(ROOT, `${basePath}.ts`)), true, `Missing migrated ${basePath}.ts`);
    assert.equal(existsSync(join(ROOT, `${basePath}.js`)), false, `Legacy ${basePath}.js must be removed`);
    assert.deepEqual(Object.keys(tsMod).sort(), expectedExports.slice().sort());
  }
});

test('M13-W10a RED/GREEN: all 7 migrated Super Admin .ts modules preserve exact fail-closed runtime contracts under Node 22 strip-types', async () => {
  // 1. platform-admin-trusted-session.ts
  assert.equal(trustedSessionTs.PLATFORM_ADMIN_TRUSTED_SESSION_DAYS, 15);
  assert.equal(trustedSessionTs.PLATFORM_ADMIN_TRUSTED_SESSION_MS, 15 * 24 * 60 * 60_000);
  assert.equal(trustedSessionTs.PLATFORM_ADMIN_TRUSTED_SESSION_SECONDS, 15 * 24 * 60 * 60);

  // 2. platform-superadmin-session.ts
  assert.match(superAdminSessionTs.CURRENT_PLATFORM_ADMIN_FROM, /platform_admin_sessions/);
  assert.equal(
    await superAdminSessionTs.issuePlatformSuperAdminSession({
      controlDb: null,
      clientId: 'test-client-id',
      totpSecret: 'short',
      factorVersion: 1,
      browserToken: 'a'.repeat(64),
      credential: 'tok',
      code: '123456',
    }),
    null,
  );
  assert.equal(await superAdminSessionTs.validatePlatformSuperAdminSession(null, 'bad-token'), null);
  assert.equal(await superAdminSessionTs.revokePlatformSuperAdminSession(null, 'bad-token'), false);
  assert.equal(await superAdminSessionTs.signOutPlatformBrowser(null, { sessionToken: 'bad', browserToken: 'bad' }), undefined);

  // 3. platform-superadmin-bootstrap.ts
  assert.equal(await superAdminBootstrapTs.readPlatformSetupNonce(null, 'bad-token'), null);
  const reasons = [];
  assert.equal(
    await superAdminBootstrapTs.bootstrapPlatformSuperAdmin({
      controlDb: null,
      clientId: 'test-client-id',
      setupToken: 'bad-token',
      credential: 'tok',
      onRejected: (r) => reasons.push(r),
    }),
    false,
  );
  assert.deepEqual(reasons, ['ticket_cookie']);

  // 4. browser-first-admin-setup.ts
  const hexKeyA = 'a'.repeat(64);
  const hexKeyB = 'b'.repeat(64);
  assert.equal(firstAdminSetupTs.browserSetupConfigured({}), false);
  assert.equal(
    firstAdminSetupTs.browserSetupConfigured({
      PLATFORM_BOOTSTRAP_CODE: hexKeyA,
      PLATFORM_FACTOR_ENCRYPTION_KEY: hexKeyA,
    }),
    false,
  );
  assert.equal(
    firstAdminSetupTs.browserSetupConfigured({
      PLATFORM_BOOTSTRAP_CODE: hexKeyA,
      PLATFORM_FACTOR_ENCRYPTION_KEY: hexKeyB,
    }),
    true,
  );
  const generated = await firstAdminSetupTs.generateEncryptedBrowserAdminFactor({
    PLATFORM_FACTOR_ENCRYPTION_KEY: hexKeyB,
  });
  assert.ok(generated && typeof generated.manualKey === 'string' && generated.manualKey.length === 32);
  const decrypted = await firstAdminSetupTs.decryptBrowserAdminFactor(
    { PLATFORM_FACTOR_ENCRYPTION_KEY: hexKeyB },
    generated.encryptedSecret,
  );
  assert.match(decrypted, /^[0-9a-f]{40}$/);
  assert.equal(await firstAdminSetupTs.readBrowserAdminFactor({}), null);

  // 5. platform-admin-recovery.ts
  assert.equal(await adminRecoveryTs.issueAdminRecoveryCodes({}, 'tok', '123456'), null);
  assert.equal(await adminRecoveryTs.beginAdminMfaRecovery({}, {}), null);
  assert.equal(await adminRecoveryTs.finishAdminMfaRecovery({}, {}), null);

  // 6. platform-shop-reservations.ts
  assert.deepEqual(
    await shopReservationsTs.reservePlatformShop(null, {
      operationId: 'bad-uuid',
      displayName: 'Test Shop',
      sessionToken: 'a'.repeat(64),
    }),
    { status: 'invalid' },
  );
  assert.deepEqual(
    await shopReservationsTs.reservePlatformShop(null, {
      operationId: '11111111-1111-4111-8111-111111111111',
      displayName: 'Test Shop',
      sessionToken: 'bad-token',
    }),
    { status: 'denied' },
  );
});

test('M13-W10a RED/GREEN (M13-F02 & M13-F06): all 64+ backend src/**/*.ts modules pass Node 22 strip + GAS audit, and src/modules/*.ts has zero c.req.query calls', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 64, `Expected at least 64 migrated backend .ts files, found ${tsFiles.length}`);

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
