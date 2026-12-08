import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { openRealOwnerShopDb, createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { createOwnerProduct } from '../src/db/m03-owner-product-create.js';
import {
  createOwnerWarrantyCase,
  readOwnerWarrantyBootstrap,
  registerOwnerProductSerials,
  updateOwnerSerialStatus,
  updateOwnerWarrantyCaseStatus,
} from '../src/db/m03-owner-warranty-serials.js';
import {
  commitOwnerBulkImport,
  previewOwnerBulkImport,
  readOwnerImportBatches,
  readOwnerPurchaseDrafts,
  saveOwnerPurchaseDraft,
  setOwnerPurchaseDraftStatus,
} from '../src/db/m03-owner-import-purchase-drafts.js';
import {
  acknowledgeOwnerAlert,
  readOwnerAuditLedger,
  readOwnerOperationalAlerts,
  readOwnerRecycleBin,
  recordOwnerAuditEvent,
  restoreOwnerRecycleBinItem,
} from '../src/db/m03-owner-audit-recycle-alerts.js';
import { registerOwnerWarrantyRoutes } from '../src/modules/m05-owner-warranty-routes.js';
import { registerOwnerImportDraftsRoutes } from '../src/modules/m05-owner-import-drafts-routes.js';
import { registerOwnerAuditRecycleAlertsRoutes } from '../src/modules/m09-owner-audit-recycle-alerts-routes.js';
import { loadShopBootstrapSql } from '../scripts/build-admin-control-deploy.mjs';
import { bootstrapPoolShopDatabase } from '../src/provisioning/shop-pool-bootstrap.js';

const NEW_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0032_owner_import_and_purchase_drafts.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
];

async function openShopWithModules() {
  const h = await openRealOwnerShopDb();
  for (const file of NEW_MIGRATIONS) {
    const sql = readFileSync(file, 'utf8');
    h.sqlite.exec(sql);
    // Verify idempotency on re-apply
    h.sqlite.exec(sql);
  }
  return h;
}

test('Module 1: Warranty & Serial/IMEI — register serials, sell with expiry, open & resolve warranty case with immutable audit', async () => {
  const h = await openShopWithModules();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Samsung A55 5G', unit: 'pcs' });

    // Register 2 serial/IMEI units
    const reg = await registerOwnerProductSerials(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        productId: 'PRD-000001',
        purchaseRef: 'PUR-000001',
        warrantyMonths: 12,
        entries: [
          { serialNumber: 'SN-A55-001', imeiNumber: '351234567890123' },
          { serialNumber: 'SN-A55-002', imeiNumber: '351234567890124' },
        ],
      },
    });
    assert.equal(reg.status, 'created');
    assert.equal(reg.count, 2);

    // Duplicate serial fails closed with conflict
    const dup = await registerOwnerProductSerials(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        productId: 'PRD-000001',
        entries: [{ serialNumber: 'SN-A55-001' }],
      },
    });
    assert.equal(dup.status, 'conflict');

    // Mark SN-A55-001 as Sold on 2026-12-01 -> warranty expires 2027-12-01
    const sold = await updateOwnerSerialStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        serialNumber: 'SN-A55-001',
        status: 'Sold',
        saleInvoiceId: 'INV-000010',
        customerName: 'Karim Electronics',
        customerPhone: '01711223344',
        saleDate: '2026-12-01',
      },
    });
    assert.equal(sold.status, 'updated');
    assert.equal(sold.data.warranty_expires_on, '2027-12-01');

    // Open warranty case -> automatically sets SN-A55-001 to Under Warranty
    const opened = await createOwnerWarrantyCase(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        customer: 'Karim Electronics',
        phone: '01711223344',
        invoice: 'INV-000010',
        productId: 'PRD-000001',
        product: 'Samsung A55 5G',
        serial: 'SN-A55-001',
        issue: 'Display flickering after 2 weeks',
        route: 'Supplier Warranty',
        supplier: 'Samsung BD Distributor',
        expectedDate: '2026-12-10',
      },
    });
    assert.equal(opened.status, 'created');
    assert.match(opened.caseId, /^WRN-/);

    const midSnap = await readOwnerWarrantyBootstrap(h.shopDb);
    assert.equal(midSnap.cases.length, 1);
    assert.equal(midSnap.summary.openCases, 1);
    assert.equal(midSnap.summary.underWarrantySerials, 1);

    // Resolve case via Direct Replacement -> serial becomes Replaced
    const resolved = await updateOwnerWarrantyCaseStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        caseId: opened.caseId,
        status: 'Delivered',
        route: 'Direct Replacement',
        resolutionNotes: 'Replaced under 12m warranty',
      },
    });
    assert.equal(resolved.status, 'updated');

    const finalSnap = await readOwnerWarrantyBootstrap(h.shopDb);
    assert.equal(finalSnap.summary.openCases, 0);
    assert.equal(finalSnap.serials.find(s => s.serialNumber === 'SN-A55-001')?.status, 'Replaced');

    // Warranty audit events are strictly immutable
    assert.throws(() => h.sqlite.exec("UPDATE owner_warranty_events SET notes_text='tampered'"), /immutable/i);
    assert.throws(() => h.sqlite.exec('DELETE FROM owner_warranty_events'), /immutable/i);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('Module 2: Bulk Excel/CSV Import & Persistent Purchase Drafts — preview, idempotent commit, replay, draft lifecycle', async () => {
  const h = await openShopWithModules();
  try {
    // Seed existing product via canonical receipt writer so sequence advances cleanly to PRD-000001
    const seeded = await createOwnerProduct(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        name: 'Existing Cement',
        unit: 'Bag',
        category: 'Building',
        brand: '',
        purchasePrice: '500',
        sellingPrice: '550',
        stock: '0',
        minStock: '5',
        barcode: '',
        productType: 'Standard',
        components: [],
      },
    });
    assert.equal(seeded.status, 'created');

    const productRows = [
      { name: 'Existing Cement', unit: 'Bag', category: 'Building', purchasePrice: '500', sellingPrice: '550', minStock: '5' },
      { name: 'PVC Pipe 2in', unit: 'pcs', category: 'Plumbing', purchasePrice: '120', sellingPrice: '160', minStock: '10' },
      { name: 'Steel Rod 12mm', unit: 'kg', category: 'Hardware', purchasePrice: '90', sellingPrice: '105', minStock: '25' },
      { name: '', purchasePrice: 'bad' },
    ];

    const preview = await previewOwnerBulkImport(h.shopDb, { importKind: 'products', rows: productRows });
    assert.equal(preview.status, 'ok');
    assert.equal(preview.validCount, 2);
    assert.equal(preview.duplicateCount, 1);
    assert.equal(preview.errorCount, 1);

    const opId = crypto.randomUUID();
    const commit1 = await commitOwnerBulkImport(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        importKind: 'products',
        operationId: opId,
        fileName: 'hardware-catalog.csv',
        rows: productRows,
      },
    });
    assert.equal(commit1.status, 'created');
    assert.equal(commit1.importedRows, 2);
    assert.equal(commit1.skippedRows, 1);
    assert.equal(commit1.errorRows, 1);

    // Exact replay returns replayed without duplicating rows
    const commitReplay = await commitOwnerBulkImport(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        importKind: 'products',
        operationId: opId,
        fileName: 'hardware-catalog.csv',
        rows: productRows,
      },
    });
    assert.equal(commitReplay.status, 'replayed');
    assert.equal(commitReplay.batchId, commit1.batchId);

    // Bulk import Customer + Supplier parties
    const partyCommit = await commitOwnerBulkImport(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        importKind: 'parties',
        operationId: crypto.randomUUID(),
        fileName: 'parties.csv',
        rows: [
          { role: 'Customer', name: 'Meghna Builders', phone: '01722334455', address: 'Dhaka' },
          { role: 'Supplier', name: 'Padma Steel Mill', phone: '01822334455', address: 'Chattogram' },
        ],
      },
    });
    assert.equal(partyCommit.status, 'created');
    assert.equal(partyCommit.importedRows, 2);

    const batches = await readOwnerImportBatches(h.shopDb);
    assert.equal(batches.length, 2);

    // Persistent Purchase Drafts: create, update, soft-delete, list
    const saved = await saveOwnerPurchaseDraft(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        supplierId: 'SUP-000001',
        supplierName: 'Padma Steel Mill',
        purchaseDate: '2026-12-02',
        paymentMethod: 'Credit',
        discount: 50,
        paidAmount: 0,
        notes: 'Awaiting truck weighbridge slip',
        items: [{ productId: 'PRD-000002', name: 'PVC Pipe 2in', qty: 20, unitPrice: 120 }],
      },
    });
    assert.equal(saved.status, 'saved');
    assert.match(saved.draftId, /^PDR-/);

    const updated = await saveOwnerPurchaseDraft(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        draftId: saved.draftId,
        supplierId: 'SUP-000001',
        supplierName: 'Padma Steel Mill',
        purchaseDate: '2026-12-02',
        paymentMethod: 'Partial',
        discount: 25,
        paidAmount: 500,
        notes: 'Updated qty',
        items: [{ productId: 'PRD-000002', name: 'PVC Pipe 2in', qty: 30, unitPrice: 120 }],
      },
    });
    assert.equal(updated.status, 'saved');

    const activeDrafts = await readOwnerPurchaseDrafts(h.shopDb);
    assert.equal(activeDrafts.length, 1);
    assert.equal(activeDrafts[0].items[0].qty, 30);
    assert.equal(activeDrafts[0].paidAmount, 500);

    const delDraft = await setOwnerPurchaseDraftStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      draftId: saved.draftId,
      nextStatus: 'Deleted',
    });
    assert.equal(delDraft.status, 'updated');
    assert.equal((await readOwnerPurchaseDrafts(h.shopDb)).length, 0);
    assert.equal((await readOwnerPurchaseDrafts(h.shopDb, { includeDeleted: true })).length, 1);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('Module 3: Unified Audit Ledger, Recycle Bin (Safe Restore) & Live Alerts — aggregates 0025 delete log + warranty + imports + snooze', async () => {
  const h = await openShopWithModules();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Low Stock Switch', unit: 'pcs' });
    h.sqlite.prepare("UPDATE products SET minimum_stock_text='10' WHERE product_id='PRD-000001'").run();
    h.sqlite.prepare("INSERT INTO owner_mvp_product_stock(product_id, quantity_micro) VALUES ('PRD-000001', 2000000)").run();

    h.seedProduct({ productId: 'PRD-000002', name: 'Soft Deleted Item', unit: 'pcs' });
    h.sqlite.prepare("UPDATE products SET is_deleted=1, status='Inactive' WHERE product_id='PRD-000002'").run();

    // Seed an entry in 0025 owner_delete_log to verify exact schema alignment
    h.sqlite.prepare(`
      INSERT INTO owner_delete_log(
        delete_id, module_key, record_id, record_date, amount_paisa,
        display_name, reason_text, snapshot_json, actor_id, created_at_ms
      )
      VALUES ('DEL-000001', 'expense', 'EXP-000001', '2026-12-01', 15000, 'Shop Rent', 'Duplicate entry', '{}', 'google:owner-1', ?)
    `).run(Date.now() - 5000);

    // Seed overdue warranty case
    const wrn = await createOwnerWarrantyCase(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        customer: 'Overdue Buyer',
        product: 'LED Bulb 12W',
        issue: 'Not turning on',
        expectedDate: '2026-11-25',
      },
    });
    assert.equal(wrn.status, 'created');

    // Seed direct audit event with structured payload
    const aud = await recordOwnerAuditEvent(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      sourceModule: 'settings',
      action: 'UPDATE_SHOP_PROFILE',
      referenceId: 'SHOP-1',
      summaryText: 'Updated invoice footer text',
      payload: { totalPaisa: 125000, paidPaisa: 100000, duePaisa: 25000 },
    });
    assert.equal(aud.status, 'created');

    // Seed transaction edit log entry (0020)
    h.sqlite.prepare(`
      INSERT INTO owner_transaction_edit_log(log_id, entity_type, entity_id, action, reason_text, payload_json, actor_id, created_at_ms)
      VALUES ('EDT-LOG-000001', 'Purchase', 'PUR-000009', 'UPDATED', 'Fixed supplier freight', '{"totalPaisa":50000,"paidPaisa":50000,"duePaisa":0}', 'google:owner', ?)
    `).run(Date.UTC(2026, 11, 2, 11, 5, 0));

    // Unified Audit Ledger aggregates settings (with parsed payload) + transaction edit log + warranty + 0025 delete log
    const ledger = await readOwnerAuditLedger(h.shopDb);
    const settingsEv = ledger.events.find(e => e.source === 'settings' && e.action === 'UPDATE_SHOP_PROFILE');
    assert.ok(settingsEv);
    assert.deepEqual(settingsEv.payload, { totalPaisa: 125000, paidPaisa: 100000, duePaisa: 25000 });
    const editEv = ledger.events.find(e => e.id === 'EDT-LOG-000001');
    assert.ok(editEv);
    assert.equal(editEv.source, 'purchase');
    assert.equal(editEv.entityType, 'Purchase');
    assert.equal(editEv.action, 'PURCHASE_UPDATED');
    assert.equal(editEv.reference, 'PUR-000009');
    assert.match(editEv.summary, /Edited Purchase PUR-000009 — Fixed supplier freight/);
    assert.deepEqual(editEv.payload, { totalPaisa: 50000, paidPaisa: 50000, duePaisa: 0 });
    assert.ok(ledger.events.some(e => e.source === 'warranty' && e.reference === wrn.caseId));
    assert.ok(ledger.events.some(e => e.source === 'delete' && e.reference === 'EXP-000001'));

    // Recycle Bin lists restorable product + non-restorable delete_log audit row
    const binBefore = await readOwnerRecycleBin(h.shopDb);
    assert.ok(binBefore.items.some(i => i.kind === 'product' && i.recordId === 'PRD-000002' && i.restorable === true));
    assert.ok(binBefore.items.some(i => i.kind === 'audit_delete' && i.recordId === 'EXP-000001' && i.restorable === false));

    // Safe Restore restores PRD-000002 and writes immutable RESTORE audit event
    const restored = await restoreOwnerRecycleBinItem(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      kind: 'product',
      recordId: 'PRD-000002',
    });
    assert.equal(restored.status, 'restored');
    assert.equal(h.sqlite.prepare("SELECT is_deleted FROM products WHERE product_id='PRD-000002'").get().is_deleted, 0);

    // Audit events are strictly immutable
    assert.throws(() => h.sqlite.exec("UPDATE owner_audit_events SET summary_text='tampered'"), /immutable/i);
    assert.throws(() => h.sqlite.exec('DELETE FROM owner_audit_events'), /immutable/i);

    // Live Operational Alerts detect low stock + overdue warranty; acknowledge clears unread count
    const nowMs = Date.UTC(2026, 11, 2, 12, 0, 0);
    const alertsBefore = await readOwnerOperationalAlerts(h.shopDb, { nowMs, todayIso: '2026-12-02' });
    assert.ok(alertsBefore.alerts.some(a => a.alertKey === 'low_stock:PRD-000001' && !a.acknowledged));
    assert.ok(alertsBefore.alerts.some(a => a.alertKey === `warranty_overdue:${wrn.caseId}` && !a.acknowledged));

    const ack = await acknowledgeOwnerAlert(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      alertKey: 'low_stock:PRD-000001',
      snoozeMinutes: 60,
      nowMs,
    });
    assert.equal(ack.status, 'acknowledged');

    const alertsDuringSnooze = await readOwnerOperationalAlerts(h.shopDb, { nowMs: nowMs + 30 * 60_000, todayIso: '2026-12-02' });
    assert.equal(alertsDuringSnooze.alerts.find(a => a.alertKey === 'low_stock:PRD-000001')?.acknowledged, true);

    const alertsAfterSnooze = await readOwnerOperationalAlerts(h.shopDb, { nowMs: nowMs + 61 * 60_000, todayIso: '2026-12-02' });
    assert.equal(alertsAfterSnooze.alerts.find(a => a.alertKey === 'low_stock:PRD-000001')?.acknowledged, false);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('HTTP routes stay 404 when flags off, enforce Owner auth & write grants, use zero c.req.query, and bootstrapPoolShopDatabase upgrades existing shops cleanly', async () => {
  const h = await openShopWithModules();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'HTTP Router Unit', unit: 'pcs' });

    const app = new Hono();
    const deps = {
      protectLogin: async (_c, next) => next(),
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => ({
        token: h.token,
        ownerSubject: h.ownerSubject,
        scope: h.scope,
      }),
    };
    registerOwnerWarrantyRoutes(app, deps);
    registerOwnerImportDraftsRoutes(app, deps);
    registerOwnerAuditRecycleAlertsRoutes(app, deps);

    // 1. Flag-OFF -> 404 fail-closed on all three modules
    for (const path of ['/api/owner/warranty/bootstrap', '/api/owner/purchase-drafts', '/api/owner/alerts']) {
      assert.equal((await app.request('https://owner.example.test' + path, {}, {})).status, 404, path);
    }

    const onEnv = {
      OWNER_WRITE_GRANTS_ENABLED: 'true',
      OWNER_WARRANTY_ENABLED: 'true',
      OWNER_IMPORT_DRAFTS_ENABLED: 'true',
      OWNER_AUDIT_ALERTS_ENABLED: 'true',
    };

    // 2. Active routes succeed end-to-end
    const wrnCreate = await app.request('https://owner.example.test/api/owner/warranty/cases', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ customer: 'HTTP Buyer', product: 'HTTP Router Unit', issue: 'No power' }),
    }, onEnv);
    assert.equal(wrnCreate.status, 201);

    const draftSave = await app.request('https://owner.example.test/api/owner/purchase-drafts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ supplierName: 'HTTP Sup', items: [{ productId: 'PRD-000001', qty: 5, unitPrice: 100 }] }),
    }, onEnv);
    assert.equal(draftSave.status, 200);

    const auditGet = await app.request('https://owner.example.test/api/owner/audit/ledger', {}, onEnv);
    assert.equal(auditGet.status, 200);
    const auditBody = await auditGet.json();
    assert.ok(auditBody.data.events.length >= 1);

    const alertsGet = await app.request('https://owner.example.test/api/owner/alerts', {}, onEnv);
    assert.equal(alertsGet.status, 200);

    // 3. Zero c.req.query in any new route module
    for (const file of [
      'src/modules/m05-owner-warranty-routes.js',
      'src/modules/m05-owner-import-drafts-routes.js',
      'src/modules/m09-owner-audit-recycle-alerts-routes.js',
    ]) {
      assert.doesNotMatch(readFileSync(file, 'utf8'), /\bc\.req\.query\b/, file);
    }

    // 4. Existing pre-0031 shop gets upgraded cleanly via bootstrapPoolShopDatabase(upgradeSql)
    const legacyShop = await openRealOwnerShopDb();
    try {
      const sql0030 = readFileSync('staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql', 'utf8');
      legacyShop.sqlite.exec(sql0030);
      const bundle = await loadShopBootstrapSql();
      assert.ok(bundle.upgradeSql.length >= 10);

      const up = await bootstrapPoolShopDatabase({
        shopDb: createRealD1Adapter(legacyShop.sqlite),
        shopId: legacyShop.scope.shopId,
        databaseId: legacyShop.scope.databaseId,
        databaseMarker: legacyShop.scope.databaseMarker,
        ...bundle,
      });
      assert.equal(up.status, 'upgraded');

      const again = await bootstrapPoolShopDatabase({
        shopDb: createRealD1Adapter(legacyShop.sqlite),
        shopId: legacyShop.scope.shopId,
        databaseId: legacyShop.scope.databaseId,
        databaseMarker: legacyShop.scope.databaseMarker,
        ...bundle,
      });
      assert.equal(again.status, 'already-initialized');
      legacyShop.assertIntegrity();
    } finally {
      legacyShop.close();
    }
  } finally {
    h.close();
  }
});
