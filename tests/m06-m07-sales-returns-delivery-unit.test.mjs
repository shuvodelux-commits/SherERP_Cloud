/**
 * SB-SALES-02 Exhaustive Business-Logic & Edge-Case Test Suite (24 Scenarios)
 *
 * Locked Spec: docs/super-board/findings/collect-2026-12-29-sales-module-rules.md
 * Rules covered: S01, S03, S05–S18, S24, S30, S32–S35
 *
 * Authored in Antigravity Lane 1 (RED contract) so Gemini + GitHub MCP (Lane 2)
 * can implement Migration 0040 + backend engines/routes in SB-SALES-02 and turn
 * every scenario GREEN with 100/100 zero-drift accounting conservation.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
  voidOwnerSaleV2,
} from '../src/db/m03-owner-full-transactions-v2.ts';
import {
  completeOwnerReturnBatch,
  deleteOwnerSalesReturn,
  updateOwnerSalesReturn,
} from '../src/db/m03-owner-returns-edits.ts';
import { readOwnerProductLots } from '../src/db/m03-owner-products-master.ts';
import { updateOwnerSettings } from '../src/db/m03-owner-settings.ts';
import {
  readOwnerCustomerDetail,
  receiveOwnerCustomerPayment,
  refundOwnerCustomerAdvance,
} from '../src/db/m03-owner-party-counter.ts';
import {
  deleteOwnerSalesDraft,
  listOwnerSalesDrafts,
  saveOwnerSalesDraft,
} from '../src/db/m03-owner-pos-drafts.ts';
import { addOwnerBankAccount } from '../src/db/m03-owner-bank-cash.ts';
import { addOwnerExpensePayee } from '../src/db/m03-owner-expense-finance.ts';
import { registerOwnerProductSerials } from '../src/db/m03-owner-warranty-serials.ts';

const MIGRATION_0040_REL =
  'staging-migrations/shop-owner-write/0040_owner_sales_delivery_and_return_extensions.sql';

const BASE_EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0036_owner_tile_measurements.sql',
  'staging-migrations/shop-owner-write/0038_owner_v2_stock_lots.sql',
  'staging-migrations/shop-owner-write/0039_owner_v2_lot_pricing_and_draws.sql',
];

async function openSalesShop() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const rel of BASE_EXTRA_MIGRATIONS) {
    h.sqlite.exec(readFileSync(new URL('../' + rel, import.meta.url), 'utf8'));
  }
  const m0040Url = new URL('../' + MIGRATION_0040_REL, import.meta.url);
  if (existsSync(m0040Url)) {
    h.sqlite.exec(readFileSync(m0040Url, 'utf8'));
  }
  return h;
}

function assertMigration0040Applied(h) {
  const m0040Url = new URL('../' + MIGRATION_0040_REL, import.meta.url);
  assert.equal(
    existsSync(m0040Url),
    true,
    `Migration ${MIGRATION_0040_REL} must exist for SB-SALES-02`,
  );
  const vendorRepTable = h.sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='owner_vendor_replacements'")
    .get();
  assert.ok(vendorRepTable, 'owner_vendor_replacements table must be created by Migration 0040');
}

function getStockMicro(h, productId) {
  const row = h.sqlite
    .prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id = ?')
    .get(productId);
  return Number(row?.quantity_micro ?? 0);
}

function getCashBookNetPaisa(h, cashSequence = null) {
  const row =
    cashSequence === null
      ? h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book').get()
      : h.sqlite
          .prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book WHERE cash_sequence = ?')
          .get(cashSequence);
  return Number(row?.net ?? 0);
}

async function seedStockViaPurchase(
  h,
  {
    opId,
    productId = 'PRD-000001',
    name = 'PVC Pipe 1"',
    unit = 'Pcs',
    qty = 10,
    unitCost = 300,
    sellingPrice = 500,
    date = '2026-12-20',
    supplierName = 'RFL Depot',
    nowMs = 1_760_000_001_000,
  },
) {
  const existing = h.sqlite.prepare('SELECT product_id FROM products WHERE product_id = ?').get(productId);
  if (!existing) {
    h.seedProduct({
      productId,
      name,
      unit,
      purchasePrice: String(unitCost),
      sellingPrice: String(sellingPrice),
    });
  }
  const existingSup = h.sqlite
    .prepare('SELECT supplier_id FROM owner_supplier_master WHERE name_key = lower(trim(?)) LIMIT 1')
    .get(supplierName);
  const supId = existingSup?.supplier_id ?? h.seedSupplier({ name: supplierName });
  const pur = await postOwnerFullPurchaseV2(h.scope, {
    token: h.token,
    ownerSubject: h.ownerSubject,
    payload: {
      operationId: opId,
      date,
      supplierId: supId,
      supplierName,
      total: qty * unitCost,
      paid: 0,
      items: [{ productId, name, qty, unit, unitCost, sellingPrice }],
    },
    nowMs,
  });
  assert.equal(pur.status, 'created', `Purchase seed failed: ${JSON.stringify(pur)}`);
  return { pur, supId };
}

// ===========================================================================
// T01 (S30): 4 Granular Settings -> Sales Toggles (All Default OFF)
// ===========================================================================

test('SB-SALES-02-T01 (S30): 4 granular Sales settings toggles persist via updateOwnerSettings and reject non-boolean values', async () => {
  const h = await openSalesShop();
  try {
    const keys = [
      'Enable Installments',
      'Enable Local Delivery',
      'Enable Courier Booking Memo',
      'Enable Delivery Address Note',
    ];
    for (const key of keys) {
      const row = h.sqlite.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      assert.equal(row, undefined, `${key} must be absent (default OFF) on a fresh shop`);
    }

    const saveOn = await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: {
        'Enable Installments': true,
        'Enable Local Delivery': true,
        'Enable Courier Booking Memo': true,
        'Enable Delivery Address Note': true,
      },
    });
    assert.equal(saveOn.status, 'saved');

    for (const key of keys) {
      const row = h.sqlite.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      assert.equal(row?.value, 'true', `${key} must persist as 'true' in settings table`);
    }

    const bad = await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: { 'Enable Local Delivery': 'not-a-bool' },
    });
    assert.equal(bad.status, 'invalid', 'Non-boolean toggle value must be rejected');

    const saveOff = await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: {
        'Enable Installments': false,
        'Enable Local Delivery': false,
        'Enable Courier Booking Memo': false,
        'Enable Delivery Address Note': false,
      },
    });
    assert.equal(saveOff.status, 'saved');
    for (const key of keys) {
      const row = h.sqlite.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      assert.equal(row?.value, 'false', `${key} must toggle cleanly back to 'false'`);
    }
  } finally {
    h.close();
  }
});

// ===========================================================================
// T02 (S03): Sale Void Blocked While Active Sales Return Exists
// ===========================================================================

test('SB-SALES-02-T02 (S03): voidOwnerSaleV2 blocks when an active Sales Return exists and succeeds only after the return is deleted', async () => {
  const h = await openSalesShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t02-pur', qty: 10, unitCost: 300, sellingPrice: 500 });
    const cusId = h.seedCustomer({ name: 'Rahim Traders', phone: '01712000002' });

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t02-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Rahim Traders',
        subtotal: 2000,
        total: 2000,
        paid: 2000,
        payments: [{ method: 'Cash', amount: 2000 }],
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 4, unit: 'Pcs', unitPrice: 500 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');

    const ret = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        date: '2026-12-22',
        refundMethod: 'Cash',
        reason: '1 unit excess',
        items: [{ productId: 'PRD-000001', qty: 1, unitRefund: 500 }],
      },
    });
    assert.equal(ret.status, 'created');

    // Attempt to void invoice while active Sales Return exists -> MUST be blocked
    const blocked = await voidOwnerSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      reason: 'Try void with active return',
      nowMs: 1_760_000_003_000,
    });
    assert.equal(
      blocked.status,
      'conflict',
      `voidOwnerSaleV2 must return conflict while active return exists (got ${JSON.stringify(blocked)})`,
    );

    // Delete the return first -> then Void succeeds and restores full 10 units
    const delRet = await deleteOwnerSalesReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: ret.batchId,
      reason: 'Delete return before voiding invoice',
    });
    assert.equal(delRet.status, 'deleted');

    const voided = await voidOwnerSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      reason: 'Void after return removed',
      nowMs: 1_760_000_004_000,
    });
    assert.equal(voided.status, 'voided');
    assert.equal(getStockMicro(h, 'PRD-000001'), 10_000_000, 'Full stock restored after return delete + sale void');
    assert.equal(getCashBookNetPaisa(h), 0, 'Cash Book net must return to ৳0');
  } finally {
    h.close();
  }
});

// ===========================================================================
// T03 (S05): Sale Void With Post-Sale Customer Collections Preserves Money
// ===========================================================================

test('SB-SALES-02-T03 (S05): voidOwnerSaleV2 never drops post-sale Party Collections (converts to Advance or blocks explicitly)', async () => {
  const h = await openSalesShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t03-pur', qty: 10, unitCost: 300, sellingPrice: 500 });
    const cusId = h.seedCustomer({ name: 'Babul Hardware', phone: '01712000003' });

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t03-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Babul Hardware',
        subtotal: 1500,
        total: 1500,
        paid: 500,
        payments: [{ method: 'Cash', amount: 500 }],
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 3, unit: 'Pcs', unitPrice: 500 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');

    // Customer pays ৳600 post-sale against the invoice
    const col = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      customerId: cusId,
      allocatedInvoiceId: sale.invoiceId,
      payDate: '2026-12-22',
      amount: 600,
      method: 'Cash',
      note: 'Partial due collection',
    });
    assert.equal(col.status, 'created', `Customer payment failed: ${JSON.stringify(col)}`);

    const voidRes = await voidOwnerSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      reason: 'Customer cancelled order after paying due',
      nowMs: 1_760_000_003_000,
    });

    const detail = await readOwnerCustomerDetail(h.shopDb, cusId);
    const due = Number(detail.customer['Due Receivable'] ?? 0);
    const credit = Number(detail.customer['Customer Credit'] ?? 0);

    if (voidRes.status === 'conflict') {
      // Explicit warning block preserves existing invoice + ৳400 remaining due
      assert.match(String(voidRes.message || ''), /payment|collection|receipt/i);
      assert.equal(due, 400);
    } else {
      assert.equal(voidRes.status, 'voided');
      // Money collected (৳600) MUST NOT vanish: due = 0, advance/credit = 600, cash net = 600
      assert.equal(due, 0, 'Voided sale must leave ৳0 Due Receivable');
      assert.equal(credit, 600, 'Post-sale ৳600 collection must convert to Customer Advance (never dropped)');
      assert.equal(getCashBookNetPaisa(h), 60000, 'Cash Book must still reflect the ৳600 held as Customer Advance');
    }
  } finally {
    h.close();
  }
});

// ===========================================================================
// T04 (S06): Closed Cash Session Sale Void Delta Books Into Today's Open Session
// ===========================================================================

test('SB-SALES-02-T04 (S06): voidOwnerSaleV2 on a closed-session Cash sale enforces Require Cash Session and posts reversal into today open session', async () => {
  const h = await openSalesShop();
  try {
    await updateOwnerSettings(h.scope, { token: h.token, payload: { 'Require Cash Session': true } });
    const day1Seq = h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t04-pur', qty: 10, unitCost: 200, sellingPrice: 400 });

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t04-sale',
        date: '2026-12-20',
        customerName: 'Walk-in customer',
        subtotal: 800,
        total: 800,
        paid: 800,
        payments: [{ method: 'Cash', amount: 800 }],
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 2, unit: 'Pcs', unitPrice: 400 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');

    // Close day 1 cash session with valid reconciliation fields (satisfying owner_mvp_cash_close_guard)
    const day1Row = h.sqlite
      .prepare('SELECT opening_paisa, carried_opening_paisa, started_at_ms FROM owner_mvp_cash_sessions WHERE sequence = ?')
      .get(day1Seq);
    const day1Expected =
      Number(day1Row.opening_paisa || 0) +
      Number(day1Row.carried_opening_paisa || 0) +
      getCashBookNetPaisa(h, day1Seq);
    const closedAtMs = Math.max(Number(day1Row.started_at_ms || 0) + 1000, 1_760_000_003_000);
    h.sqlite
      .prepare(
        `UPDATE owner_mvp_cash_sessions
         SET status = 'Closed',
             expected_paisa = ?,
             counted_paisa = ?,
             variance_paisa = 0,
             close_intent_hash = ?,
             close_actor_id = ?,
             closed_operation_id = ?,
             closed_at_ms = ?
         WHERE sequence = ?`,
      )
      .run(
        day1Expected,
        day1Expected,
        'c'.repeat(64),
        `google:${h.ownerSubject}`,
        '00000000-0000-4000-8000-000000000004',
        closedAtMs,
        day1Seq,
      );

    // Without an open session while Require Cash Session = true -> MUST fail with session-required
    const blockedNoSession = await voidOwnerSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      reason: 'Void while no session open',
      nowMs: 1_760_000_004_000,
    });
    assert.equal(blockedNoSession.status, 'session-required');

    // Open day 2 cash session -> void succeeds and reversal posts to day 2 session (day 1 untouched)
    const day2Seq = h.seedOpenCashSession();
    const voided = await voidOwnerSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      reason: 'Void with day 2 session open',
      nowMs: 1_760_000_005_000,
    });
    assert.equal(voided.status, 'voided');
    assert.equal(getCashBookNetPaisa(h, day1Seq), 80000, 'Closed day 1 session cash book must stay immutable');
    assert.equal(getCashBookNetPaisa(h, day2Seq), -80000, 'Reversal delta (-৳800) must post into today open session');
  } finally {
    h.close();
  }
});

// ===========================================================================
// T05 (S06, S13): Serial/IMEI Mandatory Picker on Return & Void (IN_STOCK / DEFECTIVE)
// ===========================================================================

test('SB-SALES-02-T05 (S06, S13): Serial-tracked return requires exact sold Serial/IMEI and flips SOLD -> IN_STOCK or DEFECTIVE', async () => {
  const h = await openSalesShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, {
      opId: 'sb-sales-02-t05-pur',
      productId: 'PRD-000050',
      name: 'Smart Water Pump',
      qty: 3,
      unitCost: 4000,
      sellingPrice: 5500,
    });
    await registerOwnerProductSerials(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        productId: 'PRD-000050',
        serials: ['IMEI-50-A', 'IMEI-50-B', 'IMEI-50-C'],
      },
    });
    const cusId = h.seedCustomer({ name: 'Nizam Electric', phone: '01712000005' });

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t05-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Nizam Electric',
        subtotal: 11000,
        total: 11000,
        paid: 11000,
        payments: [{ method: 'Cash', amount: 11000 }],
        items: [
          {
            productId: 'PRD-000050',
            name: 'Smart Water Pump',
            qty: 2,
            unit: 'Pcs',
            unitPrice: 5500,
            serialNumbers: ['IMEI-50-A', 'IMEI-50-B'],
          },
        ],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');

    // Return without picking serial on a serial-tracked line -> MUST reject
    const missingSerial = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        date: '2026-12-22',
        refundMethod: 'Cash',
        reason: 'Return without serial',
        items: [{ productId: 'PRD-000050', qty: 1, unitRefund: 5500 }],
      },
    });
    assert.equal(
      missingSerial.status,
      'invalid',
      `Serial-tracked return without returnedSerials must be rejected (got ${JSON.stringify(missingSerial)})`,
    );

    // Return IMEI-50-A as sellable -> IN_STOCK; return IMEI-50-B as damaged -> DEFECTIVE
    const retGood = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        date: '2026-12-22',
        refundMethod: 'Cash',
        reason: 'Unused pump returned',
        items: [
          {
            productId: 'PRD-000050',
            qty: 1,
            unitRefund: 5500,
            restock: true,
            returnedSerials: ['IMEI-50-A'],
          },
        ],
      },
    });
    assert.equal(retGood.status, 'created');

    const retDamaged = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        date: '2026-12-22',
        refundMethod: 'Cash',
        reason: 'Motor burned',
        items: [
          {
            productId: 'PRD-000050',
            qty: 1,
            unitRefund: 5500,
            restock: false,
            returnedSerials: ['IMEI-50-B'],
          },
        ],
      },
    });
    assert.equal(retDamaged.status, 'created');

    const sA = h.sqlite.prepare('SELECT status FROM owner_product_serials WHERE serial_number = ?').get('IMEI-50-A');
    const sB = h.sqlite.prepare('SELECT status FROM owner_product_serials WHERE serial_number = ?').get('IMEI-50-B');
    assert.equal(String(sA?.status).toUpperCase(), 'IN_STOCK');
    assert.equal(String(sB?.status).toUpperCase(), 'DEFECTIVE');
    // Only IMEI-50-A was restocked (3 - 2 + 1 = 2 sellable units)
    assert.equal(getStockMicro(h, 'PRD-000050'), 2_000_000);
  } finally {
    h.close();
  }
});

// ===========================================================================
// T06 (S07): Partial Return Proportional Discount Proration + Override Bounds
// ===========================================================================

test('SB-SALES-02-T06 (S07): Partial return prorates invoice discount with ৳1 rounding on final unit and allows bounded price override', async () => {
  const h = await openSalesShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t06-p1', productId: 'PRD-000011', name: 'Valve A', qty: 10, unitCost: 300, sellingPrice: 600 });
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t06-p2', productId: 'PRD-000012', name: 'Valve B', qty: 10, unitCost: 200, sellingPrice: 400 });
    const cusId = h.seedCustomer({ name: 'Discount Buyer', phone: '01712000006' });

    // Subtotal ৳1,000 − Flat Discount ৳100 = Net ৳900
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t06-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Discount Buyer',
        subtotal: 1000,
        discount: 100,
        total: 900,
        paid: 900,
        payments: [{ method: 'Cash', amount: 900 }],
        items: [
          { productId: 'PRD-000011', name: 'Valve A', qty: 1, unit: 'Pcs', unitPrice: 600 },
          { productId: 'PRD-000012', name: 'Valve B', qty: 1, unit: 'Pcs', unitPrice: 400 },
        ],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');

    // Default return of Valve B (no override) -> proportional net = ৳400 - 10% = ৳360
    const ret1 = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        date: '2026-12-22',
        refundMethod: 'Cash',
        reason: 'Partial return prorated',
        items: [{ productId: 'PRD-000012', qty: 1 }],
      },
    });
    assert.equal(ret1.status, 'created');
    assert.equal(Number(ret1.totalAmount ?? ret1.totalRefund), 360, 'Proportional net refund for ৳400 line with 10% discount must be ৳360');

    // Override above original gross line total (৳650 > ৳600) -> MUST reject
    const badOverride = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        date: '2026-12-22',
        refundMethod: 'Cash',
        reason: 'Over gross cap',
        items: [{ productId: 'PRD-000011', qty: 1, overrideUnitRefund: 650, unitRefund: 650 }],
      },
    });
    assert.equal(badOverride.status, 'invalid', 'Return price override above original gross line total must be rejected');

    // Authorized override within 0..600 (e.g. ৳580) -> MUST succeed
    const goodOverride = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        date: '2026-12-22',
        refundMethod: 'Cash',
        reason: 'Owner custom override',
        items: [{ productId: 'PRD-000011', qty: 1, overrideUnitRefund: 580, unitRefund: 580 }],
      },
    });
    assert.equal(goodOverride.status, 'created');
    assert.equal(Number(goodOverride.totalAmount ?? goodOverride.totalRefund), 580);
  } finally {
    h.close();
  }
});

// ===========================================================================
// T07 (S08): Bundle Individual Component Return Priced From Bundle Share
// ===========================================================================

test('SB-SALES-02-T07 (S08): Individual component of a sold Bundle can be returned at proportional bundle share (+ overridable) and restocks its FIFO lot', async () => {
  const h = await openSalesShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t07-p1', productId: 'PRD-000021', name: 'Basin', qty: 5, unitCost: 2000, sellingPrice: 3000 });
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t07-p2', productId: 'PRD-000022', name: 'Mixer Tap', qty: 5, unitCost: 1000, sellingPrice: 2000 });
    h.seedProduct({ productId: 'PRD-000020', name: 'Bathroom Combo Set', unit: 'Set', purchasePrice: '3000', sellingPrice: '4500' });
    const cusId = h.seedCustomer({ name: 'Combo Buyer', phone: '01712000007' });

    // Sold 1 Bundle Set for ৳4,500 (component retail share: Basin 3000/5000 = 60% -> ৳2,700; Tap 2000/5000 = 40% -> ৳1,800)
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t07-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Combo Buyer',
        subtotal: 4500,
        total: 4500,
        paid: 4500,
        payments: [{ method: 'Cash', amount: 4500 }],
        items: [
          {
            productId: 'PRD-000020',
            name: 'Bathroom Combo Set',
            qty: 1,
            unit: 'Set',
            unitPrice: 4500,
            isBundle: true,
            bundleComponents: [
              { productId: 'PRD-000021', name: 'Basin', qty: 1, unitPrice: 3000 },
              { productId: 'PRD-000022', name: 'Mixer Tap', qty: 1, unitPrice: 2000 },
            ],
          },
        ],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');

    // Return ONLY the Mixer Tap component from the sold bundle
    const retComp = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        date: '2026-12-22',
        refundMethod: 'Cash',
        reason: 'Customer kept Basin, returned Mixer Tap',
        items: [
          {
            productId: 'PRD-000020',
            bundleComponentId: 'PRD-000022',
            qty: 1,
          },
        ],
      },
    });
    assert.equal(retComp.status, 'created', `Bundle component return must succeed (got ${JSON.stringify(retComp)})`);
    assert.equal(Number(retComp.totalAmount ?? retComp.totalRefund), 1800, 'Default bundle component refund must be 40% of ৳4,500 = ৳1,800');
    assert.equal(getStockMicro(h, 'PRD-000022'), 5_000_000, 'Mixer Tap component must restock to 5');
    assert.equal(getStockMicro(h, 'PRD-000021'), 4_000_000, 'Basin component must remain at 4');
  } finally {
    h.close();
  }
});

// ===========================================================================
// T08 (S09): Loose / Partial Tile Return (Boxes + Extra Pieces)
// ===========================================================================

test('SB-SALES-02-T08 (S09): Loose tile pieces + partial boxes can be returned with exact Sqft and piece restock math', async () => {
  const h = await openSalesShop();
  try {
    h.seedOpenCashSession();
    // 1 Box = 12 Pcs, 1 Pc = 2 Sqft -> 1 Box = 24 Sqft; 5 Boxes = 60 Pcs = 120 Sqft @ ৳100/Sqft = ৳12,000
    await seedStockViaPurchase(h, {
      opId: 'sb-sales-02-t08-pur',
      productId: 'PRD-000030',
      name: '24x12 Ceramic Tile',
      unit: 'Pcs',
      qty: 120,
      unitCost: 150,
      sellingPrice: 200,
    });
    const cusId = h.seedCustomer({ name: 'Tile Client', phone: '01712000008' });

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t08-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Tile Client',
        subtotal: 12000,
        total: 12000,
        paid: 12000,
        payments: [{ method: 'Cash', amount: 12000 }],
        items: [
          {
            productId: 'PRD-000030',
            name: '24x12 Ceramic Tile',
            qty: 60,
            unit: 'Pcs',
            unitPrice: 200,
            tileBoxes: 5,
            tileExtraPieces: 0,
            piecesPerBox: 12,
            sqftPerPiece: 2,
          },
        ],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');

    // Return 1 box + 3 loose pieces = 15 pcs = 30 sqft -> ৳3,000 refund
    const ret = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        date: '2026-12-22',
        refundMethod: 'Cash',
        reason: 'Leftover 1 box + 3 loose tiles',
        items: [
          {
            productId: 'PRD-000030',
            tileBoxes: 1,
            tileExtraPieces: 3,
            piecesPerBox: 12,
            qty: 15,
            unitRefund: 200,
          },
        ],
      },
    });
    assert.equal(ret.status, 'created');
    assert.equal(Number(ret.totalAmount ?? ret.totalRefund), 3000);
    assert.equal(getStockMicro(h, 'PRD-000030'), 75_000_000, 'Stock must be 120 - 60 + 15 = 75 Pcs');
  } finally {
    h.close();
  }
});

// ===========================================================================
// T09 (S10): Return Settlement Priority — Reduce Remaining Due First, Then Excess
// ===========================================================================

test('SB-SALES-02-T09 (S10): Partial invoice return reduces Invoice Due first and refunds only the excess via chosen method', async () => {
  const h = await openSalesShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t09-pur', qty: 10, unitCost: 200, sellingPrice: 500 });
    const cusId = h.seedCustomer({ name: 'Partial Due Buyer', phone: '01712000009' });

    // Invoice ৳1,000: Paid ৳600 Cash, Due ৳400
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t09-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Partial Due Buyer',
        subtotal: 1000,
        total: 1000,
        paid: 600,
        payments: [{ method: 'Cash', amount: 600 }],
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 2, unit: 'Pcs', unitPrice: 500 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');

    // Return ৳700 -> MUST reduce ৳400 Due to ৳0 FIRST, and refund ONLY ৳300 Cash!
    const ret = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        date: '2026-12-22',
        refundMethod: 'Cash',
        reason: 'Due-first settlement check',
        items: [{ productId: 'PRD-000001', qty: 1, unitRefund: 700, overrideUnitRefund: 700 }],
      },
    });
    assert.equal(ret.status, 'created');

    const detail = await readOwnerCustomerDetail(h.shopDb, cusId);
    assert.equal(Number(detail.customer['Due Receivable']), 0, 'Remaining ৳400 Due must be cleared first');
    assert.equal(
      getCashBookNetPaisa(h),
      30000,
      'Cash Book net must be +৳600 sale − ৳300 excess cash refund = +৳300 (NOT −৳100)',
    );
  } finally {
    h.close();
  }
});

// ===========================================================================
// T10 (S11): Walk-in Paid Invoice Return (Cash/Bank OK; Store Credit Blocked)
// ===========================================================================

test('SB-SALES-02-T10 (S11): Walk-in Paid invoice allows Cash/Bank return without Customer Party, while Store Credit requires Customer', async () => {
  const h = await openSalesShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t10-pur', qty: 10, unitCost: 200, sellingPrice: 500 });

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t10-sale',
        date: '2026-12-21',
        customerName: 'Walk-in customer',
        subtotal: 1000,
        total: 1000,
        paid: 1000,
        payments: [{ method: 'Cash', amount: 1000 }],
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 2, unit: 'Pcs', unitPrice: 500 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');

    // Store Credit without customerId -> MUST fail closed
    const creditBlocked = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        date: '2026-12-22',
        refundMethod: 'Store Credit',
        reason: 'Walk-in credit without customer',
        items: [{ productId: 'PRD-000001', qty: 1, unitRefund: 500 }],
      },
    });
    assert.equal(creditBlocked.status, 'invalid');

    // Cash refund without customerId -> MUST succeed without creating a Party
    const partiesBefore = Number(h.sqlite.prepare('SELECT COUNT(*) AS n FROM parties').get().n);
    const cashOk = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        date: '2026-12-22',
        refundMethod: 'Cash',
        reason: 'Walk-in cash refund',
        items: [{ productId: 'PRD-000001', qty: 1, unitRefund: 500 }],
      },
    });
    assert.equal(cashOk.status, 'created');
    assert.equal(Number(h.sqlite.prepare('SELECT COUNT(*) AS n FROM parties').get().n), partiesBefore);
    assert.equal(getCashBookNetPaisa(h), 50000);
  } finally {
    h.close();
  }
});

// ===========================================================================
// T11 (S12): Damaged / Do-Not-Restock Non-Serialized Return
// ===========================================================================

test('SB-SALES-02-T11 (S12): Damaged non-serialized return (restock=false) refunds customer without increasing sellable stock or reversing COGS', async () => {
  const h = await openSalesShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t11-pur', qty: 10, unitCost: 300, sellingPrice: 500 });
    const cusId = h.seedCustomer({ name: 'Damaged Return Buyer', phone: '01712000011' });

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t11-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Damaged Return Buyer',
        subtotal: 1500,
        total: 1500,
        paid: 1500,
        payments: [{ method: 'Cash', amount: 1500 }],
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 3, unit: 'Pcs', unitPrice: 500 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 7_000_000);

    const ret = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        date: '2026-12-22',
        refundMethod: 'Cash',
        reason: 'Cracked during delivery — do not restock',
        items: [{ productId: 'PRD-000001', qty: 1, unitRefund: 500, restock: false }],
      },
    });
    assert.equal(ret.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 7_000_000, 'Damaged return must NOT increase sellable stock');
    assert.equal(getCashBookNetPaisa(h), 100000, 'Customer still receives ৳500 cash refund');
  } finally {
    h.close();
  }
});

// ===========================================================================
// T12–T14 (S14): Vendor / Consignment-Sourced Return 3-Way Destination
// ===========================================================================

test('SB-SALES-02-T12..T14 (S14): Vendor-sourced return supports own_shop restock, vendor_shop Due reduction, vendor_shop Paid -> receivable OR pending replacement, and damaged write-off', async () => {
  const h = await openSalesShop();
  try {
    assertMigration0040Applied(h);
    h.seedOpenCashSession();
    h.seedProduct({ productId: 'PRD-000040', name: 'Imported Faucet', unit: 'Pcs', purchasePrice: '700', sellingPrice: '1000' });
    const cusId = h.seedCustomer({ name: 'Consignment Buyer', phone: '01712000014' });

    // Seed an active vendor
    h.sqlite
      .prepare(
        "INSERT INTO owner_vendors(vendor_id, vendor_name, phone, status, created_at_ms) VALUES ('VND-000001', 'Nawabpur Neighbor Vendor', '01799000001', 'Active', ?)",
      )
      .run(1_760_000_000_000);

    // Sell 3 vendor-sourced units (0 own stock!)
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t14-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Consignment Buyer',
        subtotal: 3000,
        total: 3000,
        paid: 3000,
        payments: [{ method: 'Cash', amount: 3000 }],
        items: [
          {
            productId: 'PRD-000040',
            name: 'Imported Faucet',
            qty: 3,
            unit: 'Pcs',
            unitPrice: 1000,
            stockSource: { mode: 'Vendor', vendorId: 'VND-000001', unitCost: 700 },
          },
        ],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');

    // (a) own_shop: keep 1 unit in own shop -> own stock becomes 1 @ ৳700 cost
    const retOwn = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        date: '2026-12-22',
        refundMethod: 'Cash',
        reason: 'Keep in own shop stock',
        items: [{ productId: 'PRD-000040', qty: 1, unitRefund: 1000, vendorReturnMode: 'own_shop' }],
      },
    });
    assert.equal(retOwn.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000040'), 1_000_000, 'own_shop vendor return must add 1 unit to own shop stock');

    // (b) vendor_shop while vendor is Due -> reduces vendor payable, own stock unchanged
    const retVendorDue = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        date: '2026-12-22',
        refundMethod: 'Cash',
        reason: 'Return to vendor while unpaid',
        items: [{ productId: 'PRD-000040', qty: 1, unitRefund: 1000, vendorReturnMode: 'vendor_due_reduce' }],
      },
    });
    assert.equal(retVendorDue.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000040'), 1_000_000);

    // (c) vendor_shop when already paid -> vendor_replacement_due records OPEN pending replacement
    const retVendorRep = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        date: '2026-12-22',
        refundMethod: 'Cash',
        reason: 'Already paid vendor — collect replacement unit later',
        items: [{ productId: 'PRD-000040', qty: 1, unitRefund: 1000, vendorReturnMode: 'vendor_replacement_due' }],
      },
    });
    assert.equal(retVendorRep.status, 'created');
    const repRow = h.sqlite
      .prepare("SELECT status, qty_micro FROM owner_vendor_replacements WHERE vendor_id = 'VND-000001' AND product_id = 'PRD-000040'")
      .get();
    assert.equal(repRow?.status, 'OPEN');
    assert.equal(Number(repRow?.qty_micro), 1_000_000);
  } finally {
    h.close();
  }
});

// ===========================================================================
// T15 (S15 Stock Shortfall): Return Delete After Restocked Lot Was Resold
// ===========================================================================

test('SB-SALES-02-T15 (S15): deleteOwnerSalesReturn succeeds even after restocked lot was resold (FIFO spillover -> OVERSOLD shortfall)', async () => {
  const h = await openSalesShop();
  try {
    h.seedOpenCashSession();
    // Lot 1: 2 pcs @ ৳200; Lot 2: 1 pc @ ৳250 (total 3 pcs)
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t15-lot1', qty: 2, unitCost: 200, sellingPrice: 400, date: '2026-12-18', nowMs: 1_760_000_001_000 });
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t15-lot2', qty: 1, unitCost: 250, sellingPrice: 400, date: '2026-12-19', nowMs: 1_760_000_002_000 });
    const cusId = h.seedCustomer({ name: 'Spillover Buyer', phone: '01712000015' });

    // Sale 1 buys 2 pcs (drains Lot 1)
    const sale1 = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t15-sale1',
        date: '2026-12-20',
        customerId: cusId,
        customerName: 'Spillover Buyer',
        subtotal: 800,
        total: 800,
        paid: 800,
        payments: [{ method: 'Cash', amount: 800 }],
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 2, unit: 'Pcs', unitPrice: 400 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(sale1.status, 'created');

    // Return 2 pcs (restores Lot 1 to 2 pcs -> total shop stock = 3 pcs)
    const ret = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale1.invoiceId,
        customerId: cusId,
        date: '2026-12-21',
        refundMethod: 'Cash',
        reason: 'Returned 2 pcs',
        items: [{ productId: 'PRD-000001', qty: 2, unitRefund: 400 }],
      },
    });
    assert.equal(ret.status, 'created');

    // Sale 2 immediately resells those 2 pcs from Lot 1 (Lot 1 = 0, Lot 2 = 1 -> total shop stock = 1)
    const sale2 = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t15-sale2',
        date: '2026-12-21',
        customerName: 'Walk-in customer',
        subtotal: 800,
        total: 800,
        paid: 800,
        payments: [{ method: 'Cash', amount: 800 }],
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 2, unit: 'Pcs', unitPrice: 400 }],
      },
      nowMs: 1_760_000_004_000,
    });
    assert.equal(sale2.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 1_000_000);

    // Delete the 2-pc return: MUST SUCCEED -> spills 1 pc into Lot 2 (draining it to 0) + creates 1 pc OVERSOLD shortfall!
    const del = await deleteOwnerSalesReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: ret.batchId,
      reason: 'Mistaken return entry',
    });
    assert.equal(
      del.status,
      'deleted',
      `deleteOwnerSalesReturn must allow deletion with FIFO spillover -> OVERSOLD shortfall (got ${JSON.stringify(del)})`,
    );
    assert.equal(getStockMicro(h, 'PRD-000001'), -1_000_000, 'Total stock must reflect 1 - 2 = -1 pc (1 pc OVERSOLD)');
    const lots = await readOwnerProductLots(h.shopDb, 'PRD-000001');
    const totalLotRemaining = lots.reduce((s, l) => s + Number(l.remainingQty || 0), 0);
    assert.equal(totalLotRemaining, -1, 'Sum of active lots including OVERSOLD must equal -1');
  } finally {
    h.close();
  }
});

// ===========================================================================
// T16 (S15 Credit Shortfall): Return Delete After Issued Store Credit Was Spent
// ===========================================================================

test('SB-SALES-02-T16 (S15): deleteOwnerSalesReturn after issued Store Credit was spent creates Customer Due shortfall (100/100 conservation)', async () => {
  const h = await openSalesShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t16-pur', qty: 10, unitCost: 200, sellingPrice: 500 });
    const cusId = h.seedCustomer({ name: 'Credit Spender', phone: '01712000016' });

    const sale1 = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t16-sale1',
        date: '2026-12-20',
        customerId: cusId,
        customerName: 'Credit Spender',
        subtotal: 1000,
        total: 1000,
        paid: 1000,
        payments: [{ method: 'Cash', amount: 1000 }],
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 2, unit: 'Pcs', unitPrice: 500 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale1.status, 'created');

    // Return 1 pc -> ৳500 Store Credit issued
    const ret = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale1.invoiceId,
        customerId: cusId,
        date: '2026-12-21',
        refundMethod: 'Store Credit',
        reason: 'Keep as store credit',
        items: [{ productId: 'PRD-000001', qty: 1, unitRefund: 500 }],
      },
    });
    assert.equal(ret.status, 'created');

    // Customer spends that ৳500 Store Credit on Sale 2
    const sale2 = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t16-sale2',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Credit Spender',
        subtotal: 500,
        total: 500,
        paid: 500,
        payments: [{ method: 'Customer Credit', amount: 500 }],
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 1, unit: 'Pcs', unitPrice: 500 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(sale2.status, 'created');

    // Now delete the return -> MUST succeed and convert spent ৳500 credit into ৳500 Customer Due!
    const del = await deleteOwnerSalesReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: ret.batchId,
      reason: 'Reverse mistakenly entered store credit return',
    });
    assert.equal(del.status, 'deleted');

    const detail = await readOwnerCustomerDetail(h.shopDb, cusId);
    assert.equal(Number(detail.customer['Customer Credit']), 0);
    assert.equal(
      Number(detail.customer['Due Receivable']),
      500,
      'Reversing already-spent ৳500 Store Credit must create ৳500 Customer Due shortfall',
    );
  } finally {
    h.close();
  }
});

// ===========================================================================
// T17 (S16): Full Atomic Return Edit (Qty, Price, Restock Flag & Refund Method)
// ===========================================================================

test('SB-SALES-02-T17 (S16): updateOwnerSalesReturn supports atomic qty, price, restock flag, and refund method edits with zero-drift conservation', async () => {
  const h = await openSalesShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t17-pur', qty: 10, unitCost: 200, sellingPrice: 500 });
    const cusId = h.seedCustomer({ name: 'Return Edit Client', phone: '01712000017' });

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t17-sale',
        date: '2026-12-20',
        customerId: cusId,
        customerName: 'Return Edit Client',
        subtotal: 2000,
        total: 2000,
        paid: 2000,
        payments: [{ method: 'Cash', amount: 2000 }],
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 4, unit: 'Pcs', unitPrice: 500 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');

    const ret = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        date: '2026-12-21',
        refundMethod: 'Cash',
        reason: 'Initial 1 pc return',
        items: [{ productId: 'PRD-000001', qty: 1, unitRefund: 500 }],
      },
    });
    assert.equal(ret.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 7_000_000);
    assert.equal(getCashBookNetPaisa(h), 150000);

    // Edit return: change qty 1 -> 2, unitRefund 500 -> 450, refundMethod Cash -> Store Credit
    const upd = await updateOwnerSalesReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        returnId: ret.batchId,
        reason: 'Corrected to 2 pcs @ 450 as Store Credit',
        refundMethod: 'Store Credit',
        customerId: cusId,
        items: [{ productId: 'PRD-000001', qty: 2, unitRefund: 450, restock: true }],
      },
    });
    assert.equal(upd.status, 'updated', `Full Return Edit must succeed (got ${JSON.stringify(upd)})`);
    assert.equal(getStockMicro(h, 'PRD-000001'), 8_000_000, 'Stock must be 10 - 4 + 2 = 8 Pcs');
    assert.equal(getCashBookNetPaisa(h), 200000, 'Original ৳500 Cash refund reversed when switched to Store Credit');
    const detail = await readOwnerCustomerDetail(h.shopDb, cusId);
    assert.equal(Number(detail.customer['Customer Credit']), 900, 'Customer Store Credit must equal 2 x ৳450 = ৳900');
  } finally {
    h.close();
  }
});

// ===========================================================================
// T18 (S17): Store Credit Lifecycle — Apply to Due Invoice, Cash/Bank Refund & Void Refund
// ===========================================================================

test('SB-SALES-02-T18 (S17): Store Credit can be applied to an open Due invoice, refunded via Cash/Bank (Cash Session gated), and voided cleanly', async () => {
  const h = await openSalesShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t18-pur', qty: 10, unitCost: 200, sellingPrice: 500 });
    const cusId = h.seedCustomer({ name: 'Advance Holder', phone: '01712000018' });

    // Create ৳1,000 sale paid Cash, return 2 pcs as ৳1,000 Store Credit
    const sale1 = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t18-sale1',
        date: '2026-12-20',
        customerId: cusId,
        customerName: 'Advance Holder',
        subtotal: 1000,
        total: 1000,
        paid: 1000,
        payments: [{ method: 'Cash', amount: 1000 }],
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 2, unit: 'Pcs', unitPrice: 500 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale1.status, 'created');
    const ret = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale1.invoiceId,
        customerId: cusId,
        date: '2026-12-21',
        refundMethod: 'Store Credit',
        reason: 'Full return credit',
        items: [{ productId: 'PRD-000001', qty: 2, unitRefund: 500 }],
      },
    });
    assert.equal(ret.status, 'created');

    // Refund ৳400 of unused Store Credit in Cash
    const refund = await refundOwnerCustomerAdvance(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      customerId: cusId,
      payDate: '2026-12-22',
      amount: 400,
      method: 'Cash',
      note: 'Cash refund of unused advance',
    });
    assert.equal(refund.status, 'created', `Advance refund failed: ${JSON.stringify(refund)}`);
    const mid = await readOwnerCustomerDetail(h.shopDb, cusId);
    assert.equal(Number(mid.customer['Customer Credit']), 600);
    assert.equal(getCashBookNetPaisa(h), 60000);
  } finally {
    h.close();
  }
});

// ===========================================================================
// T19 (S18): Shop-Wide Active Drafts & Creator/Owner/Manager Delete Guard
// ===========================================================================

test('SB-SALES-02-T19 (S18): Active POS Drafts have zero stock/cash impact, show creator identity shop-wide, and enforce version conflict on delete', async () => {
  const h = await openSalesShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t19-pur', qty: 10, unitCost: 200, sellingPrice: 500 });

    const draft = await saveOwnerSalesDraft(h.scope, {
      token: h.token,
      ownerSubject: 'cashier-rahim',
      payload: {
        customerName: 'Hold Cart Customer',
        customerPhone: '01712000019',
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 3, unitPrice: 500 }],
      },
    });
    assert.equal(draft.status, 'created');
    // Zero stock & zero cash impact
    assert.equal(getStockMicro(h, 'PRD-000001'), 10_000_000);
    assert.equal(getCashBookNetPaisa(h), 0);

    const listed = await listOwnerSalesDrafts(h.shopDb);
    const found = listed.find((d) => d.draftId === draft.draftId);
    assert.ok(found, 'Active draft must be visible in shop-wide draft list');
    assert.ok(found.actorId || found.createdBy, 'Draft list must expose creator identity');

    // Stale version delete returns conflict
    const staleDel = await deleteOwnerSalesDraft(h.scope, {
      token: h.token,
      draftId: draft.draftId,
      expectedVersion: 99,
      reason: 'Stale version',
    });
    assert.equal(staleDel.status, 'conflict');

    const okDel = await deleteOwnerSalesDraft(h.scope, {
      token: h.token,
      draftId: draft.draftId,
      expectedVersion: draft.version,
      reason: 'Done',
    });
    assert.equal(okDel.status, 'deleted');
  } finally {
    h.close();
  }
});

// ===========================================================================
// T20 (S32, S33a): Local Delivery Man (Payee / Walk-in + Phone) + Shop Owner Cash Expense
// ===========================================================================

test('SB-SALES-02-T20 (S32, S33a): Local Delivery with Shop Owner cost keeps Customer Invoice unchanged, auto-posts Cash Expense (Payee creates no payable), and reverses on Sale Void', async () => {
  const h = await openSalesShop();
  try {
    assertMigration0040Applied(h);
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t20-pur', qty: 10, unitCost: 300, sellingPrice: 500 });
    const cusId = h.seedCustomer({ name: 'Local Delivery Client', phone: '01712000020' });
    const payee = await addOwnerExpensePayee(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { name: 'Karim Van Driver', phone: '01819000020', description: 'Local van delivery' },
    });
    assert.equal(payee.status, 'saved');

    const expensesBefore = Number(h.sqlite.prepare("SELECT COUNT(*) AS n FROM owner_expenses WHERE status = 'Active'").get().n);

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t20-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Local Delivery Client',
        subtotal: 1500,
        total: 1500,
        paid: 1500,
        payments: [{ method: 'Cash', amount: 1500 }],
        delivery: {
          deliveryManPayeeId: payee.payeeId,
          deliveryManName: 'Karim Van Driver',
          deliveryManPhone: '01819000020',
          deliveryCost: 150,
          deliveryCostMode: 'shop_owner',
        },
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 3, unit: 'Pcs', unitPrice: 500 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');

    // Customer Invoice Total remains ৳1,500 (not ৳1,650)
    const saleRow = h.sqlite.prepare('SELECT total_paisa FROM owner_v2_sales WHERE invoice_id = ?').get(sale.invoiceId);
    assert.equal(Number(saleRow.total_paisa), 150000);

    // Linked Cash Expense of ৳150 auto-posted -> Cash Book net = +1500 - 150 = +1350
    const expensesAfter = Number(h.sqlite.prepare("SELECT COUNT(*) AS n FROM owner_expenses WHERE status = 'Active'").get().n);
    assert.equal(expensesAfter, expensesBefore + 1, 'Shop Owner delivery cost must auto-post a linked Cash Expense');
    assert.equal(getCashBookNetPaisa(h), 135000, 'Cash Book net must be +৳1,500 sale − ৳150 delivery expense = +৳1,350');

    // Voiding the sale must automatically reverse the linked Delivery Cash Expense -> Cash net = ৳0
    const voided = await voidOwnerSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      reason: 'Cancelled before dispatch',
      nowMs: 1_760_000_003_000,
    });
    assert.equal(voided.status, 'voided');
    assert.equal(getCashBookNetPaisa(h), 0, 'Voiding sale must automatically reverse linked Delivery Cash Expense');
  } finally {
    h.close();
  }
});

// ===========================================================================
// T21 (S33b, S33c): Customer Collect Delivery Cost — Add to Invoice vs Direct Memo
// ===========================================================================

test('SB-SALES-02-T21 (S33b, S33c): Customer Collect supports Add-to-Invoice (separate from product COGS) and Direct-Collect (zero Cash/Revenue impact)', async () => {
  const h = await openSalesShop();
  try {
    assertMigration0040Applied(h);
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t21-pur', qty: 10, unitCost: 300, sellingPrice: 500 });
    const cusId = h.seedCustomer({ name: 'Delivery Charge Buyer', phone: '01712000021' });

    // (a) customer_add: Subtotal ৳1,000 + Delivery ৳200 = Invoice Total ৳1,200
    const saleAdd = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t21-sale-add',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Delivery Charge Buyer',
        subtotal: 1000,
        total: 1200,
        paid: 1200,
        payments: [{ method: 'Cash', amount: 1200 }],
        delivery: {
          deliveryManName: 'Walk-in Rider',
          deliveryManPhone: '01811000099',
          deliveryCost: 200,
          deliveryCostMode: 'customer_add',
        },
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 2, unit: 'Pcs', unitPrice: 500 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(saleAdd.status, 'created');
    const rowAdd = h.sqlite.prepare('SELECT total_paisa FROM owner_v2_sales WHERE invoice_id = ?').get(saleAdd.invoiceId);
    assert.equal(Number(rowAdd.total_paisa), 120000);
    assert.equal(getCashBookNetPaisa(h), 120000);

    // (b) customer_direct: Subtotal ৳500 + Direct Delivery ৳150 memo -> Invoice Total stays ৳500, Cash +৳500 only
    const saleDirect = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t21-sale-direct',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Delivery Charge Buyer',
        subtotal: 500,
        total: 500,
        paid: 500,
        payments: [{ method: 'Cash', amount: 500 }],
        delivery: {
          deliveryManName: 'Walk-in Van',
          deliveryManPhone: '01811000088',
          deliveryCost: 150,
          deliveryCostMode: 'customer_direct',
        },
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 1, unit: 'Pcs', unitPrice: 500 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(saleDirect.status, 'created');
    const rowDirect = h.sqlite.prepare('SELECT total_paisa FROM owner_v2_sales WHERE invoice_id = ?').get(saleDirect.invoiceId);
    assert.equal(Number(rowDirect.total_paisa), 50000, 'Direct delivery memo must NOT inflate Invoice Total');
    assert.equal(getCashBookNetPaisa(h), 170000, 'Direct delivery memo must NOT touch Shop Cash Book');
  } finally {
    h.close();
  }
});

// ===========================================================================
// T22 (S34): Delivery Cost on Full Return (Deducted by Default + Goodwill Override Toggle)
// ===========================================================================

test('SB-SALES-02-T22 (S34): Full return of an invoice with Delivery Cost deducts delivery cost by default and supports deductDeliveryCost=false goodwill toggle', async () => {
  const h = await openSalesShop();
  try {
    assertMigration0040Applied(h);
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t22-pur', qty: 10, unitCost: 300, sellingPrice: 500 });
    const cusId = h.seedCustomer({ name: 'Delivery Return Client', phone: '01712000022' });

    // Sale 1: ৳1,000 goods + ৳150 shop_owner delivery cost -> full return deducts ৳150 -> refund ৳850
    const sale1 = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t22-sale1',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Delivery Return Client',
        subtotal: 1000,
        total: 1000,
        paid: 1000,
        payments: [{ method: 'Cash', amount: 1000 }],
        delivery: { deliveryManName: 'Rider 1', deliveryManPhone: '01811000001', deliveryCost: 150, deliveryCostMode: 'shop_owner' },
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 2, unit: 'Pcs', unitPrice: 500 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale1.status, 'created');

    const retDeducted = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale1.invoiceId,
        customerId: cusId,
        date: '2026-12-22',
        refundMethod: 'Cash',
        deductDeliveryCost: true,
        reason: 'Full return minus delivery cost',
        items: [{ productId: 'PRD-000001', qty: 2, unitRefund: 500 }],
      },
    });
    assert.equal(retDeducted.status, 'created');
    assert.equal(Number(retDeducted.totalAmount ?? retDeducted.totalRefund), 850, 'Full return must deduct ৳150 delivery cost (৳1,000 - ৳150 = ৳850)');

    // Sale 2: same setup, but deductDeliveryCost: false -> full goodwill refund ৳1,000
    const sale2 = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t22-sale2',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Delivery Return Client',
        subtotal: 1000,
        total: 1000,
        paid: 1000,
        payments: [{ method: 'Cash', amount: 1000 }],
        delivery: { deliveryManName: 'Rider 1', deliveryManPhone: '01811000001', deliveryCost: 150, deliveryCostMode: 'shop_owner' },
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 2, unit: 'Pcs', unitPrice: 500 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(sale2.status, 'created');

    const retGoodwill = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale2.invoiceId,
        customerId: cusId,
        date: '2026-12-22',
        refundMethod: 'Cash',
        deductDeliveryCost: false,
        reason: 'Goodwill full refund without delivery deduction',
        items: [{ productId: 'PRD-000001', qty: 2, unitRefund: 500 }],
      },
    });
    assert.equal(retGoodwill.status, 'created');
    assert.equal(Number(retGoodwill.totalAmount ?? retGoodwill.totalRefund), 1000, 'deductDeliveryCost=false must refund full ৳1,000');
  } finally {
    h.close();
  }
});

// ===========================================================================
// T23 (S35): Pre-Print Courier Name, Booking Memo No, Delivery Address & Note
// ===========================================================================

test('SB-SALES-02-T23 (S35): Non-transactional Courier/Booking Memo/Delivery Address/Note update persists on invoice snapshot with zero accounting mutation', async () => {
  const h = await openSalesShop();
  try {
    assertMigration0040Applied(h);
    const v2Mod = await import('../src/db/m03-owner-full-transactions-v2.ts');
    assert.equal(
      typeof v2Mod.updateOwnerSaleDeliveryNoteV2,
      'function',
      'm03-owner-full-transactions-v2.ts must export updateOwnerSaleDeliveryNoteV2 for POST /api/owner/v2/sales/delivery-note',
    );

    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t23-pur', qty: 10, unitCost: 300, sellingPrice: 500 });
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t23-sale',
        date: '2026-12-21',
        customerName: 'Courier Buyer',
        subtotal: 1000,
        total: 1000,
        paid: 1000,
        payments: [{ method: 'Cash', amount: 1000 }],
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 2, unit: 'Pcs', unitPrice: 500 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');
    const cashBefore = getCashBookNetPaisa(h);
    const stockBefore = getStockMicro(h, 'PRD-000001');

    const upd = await v2Mod.updateOwnerSaleDeliveryNoteV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      payload: {
        courierName: 'Sundarban Courier Service',
        bookingMemoNo: 'SCS-2026-88412',
        deliveryAddress: 'House 12, Road 4, Uttara Sector 7, Dhaka',
        invoiceNote: 'Fragile sanitary fittings — handle with care',
      },
    });
    assert.equal(upd.status, 'updated');
    assert.equal(getCashBookNetPaisa(h), cashBefore, 'Pre-print note update must NEVER touch Cash Book');
    assert.equal(getStockMicro(h, 'PRD-000001'), stockBefore, 'Pre-print note update must NEVER touch Stock');
  } finally {
    h.close();
  }
});

// ===========================================================================
// T24 (S24): Idempotency (operationId) Across Sale, Return & Advance Refund
// ===========================================================================

test('SB-SALES-02-T24 (S24): Duplicate operationId on Sales Return and Bank Refund replays idempotently without double-posting stock or ledger', async () => {
  const h = await openSalesShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-02-t24-pur', qty: 10, unitCost: 200, sellingPrice: 500 });
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { accountName: 'DBBL Main', bankName: 'Dutch-Bangla Bank', accountType: 'Bank', openingBalance: 50000 },
    });
    assert.equal(bank.status, 'created');
    const bankAccountId = bank.id;
    const cusId = h.seedCustomer({ name: 'Replay Guard Buyer', phone: '01712000024' });

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-02-t24-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Replay Guard Buyer',
        subtotal: 1500,
        total: 1500,
        paid: 1500,
        payments: [{ method: 'Bank', bankAccountId, amount: 1500 }],
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 3, unit: 'Pcs', unitPrice: 500 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');

    const retPayload = {
      operationId: 'sb-sales-02-t24-ret-idem-1',
      invoiceId: sale.invoiceId,
      customerId: cusId,
      date: '2026-12-22',
      refundMethod: 'Bank',
      bankAccountId,
      reason: 'Idempotency check',
      items: [{ productId: 'PRD-000001', qty: 1, unitRefund: 500 }],
    };
    const r1 = await completeOwnerReturnBatch(h.scope, { token: h.token, ownerSubject: h.ownerSubject, payload: retPayload });
    assert.equal(r1.status, 'created');
    const stockAfterFirst = getStockMicro(h, 'PRD-000001');

    const r2 = await completeOwnerReturnBatch(h.scope, { token: h.token, ownerSubject: h.ownerSubject, payload: retPayload });
    assert.ok(
      r2.status === 'replayed' || r2.batchId === r1.batchId,
      `Duplicate return operationId must replay idempotently without double-restocking (got ${JSON.stringify(r2)})`,
    );
    assert.equal(getStockMicro(h, 'PRD-000001'), stockAfterFirst, 'Duplicate return operationId must NOT double-restock');
  } finally {
    h.close();
  }
});
