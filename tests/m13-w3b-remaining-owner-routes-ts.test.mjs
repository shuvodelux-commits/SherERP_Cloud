import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditMigratedM03GasRuntime } from '../scripts/audit-m03-forbidden-gas-runtime.mjs';
import * as quotationsChequesRoutesTs from '../src/modules/m06-owner-quotations-cheques-routes.ts';
import * as bankCashRoutesTs from '../src/modules/m08-owner-bank-cash-routes.ts';
import * as expenseFinanceRoutesTs from '../src/modules/m08-owner-expense-finance-routes.ts';
import * as partyCounterRoutesTs from '../src/modules/m08-owner-party-counter-routes.ts';
import * as settingsRoutesTs from '../src/modules/m09-owner-settings-routes.ts';
import * as smsRoutesTs from '../src/modules/m09-owner-sms-routes.ts';
import * as invoiceProfileRoutesTs from '../src/modules/m09-owner-invoice-profile-routes.ts';
import * as invoiceProfileTs from '../src/modules/m09-owner-invoice-profile.ts';
import * as quotationsChequesRoutesShim from '../src/modules/m06-owner-quotations-cheques-routes.js';
import * as bankCashRoutesShim from '../src/modules/m08-owner-bank-cash-routes.js';
import * as expenseFinanceRoutesShim from '../src/modules/m08-owner-expense-finance-routes.js';
import * as partyCounterRoutesShim from '../src/modules/m08-owner-party-counter-routes.js';
import * as settingsRoutesShim from '../src/modules/m09-owner-settings-routes.js';
import * as smsRoutesShim from '../src/modules/m09-owner-sms-routes.js';
import * as invoiceProfileRoutesShim from '../src/modules/m09-owner-invoice-profile-routes.js';
import * as invoiceProfileShim from '../src/modules/m09-owner-invoice-profile.js';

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

test('M13-W3b RED/GREEN: tsconfig.json includes all 8 Wave 3b modules and worker-env.d.ts declares Owner route flags & installer hooks', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const pattern of [
    'src/modules/m06-owner-quotations-cheques-routes.ts',
    'src/modules/m08-owner-bank-cash-routes.ts',
    'src/modules/m08-owner-expense-finance-routes.ts',
    'src/modules/m08-owner-party-counter-routes.ts',
    'src/modules/m09-owner-settings-routes.ts',
    'src/modules/m09-owner-sms-routes.ts',
    'src/modules/m09-owner-invoice-profile-routes.ts',
    'src/modules/m09-owner-invoice-profile.ts',
  ]) {
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }

  const envTypesSrc = readRepoFile('src/types/worker-env.d.ts');
  for (const symbol of [
    'OWNER_QUOTATIONS_CHEQUES_ENABLED?: string;',
    'OWNER_BANK_ENABLED?: string;',
    'OWNER_EXPENSE_FINANCE_ENABLED?: string;',
    'OWNER_PARTY_COUNTER_ENABLED?: string;',
    'OWNER_SETTINGS_ENABLED?: string;',
    'OWNER_INVOICE_PROFILE_ENABLED?: string;',
    'limitLogoBody?: HonoRouteMiddlewareLike<TEnv>;',
    'fetchImpl?: typeof fetch;',
  ]) {
    assert.ok(
      envTypesSrc.includes(symbol),
      `src/types/worker-env.d.ts must declare ${symbol}`,
    );
  }
});

test('M13-W3b RED/GREEN: all 8 remaining active Owner route/profile modules are migrated to erasable strict .ts with 1-line .js shims preserving 100% export parity', () => {
  const pairs = [
    ['src/modules/m06-owner-quotations-cheques-routes', quotationsChequesRoutesTs, quotationsChequesRoutesShim],
    ['src/modules/m08-owner-bank-cash-routes', bankCashRoutesTs, bankCashRoutesShim],
    ['src/modules/m08-owner-expense-finance-routes', expenseFinanceRoutesTs, expenseFinanceRoutesShim],
    ['src/modules/m08-owner-party-counter-routes', partyCounterRoutesTs, partyCounterRoutesShim],
    ['src/modules/m09-owner-settings-routes', settingsRoutesTs, settingsRoutesShim],
    ['src/modules/m09-owner-sms-routes', smsRoutesTs, smsRoutesShim],
    ['src/modules/m09-owner-invoice-profile-routes', invoiceProfileRoutesTs, invoiceProfileRoutesShim],
    ['src/modules/m09-owner-invoice-profile', invoiceProfileTs, invoiceProfileShim],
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

test('M13-W3b RED/GREEN: all 7 migrated Owner route installers enforce fail-closed deps, default-OFF 404, unauthenticated denial, and invoice-profile validation', async () => {
  const installers = [
    [quotationsChequesRoutesTs.registerOwnerQuotationsChequesRoutes, 'GET', '/api/owner/quotations', { OWNER_QUOTATIONS_CHEQUES_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }, 401],
    [bankCashRoutesTs.registerOwnerBankCashRoutes, 'GET', '/api/owner/bank/accounts', { OWNER_BANK_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }, 401],
    [expenseFinanceRoutesTs.registerOwnerExpenseFinanceRoutes, 'GET', '/api/owner/expenses/settings', { OWNER_EXPENSE_FINANCE_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }, 401],
    [partyCounterRoutesTs.registerOwnerPartyCounterRoutes, 'GET', '/api/owner/counter/bootstrap', { OWNER_PARTY_COUNTER_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }, 401],
    [settingsRoutesTs.registerOwnerSettingsRoutes, 'GET', '/api/owner/settings', { OWNER_SETTINGS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }, 401],
    [smsRoutesTs.registerOwnerSmsRoutes, 'GET', '/api/owner/sms/settings', { OWNER_SETTINGS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }, 401],
    [invoiceProfileRoutesTs.registerOwnerInvoiceProfileRoutes, 'GET', '/api/owner/invoice-profile', { OWNER_INVOICE_PROFILE_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }, 403],
  ];

  for (const [registerFn, method, path, onEnv, unauthStatus] of installers) {
    assert.throws(() => registerFn({}, {}), TypeError, `${path} installer must reject missing dependencies`);

    const routes = new Map();
    const app = {
      get(p, ...handlers) { routes.set('GET ' + p, handlers); },
      post(p, ...handlers) { routes.set('POST ' + p, handlers); },
    };
    const noop = async (_c, next) => next();
    registerFn(app, {
      protectLogin: noop,
      limitBody: noop,
      limitLogoBody: noop,
      currentOwnerContext: async () => null,
    });

    const handlers = routes.get(`${method} ${path}`);
    assert.ok(handlers, `Expected ${method} ${path} to be registered`);

    const runRoute = async (env) => {
      const c = {
        env,
        req: {
          url: `https://owner.example.test${path}`,
          header: () => 'application/json',
          text: async () => '{}',
          json: async () => ({}),
          param: () => 'ID-1',
        },
        header() {},
        notFound: () => ({ status: 404, body: null }),
        json: (body, status = 200) => ({ status, body }),
        body: (data, status = 200) => ({ status, data }),
      };
      let idx = 0;
      const next = async () => {
        const fn = handlers[idx++];
        return fn ? fn(c, next) : undefined;
      };
      return next();
    };

    const offRes = await runRoute({});
    assert.equal(offRes.status, 404, `${method} ${path} must stay 404 when default-OFF`);

    const unauthRes = await runRoute(onEnv);
    assert.equal(unauthRes.status, unauthStatus, `${method} ${path} must return ${unauthStatus} when unauthenticated`);
  }

  // m09-owner-invoice-profile.ts runtime parity spot-check
  const def = invoiceProfileTs.defaultInvoiceProfile();
  assert.equal(invoiceProfileTs.INVOICE_PROFILE_KEY, 'HisabIQ Invoice Studio v1');
  assert.deepEqual(invoiceProfileTs.normalizeInvoiceProfile(def), def);
  assert.throws(
    () => invoiceProfileTs.normalizeInvoiceProfile({ ...def, template: 'Unsupported' }),
    TypeError,
  );
});

test('M13-W3b RED/GREEN (M13-F02 & M13-F06): all 22+ backend src/**/*.ts modules pass Node 22 strip + GAS audit, and src/modules/*.ts has zero c.req.query calls', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 22, `Expected at least 22 migrated backend .ts files, found ${tsFiles.length}`);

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
