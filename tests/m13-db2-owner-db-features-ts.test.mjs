// M13-DB2 RED/GREEN TDD suite: direct zero-shim strict TypeScript migration
// for the 7 active V2 Owner DB feature modules under src/db/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditMigratedM03GasRuntime } from '../scripts/audit-m03-forbidden-gas-runtime.mjs';
import {
  auditM03PrivateD1Terminals,
  readM03PrivateRuntimeSources,
} from '../scripts/audit-m03-run2-acceptance.mjs';
import * as posDraftsTs from '../src/db/m03-owner-pos-drafts.ts';
import * as importDraftsTs from '../src/db/m03-owner-import-purchase-drafts.ts';
import * as warrantySerialsTs from '../src/db/m03-owner-warranty-serials.ts';
import * as auditRecycleAlertsTs from '../src/db/m03-owner-audit-recycle-alerts.ts';
import * as chequesTs from '../src/db/m08-owner-cheques.ts';
import * as smsTs from '../src/db/m09-owner-sms.ts';
import * as quotationsTs from '../src/db/m06-owner-quotations.ts';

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

test('M13-DB2 RED/GREEN: tsconfig.json includes all 7 DB2 Owner DB feature modules', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const pattern of [
    'src/db/m03-owner-pos-drafts.ts',
    'src/db/m03-owner-import-purchase-drafts.ts',
    'src/db/m03-owner-warranty-serials.ts',
    'src/db/m03-owner-audit-recycle-alerts.ts',
    'src/db/m08-owner-cheques.ts',
    'src/db/m09-owner-sms.ts',
    'src/db/m06-owner-quotations.ts',
  ]) {
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }
});

test('M13-DB2 RED/GREEN: all 7 DB2 modules are migrated directly to strict erasable .ts with zero legacy .js files', () => {
  const modules = [
    [
      'src/db/m03-owner-pos-drafts',
      posDraftsTs,
      [
        'deleteOwnerSalesDraft',
        'findOwnerSalesByPhone',
        'listOwnerSalesDrafts',
        'previewOwnerPosProfit',
        'readOwnerSalesDraft',
        'readOwnerSalesDraftPreview',
        'saveOwnerSalesDraft',
        'updateOwnerSalesDraft',
      ],
    ],
    [
      'src/db/m03-owner-import-purchase-drafts',
      importDraftsTs,
      [
        'commitOwnerBulkImport',
        'previewOwnerBulkImport',
        'readOwnerImportBatches',
        'readOwnerPurchaseDrafts',
        'saveOwnerPurchaseDraft',
        'setOwnerPurchaseDraftStatus',
      ],
    ],
    [
      'src/db/m03-owner-warranty-serials',
      warrantySerialsTs,
      [
        'createOwnerWarrantyCase',
        'readOwnerWarrantyBootstrap',
        'registerOwnerProductSerials',
        'updateOwnerSerialStatus',
        'updateOwnerWarrantyCaseStatus',
      ],
    ],
    [
      'src/db/m03-owner-audit-recycle-alerts',
      auditRecycleAlertsTs,
      [
        'acknowledgeOwnerAlert',
        'readOwnerAuditLedger',
        'readOwnerOperationalAlerts',
        'readOwnerRecycleBin',
        'recordOwnerAuditEvent',
        'restoreOwnerRecycleBinItem',
      ],
    ],
    [
      'src/db/m08-owner-cheques',
      chequesTs,
      [
        'createOwnerCheque',
        'readOwnerCheques',
        'transitionOwnerChequeStatus',
        'updateOwnerCheque',
      ],
    ],
    [
      'src/db/m09-owner-sms',
      smsTs,
      [
        'SMS_ALERT_TYPE_IDS',
        'SMS_CONFIG_V1_KEY',
        'SMS_DELIVERY_STATUSES',
        'SMS_PROVIDER_IDS',
        'clearOwnerSmsLogs',
        'countOwnerSmsSegments',
        'defaultOwnerSmsConfig',
        'defaultOwnerSmsTemplates',
        'findOwnerSmsLogByOperationId',
        'normalizeOwnerSmsConfigV1',
        'normalizeOwnerSmsPhone',
        'readOwnerSmsLogs',
        'readOwnerSmsSettings',
        'recordOwnerSmsLog',
        'saveOwnerSmsSettings',
        'validateOwnerSmsRequestFields',
        'verifyOwnerSmsWriteAccess',
      ],
    ],
    [
      'src/db/m06-owner-quotations',
      quotationsTs,
      [
        'convertOwnerQuotationToSaleV2',
        'readOwnerQuotations',
        'saveOwnerQuotation',
        'transitionOwnerQuotationStatus',
      ],
    ],
  ];

  for (const [basePath, tsMod, expectedExports] of modules) {
    assert.equal(existsSync(join(ROOT, `${basePath}.ts`)), true, `Missing migrated ${basePath}.ts`);
    assert.equal(existsSync(join(ROOT, `${basePath}.js`)), false, `Legacy ${basePath}.js must be removed`);
    assert.deepEqual(Object.keys(tsMod).sort(), expectedExports.slice().sort());
  }
});

test('M13-DB2 RED/GREEN: all 7 migrated DB2 .ts modules preserve exact fail-closed runtime contracts under Node 22 strip-types', async () => {
  // 1. m03-owner-pos-drafts.ts
  await assert.rejects(() => posDraftsTs.readOwnerSalesDraft(null, 'bad-id'), TypeError);
  assert.equal((await posDraftsTs.saveOwnerSalesDraft(null, { payload: { items: [] } })).status, 'invalid');
  assert.deepEqual(await posDraftsTs.previewOwnerPosProfit(null, { items: [] }), {
    totalRevenue: 0,
    totalCost: 0,
    grossProfit: 0,
    marginPercent: 0,
    lines: [],
  });

  // 2. m03-owner-import-purchase-drafts.ts
  assert.equal((await importDraftsTs.previewOwnerBulkImport(null, { importKind: 'bad', rows: [] })).status, 'invalid');
  assert.equal((await importDraftsTs.saveOwnerPurchaseDraft(null, { payload: { items: null } })).status, 'invalid');
  assert.equal((await importDraftsTs.setOwnerPurchaseDraftStatus(null, { draftId: '', nextStatus: 'Bad' })).status, 'invalid');

  // 3. m03-owner-warranty-serials.ts
  assert.equal((await warrantySerialsTs.registerOwnerProductSerials(null, { payload: {} })).status, 'invalid');
  assert.equal((await warrantySerialsTs.createOwnerWarrantyCase(null, { payload: {} })).status, 'invalid');
  assert.equal((await warrantySerialsTs.updateOwnerSerialStatus(null, { payload: {} })).status, 'invalid');

  // 4. m03-owner-audit-recycle-alerts.ts
  assert.equal((await auditRecycleAlertsTs.recordOwnerAuditEvent(null, {})).status, 'invalid');
  assert.equal((await auditRecycleAlertsTs.restoreOwnerRecycleBinItem(null, { kind: 'sale', recordId: 'INV-1' })).status, 'invalid');
  assert.equal((await auditRecycleAlertsTs.acknowledgeOwnerAlert(null, { alertKey: 'x' })).status, 'invalid');

  // 5. m08-owner-cheques.ts
  assert.deepEqual(await chequesTs.readOwnerCheques(null), []);
  assert.equal((await chequesTs.createOwnerCheque(null, { payload: null })).status, 'invalid');
  assert.equal((await chequesTs.transitionOwnerChequeStatus(null, { chequeId: '', nextStatus: 'Cleared' })).status, 'invalid');

  // 6. m09-owner-sms.ts
  assert.equal(smsTs.SMS_CONFIG_V1_KEY, 'HisabIQ SMS Config v1');
  assert.equal(smsTs.normalizeOwnerSmsPhone('01711-000000'), '+8801711000000');
  assert.equal(smsTs.normalizeOwnerSmsPhone('০১৭১১০০০০০০'), '+8801711000000');
  assert.equal(smsTs.normalizeOwnerSmsPhone('12345'), null);
  assert.deepEqual(smsTs.countOwnerSmsSegments('Hello'), {
    chars: 5,
    encoding: 'GSM-7',
    perSegment: 160,
    segments: 1,
  });
  assert.equal(smsTs.countOwnerSmsSegments('বকেয়া').encoding, 'UCS-2');
  assert.equal(smsTs.normalizeOwnerSmsConfigV1(null).ok, false);
  assert.equal(smsTs.validateOwnerSmsRequestFields(null).ok, false);
  assert.equal(await smsTs.verifyOwnerSmsWriteAccess(null, 'bad-token'), false);
  assert.deepEqual(await smsTs.readOwnerSmsLogs(null), []);

  // 7. m06-owner-quotations.ts
  assert.deepEqual(await quotationsTs.readOwnerQuotations(null), []);
  assert.equal((await quotationsTs.saveOwnerQuotation(null, { payload: null })).status, 'invalid');
  assert.equal((await quotationsTs.transitionOwnerQuotationStatus(null, { quoteId: '', status: '' })).status, 'invalid');
  assert.equal((await quotationsTs.convertOwnerQuotationToSaleV2(null, { quoteId: '' })).status, 'invalid');
});

test('M13-DB2 RED/GREEN (M13-F02, M13-F06 & M13-DB-F01): 82+ backend .ts files pass Node 22 strip + GAS audit, and Run2 D1 audit covers all 7 src/db/*.ts files', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 82, `Expected at least 82 migrated backend .ts files, found ${tsFiles.length}`);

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
    strippedSources[relPath.replace(/\.ts$/, '.ts-audit.js')] = stripped;
  }

  const gasAudit = auditMigratedM03GasRuntime(strippedSources);
  assert.equal(gasAudit.status, 'MIGRATED_BACKEND_NO_DIRECT_GAS_RUNTIME');
  assert.equal(gasAudit.files, tsFiles.length);
  assert.equal(gasAudit.violations, 0);

  // Verify M13-DB0 Run2 D1 terminal await-safety audit covers all 7 newly migrated src/db/*.ts files
  const privateSources = await readM03PrivateRuntimeSources();
  for (const relPath of [
    'src/db/m03-owner-pos-drafts.ts',
    'src/db/m03-owner-import-purchase-drafts.ts',
    'src/db/m03-owner-warranty-serials.ts',
    'src/db/m03-owner-audit-recycle-alerts.ts',
    'src/db/m08-owner-cheques.ts',
    'src/db/m09-owner-sms.ts',
    'src/db/m06-owner-quotations.ts',
  ]) {
    assert.ok(Object.hasOwn(privateSources, relPath), `Run2 audit must include ${relPath}`);
  }
  const run2Audit = auditM03PrivateD1Terminals(privateSources);
  assert.equal(run2Audit.status, 'M03_PRIVATE_D1_TERMINALS_AWAITED');
  assert.equal(run2Audit.violations, 0);
});
