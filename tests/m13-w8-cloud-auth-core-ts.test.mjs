import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditMigratedM03GasRuntime } from '../scripts/audit-m03-forbidden-gas-runtime.mjs';
import * as googleIdTokenTs from '../src/auth/google-id-token.ts';
import * as staffSessionScopeTs from '../src/auth/m04-shop-staff-session-scope.ts';
import * as trustedDevicePinTs from '../src/auth/m04-owner-trusted-device-pin.ts';
import * as staffBrowserAuthTs from '../src/auth/m04-owner-staff-browser-auth.ts';
import * as ownerRecoveryTs from '../src/auth/platform-owner-recovery.ts';
import * as signupRequestsTs from '../src/auth/platform-signup-requests.ts';
import * as demoAccessGateTs from '../src/auth/demo-access-gate.ts';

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

test('M13-W8 RED/GREEN: tsconfig.json includes all 7 Wave 8 cloud auth modules and worker-env.d.ts declares Demo/Bootstrap env keys', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const pattern of [
    'src/auth/google-id-token.ts',
    'src/auth/m04-shop-staff-session-scope.ts',
    'src/auth/m04-owner-trusted-device-pin.ts',
    'src/auth/m04-owner-staff-browser-auth.ts',
    'src/auth/platform-owner-recovery.ts',
    'src/auth/platform-signup-requests.ts',
    'src/auth/demo-access-gate.ts',
  ]) {
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }

  const envTypesSrc = readRepoFile('src/types/worker-env.d.ts');
  for (const symbol of [
    'DEMO_DB?: D1DatabaseLike;',
    'DEMO_SESSION_SECRET?: string;',
    'SHOP_BOOTSTRAP_MIGRATION_SQL?:',
  ]) {
    assert.ok(
      envTypesSrc.includes(symbol),
      `src/types/worker-env.d.ts must declare ${symbol}`,
    );
  }
});

test('M13-W8 RED/GREEN: all 7 Tier 1 src/auth/* modules are migrated directly to strict erasable .ts with zero legacy .js files', () => {
  const modules = [
    ['src/auth/google-id-token', googleIdTokenTs, ['normalizeGoogleGmail', 'verifyGoogleLoginIdToken']],
    ['src/auth/m04-shop-staff-session-scope', staffSessionScopeTs, ['canonicalStaffLoginPhone', 'loginStaffForShop', 'requestValues', 'revokeStaffForShop', 'trustedShop', 'validateStaffForShop']],
    ['src/auth/m04-owner-trusted-device-pin', trustedDevicePinTs, ['QUICK_PIN_LOCK_MS', 'QUICK_PIN_MAX_FAILURES', 'QUICK_PIN_PBKDF2_ITERATIONS', 'TRUSTED_DEVICE_LIFETIME_MS', 'disableOwnerQuickPin', 'hashOwnerQuickPin', 'isAcceptableQuickPin', 'listOwnerTrustedDevices', 'quickLoginOwnerWithPinAndDevice', 'readOwnerQuickPinStatus', 'registerOwnerQuickPinAndDevice', 'revokeOwnerTrustedDevice', 'verifyOwnerQuickPin']],
    ['src/auth/m04-owner-staff-browser-auth', staffBrowserAuthTs, ['activateOwnerStaffAccount', 'extractAllowedModules', 'hasStaffModulePermission', 'hashOwnerStaffPassword', 'issueOwnerStaffInvite', 'loginOwnerStaff', 'reissueOwnerStaffInvite', 'revokeOwnerStaffSession', 'validateOwnerStaffSession', 'verifyOwnerStaffPassword']],
    ['src/auth/platform-owner-recovery', ownerRecoveryTs, ['freezeOwnerShop', 'listOwnerRecoveryEvents', 'recoverOwnerAccountGmail', 'unfreezeOwnerShop']],
    ['src/auth/platform-signup-requests', signupRequestsTs, ['BD_BUSINESS_CATEGORIES', 'approveBusinessSignup', 'bootstrapApprovedPoolShop', 'listBusinessSignups', 'rejectBusinessSignup', 'submitBusinessSignup']],
    ['src/auth/demo-access-gate', demoAccessGateTs, ['DEMO_CATEGORIES', 'DEMO_CATEGORY_IDS', 'DEMO_OTP_COOLDOWN_MS', 'DEMO_OTP_MAX_ATTEMPTS', 'DEMO_OTP_MAX_PER_DAY', 'DEMO_OTP_TTL_MS', 'DEMO_SESSION_COOKIE', 'DEMO_SESSION_TTL_MS', 'buildDemoSessionClearCookie', 'buildDemoSessionSetCookie', 'ensureDemoTables', 'hasDemoEmailProviderConfigured', 'issueDemoChallenge', 'maskBdMobile', 'maskGmail', 'normalizeDemoBdMobile', 'normalizeDemoCategory', 'normalizeDemoGmail', 'readVerifiedDemoSession', 'resolveDemoSigningSecret', 'verifyDemoChallenge']],
  ];

  for (const [basePath, tsMod, expectedExports] of modules) {
    assert.equal(existsSync(join(ROOT, `${basePath}.ts`)), true, `Missing migrated ${basePath}.ts`);
    assert.equal(existsSync(join(ROOT, `${basePath}.js`)), false, `Legacy ${basePath}.js must be removed`);
    assert.deepEqual(Object.keys(tsMod).sort(), expectedExports.slice().sort());
  }
});

test('M13-W8 RED/GREEN: all 7 migrated cloud auth .ts modules preserve exact fail-closed runtime contracts under Node 22 strip-types', async () => {
  // 1. google-id-token.ts
  assert.equal(googleIdTokenTs.normalizeGoogleGmail('Owner.One@GMAIL.COM'), 'owner.one@gmail.com');
  assert.equal(googleIdTokenTs.normalizeGoogleGmail('owner@yahoo.com'), null);
  const reasons = [];
  assert.equal(
    await googleIdTokenTs.verifyGoogleLoginIdToken({ token: 'bad', onRejected: (r) => reasons.push(r) }),
    null,
  );
  assert.deepEqual(reasons, ['input']);

  // 2. m04-shop-staff-session-scope.ts
  assert.equal(staffSessionScopeTs.canonicalStaffLoginPhone('+880 ১৭১১-২২৩৩৪৪'), '01711223344');
  assert.equal(staffSessionScopeTs.canonicalStaffLoginPhone('invalid'), null);
  assert.deepEqual(staffSessionScopeTs.requestValues({ a: 1, b: 2 }, ['a', 'b']), { a: 1, b: 2 });
  assert.equal(staffSessionScopeTs.requestValues({ a: 1, extra: 2 }, ['a']), null);
  assert.equal(await staffSessionScopeTs.trustedShop(null, 'bad-uuid'), null);
  assert.deepEqual(await staffSessionScopeTs.loginStaffForShop(null, {}), { authenticated: false });

  // 3. m04-owner-trusted-device-pin.ts
  assert.equal(trustedDevicePinTs.QUICK_PIN_PBKDF2_ITERATIONS, 100_000);
  assert.equal(trustedDevicePinTs.isAcceptableQuickPin('123456'), false);
  assert.equal(trustedDevicePinTs.isAcceptableQuickPin('492817'), true);
  assert.equal(await trustedDevicePinTs.hashOwnerQuickPin('000000'), null);
  assert.deepEqual(await trustedDevicePinTs.readOwnerQuickPinStatus(null, {}), {
    status: 'invalid',
    configured: false,
    mobileKey: null,
    updatedAtMs: null,
    lockedUntilMs: 0,
  });

  // 4. m04-owner-staff-browser-auth.ts
  assert.equal(await staffBrowserAuthTs.hashOwnerStaffPassword('short'), null);
  assert.equal(await staffBrowserAuthTs.verifyOwnerStaffPassword('password123', 'sha256:legacy'), false);
  assert.deepEqual(
    staffBrowserAuthTs.extractAllowedModules({ dashboard: { view: true }, sales: { add: true }, empty: {} }),
    ['dashboard', 'sales'],
  );
  assert.equal(
    staffBrowserAuthTs.hasStaffModulePermission(
      { authenticated: true, role: 'Cashier', permissions: { sales: { view: true, delete: '3' } } },
      'sales',
      'delete',
    ),
    true,
  );
  assert.equal(
    staffBrowserAuthTs.hasStaffModulePermission(
      { authenticated: true, role: 'Cashier', permissions: { sales: { view: true } } },
      'settings',
      'view',
    ),
    false,
  );

  // 5. platform-owner-recovery.ts
  assert.deepEqual(await ownerRecoveryTs.freezeOwnerShop(null, 'tok', {}), { status: 'unavailable' });
  assert.deepEqual(await ownerRecoveryTs.unfreezeOwnerShop(null, 'tok', {}), { status: 'unavailable' });
  assert.deepEqual(await ownerRecoveryTs.recoverOwnerAccountGmail(null, 'tok', {}), { status: 'unavailable' });
  assert.deepEqual(await ownerRecoveryTs.listOwnerRecoveryEvents(null, 'tok', {}), { status: 'unavailable' });

  // 6. platform-signup-requests.ts
  assert.equal(signupRequestsTs.BD_BUSINESS_CATEGORIES.length, 15);
  assert.equal((await signupRequestsTs.submitBusinessSignup(null, {})).status, 'unavailable');
  assert.deepEqual(await signupRequestsTs.listBusinessSignups(null, 'tok'), { status: 'unavailable' });
  assert.deepEqual(await signupRequestsTs.approveBusinessSignup(null, 'tok'), { status: 'unavailable' });
  assert.deepEqual(await signupRequestsTs.bootstrapApprovedPoolShop(null, 'tok'), { status: 'unavailable' });
  assert.deepEqual(await signupRequestsTs.rejectBusinessSignup(null, 'tok'), { status: 'unavailable' });

  // 7. demo-access-gate.ts
  assert.equal(demoAccessGateTs.DEMO_SESSION_COOKIE, '__Host-hisabiq-demo-session');
  assert.equal(demoAccessGateTs.DEMO_CATEGORY_IDS.length, 6);
  assert.equal(demoAccessGateTs.normalizeDemoCategory('TILES'), 'tiles');
  assert.equal(demoAccessGateTs.normalizeDemoGmail('user+alias@gmail.com'), null);
  assert.equal(demoAccessGateTs.normalizeDemoBdMobile('০১৭১১-২২৩৩৪৪'), '01711223344');
  assert.equal(demoAccessGateTs.maskGmail('owner@gmail.com'), 'o***r@gmail.com');
  assert.equal(demoAccessGateTs.maskBdMobile('01711223344'), '017****3344');
  assert.equal(demoAccessGateTs.resolveDemoSigningSecret({}), null);
  assert.equal(demoAccessGateTs.hasDemoEmailProviderConfigured({}), false);
  const demoEnv = { DEMO_SESSION_SECRET: 'demo-secret-value-0123456789' };
  const issued = await demoAccessGateTs.issueDemoChallenge(demoEnv, {
    gmail: 'owner@gmail.com',
    mobile: '01711223344',
    category: 'tiles',
    shopName: 'Demo Tile House',
    nowMs: 1_800_000_000_000,
  });
  assert.equal(issued.ok, true);
  const verified = await demoAccessGateTs.verifyDemoChallenge(demoEnv, {
    challengeToken: issued.challengeToken,
    otpCode: issued.otpCode,
    gmail: 'owner@gmail.com',
    mobile: '01711223344',
    nowMs: 1_800_000_001_000,
  });
  assert.equal(verified.ok, true);
  const cookieHeader = demoAccessGateTs.buildDemoSessionSetCookie(verified.cookieValue).split(';')[0];
  const session = await demoAccessGateTs.readVerifiedDemoSession(demoEnv, cookieHeader, { nowMs: 1_800_000_002_000 });
  assert.equal(session?.category, 'tiles');
  assert.match(demoAccessGateTs.buildDemoSessionClearCookie(), /Max-Age=0/);
});

test('M13-W8 backlog RED/GREEN: quickLoginOwnerWithPinAndDevice fails closed before DB reads when controlDb.batch is missing (no optional chaining)', async () => {
  let prepareCalls = 0;
  const dbWithoutBatch = {
    prepare() {
      prepareCalls += 1;
      return {
        bind() {
          return {
            async first() {
              return null;
            },
            async run() {
              return { success: true };
            },
          };
        },
      };
    },
  };

  const quickLoginRes = await trustedDevicePinTs.quickLoginOwnerWithPinAndDevice(dbWithoutBatch, {
    mobile: '01711223344',
    pin: '492817',
    deviceToken: 'a'.repeat(64),
    nowMs: 1_800_000_000_000,
  });
  assert.deepEqual(quickLoginRes, { authenticated: false });
  assert.equal(prepareCalls, 0, 'quickLoginOwnerWithPinAndDevice must fail closed before calling controlDb.prepare when batch is missing');

  const regRes = await trustedDevicePinTs.registerOwnerQuickPinAndDevice(dbWithoutBatch, {
    shopId: '11111111-1111-4111-8111-111111111111',
    ownerSubject: 'sub-1',
    mobile: '01711223344',
    pin: '492817',
    nowMs: 1_800_000_000_000,
  });
  assert.deepEqual(regRes, { status: 'unavailable' });

  const disableRes = await trustedDevicePinTs.disableOwnerQuickPin(dbWithoutBatch, {
    shopId: '11111111-1111-4111-8111-111111111111',
    nowMs: 1_800_000_000_000,
  });
  assert.deepEqual(disableRes, { status: 'invalid' });
  assert.equal(prepareCalls, 0);

  const pinSrc = readRepoFile('src/auth/m04-owner-trusted-device-pin.ts');
  assert.doesNotMatch(
    pinSrc,
    /controlDb\.batch\?\./,
    'm04-owner-trusted-device-pin.ts must guard controlDb.batch explicitly instead of using optional chaining',
  );
});

test('M13-W8 RED/GREEN (M13-F02 & M13-F06): all 53+ backend src/**/*.ts modules pass Node 22 strip + GAS audit, and src/modules/*.ts has zero c.req.query calls', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 53, `Expected at least 53 migrated backend .ts files, found ${tsFiles.length}`);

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
