import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditMigratedM03GasRuntime } from '../scripts/audit-m03-forbidden-gas-runtime.mjs';
import * as emailProviderTs from '../src/notifications/email-provider.ts';
import * as otpEmailSenderTs from '../src/notifications/otp-email-sender.ts';
import * as smsProviderTs from '../src/notifications/sms-provider.ts';
import * as staffRbacPolicyTs from '../src/auth/m04-staff-rbac-policy.ts';
import * as sessionTokenTs from '../src/auth/session-token.ts';
import * as emailProviderShim from '../src/notifications/email-provider.js';
import * as otpEmailSenderShim from '../src/notifications/otp-email-sender.js';
import * as smsProviderShim from '../src/notifications/sms-provider.js';
import * as staffRbacPolicyShim from '../src/auth/m04-staff-rbac-policy.js';
import * as sessionTokenShim from '../src/auth/session-token.js';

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

test('M13-W2 RED/GREEN: tsconfig.json includes notifications & auth TS targets and worker-env.d.ts declares NotificationWorkerEnv & Staff RBAC types', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const pattern of [
    'src/types/**/*.d.ts',
    'src/backup/**/*.ts',
    'src/modules/m12-*.ts',
    'src/notifications/**/*.ts',
    'src/auth/m04-staff-rbac-policy.ts',
    'src/auth/session-token.ts',
  ]) {
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }

  const envTypesSrc = readRepoFile('src/types/worker-env.d.ts');
  for (const symbol of [
    'export interface NotificationWorkerEnv',
    'export interface StaffModulePermissionEntry',
    'export interface StaffPermissionMap',
    'EMAIL_PROVIDER?: string',
    'SMS_PROVIDER?: string',
  ]) {
    assert.ok(
      envTypesSrc.includes(symbol),
      `src/types/worker-env.d.ts must declare ${symbol}`,
    );
  }
});

test('M13-W2 RED/GREEN: all 5 Wave 2 auth & notifications modules are migrated to erasable strict .ts with 1-line .js forwarding shims preserving 100% export parity', () => {
  const pairs = [
    ['src/notifications/email-provider', emailProviderTs, emailProviderShim],
    ['src/notifications/otp-email-sender', otpEmailSenderTs, otpEmailSenderShim],
    ['src/notifications/sms-provider', smsProviderTs, smsProviderShim],
    ['src/auth/m04-staff-rbac-policy', staffRbacPolicyTs, staffRbacPolicyShim],
    ['src/auth/session-token', sessionTokenTs, sessionTokenShim],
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

test('M13-W2 RED/GREEN: migrated auth & notifications .ts modules preserve exact runtime contracts under Node 22 strip-types', async () => {
  // 1. session-token.ts
  const token = sessionTokenTs.createOpaqueSessionToken();
  assert.match(token, /^[0-9a-f]{64}$/);
  const hash = await sessionTokenTs.hashOpaqueSessionToken(token);
  assert.match(hash || '', /^[0-9a-f]{64}$/);
  assert.notEqual(hash, token);
  assert.equal(await sessionTokenTs.hashOpaqueSessionToken('not-hex'), null);

  // 2. m04-staff-rbac-policy.ts fail-closed & delete-window parity
  assert.equal(staffRbacPolicyTs.STAFF_SESSION_COOKIE, '__Host-shererp-staff-session');
  assert.equal(staffRbacPolicyTs.STAFF_SHOP_COOKIE, '__Host-shererp-staff-shop');
  assert.deepEqual(
    staffRbacPolicyTs.resolveStaffRouteRequirement('POST', '/api/owner/backup/r2/snapshot'),
    { ownerOnly: true, module: null, action: null },
  );
  assert.deepEqual(
    staffRbacPolicyTs.resolveStaffRouteRequirement('POST', '/api/owner/sync/delta'),
    { ownerOnly: false, module: 'dashboard', action: 'view' },
  );
  const restrictedStaff = {
    authenticated: true,
    role: 'Cashier',
    permissions: { dashboard: { view: true }, sales: { view: true, delete: '3' } },
  };
  assert.equal(
    staffRbacPolicyTs.evaluateStaffRouteAccess('GET', '/api/owner/dashboard', restrictedStaff).allowed,
    true,
  );
  assert.equal(
    staffRbacPolicyTs.evaluateStaffRouteAccess('GET', '/api/owner/settings', restrictedStaff).allowed,
    false,
  );
  assert.equal(
    staffRbacPolicyTs.evaluateStaffDeleteWindow(restrictedStaff, 'sales', '2026-12-18', '2026-12-20').allowed,
    true,
  );
  assert.equal(
    staffRbacPolicyTs.evaluateStaffDeleteWindow(restrictedStaff, 'sales', '2026-12-10', '2026-12-20').allowed,
    false,
  );

  // 3. email-provider.ts & otp-email-sender.ts
  assert.equal(emailProviderTs.resolveEmailProviderMode({}), 'disabled');
  assert.equal(emailProviderTs.resolveEmailProviderMode({ EMAIL_PROVIDER: 'Resend' }), 'resend');
  const otpMail = otpEmailSenderTs.buildOtpEmail({ otpCode: '482910', purpose: 'signup', businessName: 'Hisab Test' });
  assert.match(otpMail.subject, /482910/);
  assert.match(otpMail.html, /482910/);
  const disabledSend = await otpEmailSenderTs.sendOtpEmail({}, { to: 'owner@example.com', otpCode: '482910' });
  assert.equal(disabledSend.sent, false);
  assert.equal(disabledSend.skipped, true);

  // 4. sms-provider.ts SSRF guard & default-OFF
  assert.equal(smsProviderTs.validateSafeHttpsGatewayUrl('http://sms.example.com'), null);
  assert.equal(smsProviderTs.validateSafeHttpsGatewayUrl('https://127.0.0.1/send'), null);
  assert.equal(smsProviderTs.validateSafeHttpsGatewayUrl('https://169.254.169.254/latest'), null);
  assert.equal(
    smsProviderTs.validateSafeHttpsGatewayUrl('https://smsplus.sslwireless.com/api/v3/send-sms'),
    'https://smsplus.sslwireless.com/api/v3/send-sms',
  );
  assert.equal(smsProviderTs.getSmsGatewayStatus({}).configured, false);
});

test('M13-W2 RED/GREEN (M13-F02): all 9+ backend src/**/*.ts modules strip cleanly under Node 22 and pass M03 forbidden GAS-runtime AST audit', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 9, `Expected at least 9 migrated backend .ts files, found ${tsFiles.length}`);

  const strippedSources = {};
  for (const relPath of tsFiles) {
    const raw = await readFile(join(ROOT, relPath), 'utf8');
    const stripped = stripTypeScriptTypes(raw, { mode: 'strip' });
    const virtualJsPath = relPath.replace(/\.ts$/, '.ts-audit.js');
    strippedSources[virtualJsPath] = stripped;
  }

  const auditRes = auditMigratedM03GasRuntime(strippedSources);
  assert.equal(auditRes.status, 'MIGRATED_BACKEND_NO_DIRECT_GAS_RUNTIME');
  assert.equal(auditRes.files, tsFiles.length);
  assert.equal(auditRes.violations, 0);
});
