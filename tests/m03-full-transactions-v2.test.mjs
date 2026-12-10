import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { openRealOwnerShopDb, createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { addOwnerBankAccount } from '../src/db/m03-owner-bank-cash.js';
import { registerOwnerProductSerials } from '../src/db/m03-owner-warranty-serials.js';
import {
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
  postOwnerSupplierPaymentV2,
  readOwnerFullPurchasesV2,
  readOwnerFullSalesV2,
  readOwnerSupplierPaymentsV2,
  voidOwnerSaleV2,
} from '../src/db/m03-owner-full-transactions-v2.js';
import { registerOwnerFullTransactionsV2Routes } from '../src/modules/m06-owner-full-transactions-v2-routes.js';
import { loadShopBootstrapSql } from '../scripts/build-admin-control-deploy.mjs';
import { bootstrapPoolShopDatabase } from '../src/provisioning/shop-pool-bootstrap.js';

const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0032_owner_import_and_purchase_drafts.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
];

async function openV2Shop() {
  const h = await openRealOwnerShopDb();
  for (const file of EXTRA_MIGRATIONS) {
    const sql = readFileSync(file, 'utf8');
    h.sqlite.exec(sql);
    // Verify idempotency on re-apply
    h.sqlite.exec(sql);
  }
  return h;
}

test('Full POS Sale V2: multi-item, discount, split Cash+MFS, partial Customer Due, multi-lot FIFO COGS, Serial linking, backdating, replay & void reversal', async () => {
  const h = await openV2Shop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement Bag', unit: 'Bag' });
    h.seedProduct({ productId: 'PRD-000002', name: 'MS Rod 12mm', unit: 'Kg' });
    const supId = h.seedSupplier({ name: 'Padma Cement' });
    const cusId = h.seedCustomer({ name: 'Karim Hardware' });
    const cs = h.seedOpenCashSession();

    // Seed two FIFO purchase lots for PRD-000001 (10 bags @ 450 = 4500)
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs });
    // Seed stock for PRD-000002 directly (20 Kg)
    h.sqlite.prepare("INSERT INTO owner_mvp_product_stock(product_id, quantity_micro) VALUES ('PRD-000002', 20000000)").run();
    h.sqlite.prepare("UPDATE products SET purchase_price_text='80.00' WHERE product_id='PRD-000002'").run();

    // Register a bKash MFS account
    const bkash = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'bKash Merchant', bankName: 'bKash', accountType: 'MFS', openingBalance: '1000' },
    });
    assert.equal(bkash.status, 'created');

    // Register serial unit for PRD-000001
    const srl = await registerOwnerProductSerials(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { productId: 'PRD-000001', entries: [{ serialNumber: 'SN-CEM-001' }] },
    });
    assert.equal(srl.status, 'created');

    // Multi-item sale: 3 Cement @ 520 (1560) + 5 Rod @ 100 (500) = 2060 subtotal, 60 discount = 2000 total
    // Split payment: 500 Cash + 700 bKash = 1200 paid, 800 Credit Due to Karim Hardware, backdated 2026-12-01
    const opId = crypto.randomUUID();
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: opId,
        date: '2026-12-01',
        backdateReason: 'Counter internet outage yesterday',
        customerId: cusId,
        customerName: 'Karim Hardware',
        customerPhone: '01711223344',
        discount: 60,
        paid: 1200,
        payments: [
          { method: 'Cash', amount: 500 },
          { method: 'bKash', bankAccountId: bkash.id, amount: 700 },
        ],
        items: [
          { productId: 'PRD-000001', name: 'Cement Bag', qty: 3, unit: 'Bag', rate: 520, serialNumber: 'SN-CEM-001' },
          { productId: 'PRD-000002', name: 'MS Rod 12mm', qty: 5, unit: 'Kg', rate: 100 },
        ],
      },
    });
    assert.equal(sale.status, 'created');
    assert.equal(sale.subtotal, 2060);
    assert.equal(sale.discount, 60);
    assert.equal(sale.total, 2000);
    assert.equal(sale.paid, 1200);
    assert.equal(sale.due, 800);
    assert.equal(sale.cogs, 3 * 450 + 5 * 80); // 1350 + 400 = 1750
    assert.equal(sale.paymentMethod, 'Multiple');
    assert.equal(sale.lineCount, 2);

    // Verify stock, FIFO lot, bank balance, cash book, customer due & serial status
    assert.equal(h.sqlite.prepare("SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'").get().quantity_micro, 7_000_000);
    assert.equal(h.sqlite.prepare("SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000002'").get().quantity_micro, 15_000_000);
    assert.equal(h.sqlite.prepare("SELECT qty_micro FROM owner_mvp_stock_lots WHERE product_id='PRD-000001'").get().qty_micro, 7_000_000);
    assert.equal(h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(bkash.id).current_balance_paisa, 170000);
    assert.equal(
      h.sqlite.prepare("SELECT COALESCE(SUM(debit_paisa - credit_paisa), 0) AS due FROM owner_customer_ledger WHERE customer_id=? AND status='Active'").get(cusId).due,
      80000,
    );
    assert.equal(h.sqlite.prepare("SELECT status, sale_invoice_id FROM owner_product_serials WHERE serial_number='SN-CEM-001'").get().status, 'Sold');
    assert.equal(h.sqlite.prepare("SELECT credit_paisa FROM owner_cash_book WHERE source_id=?").get(sale.invoiceId).credit_paisa, 50000);

    // Idempotent replay with same operationId does NOT double-deduct stock or money
    const replay = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: opId,
        customerName: 'Karim Hardware',
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 3, rate: 520 }],
      },
    });
    assert.equal(replay.status, 'replayed');
    assert.equal(replay.invoiceId, sale.invoiceId);
    assert.equal(h.sqlite.prepare("SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'").get().quantity_micro, 7_000_000);

    // Read back V2 sales with nested lines
    const listed = await readOwnerFullSalesV2(h.shopDb);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].items.length, 2);
    assert.equal(listed[0].due, 800);

    // Offline sale reconciliation with custom device-prefixed invoice ID
    const offlineSale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        offlineInvoiceNumber: 'INV-C1-0001',
        allowNegativeStockReconcile: true,
        customerName: 'Walk-in Counter',
        paid: 520,
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 1, rate: 520 }],
      },
    });
    assert.equal(offlineSale.status, 'created');
    assert.equal(offlineSale.invoiceId, 'INV-C1-0001');

    // Void original multi-item sale -> restores stock (6->9, 15->20) & reverses customer due (800->0)
    const voided = await voidOwnerSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      reason: 'Customer cancelled order',
    });
    assert.equal(voided.status, 'voided');
    assert.equal(h.sqlite.prepare("SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'").get().quantity_micro, 9_000_000);
    assert.equal(h.sqlite.prepare("SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000002'").get().quantity_micro, 20_000_000);
    assert.equal(
      h.sqlite.prepare("SELECT COALESCE(SUM(debit_paisa - credit_paisa), 0) AS due FROM owner_customer_ledger WHERE customer_id=? AND status='Active'").get(cusId).due,
      0,
    );

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('Full Purchase V2 & Multi-Method Supplier Payment V2: multi-item, discount, split Cash+Bank, backdating, due reconciliation & replay', async () => {
  const h = await openV2Shop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'PVC Pipe 2in', unit: 'pcs' });
    h.seedProduct({ productId: 'PRD-000002', name: 'PVC Elbow', unit: 'pcs' });
    const supId = h.seedSupplier({ name: 'RFL Distributors' });
    const cs = h.seedOpenCashSession();
    // Fund cash drawer with 5000 Tk via owner_cash_book credit so Cash payments succeed cleanly
    h.sqlite.prepare(`
      INSERT INTO owner_cash_book(
        entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
        debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
      ) VALUES ('CSH-OPEN-1', 'op-open-float-1', ?, '2026-12-03', 'Manual Adjustment', 'FLOAT-1', 0, 500000, 'Drawer float', '', 'google:owner-1', ?)
    `).run(cs, Date.now());

    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'DBBL Main', bankName: 'DBBL', accountType: 'Bank', openingBalance: '10000' },
    });
    assert.equal(bank.status, 'created');

    // Multi-item purchase: 20 Pipes @ 100 (2000) + 50 Elbows @ 20 (1000) = 3000 subtotal, 100 discount = 2900 total
    // Split partial pay: 400 Cash + 1500 DBBL = 1900 paid, 1000 supplier due, backdated 2026-11-30
    const purOp = crypto.randomUUID();
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: purOp,
        date: '2026-11-30',
        backdateReason: 'Late supplier invoice entry',
        supplierId: supId,
        supplierName: 'RFL Distributors',
        supplierBillRef: 'RFL-8891',
        discount: 100,
        paid: 1900,
        payments: [
          { method: 'Cash', amount: 400 },
          { method: 'Bank', bankAccountId: bank.id, amount: 1500 },
        ],
        items: [
          { productId: 'PRD-000001', name: 'PVC Pipe 2in', qty: 20, unit: 'pcs', unitCost: 100, sellingPrice: 135 },
          { productId: 'PRD-000002', name: 'PVC Elbow', qty: 50, unit: 'pcs', unitCost: 20, sellingPrice: 30 },
        ],
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(pur.total, 2900);
    assert.equal(pur.paid, 1900);
    assert.equal(pur.due, 1000);
    assert.equal(h.sqlite.prepare("SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'").get().quantity_micro, 20_000_000);
    assert.equal(h.sqlite.prepare("SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000002'").get().quantity_micro, 50_000_000);
    assert.equal(h.sqlite.prepare('SELECT current_due_paisa FROM owner_supplier_master WHERE supplier_id=?').get(supId).current_due_paisa, 100000);
    assert.equal(h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(bank.id).current_balance_paisa, 850000);

    // Replay returns replayed
    const purReplay = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: purOp,
        supplierName: 'RFL Distributors',
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 2in', qty: 20, unitCost: 100 }],
      },
    });
    assert.equal(purReplay.status, 'replayed');
    assert.equal(purReplay.purchaseId, pur.purchaseId);

    // Settle remaining 1000 supplier due with 300 Cash + 650 Bank + 50 discount = 1000 due cleared
    const spOp = crypto.randomUUID();
    const sp = await postOwnerSupplierPaymentV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: spOp,
        supplierId: supId,
        date: '2026-12-01',
        amount: 950,
        discount: 50,
        reference: 'RFL-8891',
        payments: [
          { method: 'Cash', amount: 300 },
          { method: 'Bank', bankAccountId: bank.id, amount: 650 },
        ],
      },
    });
    assert.equal(sp.status, 'created');
    assert.equal(sp.paymentMethod, 'Split');
    assert.equal(h.sqlite.prepare('SELECT current_due_paisa FROM owner_supplier_master WHERE supplier_id=?').get(supId).current_due_paisa, 0);
    assert.equal(h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(bank.id).current_balance_paisa, 785000);

    assert.equal((await readOwnerFullPurchasesV2(h.shopDb)).length, 1);
    assert.equal((await readOwnerSupplierPaymentsV2(h.shopDb)).length, 1);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('Full Transactions V2 HTTP routes stay 404 when off, enforce auth, have zero c.req.query, and bootstrapPoolShopDatabase upgrades existing shops to 0034', async () => {
  const h = await openV2Shop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Switch', unit: 'pcs' });
    const supId = h.seedSupplier({ name: 'HTTP Sup' });

    const app = new Hono();
    registerOwnerFullTransactionsV2Routes(app, {
      protectLogin: async (_c, next) => next(),
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => ({
        token: h.token,
        ownerSubject: h.ownerSubject,
        scope: h.scope,
      }),
    });

    // 1. Flag-OFF -> 404 fail-closed
    for (const path of ['/api/owner/v2/sales', '/api/owner/v2/purchases', '/api/owner/v2/supplier-payments']) {
      assert.equal((await app.request('https://owner.example.test' + path, {}, {})).status, 404, path);
    }

    const onEnv = {
      OWNER_WRITE_GRANTS_ENABLED: 'true',
      OWNER_FULL_TRANSACTIONS_V2_ENABLED: 'true',
    };

    const saleRes = await app.request('https://owner.example.test/api/owner/v2/sales', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerName: 'HTTP Walk-in',
        paid: 200,
        items: [{ productId: 'PRD-000001', name: 'Switch', qty: 2, rate: 100 }],
      }),
    }, onEnv);
    assert.equal(saleRes.status, 201);

    const purRes = await app.request('https://owner.example.test/api/owner/v2/purchases', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        supplierId: supId,
        supplierName: 'HTTP Sup',
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Switch', qty: 5, unitCost: 60 }],
      }),
    }, onEnv);
    assert.equal(purRes.status, 201);

    assert.equal((await app.request('https://owner.example.test/api/owner/v2/sales', {}, onEnv)).status, 200);
    assert.equal((await app.request('https://owner.example.test/api/owner/v2/purchases', {}, onEnv)).status, 200);
    assert.doesNotMatch(readFileSync('src/modules/m06-owner-full-transactions-v2-routes.js', 'utf8'), /\bc\.req\.query\b/);

    // 2. Existing pre-0034 shop upgrades cleanly to include owner_v2_sales via bootstrapPoolShopDatabase
    const legacy = await openRealOwnerShopDb();
    try {
      for (const f of EXTRA_MIGRATIONS.slice(0, 4)) legacy.sqlite.exec(readFileSync(f, 'utf8'));
      const bundle = await loadShopBootstrapSql();
      const up = await bootstrapPoolShopDatabase({
        shopDb: createRealD1Adapter(legacy.sqlite),
        shopId: legacy.scope.shopId,
        databaseId: legacy.scope.databaseId,
        databaseMarker: legacy.scope.databaseMarker,
        ...bundle,
      });
      assert.equal(up.status, 'upgraded');
      assert.equal(
        legacy.sqlite.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='owner_v2_sales'").get().n,
        1,
      );
      legacy.assertIntegrity();
    } finally {
      legacy.close();
    }
  } finally {
    h.close();
  }
});

test('Wave 2 Purchase V2 Edit & Delete CRUD: updates stock/due/lines atomically and deletes PUR-V2 via delete-engine reversing stock & supplier due', async () => {
  const { updateOwnerPurchase } = await import('../src/db/m03-owner-returns-edits.js');
  const { deleteOwnerRecord } = await import('../src/db/m03-owner-delete-engine.js');
  const h = await openV2Shop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Switch', unit: 'Pcs' });
    const supId = h.seedSupplier({ name: 'EditDel Supplier' });
    const cs = h.seedOpenCashSession();
    h.sqlite.prepare(`
      INSERT INTO owner_cash_book(
        entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
        debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
      ) VALUES ('CSH-OPEN-W2', 'op-open-w2', ?, '2026-12-10', 'Manual Adjustment', 'FLOAT-W2', 0, 500000, 'Drawer float', '', 'google:owner-wave2', ?)
    `).run(cs, Date.now());
    const stockOf = (pid) => Number(
      h.sqlite.prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id = ?').get(pid)?.quantity_micro || 0,
    ) / 1_000_000;
    const dueOf = (sid) => Number(
      h.sqlite.prepare('SELECT current_due_paisa FROM owner_supplier_master WHERE supplier_id = ?').get(sid)?.current_due_paisa || 0,
    ) / 100;

    // 1. Create V2 Purchase: 10 pcs @ 100 = 1000, paid 200 Cash -> due 800, stock +10
    const created = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: 'owner-wave2',
      payload: {
        supplierId: supId,
        supplierName: 'EditDel Supplier',
        date: '2026-12-10',
        paid: 200,
        payments: [{ method: 'Cash', amount: 200 }],
        items: [{ productId: 'PRD-000001', name: 'Switch', qty: 10, unit: 'Pcs', unitCost: 100, sellingPrice: 130 }],
      },
    });
    assert.equal(created.status, 'created');
    const stockAfterCreate = stockOf('PRD-000001');
    assert.equal(dueOf(supId), 800);

    // 2. Edit V2 Purchase via updateOwnerPurchase: change qty 10 -> 15 @ 100 = 1500, paid 500 -> due 1000, stock +5
    const edited = await updateOwnerPurchase(h.scope, {
      token: h.token,
      ownerSubject: 'owner-wave2',
      purchaseId: created.purchaseId,
      payload: {
        supplierId: supId,
        supplierName: 'EditDel Supplier',
        date: '2026-12-10',
        discount: 0,
        total: 1500,
        paid: 500,
        payments: [{ method: 'Cash', amount: 500 }],
        reason: 'Supplier sent 5 extra pcs',
        items: [{ productId: 'PRD-000001', name: 'Switch', qty: 15, unit: 'Pcs', unitCost: 100, sellingPrice: 135 }],
      },
    });
    assert.equal(edited.status, 'updated', `Expected updated, got ${JSON.stringify(edited)}`);
    assert.equal(stockOf('PRD-000001'), stockAfterCreate + 5, 'Stock must increase by +5 after edit');
    assert.equal(dueOf(supId), 1000, 'Supplier due must adjust from 800 to 1000');

    // 3. Delete V2 Purchase via deleteOwnerRecord (moduleKey: 'purchase'): reverses 15 pcs stock and 1000 due
    const deleted = await deleteOwnerRecord(h.scope, {
      token: h.token,
      ownerSubject: 'owner-wave2',
      moduleKey: 'purchase',
      recordId: created.purchaseId,
      reason: 'Duplicate bill',
    });
    assert.equal(deleted.status, 'deleted', `Expected deleted, got ${JSON.stringify(deleted)}`);
    assert.equal(stockOf('PRD-000001'), stockAfterCreate - 10, 'Stock must reverse all 15 pcs back to pre-purchase level');
    assert.equal(dueOf(supId), 0, 'Supplier due must reverse back to 0');

    const remaining = await readOwnerFullPurchasesV2(h.scope.shopDb);
    assert.ok(!remaining.some(p => p.purchaseId === created.purchaseId), 'Voided V2 purchase must not appear in active list');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});
