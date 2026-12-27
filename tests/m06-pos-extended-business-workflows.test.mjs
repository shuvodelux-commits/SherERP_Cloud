/**
 * Extended POS, Customer Account, Due/Partial/Paid & Edit Sale Business Workflow Suite
 * Spec: docs/user-guide/hisabiq-pos-sales-customer-edit-guide.md (Rules 1-18)
 * Findings: docs/super-board/findings/collect-2026-12-27-pos-sales-edit-customer-rules.md
 *
 * Covers SB-POS-01 (Atomic V2 Edit Sale + Modified 11a + Closed Session + Customer Switch),
 * SB-POS-02 (Customer Creation Matrix + Duplicate-Phone Role Upgrade + Auto-Save Setting),
 * SB-POS-03 (Overpayment Advance + Explicit Customer Credit + Cash-Only Session Gate),
 * and full zero-drift stock/lot/cash/bank/customer conservation invariants.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
  voidOwnerSaleV2,
} from '../src/db/m03-owner-full-transactions-v2.ts';
import {
  completeOwnerReturnBatch,
  deleteOwnerSalesReturn,
  readOwnerSaleForUpdate,
  updateOwnerSale,
} from '../src/db/m03-owner-returns-edits.ts';
import {
  readOwnerProductLots,
  readOwnerStockHistory,
} from '../src/db/m03-owner-products-master.ts';
import { updateOwnerSettings } from '../src/db/m03-owner-settings.ts';
import {
  readOwnerCustomerDetail,
  receiveOwnerCustomerPayment,
} from '../src/db/m03-owner-party-counter.ts';
import { addOwnerBankAccount } from '../src/db/m03-owner-bank-cash.ts';
import { evaluateStaffRouteAccess } from '../src/auth/m04-staff-rbac-policy.ts';

const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0038_owner_v2_stock_lots.sql',
  'staging-migrations/shop-owner-write/0039_owner_v2_lot_pricing_and_draws.sql',
];

async function openFullShop() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const file of EXTRA_MIGRATIONS) {
    h.sqlite.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  }
  return h;
}

function assertStockLotConservation(h, productId) {
  const stockRow = h.sqlite
    .prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id = ?')
    .get(productId);
  const v1Lots = h.sqlite
    .prepare('SELECT COALESCE(SUM(qty_micro), 0) AS total FROM owner_mvp_stock_lots WHERE product_id = ?')
    .get(productId);
  const v2Lots = h.sqlite
    .prepare("SELECT COALESCE(SUM(qty_micro), 0) AS total FROM owner_v2_stock_lots WHERE product_id = ? AND status = 'Active'")
    .get(productId);
  assert.equal(
    Number(stockRow?.quantity_micro ?? 0),
    Number(v1Lots?.total ?? 0) + Number(v2Lots?.total ?? 0),
    `Zero-drift lot conservation failed for ${productId}`,
  );
}

async function getCustomerBalances(h, customerId) {
  const res = await readOwnerCustomerDetail(h.shopDb, customerId);
  assert.ok(res?.customer, `Customer ${customerId} must exist`);
  return {
    dueReceivable: res.customer['Due Receivable'],
    customerCredit: res.customer['Customer Credit'],
    phone: res.customer.Phone,
  };
}

function getCashBookNetPaisa(h, cashSequence = null) {
  const row = cashSequence === null
    ? h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book').get()
    : h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book WHERE cash_sequence = ?').get(cashSequence);
  return Number(row?.net ?? 0);
}

// ---------------------------------------------------------------------------
// 1. Walk-in Paid Sale & Zero Parties Clutter + Idempotency (Rule 1)
// ---------------------------------------------------------------------------

test('POS-EXT-01: Walk-in fully paid cash sale keeps Parties clean, saves searchable phone on invoice, draws FIFO lots, and replays idempotently', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    h.seedProduct({ productId: 'PRD-000001', name: 'PVC Pipe 1"', unit: 'Pcs', purchasePrice: '300', sellingPrice: '420' });
    const supId = h.seedSupplier({ name: 'RFL Depot' });

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-01-pur',
        date: '2026-12-20',
        supplierId: supId,
        supplierName: 'RFL Depot',
        total: 3000,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 10, unit: 'Pcs', unitCost: 300, sellingPrice: 420 }],
      },
      nowMs: 1_760_000_001_000,
    });
    assert.equal(pur.status, 'created');

    const partiesBefore = Number(h.sqlite.prepare('SELECT COUNT(*) AS n FROM parties').get().n);

    // Typed Name + Phone on a paid walk-in sale with Auto-Save OFF -> stays off Parties list, saved on invoice
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-01-sale',
        date: '2026-12-21',
        customerName: 'One-Time Buyer',
        customerPhone: '01711000099',
        subtotal: 1260,
        total: 1260,
        paid: 1260,
        payments: [{ method: 'Cash', amount: 1260 }],
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 3, unit: 'Pcs', unitPrice: 420 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');
    assert.equal(sale.customerId, '');
    assert.equal(sale.createdCustomer, false);

    const partiesAfter = Number(h.sqlite.prepare('SELECT COUNT(*) AS n FROM parties').get().n);
    assert.equal(partiesAfter, partiesBefore, 'Paid walk-in sale must NOT clutter Parties table when auto-save is off');

    const saleRow = h.sqlite.prepare('SELECT total_paisa, paid_paisa, due_paisa, customer_phone FROM owner_v2_sales WHERE invoice_id = ?').get(sale.invoiceId);
    assert.equal(Number(saleRow.total_paisa), 126000);
    assert.equal(Number(saleRow.paid_paisa), 126000);
    assert.equal(Number(saleRow.due_paisa), 0);
    assert.equal(String(saleRow.customer_phone), '01711000099');

    assertStockLotConservation(h, 'PRD-000001');
    const lots = await readOwnerProductLots(h.shopDb, 'PRD-000001');
    assert.equal(lots[0].remainingQty, 7);

    // Idempotent duplicate replay must not double-deduct stock
    const replay = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-01-sale',
        date: '2026-12-21',
        customerName: 'One-Time Buyer',
        customerPhone: '01711000099',
        subtotal: 1260,
        total: 1260,
        paid: 1260,
        payments: [{ method: 'Cash', amount: 1260 }],
        items: [{ productId: 'PRD-000001', name: 'PVC Pipe 1"', qty: 3, unit: 'Pcs', unitPrice: 420 }],
      },
      nowMs: 1_760_000_002_500,
    });
    assert.equal(replay.status, 'replayed');
    assertStockLotConservation(h, 'PRD-000001');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 2. Permission-Gated Void & Staff RBAC (Rules 16A & 18A)
// ---------------------------------------------------------------------------

test('POS-EXT-02: Permission-gated Void restores exact V2 lot draws, blocks while active return exists, and enforces Staff RBAC (Rules 16A & 18A)', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    h.seedProduct({ productId: 'PRD-000001', name: 'LED Bulb 12W', unit: 'Pcs', purchasePrice: '150', sellingPrice: '220' });
    const supId = h.seedSupplier({ name: 'Vision Lighting' });
    const cusId = h.seedCustomer({ name: 'Rahim Traders' });

    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-02-pur',
        date: '2026-12-20',
        supplierId: supId,
        supplierName: 'Vision Lighting',
        total: 1500,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'LED Bulb 12W', qty: 10, unit: 'Pcs', unitCost: 150, sellingPrice: 220 }],
      },
      nowMs: 1_760_000_001_000,
    });

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-02-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Rahim Traders',
        subtotal: 1100,
        total: 1100,
        paid: 500,
        payments: [{ method: 'Cash', amount: 500 }],
        items: [{ productId: 'PRD-000001', name: 'LED Bulb 12W', qty: 5, unit: 'Pcs', unitPrice: 220 }],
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
        refundMethod: 'Store Credit',
        reason: 'Defective',
        items: [{ productId: 'PRD-000001', qty: 2, unitRefund: 220 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(ret.status, 'created');

    const blockedVoid = await voidOwnerSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      reason: 'Should fail while return active',
    });
    assert.equal(blockedVoid.status, 'conflict');

    const delRet = await deleteOwnerSalesReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: ret.batchId,
      reason: 'Clear before void',
    });
    assert.equal(delRet.status, 'deleted');

    const voidOk = await voidOwnerSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      reason: 'Cancelled order',
    });
    assert.equal(voidOk.status, 'voided');

    assertStockLotConservation(h, 'PRD-000001');
    const lots = await readOwnerProductLots(h.shopDb, 'PRD-000001');
    assert.equal(lots[0].remainingQty, 10);
    assert.equal(getCashBookNetPaisa(h), 0);

    const cashierPerms = { authenticated: true, role: 'Cashier', permissions: { pos: { view: true, add: true }, sales: { view: true, edit: false, delete: false } } };
    assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/v2/sales', cashierPerms).allowed, true);
    assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/v2/sales/void', cashierPerms).allowed, false);
    assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/sales/update', cashierPerms).allowed, false);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 3. SB-POS-01: Atomic V2 Edit Sale + Lot Restore/Re-Draw + Customer Switch
// ---------------------------------------------------------------------------

test('POS-EXT-03 (SB-POS-01): readOwnerSaleForUpdate returns full snapshot & updateOwnerSale atomically updates lots, cash delta, and switches Customer A -> B (Rules 7A, 8A, 9A, 12A)', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    h.seedProduct({ productId: 'PRD-000001', name: 'Granite Tile 24x24', unit: 'Pcs', purchasePrice: '550', sellingPrice: '700' });
    const supId = h.seedSupplier({ name: 'Padma Ceramics' });
    const cusA = h.seedCustomer({ name: 'Customer Alpha', phone: '01810000001' });
    const cusB = h.seedCustomer({ name: 'Customer Beta', phone: '01810000002' });

    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sbpos01-pur-1',
        date: '2026-12-20',
        supplierId: supId,
        supplierName: 'Padma Ceramics',
        total: 5500,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Granite Tile 24x24', qty: 10, unit: 'Pcs', unitCost: 550, sellingPrice: 700 }],
      },
      nowMs: 1_760_000_001_000,
    });

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sbpos01-sale-1',
        date: '2026-12-21',
        customerId: cusA,
        customerName: 'Customer Alpha',
        subtotal: 2800,
        total: 2800,
        paid: 1000,
        payments: [{ method: 'Cash', amount: 1000 }],
        items: [{ productId: 'PRD-000001', name: 'Granite Tile 24x24', qty: 4, unit: 'Pcs', unitPrice: 700 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');
    assert.equal((await getCustomerBalances(h, cusA)).dueReceivable, 1800);

    // Rule 7A: Historical snapshot readback includes lotId, drawnLots, alreadyReturnedQty & payments
    const editSnap = await readOwnerSaleForUpdate(h.shopDb, sale.invoiceId);
    assert.ok(editSnap);
    assert.equal(editSnap.invoiceId, sale.invoiceId);
    assert.equal(editSnap.items.length, 1);
    assert.equal(editSnap.items[0].alreadyReturnedQty, 0);
    assert.equal(editSnap.items[0].lotId, 'LOT-V2-000001');
    assert.equal(editSnap.payments[0].amount, 1000);

    // Edit: increase qty 4 -> 6 (total 4200), Cash 1000 -> 2000 (+1000 delta), switch Customer A -> B
    const upd = await updateOwnerSale(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      payload: {
        reason: 'Customer increased order & transferred billing',
        customerId: cusB,
        customerName: 'Customer Beta',
        items: [{ productId: 'PRD-000001', name: 'Granite Tile 24x24', qty: 6, unit: 'Pcs', unitPrice: 700 }],
        payments: [{ method: 'Cash', amount: 2000 }],
      },
      nowMs: 1_760_000_004_000,
    });
    assert.equal(upd.status, 'updated');
    assert.equal(upd.cashDelta, 1000);
    assert.equal(upd.due, 2200);

    assertStockLotConservation(h, 'PRD-000001');
    const lots = await readOwnerProductLots(h.shopDb, 'PRD-000001');
    assert.equal(lots[0].remainingQty, 4, 'Edited sale must leave exactly 4 in LOT-V2-000001');
    assert.equal(getCashBookNetPaisa(h), 200000, 'Cash drawer must hold exact ৳2,000 net');

    // Rule 12A: Customer A receivable zeroed; Customer B receivable = 2200
    assert.equal((await getCustomerBalances(h, cusA)).dueReceivable, 0);
    assert.equal((await getCustomerBalances(h, cusB)).dueReceivable, 2200);

    const hist = await readOwnerStockHistory(h.shopDb, { productId: 'PRD-000001' });
    assert.ok(hist.movements.length >= 2);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 4. SB-POS-01 Rule 11a Modified: Partial Return Line Lock vs Non-Returned Edit
// ---------------------------------------------------------------------------

test('POS-EXT-04 (Rule 11a Modified): Active partial Sales Return locks returned line price/reduction (with returnBatchIds), allows non-returned edits & qty increases', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    h.seedProduct({ productId: 'PRD-000001', name: 'Pipe 1"', unit: 'Pcs', purchasePrice: '200', sellingPrice: '300' });
    h.seedProduct({ productId: 'PRD-000002', name: 'Bulb 12W', unit: 'Pcs', purchasePrice: '120', sellingPrice: '200' });
    const supId = h.seedSupplier({ name: 'Dhaka Hardware' });
    const cusId = h.seedCustomer({ name: 'Karim Enterprise' });

    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sbpos01-11a-pur',
        date: '2026-12-20',
        supplierId: supId,
        supplierName: 'Dhaka Hardware',
        total: 3200,
        paid: 0,
        items: [
          { productId: 'PRD-000001', name: 'Pipe 1"', qty: 10, unit: 'Pcs', unitCost: 200, sellingPrice: 300 },
          { productId: 'PRD-000002', name: 'Bulb 12W', qty: 10, unit: 'Pcs', unitCost: 120, sellingPrice: 200 },
        ],
      },
      nowMs: 1_760_000_001_000,
    });

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sbpos01-11a-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Karim Enterprise',
        subtotal: 4000,
        total: 4000,
        paid: 4000,
        payments: [{ method: 'Cash', amount: 4000 }],
        items: [
          { productId: 'PRD-000001', name: 'Pipe 1"', qty: 10, unit: 'Pcs', unitPrice: 300 },
          { productId: 'PRD-000002', name: 'Bulb 12W', qty: 5, unit: 'Pcs', unitPrice: 200 },
        ],
      },
      nowMs: 1_760_000_002_000,
    });

    const ret = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        date: '2026-12-22',
        refundMethod: 'Store Credit',
        reason: 'Partial return',
        items: [{ productId: 'PRD-000001', qty: 3, unitRefund: 300 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(ret.status, 'created');

    // Edit snapshot exposes activeReturnBatchIds and alreadyReturnedQty = 3 on PRD-000001, 0 on PRD-000002
    const snap = await readOwnerSaleForUpdate(h.shopDb, sale.invoiceId);
    assert.deepEqual(snap.activeReturnBatchIds, [ret.batchId]);
    assert.equal(snap.items.find((i) => i.productId === 'PRD-000001').alreadyReturnedQty, 3);
    assert.equal(snap.items.find((i) => i.productId === 'PRD-000002').alreadyReturnedQty, 0);

    // 1. Reducing returned PRD-000001 MUST conflict with RETURNED_ITEM_LOCKED + returnBatchIds
    const blockedReduce = await updateOwnerSale(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      payload: {
        reason: 'Try illegal reduction',
        items: [
          { productId: 'PRD-000001', name: 'Pipe 1"', qty: 2, unit: 'Pcs', unitPrice: 300 },
          { productId: 'PRD-000002', name: 'Bulb 12W', qty: 5, unit: 'Pcs', unitPrice: 200 },
        ],
        payments: [{ method: 'Cash', amount: 1600 }],
      },
      nowMs: 1_760_000_004_000,
    });
    assert.equal(blockedReduce.status, 'conflict');
    assert.equal(blockedReduce.code, 'RETURNED_ITEM_LOCKED');
    assert.deepEqual(blockedReduce.returnBatchIds, [ret.batchId]);

    // 2. Changing unit price on returned PRD-000001 MUST also conflict
    const blockedPrice = await updateOwnerSale(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      payload: {
        reason: 'Try price tamper on returned item',
        items: [
          { productId: 'PRD-000001', name: 'Pipe 1"', qty: 10, unit: 'Pcs', unitPrice: 280 },
          { productId: 'PRD-000002', name: 'Bulb 12W', qty: 5, unit: 'Pcs', unitPrice: 200 },
        ],
        payments: [{ method: 'Cash', amount: 3800 }],
      },
      nowMs: 1_760_000_004_500,
    });
    assert.equal(blockedPrice.status, 'conflict');
    assert.equal(blockedPrice.code, 'RETURNED_ITEM_LOCKED');

    // 3. Editing non-returned PRD-000002 (5 -> 7 pcs) AND increasing PRD-000001 (10 -> 11 pcs) MUST succeed
    // Stock currently has 3 pcs of PRD-000001 (from the return) and 5 pcs of PRD-000002.
    const allowed = await updateOwnerSale(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      payload: {
        reason: 'Added 1 more pipe and 2 more bulbs',
        items: [
          { productId: 'PRD-000001', name: 'Pipe 1"', qty: 11, unit: 'Pcs', unitPrice: 300 },
          { productId: 'PRD-000002', name: 'Bulb 12W', qty: 7, unit: 'Pcs', unitPrice: 200 },
        ],
        payments: [{ method: 'Cash', amount: 4700 }],
      },
      nowMs: 1_760_000_005_000,
    });
    assert.equal(allowed.status, 'updated');
    assertStockLotConservation(h, 'PRD-000001');
    assertStockLotConservation(h, 'PRD-000002');
    assert.equal((await readOwnerProductLots(h.shopDb, 'PRD-000001'))[0].remainingQty, 2); // 10 - 11 + 3 returned = 2
    assert.equal((await readOwnerProductLots(h.shopDb, 'PRD-000002'))[0].remainingQty, 3); // 10 - 7 = 3
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 5. Rule 9A Excess Paid (Refund vs Advance) + Rule 11bA Follow-Up Collection
// ---------------------------------------------------------------------------

test('POS-EXT-05 (Rules 9A & 11bA): Reducing total below paid refunds or stores Customer Advance, and follow-up due collections auto-recalculate', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    h.seedProduct({ productId: 'PRD-000001', name: 'Tap Mixer', unit: 'Pcs', purchasePrice: '800', sellingPrice: '1000' });
    const supId = h.seedSupplier({ name: 'Sanitary Co' });
    const cusId = h.seedCustomer({ name: 'Babul Traders', phone: '01722334455' });

    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-05-pur',
        date: '2026-12-20',
        supplierId: supId,
        supplierName: 'Sanitary Co',
        total: 8000,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Tap Mixer', qty: 10, unit: 'Pcs', unitCost: 800, sellingPrice: 1000 }],
      },
      nowMs: 1_760_000_001_000,
    });

    // Sale: 3 pcs @ 1000 = 3000; paid 1000 Cash, due 2000
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-05-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Babul Traders',
        subtotal: 3000,
        total: 3000,
        paid: 1000,
        payments: [{ method: 'Cash', amount: 1000 }],
        items: [{ productId: 'PRD-000001', name: 'Tap Mixer', qty: 3, unit: 'Pcs', unitPrice: 1000 }],
      },
      nowMs: 1_760_000_002_000,
    });

    // Follow-up due collection: customer pays 1500 Cash (net due becomes 500)
    const pay = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      customerId: cusId,
      amount: '1500',
      method: 'Cash',
      payDate: '2026-12-22',
      note: 'Partial due collection',
    });
    assert.equal(pay.status, 'created');
    assert.equal((await getCustomerBalances(h, cusId)).dueReceivable, 500);

    // Edit sale down to 2 pcs (Total 2000), keeping original 1000 Cash on invoice.
    // Total collected across invoice (1000) + follow-up (1500) = 2500 > 2000 -> customer now has 500 Customer Credit!
    const upd1 = await updateOwnerSale(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      payload: {
        reason: 'Customer took only 2 pcs',
        items: [{ productId: 'PRD-000001', name: 'Tap Mixer', qty: 2, unit: 'Pcs', unitPrice: 1000 }],
        payments: [{ method: 'Cash', amount: 1000 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(upd1.status, 'updated');
    const det1 = await getCustomerBalances(h, cusId);
    assert.equal(det1.dueReceivable, 0);
    assert.equal(det1.customerCredit, 500, 'Follow-up due payment must auto-recalculate into ৳500 Customer Advance (Rule 11bA)');

    // Now reduce invoice to 1 pc (1000) and refund 200 Cash (Cash 1000 -> 800)
    const upd2 = await updateOwnerSale(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      payload: {
        reason: 'Refunded 200 cash on edit',
        items: [{ productId: 'PRD-000001', name: 'Tap Mixer', qty: 1, unit: 'Pcs', unitPrice: 1000 }],
        payments: [{ method: 'Cash', amount: 800 }],
      },
      nowMs: 1_760_000_004_000,
    });
    assert.equal(upd2.status, 'updated');
    assert.equal(upd2.cashDelta, -200);
    assert.equal(getCashBookNetPaisa(h), 230000); // 1000 + 1500 - 200 = 2300
    assertStockLotConservation(h, 'PRD-000001');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 6. Rule 10A: Closed Cash Session Edit (Books Delta into Today's Open Session)
// ---------------------------------------------------------------------------

test('POS-EXT-06 (Rule 10A): Editing after original Cash Session closed allows non-cash edit directly and books cash delta into today open session', async () => {
  const h = await openFullShop();
  try {
    await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { 'Require Cash Session': true },
    });
    const session1 = h.seedOpenCashSession();
    h.seedProduct({ productId: 'PRD-000001', name: 'Basin White', unit: 'Pcs', purchasePrice: '2000', sellingPrice: '2500' });
    const supId = h.seedSupplier({ name: 'RAK Ceramics' });
    const cusId = h.seedCustomer({ name: 'Savar Sanitary', phone: '01733445566' });

    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-06-pur',
        date: '2026-12-20',
        supplierId: supId,
        supplierName: 'RAK Ceramics',
        total: 10000,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Basin White', qty: 5, unit: 'Pcs', unitCost: 2000, sellingPrice: 2500 }],
      },
      nowMs: 1_760_000_001_000,
    });

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-06-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Savar Sanitary',
        subtotal: 2500,
        total: 2500,
        paid: 1000,
        payments: [{ method: 'Cash', amount: 1000 }],
        items: [{ productId: 'PRD-000001', name: 'Basin White', qty: 1, unit: 'Pcs', unitPrice: 2500 }],
      },
      nowMs: 1_760_000_002_000,
    });

    // Close Session 1 (previous day closed)
    const openRow = h.sqlite.prepare('SELECT opening_paisa, started_at_ms FROM owner_mvp_cash_sessions WHERE sequence = ?').get(session1);
    const closedAt = Math.max(Number(openRow.started_at_ms) + 1000, Date.now());
    const expected = Number(openRow.opening_paisa) + getCashBookNetPaisa(h, session1);
    h.sqlite.prepare(`
      UPDATE owner_mvp_cash_sessions
      SET status = 'Closed', expected_paisa = ?, counted_paisa = ?, variance_paisa = 0,
          close_intent_hash = ?, close_actor_id = 'google:owner-test-1',
          closed_operation_id = '11111111-1111-4111-8111-111111111111', closed_at_ms = ?
      WHERE sequence = ?
    `).run(expected, expected, 'a'.repeat(64), closedAt, session1);

    const snap = await readOwnerSaleForUpdate(h.shopDb, sale.invoiceId);
    assert.equal(snap.originalSessionClosed, true);

    // 1. Non-cash edit (increase qty 1 -> 2, keep Cash 1000 unchanged -> due 4000) MUST succeed even with no open session
    const nonCashUpd = await updateOwnerSale(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      payload: {
        reason: 'Added 1 more basin on due',
        items: [{ productId: 'PRD-000001', name: 'Basin White', qty: 2, unit: 'Pcs', unitPrice: 2500 }],
        payments: [{ method: 'Cash', amount: 1000 }],
      },
      nowMs: 1_760_000_004_000,
    });
    assert.equal(nonCashUpd.status, 'updated');
    assert.equal(nonCashUpd.cashDelta, 0);

    // 2. Cash-delta edit while Cash Session is closed MUST require opening today's Cash Session
    const blockedCashEdit = await updateOwnerSale(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      payload: {
        reason: 'Try cash delta while closed',
        items: [{ productId: 'PRD-000001', name: 'Basin White', qty: 2, unit: 'Pcs', unitPrice: 2500 }],
        payments: [{ method: 'Cash', amount: 2500 }],
      },
      nowMs: 1_760_000_005_000,
    });
    assert.equal(blockedCashEdit.status, 'session-required');

    // 3. Open today's Session 2 -> cash delta (+1500) posts strictly to Session 2, leaving Session 1 untouched!
    const session2 = h.sqlite.prepare(`
      INSERT INTO owner_mvp_cash_sessions(operation_id, actor_id, status, opening_paisa, carried_opening_paisa, started_at_ms)
      VALUES ('22222222-2222-4222-8222-222222222222', 'google:owner-test-1', 'Open', 0, ?, ?)
      RETURNING sequence
    `).get(expected, closedAt + 1000).sequence;
    assert.notEqual(session2, session1);

    const okCashEdit = await updateOwnerSale(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      payload: {
        reason: 'Additional 1500 cash collected today',
        items: [{ productId: 'PRD-000001', name: 'Basin White', qty: 2, unit: 'Pcs', unitPrice: 2500 }],
        payments: [{ method: 'Cash', amount: 2500 }],
      },
      nowMs: 1_760_000_006_000,
    });
    assert.equal(okCashEdit.status, 'updated');
    assert.equal(okCashEdit.cashDelta, 1500);
    assert.equal(getCashBookNetPaisa(h, session1), 100000, 'Closed Session 1 must stay immutable at ৳1,000');
    assert.equal(getCashBookNetPaisa(h, session2), 150000, 'Today Session 2 must receive exact +৳1,500 cash delta');
    assertStockLotConservation(h, 'PRD-000001');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 7. SB-POS-02: Auto-Save Setting, Due Auto-Create & Customer-Required Gate
// ---------------------------------------------------------------------------

test('POS-EXT-07 (SB-POS-02 Rules 1, 2A, 4A): Auto-Save setting creates Customer on Paid sales, Due sale auto-creates Customer atomically, and anonymous due fails when required', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement Bag', unit: 'Bag', purchasePrice: '480', sellingPrice: '550' });
    const supId = h.seedSupplier({ name: 'Shah Cement' });

    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sbpos02-pur',
        date: '2026-12-20',
        supplierId: supId,
        supplierName: 'Shah Cement',
        total: 4800,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 10, unit: 'Bag', unitCost: 480, sellingPrice: 550 }],
      },
      nowMs: 1_760_000_001_000,
    });

    // 1. Anonymous due with requireCustomerForDue: true returns customer-required
    const anonDue = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sbpos02-anon-due',
        date: '2026-12-21',
        requireCustomerForDue: true,
        subtotal: 550,
        total: 550,
        paid: 0,
        payments: [],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 1, unit: 'Bag', unitPrice: 550 }],
      },
      nowMs: 1_760_000_001_500,
    });
    assert.equal(anonDue.status, 'customer-required');

    // 2. Due sale with inline Name + Phone (Auto-Save OFF) still atomically creates Customer Party & links ledger
    const dueSale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sbpos02-due-sale',
        date: '2026-12-21',
        customerName: 'Nadia Construction',
        customerPhone: '01811223344',
        subtotal: 2200,
        total: 2200,
        paid: 1000,
        payments: [{ method: 'Cash', amount: 1000 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 4, unit: 'Bag', unitPrice: 550 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(dueSale.status, 'created');
    assert.equal(dueSale.createdCustomer, true);
    assert.match(dueSale.customerId, /^CUS-5\d{5}$/);
    const nadiaDetail = await getCustomerBalances(h, dueSale.customerId);
    assert.equal(nadiaDetail.dueReceivable, 1200);
    assert.equal(nadiaDetail.phone, '01811223344');

    // 3. Turn ON Settings 'Auto-Save Customers From All Sales' -> named PAID sale now auto-creates Customer Party too!
    const setRes = await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { 'Auto-Save Customers From All Sales': true },
    });
    assert.equal(setRes.status, 'saved');

    const paidNamedSale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sbpos02-paid-named',
        date: '2026-12-21',
        customerName: 'Jamal Interior',
        customerPhone: '01911223355',
        subtotal: 1100,
        total: 1100,
        paid: 1100,
        payments: [{ method: 'Cash', amount: 1100 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 2, unit: 'Bag', unitPrice: 550 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(paidNamedSale.status, 'created');
    assert.equal(paidNamedSale.createdCustomer, true);
    assert.match(paidNamedSale.customerId, /^CUS-5\d{5}$/);
    const jamal = await getCustomerBalances(h, paidNamedSale.customerId);
    assert.equal(jamal.dueReceivable, 0);
    assert.equal(jamal.phone, '01911223355');
    assertStockLotConservation(h, 'PRD-000001');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 8. SB-POS-02 Rule 3A: Duplicate Phone Detection & Supplier -> +Customer Role Upgrade
// ---------------------------------------------------------------------------

test('POS-EXT-08 (Rule 3A): Duplicate phone prompts 1-click link and automatically upgrades Supplier party to +Customer role without creating duplicate party', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    h.seedProduct({ productId: 'PRD-000001', name: 'Steel Rod', unit: 'Kg', purchasePrice: '85', sellingPrice: '100' });
    const supId = h.seedSupplier({ name: 'Rahim Traders', phone: '01755667788' });

    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-08-pur',
        date: '2026-12-20',
        supplierId: supId,
        supplierName: 'Rahim Traders',
        total: 850,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Steel Rod', qty: 10, unit: 'Kg', unitCost: 85, sellingPrice: 100 }],
      },
      nowMs: 1_760_000_001_000,
    });

    const partiesBefore = Number(h.sqlite.prepare('SELECT COUNT(*) AS n FROM parties').get().n);

    // First attempt with matching phone -> returns duplicate-phone prompt (zero writes)
    const dupRes = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-08-sale-1',
        date: '2026-12-21',
        customerName: 'Rahim Traders',
        customerPhone: '+8801755-667788',
        subtotal: 500,
        total: 500,
        paid: 0,
        payments: [],
        items: [{ productId: 'PRD-000001', name: 'Steel Rod', qty: 5, unit: 'Kg', unitPrice: 100 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(dupRes.status, 'duplicate-phone');
    assert.equal(dupRes.match.displayName, 'Rahim Traders');
    assert.equal(dupRes.match.willAddCustomerRole, true);

    // User clicks "Link existing party" -> retries with linkExistingPartyId
    const linkedSale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-08-sale-2',
        date: '2026-12-21',
        linkExistingPartyId: dupRes.match.partyId,
        customerName: 'Rahim Traders',
        customerPhone: '01755667788',
        subtotal: 500,
        total: 500,
        paid: 0,
        payments: [],
        items: [{ productId: 'PRD-000001', name: 'Steel Rod', qty: 5, unit: 'Kg', unitPrice: 100 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(linkedSale.status, 'created');
    assert.equal(linkedSale.createdCustomer, false);
    assert.equal(linkedSale.addedCustomerRole, true);
    assert.match(linkedSale.customerId, /^CUS-5\d{5}$/);

    // Zero duplicate party created; party now holds BOTH Supplier and Customer roles!
    const partiesAfter = Number(h.sqlite.prepare('SELECT COUNT(*) AS n FROM parties').get().n);
    assert.equal(partiesAfter, partiesBefore);
    const roles = h.sqlite
      .prepare("SELECT role FROM party_roles WHERE party_id = ? AND status = 'ACTIVE' ORDER BY role")
      .all(dupRes.match.partyId)
      .map((r) => r.role);
    assert.deepEqual(roles, ['Customer', 'Supplier']);
    assert.equal((await getCustomerBalances(h, linkedSale.customerId)).dueReceivable, 500);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 9. SB-POS-03 Rules 5aA & 5bB: Overpayment -> Customer Advance & Explicit Credit Spend
// ---------------------------------------------------------------------------

test('POS-EXT-09 (Rules 5aA & 5bB): Over-tendered cash defaults to change, optional toggle keeps Customer Advance, and Customer Credit spends only when explicitly selected', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    h.seedProduct({ productId: 'PRD-000001', name: 'Paint 1L', unit: 'Tin', purchasePrice: '400', sellingPrice: '500' });
    const supId = h.seedSupplier({ name: 'Berger Depot' });
    const cusId = h.seedCustomer({ name: 'Color House', phone: '01744556677' });

    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-09-pur',
        date: '2026-12-20',
        supplierId: supId,
        supplierName: 'Berger Depot',
        total: 4000,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Paint 1L', qty: 10, unit: 'Tin', unitCost: 400, sellingPrice: 500 }],
      },
      nowMs: 1_760_000_001_000,
    });

    // 1. Over-tendered Cash WITHOUT toggle (1000 total, 1200 tendered) -> 200 change returned, +1000 Cash, 0 advance
    const changeSale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-09-s1',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Color House',
        subtotal: 1000,
        total: 1000,
        paid: 1200,
        payments: [{ method: 'Cash', amount: 1200 }],
        items: [{ productId: 'PRD-000001', name: 'Paint 1L', qty: 2, unit: 'Tin', unitPrice: 500 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(changeSale.status, 'created');
    assert.equal(changeSale.excessAdvance, 0);
    assert.equal(getCashBookNetPaisa(h), 100000);
    assert.equal((await getCustomerBalances(h, cusId)).customerCredit, 0);

    // 2. Over-tendered Cash WITH keepExcessAsAdvance: true (1000 total, 1300 tendered) -> +1300 Cash, +300 Advance
    const advSale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-09-s2',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Color House',
        keepExcessAsAdvance: true,
        subtotal: 1000,
        total: 1000,
        paid: 1300,
        payments: [{ method: 'Cash', amount: 1300 }],
        items: [{ productId: 'PRD-000001', name: 'Paint 1L', qty: 2, unit: 'Tin', unitPrice: 500 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(advSale.status, 'created');
    assert.equal(advSale.excessAdvance, 300);
    assert.equal(getCashBookNetPaisa(h), 230000); // 1000 + 1300
    assert.equal((await getCustomerBalances(h, cusId)).customerCredit, 300);

    // 3. Trying to overspend Customer Credit (400 > 300 available) MUST conflict
    const overCredit = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-09-s3-bad',
        date: '2026-12-22',
        customerId: cusId,
        customerName: 'Color House',
        subtotal: 500,
        total: 500,
        paid: 500,
        payments: [
          { method: 'Customer Credit', amount: 400 },
          { method: 'Cash', amount: 100 },
        ],
        items: [{ productId: 'PRD-000001', name: 'Paint 1L', qty: 1, unit: 'Tin', unitPrice: 500 }],
      },
      nowMs: 1_760_000_004_000,
    });
    assert.equal(overCredit.status, 'conflict');

    // 4. Explicit Customer Credit 300 + Cash 200 settles 500 invoice -> Advance drops 300 -> 0, Cash +200
    const spendCredit = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-09-s3-ok',
        date: '2026-12-22',
        customerId: cusId,
        customerName: 'Color House',
        subtotal: 500,
        total: 500,
        paid: 500,
        payments: [
          { method: 'Customer Credit', amount: 300 },
          { method: 'Cash', amount: 200 },
        ],
        items: [{ productId: 'PRD-000001', name: 'Paint 1L', qty: 1, unit: 'Tin', unitPrice: 500 }],
      },
      nowMs: 1_760_000_005_000,
    });
    assert.equal(spendCredit.status, 'created');
    assert.equal(spendCredit.customerCreditUsed, 300);
    assert.equal(getCashBookNetPaisa(h), 250000); // 2300 + 200
    const finalCus = await getCustomerBalances(h, cusId);
    assert.equal(finalCus.customerCredit, 0);
    assert.equal(finalCus.dueReceivable, 0);
    assertStockLotConservation(h, 'PRD-000001');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 10. SB-POS-03 Rule 6A: Cash-Only Require Cash Session + Split Bank/MFS Sale
// ---------------------------------------------------------------------------

test('POS-EXT-10 (Rule 6A): Require Cash Session = true allows 100% Due & 100% bKash while blocking Cash sales until session opens', async () => {
  const h = await openFullShop();
  try {
    await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { 'Require Cash Session': true },
    });

    const bankRes = await addOwnerBankAccount(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { name: 'bKash Merchant', bankName: 'bKash', accountType: 'Mobile Banking', openingBalance: 0 },
    });
    assert.equal(bankRes.status, 'created');

    h.seedProduct({ productId: 'PRD-000001', name: 'Switch 1-Gang', unit: 'Pcs', purchasePrice: '60', sellingPrice: '100' });
    const supId = h.seedSupplier({ name: 'Walton Electric' });
    const cusId = h.seedCustomer({ name: 'Alam Electric' });

    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sbpos03-pur',
        date: '2026-12-20',
        supplierId: supId,
        supplierName: 'Walton Electric',
        total: 600,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Switch 1-Gang', qty: 10, unit: 'Pcs', unitCost: 60, sellingPrice: 100 }],
      },
      nowMs: 1_760_000_001_000,
    });

    // 1. 100% Due sale succeeds while Cash Session is closed
    const dueClosed = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sbpos03-due-closed',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Alam Electric',
        subtotal: 300,
        total: 300,
        paid: 0,
        payments: [],
        items: [{ productId: 'PRD-000001', name: 'Switch 1-Gang', qty: 3, unit: 'Pcs', unitPrice: 100 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(dueClosed.status, 'created');

    // 2. 100% bKash sale succeeds while Cash Session is closed and credits Bank Account
    const bkashClosed = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sbpos03-bkash-closed',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Alam Electric',
        subtotal: 200,
        total: 200,
        paid: 200,
        payments: [{ method: 'bKash', bankAccountId: bankRes.id, amount: 200 }],
        items: [{ productId: 'PRD-000001', name: 'Switch 1-Gang', qty: 2, unit: 'Pcs', unitPrice: 100 }],
      },
      nowMs: 1_760_000_002_500,
    });
    assert.equal(bkashClosed.status, 'created');
    const bal = h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id = ?').get(bankRes.id);
    assert.equal(Number(bal.current_balance_paisa), 20000);

    // 3. Cash sale is blocked with session-required while Cash Session is closed
    const cashClosed = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sbpos03-cash-closed',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Alam Electric',
        subtotal: 200,
        total: 200,
        paid: 200,
        payments: [{ method: 'Cash', amount: 200 }],
        items: [{ productId: 'PRD-000001', name: 'Switch 1-Gang', qty: 2, unit: 'Pcs', unitPrice: 100 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(cashClosed.status, 'session-required');
    assertStockLotConservation(h, 'PRD-000001');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 11. Mode 2 Lot Switch & Multi-Lot COGS Edit Reconciliation (Rule 8A)
// ---------------------------------------------------------------------------

test('POS-EXT-11 (Rule 8A): Editing a Mode 2 sale from Lot 2 to Lot 1 restores Lot 2 exactly, draws Lot 1, and updates COGS cleanly', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    h.seedProduct({ productId: 'PRD-000001', name: 'Tile A', unit: 'Pcs', purchasePrice: '400', sellingPrice: '600' });
    const supId = h.seedSupplier({ name: 'Mir Ceramics' });

    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-11-p1',
        date: '2026-12-10',
        supplierId: supId,
        supplierName: 'Mir Ceramics',
        total: 2000,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Tile A', qty: 5, unit: 'Pcs', unitCost: 400, sellingPrice: 550 }],
      },
      nowMs: 1_760_000_001_000,
    });
    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-11-p2',
        date: '2026-12-15',
        supplierId: supId,
        supplierName: 'Mir Ceramics',
        total: 3000,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Tile A', qty: 5, unit: 'Pcs', unitCost: 600, sellingPrice: 750 }],
      },
      nowMs: 1_760_000_002_000,
    });

    // Sell 2 pcs specifically from LOT-V2-000002 (cost 600)
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-11-sale',
        date: '2026-12-21',
        subtotal: 1500,
        total: 1500,
        paid: 1500,
        payments: [{ method: 'Cash', amount: 1500 }],
        items: [{ productId: 'PRD-000001', name: 'Tile A', qty: 2, unit: 'Pcs', unitPrice: 750, lotId: 'LOT-V2-000002' }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(sale.status, 'created');
    assert.equal(sale.cogs, 1200);

    // Edit sale to draw 2 pcs from LOT-V2-000001 (cost 400) @ 550 instead
    const upd = await updateOwnerSale(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      payload: {
        reason: 'Wrong lot selected at counter',
        items: [{ productId: 'PRD-000001', name: 'Tile A', qty: 2, unit: 'Pcs', unitPrice: 550, lotId: 'LOT-V2-000001' }],
        payments: [{ method: 'Cash', amount: 1100 }],
      },
      nowMs: 1_760_000_004_000,
    });
    assert.equal(upd.status, 'updated');

    const lots = await readOwnerProductLots(h.shopDb, 'PRD-000001');
    const lot1 = lots.find((l) => l.lotId === 'LOT-V2-000001');
    const lot2 = lots.find((l) => l.lotId === 'LOT-V2-000002');
    assert.equal(lot1.remainingQty, 3, 'LOT 1 should have 3 remaining (5 - 2)');
    assert.equal(lot2.remainingQty, 5, 'LOT 2 should be 100% restored to 5');

    const sRow = h.sqlite.prepare('SELECT cogs_paisa, total_paisa FROM owner_v2_sales WHERE invoice_id = ?').get(sale.invoiceId);
    assert.equal(Number(sRow.cogs_paisa), 80000, 'COGS must update from 1200 -> 800');
    assert.equal(getCashBookNetPaisa(h), 110000);
    assertStockLotConservation(h, 'PRD-000001');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 12. Walk-in Edit -> Due Triggers Customer Creation + Void Reverses Overpayment Advance
// ---------------------------------------------------------------------------

test('POS-EXT-12: Editing a Walk-in Paid sale into due requires Customer creation, and voiding an overpayment-advance sale reverses Cash & Advance cleanly', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    h.seedProduct({ productId: 'PRD-000001', name: 'Door Hinge', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    const supId = h.seedSupplier({ name: 'Hardware Mart' });

    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-12-pur',
        date: '2026-12-20',
        supplierId: supId,
        supplierName: 'Hardware Mart',
        total: 1000,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Door Hinge', qty: 10, unit: 'Pcs', unitCost: 100, sellingPrice: 150 }],
      },
      nowMs: 1_760_000_001_000,
    });

    // Walk-in Paid sale (2 pcs @ 150 = 300 Cash)
    const walkIn = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-12-walkin',
        date: '2026-12-21',
        subtotal: 300,
        total: 300,
        paid: 300,
        payments: [{ method: 'Cash', amount: 300 }],
        items: [{ productId: 'PRD-000001', name: 'Door Hinge', qty: 2, unit: 'Pcs', unitPrice: 150 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(walkIn.status, 'created');
    assert.equal(walkIn.customerId, '');

    // Editing Walk-in Paid into 4 pcs (600 total, 300 paid -> 300 due) WITHOUT Name+Phone MUST return customer-required
    const needCus = await updateOwnerSale(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: walkIn.invoiceId,
      payload: {
        reason: 'Customer added 2 pcs on due',
        items: [{ productId: 'PRD-000001', name: 'Door Hinge', qty: 4, unit: 'Pcs', unitPrice: 150 }],
        payments: [{ method: 'Cash', amount: 300 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(needCus.status, 'customer-required');

    // Supplying inline Name + Phone atomically creates Customer Party & links the 300 due!
    const createdOnEdit = await updateOwnerSale(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: walkIn.invoiceId,
      payload: {
        reason: 'Customer added 2 pcs on due',
        customerName: 'Hasan Hardware',
        customerPhone: '01819556677',
        items: [{ productId: 'PRD-000001', name: 'Door Hinge', qty: 4, unit: 'Pcs', unitPrice: 150 }],
        payments: [{ method: 'Cash', amount: 300 }],
      },
      nowMs: 1_760_000_004_000,
    });
    assert.equal(createdOnEdit.status, 'updated');
    assert.equal(createdOnEdit.createdCustomer, true);
    assert.equal((await getCustomerBalances(h, createdOnEdit.customerId)).dueReceivable, 300);

    // Second sale with overpayment kept as advance (300 total, 500 tendered -> +200 advance), then voided
    const advSale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-12-adv',
        date: '2026-12-22',
        customerId: createdOnEdit.customerId,
        customerName: 'Hasan Hardware',
        keepExcessAsAdvance: true,
        subtotal: 300,
        total: 300,
        paid: 500,
        payments: [{ method: 'Cash', amount: 500 }],
        items: [{ productId: 'PRD-000001', name: 'Door Hinge', qty: 2, unit: 'Pcs', unitPrice: 150 }],
      },
      nowMs: 1_760_000_005_000,
    });
    assert.equal(advSale.status, 'created');
    assert.equal(advSale.excessAdvance, 200);
    assert.equal(getCashBookNetPaisa(h), 80000); // 300 + 500
    assert.equal((await getCustomerBalances(h, createdOnEdit.customerId)).dueReceivable, 100); // 300 due - 200 advance = 100

    const voidAdv = await voidOwnerSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: advSale.invoiceId,
      reason: 'Void overpayment sale',
      nowMs: 1_760_000_006_000,
    });
    assert.equal(voidAdv.status, 'voided');
    assert.equal(getCashBookNetPaisa(h), 30000, 'Void must reverse full 500 cash including 200 excess advance');
    assert.equal((await getCustomerBalances(h, createdOnEdit.customerId)).dueReceivable, 300, 'Customer due restores cleanly to 300');
    assertStockLotConservation(h, 'PRD-000001');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 13. Security Regression: Zero Pre-Auth PII / Status Oracles on Sale Create & Edit
// ---------------------------------------------------------------------------

test('POS-EXT-13 (Security): Invalid 64-hex token returns denied without leaking duplicate-phone PII or RETURNED_ITEM_LOCKED metadata', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    h.seedProduct({ productId: 'PRD-000001', name: 'Pipe 1"', unit: 'Pcs', purchasePrice: '200', sellingPrice: '300' });
    const supId = h.seedSupplier({ name: 'Secret Supplier', phone: '01799887766' });
    const cusId = h.seedCustomer({ name: 'Secret Customer', phone: '01899887766' });

    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-13-pur',
        date: '2026-12-20',
        supplierId: supId,
        supplierName: 'Secret Supplier',
        total: 2000,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Pipe 1"', qty: 10, unit: 'Pcs', unitCost: 200, sellingPrice: 300 }],
      },
      nowMs: 1_760_000_001_000,
    });

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-13-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Secret Customer',
        subtotal: 900,
        total: 900,
        paid: 900,
        payments: [{ method: 'Cash', amount: 900 }],
        items: [{ productId: 'PRD-000001', name: 'Pipe 1"', qty: 3, unit: 'Pcs', unitPrice: 300 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');

    await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        date: '2026-12-22',
        refundMethod: 'Store Credit',
        reason: 'Partial return',
        items: [{ productId: 'PRD-000001', qty: 1, unitRefund: 300 }],
      },
      nowMs: 1_760_000_003_000,
    });

    const forgedToken = 'f'.repeat(64);

    // 1. Probing duplicate-phone on postOwnerFullSaleV2 with forged token MUST return denied (never duplicate-phone + PII)
    const probeDup = await postOwnerFullSaleV2(h.scope, {
      token: forgedToken,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-13-probe-1',
        date: '2026-12-22',
        customerName: 'Probe',
        customerPhone: '01799887766',
        subtotal: 300,
        total: 300,
        paid: 0,
        payments: [],
        items: [{ productId: 'PRD-000001', name: 'Pipe 1"', qty: 1, unit: 'Pcs', unitPrice: 300 }],
      },
    });
    assert.equal(probeDup.status, 'denied');
    assert.equal(probeDup.match, undefined);

    // 2. Probing updateOwnerSale on returned invoice with forged token MUST return denied (never RETURNED_ITEM_LOCKED)
    const probeEdit = await updateOwnerSale(h.scope, {
      token: forgedToken,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      payload: {
        reason: 'Unauthorized probe',
        items: [{ productId: 'PRD-000001', name: 'Pipe 1"', qty: 1, unit: 'Pcs', unitPrice: 100 }],
        payments: [{ method: 'Cash', amount: 100 }],
      },
    });
    assert.equal(probeEdit.status, 'denied');
    assert.equal(probeEdit.returnBatchIds, undefined);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});
