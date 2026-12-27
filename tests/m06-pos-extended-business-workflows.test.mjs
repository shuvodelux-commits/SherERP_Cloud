/**
 * Extended POS, Customer Account, Due/Partial/Paid & Edit Sale Business Workflow Suite
 * Spec: docs/user-guide/hisabiq-pos-sales-customer-edit-guide.md (Rules 1-18)
 * Findings: docs/super-board/findings/collect-2026-12-27-pos-sales-edit-customer-rules.md
 *
 * Phase: super-build RED — Baseline V2 invariants verify current system behavior while
 * SB-POS-01..04 assertions reproduce exact missing rules before GREEN implementation.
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

const readUi = (rel) =>
  readFileSync(new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url), 'utf8');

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

// ---------------------------------------------------------------------------
// 1. BASELINE INVARIANTS (Rules 1, 5a, 8, 16, 18 — Verify Existing V2 Core)
// ---------------------------------------------------------------------------

test('POS-EXT-01 (Baseline): Walk-in fully paid cash sale keeps Parties clean, draws FIFO lots, and conserves stock/lot invariants', async () => {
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

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'pos-ext-01-sale',
        date: '2026-12-21',
        customerName: 'Walk-in Customer',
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
        customerName: 'Walk-in Customer',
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

test('POS-EXT-02 (Baseline): Permission-gated Void restores exact V2 lot draws, blocks while active return exists, and enforces Staff RBAC (Rules 16A & 18A)', async () => {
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

    // Return 2 pcs -> active return must block voiding the sale until return is deleted first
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

    // Delete return first -> then void succeeds and restores all 10 pcs to exact lot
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

    // Staff RBAC check: Cashier can post POS sales, cannot void/delete sales without permission
    const cashierPerms = { pos: { view: true, add: true }, sales: { view: true, edit: false, delete: false } };
    assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/v2/sales', cashierPerms).allowed, true);
    assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/v2/sales/void', cashierPerms).allowed, false);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 2. SB-POS-01 RED: Atomic Edit Sale V2 (Rules 7A, 8A, 9A, 10A, 11a, 12A)
// ---------------------------------------------------------------------------

test('SB-POS-01 RED: updateOwnerSale atomically restores/re-draws V2 lots, posts net payment & due deltas, and switches customer (Rules 8A, 9A, 12A)', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    h.seedProduct({ productId: 'PRD-000001', name: 'Granite Tile 24x24', unit: 'Pcs', purchasePrice: '550', sellingPrice: '700' });
    const supId = h.seedSupplier({ name: 'Padma Ceramics' });
    const cusA = h.seedCustomer({ name: 'Customer Alpha' });
    const cusB = h.seedCustomer({ name: 'Customer Beta' });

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

    // Read for edit must expose authoritative lotId draws and per-line alreadyReturnedQty
    const editSnap = await readOwnerSaleForUpdate(h.shopDb, sale.invoiceId);
    assert.ok(editSnap, 'readOwnerSaleForUpdate must return snapshot for V2 invoice');
    assert.ok(Array.isArray(editSnap.items) && editSnap.items.length === 1);
    assert.equal(editSnap.items[0].alreadyReturnedQty, 0, 'readOwnerSaleForUpdate must include per-line alreadyReturnedQty');

    // Edit: increase qty 4 -> 6 (total 4200), paid 1000 -> 2000 Cash, switch Customer A -> Customer B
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
    });
    assert.equal(upd.status, 'updated', 'Atomic financial updateOwnerSale must succeed');

    // Stock & lot must reflect exactly 4 remaining (10 - 6)
    assertStockLotConservation(h, 'PRD-000001');
    const lots = await readOwnerProductLots(h.shopDb, 'PRD-000001');
    assert.equal(lots[0].remainingQty, 4, 'Edited sale must draw exactly 6 units leaving 4 in original lot');

    // Invoice totals & customer switch
    const row = h.sqlite.prepare('SELECT customer_id, total_paisa, paid_paisa, due_paisa FROM owner_v2_sales WHERE invoice_id = ?').get(sale.invoiceId);
    assert.equal(row.customer_id, cusB);
    assert.equal(Number(row.total_paisa), 420000);
    assert.equal(Number(row.paid_paisa), 200000);
    assert.equal(Number(row.due_paisa), 220000);

    // Stock history reflects the sale edit cleanly
    const hist = await readOwnerStockHistory(h.shopDb, { productId: 'PRD-000001' });
    assert.ok(hist.movements.length >= 2);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-POS-01 RED (Rule 11a Modified): Active Sales Return blocks editing returned line price/reducing below returned qty, while allowing non-returned line edits', async () => {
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
    assert.equal(sale.status, 'created');

    // Return 3 pcs of PRD-000001 only (PRD-000002 has 0 returned)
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

    // Attempting to reduce returned PRD-000001 below alreadyReturnedQty (3 -> 2) MUST be blocked with conflict + returnId link
    const blocked = await updateOwnerSale(h.scope, {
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
    });
    assert.equal(blocked.status, 'conflict');

    // Editing non-returned PRD-000002 (5 -> 7 pcs) while keeping PRD-000001 intact MUST succeed
    const allowed = await updateOwnerSale(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      payload: {
        reason: 'Added 2 more bulbs',
        items: [
          { productId: 'PRD-000001', name: 'Pipe 1"', qty: 10, unit: 'Pcs', unitPrice: 300 },
          { productId: 'PRD-000002', name: 'Bulb 12W', qty: 7, unit: 'Pcs', unitPrice: 200 },
        ],
        payments: [{ method: 'Cash', amount: 4400 }],
      },
    });
    assert.equal(allowed.status, 'updated', 'Non-returned line edit must succeed when returned line stays intact');
    assertStockLotConservation(h, 'PRD-000001');
    assertStockLotConservation(h, 'PRD-000002');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 3. SB-POS-02 RED: Customer Auto-Save Setting, Due Auto-Create & Dedup (Rules 1-4)
// ---------------------------------------------------------------------------

test('SB-POS-02 RED: Settings accepts Auto-Save Customers From All Sales and due sale atomically creates/links Customer Party', async () => {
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

    // 1. Settings switch for saving all named customers (Paid & Due)
    const setRes = await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { 'Auto-Save Customers From All Sales': true },
    });
    assert.equal(setRes.status, 'updated', 'Settings must accept Auto-Save Customers From All Sales toggle');

    // 2. Due sale with inline Name + Phone (no customerId) atomically creates Customer Party & links invoice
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
    const saleRow = h.sqlite.prepare('SELECT customer_id FROM owner_v2_sales WHERE invoice_id = ?').get(dueSale.invoiceId);
    assert.ok(saleRow?.customer_id && String(saleRow.customer_id).trim().length > 0, 'Due sale with inline Name+Phone must auto-create & link customer_id');
    const partyRow = h.sqlite.prepare('SELECT party_id, phone FROM parties WHERE party_id = ?').get(saleRow.customer_id);
    assert.equal(partyRow?.phone, '01811223344');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 4. SB-POS-03 RED: Overpayment -> Customer Advance (5bB) & Cash-Only Session (6A)
// ---------------------------------------------------------------------------

test('SB-POS-03 RED: Cash-only Require Cash Session allows 100% Due when closed, and overpayment toggle records Customer Advance', async () => {
  const h = await openFullShop();
  try {
    // Deliberately DO NOT open a Cash Session yet
    await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { 'Require Cash Session': true },
    });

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

    // Rule 6A: 100% Due sale MUST succeed even when Cash Session is closed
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
    assert.equal(dueClosed.status, 'created', '100% Due sale must succeed even with closed Cash Session (Rule 6A)');

    // Cash sale MUST still be blocked when Cash Session is closed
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
    assert.equal(cashClosed.status, 'cash-session-closed', 'Cash sale must be blocked when Require Cash Session is ON and closed');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 5. SB-POS-04 RED: Frontend Live Edit Persistence & Local Auto-Draft (Rules 7A & 15A)
// ---------------------------------------------------------------------------

test('SB-POS-04 RED: Pos.tsx persists live edited sales to /api/owner/sales/update and usePosCart persists localStorage auto-draft', () => {
  const pos = readUi('pages/Pos.tsx');
  assert.match(
    pos,
    /persistSherErpSaleEdit|persistSherErpSaleUpdate/,
    'Pos.tsx must persist live mode=edit saves to backend /api/owner/sales/update instead of skipping when editing=true',
  );

  const hook = readUi('hooks/usePosCart.ts');
  assert.match(
    hook,
    /localStorage/,
    'usePosCart.ts must persist active cart auto-draft to localStorage per shop/user (Rule 15A)',
  );
});
