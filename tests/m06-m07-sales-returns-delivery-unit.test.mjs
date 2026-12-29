/**
 * SB-SALES-02 Backend Unit & Real-SQLite D1 Suite
 * Spec: docs/super-board/findings/collect-2026-12-29-sales-module-rules.md
 * Scope: Rules S01, S03-S18, S30, S32-S35 + Migration 0040 + Atomic Routes
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { loadShopBootstrapSql } from '../scripts/build-admin-control-deploy.mjs';
import {
  readOwnerSettingsBootstrap,
  updateOwnerSettings,
} from '../src/db/m03-owner-settings.ts';
import {
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
  readOwnerFullSalesV2,
  voidOwnerSaleV2,
} from '../src/db/m03-owner-full-transactions-v2.ts';
import {
  completeOwnerReturnBatch,
  deleteOwnerSalesReturn,
  readOwnerReturnBatchDetail,
  updateOwnerSalesReturn,
} from '../src/db/m03-owner-returns-edits.ts';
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
import {
  closeOwnerCashSession,
  openOwnerCashSession,
} from '../src/db/m03-owner-mvp-purchase.ts';
import {
  addOwnerExpensePayee,
  readOwnerExpenseBootstrap,
} from '../src/db/m03-owner-expense-finance.ts';
import { addOwnerVendor } from '../src/db/m03-owner-staff-vendors.ts';
import { registerOwnerFullTransactionsV2Routes } from '../src/modules/m06-owner-full-transactions-v2-routes.ts';
import { registerOwnerReturnsEditsRoutes } from '../src/modules/m07-owner-returns-edits-routes.ts';
import { registerOwnerPartyCounterRoutes } from '../src/modules/m08-owner-party-counter-routes.ts';
import { registerOwnerPosDraftsRoutes } from '../src/modules/m06-owner-pos-drafts-routes.ts';
import {
  SALES_TOGGLE_KEYS,
  applyOwnerStoreCreditToInvoice,
  calculateBundleComponentReturnSharePaisa,
  calculateDeliveryReturnDeductionPaisa,
  calculateProratedReturnLinePaisa,
  collectOwnerVendorReplacement,
  listOwnerVendorReplacements,
  readOwnerCustomerStoreCredits,
  updateOwnerSaleDeliveryNote,
  voidOwnerCustomerAdvanceRefund,
} from '../src/db/m06-sales-returns-delivery-engine.ts';

const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
  'staging-migrations/shop-owner-write/0036_owner_tile_measurements.sql',
  'staging-migrations/shop-owner-write/0038_owner_v2_stock_lots.sql',
  'staging-migrations/shop-owner-write/0039_owner_v2_lot_pricing_and_draws.sql',
  'staging-migrations/shop-owner-write/0040_owner_sales_delivery_and_return_extensions.sql',
];

const MICRO = 1_000_000;

async function openFullShop() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const file of EXTRA_MIGRATIONS) {
    h.sqlite.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  }
  return h;
}

function getCashBookNetPaisa(h, cashSeq = null) {
  const row = cashSeq === null
    ? h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book').get()
    : h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book WHERE cash_sequence = ?').get(cashSeq);
  return Number(row?.net ?? 0);
}

function getStockMicro(h, productId) {
  const row = h.sqlite.prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id = ?').get(productId);
  return Number(row?.quantity_micro ?? 0);
}

function createRouteHarness(h, overrides = {}) {
  const routes = new Map();
  const app = {
    get(path, ...handlers) { routes.set(`GET ${path}`, handlers); },
    post(path, ...handlers) { routes.set(`POST ${path}`, handlers); },
  };
  const deps = {
    protectLogin: async (_c, next) => next(),
    limitBody: async (_c, next) => next(),
    currentOwnerContext: async () => ({
      token: h.token,
      ownerSubject: h.ownerSubject,
      isStaff: false,
      staffSession: null,
      scope: h.scope,
      ...overrides,
    }),
  };
  registerOwnerFullTransactionsV2Routes(app, deps);
  registerOwnerReturnsEditsRoutes(app, deps);
  registerOwnerPartyCounterRoutes(app, deps);
  registerOwnerPosDraftsRoutes(app, deps);

  const env = {
    OWNER_FULL_TRANSACTIONS_V2_ENABLED: 'true',
    OWNER_RETURNS_EDITS_ENABLED: 'true',
    OWNER_PARTY_COUNTER_ENABLED: 'true',
    OWNER_POS_DRAFTS_ENABLED: 'true',
    OWNER_MVP_POS_CASH_ENABLED: 'true',
    OWNER_WRITE_GRANTS_ENABLED: 'true',
  };

  async function invoke(method, path, body = undefined, params = {}) {
    const handlers = routes.get(`${method} ${path}`);
    assert.ok(handlers, `Route ${method} ${path} must be registered`);
    const handler = handlers[handlers.length - 1];
    const c = {
      env,
      req: {
        header: (name) => (name.toLowerCase() === 'content-type' ? 'application/json' : undefined),
        json: async () => body,
        param: (k) => params[k],
      },
      json: (data, status = 200) => ({ status, data }),
      notFound: () => ({ status: 404, data: null }),
    };
    return handler(c);
  }
  return { invoke };
}

// ---------------------------------------------------------------------------
// 1. Migration 0040 & Local Bootstrap Auto-Inclusion
// ---------------------------------------------------------------------------

test('SB-SALES-02-01: Migration 0040 is idempotent on re-apply and auto-included in loadShopBootstrapSql', async () => {
  const bundle = await loadShopBootstrapSql();
  const joinedSchema = bundle.schemaSql.join('\n');
  const joinedUpgrade = bundle.upgradeSql.join('\n');
  for (const tbl of [
    'owner_v2_sale_delivery_info',
    'owner_return_batch_extensions',
    'owner_return_line_extensions',
    'owner_vendor_replacements',
    'owner_return_stock_shortfalls',
    'owner_store_credit_operations',
  ]) {
    assert.ok(joinedSchema.includes(tbl), `schemaSql must include ${tbl}`);
    assert.ok(joinedUpgrade.includes(tbl), `upgradeSql must include ${tbl}`);
  }
  const h = await openFullShop();
  try {
    // Idempotent re-apply must not throw
    const sql0040 = readFileSync(
      new URL('../staging-migrations/shop-owner-write/0040_owner_sales_delivery_and_return_extensions.sql', import.meta.url),
      'utf8',
    );
    h.sqlite.exec(sql0040);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 2. S30: 4 Granular Settings Toggles (all default false)
// ---------------------------------------------------------------------------

test('SB-SALES-02-02 (S30): 4 Sales feature toggles default to false, persist cleanly, and reject invalid values', async () => {
  const h = await openFullShop();
  try {
    assert.deepEqual(SALES_TOGGLE_KEYS, [
      'Enable Installments',
      'Enable Local Delivery',
      'Enable Courier Booking Memo',
      'Enable Delivery Address Note',
    ]);
    const boot0 = await readOwnerSettingsBootstrap(h.shopDb);
    for (const key of SALES_TOGGLE_KEYS) {
      assert.equal(boot0.settings[key], 'false', `${key} must default to "false"`);
    }

    const bad = await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: { 'Enable Local Delivery': 'maybe' },
    });
    assert.equal(bad.status, 'invalid');

    const saved = await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: {
        'Enable Installments': true,
        'Enable Local Delivery': true,
        'Enable Courier Booking Memo': 'true',
        'Enable Delivery Address Note': false,
      },
    });
    assert.equal(saved.status, 'saved');

    const boot1 = await readOwnerSettingsBootstrap(h.shopDb);
    assert.equal(boot1.settings['Enable Installments'], 'true');
    assert.equal(boot1.settings['Enable Local Delivery'], 'true');
    assert.equal(boot1.settings['Enable Courier Booking Memo'], 'true');
    assert.equal(boot1.settings['Enable Delivery Address Note'], 'false');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 3. S01, S32, S33, S35: Rounding, Local Delivery 3-Mode, Pre-Print Delivery Note
// ---------------------------------------------------------------------------

test('SB-SALES-02-03 (S01/S32/S33/S35): Nearest-Tk1 rounding, 3-mode Local Delivery (Shop Owner Expense + Void reversal, Customer Add, Direct Memo), and non-transactional pre-print delivery-note HTTP 409', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession({ openingPaisa: 100_000 });
    h.seedProduct({ productId: 'PRD-000001', name: 'Tile Glue 20kg', unit: 'Bag', purchasePrice: '400', sellingPrice: '500' });
    const supId = h.seedSupplier({ name: 'Glue Depot' });
    const cusId = h.seedCustomer({ name: 'Kamal Traders', phone: '01712000111' });
    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-03-pur',
        date: '2026-12-20',
        supplierId: supId,
        supplierName: 'Glue Depot',
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Tile Glue 20kg', qty: 20, unit: 'Bag', unitCost: 400, sellingPrice: 500 }],
      },
      nowMs: 1_760_000_001_000,
    });

    // Save a Payee (ADR-007: creates NO payable)
    const payeeRes = await addOwnerExpensePayee(h.scope, {
      token: h.token,
      payload: { name: 'Rahim Van', phone: '01811223344', description: 'Local van driver' },
    });
    assert.equal(payeeRes.status, 'created');

    // Mode 1: shop_owner delivery cost (Tk 150) + roundNewInvoice (1000.60 -> 1001.00)
    const saleOwner = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-03-sale-owner',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Kamal Traders',
        roundNewInvoice: true,
        items: [{ productId: 'PRD-000001', name: 'Tile Glue 20kg', qty: 2, unit: 'Bag', unitPrice: 500.30 }],
        paid: 1001,
        payments: [{ method: 'Cash', amount: 1001 }],
        delivery: {
          deliveryManPayeeId: payeeRes.id,
          deliveryCost: 150,
          deliveryCostMode: 'shop_owner',
        },
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(saleOwner.status, 'created');
    assert.equal(saleOwner.total, 1001); // Nearest-Tk1 rounded; shop_owner delivery NOT added to invoice total
    assert.equal(saleOwner.deliveryInfo.deliveryManPayeeId, payeeRes.id);
    assert.equal(saleOwner.deliveryInfo.deliveryManName, 'Rahim Van');
    assert.equal(saleOwner.deliveryInfo.deliveryManPhone, '01811223344');
    assert.equal(saleOwner.deliveryInfo.deliveryCostMode, 'shop_owner');
    assert.equal(saleOwner.deliveryInfo.deliveryCost, 150);
    assert.ok(saleOwner.deliveryInfo.deliveryExpenseId, 'Must auto-post linked Cash Expense');

    // Cash book net = +1001 sale cash - 150 delivery expense = +851.00 (85100 paisa)
    assert.equal(getCashBookNetPaisa(h), 85100);
    const expRow = h.sqlite.prepare('SELECT status, amount_paisa, payee_id FROM owner_expenses WHERE expense_id = ?').get(saleOwner.deliveryInfo.deliveryExpenseId);
    assert.equal(expRow.status, 'Active');
    assert.equal(Number(expRow.amount_paisa), 15000);
    assert.equal(expRow.payee_id, payeeRes.id);

    // Pre-print non-transactional delivery note update via HTTP route + stale version HTTP 409
    const { invoke } = createRouteHarness(h);
    const noteRes = await invoke('POST', '/api/owner/v2/sales/delivery-note', {
      operationId: 'sb-s02-03-note-1',
      invoiceId: saleOwner.invoiceId,
      expectedVersion: 1,
      courierName: 'Sundarban Courier',
      bookingMemoNo: 'CN-882211',
      deliveryAddress: 'Natore Sadar, Plot 14',
      invoiceNote: 'Handle dry bags carefully',
    });
    assert.equal(noteRes.status, 200);
    assert.equal(noteRes.data.data.version, 2);
    assert.equal(noteRes.data.data.courierName, 'Sundarban Courier');
    assert.equal(noteRes.data.data.bookingMemoNo, 'CN-882211');
    // Zero accounting mutation
    assert.equal(getCashBookNetPaisa(h), 85100);

    // Idempotent replay with same operationId returns 200
    const noteReplay = await invoke('POST', '/api/owner/v2/sales/delivery-note', {
      operationId: 'sb-s02-03-note-1',
      invoiceId: saleOwner.invoiceId,
      expectedVersion: 1,
      courierName: 'Sundarban Courier',
      bookingMemoNo: 'CN-882211',
      deliveryAddress: 'Natore Sadar, Plot 14',
      invoiceNote: 'Handle dry bags carefully',
    });
    assert.equal(noteReplay.status, 200);

    // Stale version fails with HTTP 409
    const noteStale = await invoke('POST', '/api/owner/v2/sales/delivery-note', {
      operationId: 'sb-s02-03-note-2',
      invoiceId: saleOwner.invoiceId,
      expectedVersion: 1,
      courierName: 'Steadfast',
    });
    assert.equal(noteStale.status, 409);

    // Voiding saleOwner reverses BOTH sale cash (-1001) AND linked delivery expense (+150) -> Cash net back to 0!
    const voidRes = await voidOwnerSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: saleOwner.invoiceId,
      reason: 'Customer cancelled delivery',
      nowMs: 1_760_000_003_000,
    });
    assert.equal(voidRes.status, 'voided');
    assert.equal(getCashBookNetPaisa(h), 0);
    const expAfter = h.sqlite.prepare('SELECT status FROM owner_expenses WHERE expense_id = ?').get(saleOwner.deliveryInfo.deliveryExpenseId);
    assert.equal(expAfter.status, 'Cancelled');

    // Mode 2: customer_add (Walk-in delivery man + saveAsPayee) -> added to Invoice Total, separate from product COGS
    const saleCustAdd = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-03-sale-cadd',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Kamal Traders',
        items: [{ productId: 'PRD-000001', name: 'Tile Glue 20kg', qty: 2, unit: 'Bag', unitPrice: 500 }],
        paid: 1120,
        payments: [{ method: 'Cash', amount: 1120 }],
        delivery: {
          deliveryManName: 'Salim Rickshaw',
          deliveryManPhone: '01755667788',
          saveAsPayee: true,
          deliveryCost: 120,
          deliveryCostMode: 'customer_add',
        },
      },
      nowMs: 1_760_000_004_000,
    });
    assert.equal(saleCustAdd.status, 'created');
    assert.equal(saleCustAdd.subtotal, 1000);
    assert.equal(saleCustAdd.total, 1120); // 1000 + 120 delivery
    assert.equal(saleCustAdd.cogs, 800); // Pure product COGS (2 * 400), delivery excluded
    const expBoot = await readOwnerExpenseBootstrap(h.shopDb);
    assert.ok(expBoot.payees.some((p) => p.name === 'Salim Rickshaw'), 'saveAsPayee must persist Payee');

    // Mode 3: customer_direct -> memo-only, zero impact on invoice total or cash
    const saleDirect = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-03-sale-dir',
        date: '2026-12-21',
        customerName: 'Direct Buyer',
        items: [{ productId: 'PRD-000001', name: 'Tile Glue 20kg', qty: 1, unit: 'Bag', unitPrice: 500 }],
        paid: 500,
        payments: [{ method: 'Cash', amount: 500 }],
        delivery: {
          deliveryManName: 'Karim Van',
          deliveryManPhone: '01911002233',
          deliveryCost: 80,
          deliveryCostMode: 'customer_direct',
        },
      },
      nowMs: 1_760_000_005_000,
    });
    assert.equal(saleDirect.status, 'created');
    assert.equal(saleDirect.total, 500);
    const allSales = await readOwnerFullSalesV2(h.shopDb);
    const directLoaded = allSales.find((s) => s.invoiceId === saleDirect.invoiceId);
    assert.equal(directLoaded.deliveryInfo.deliveryCostMode, 'customer_direct');
    assert.equal(directLoaded.deliveryInfo.deliveryCost, 80);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 4. S03, S05, S06: Sale Void Guards (Post-Sale Collections, Closed Session, Serials)
// ---------------------------------------------------------------------------

test('SB-SALES-02-04 (S03/S05/S06): Sale Void preserves post-sale collections as Customer Advance, posts closed-session reversal into today open session, and flips serials to In Stock or Defective', async () => {
  const h = await openFullShop();
  try {
    await updateOwnerSettings(h.scope, { token: h.token, payload: { 'Require Cash Session': true } });
    const cs1 = h.seedOpenCashSession({ openingPaisa: 50_000 });
    h.seedProduct({ productId: 'PRD-000001', name: 'Motor Pump', unit: 'Pcs', purchasePrice: '3000', sellingPrice: '4000' });
    const supId = h.seedSupplier({ name: 'Pump Co' });
    const cusId = h.seedCustomer({ name: 'Hasan Hardware', phone: '01733000111' });

    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-04-pur', date: '2026-12-20', supplierId: supId, supplierName: 'Pump Co', paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Motor Pump', qty: 3, unit: 'Pcs', unitCost: 3000, sellingPrice: 4000 }],
      },
      nowMs: 1_760_000_001_000,
    });
    // Register 2 serials
    h.sqlite.prepare(`
      INSERT INTO owner_product_serials(serial_id, product_id, serial_number, status, actor_id, created_at_ms, updated_at_ms)
      VALUES ('SER-00000001', 'PRD-000001', 'SN-PUMP-01', 'In Stock', 'google:owner', 1760000001000, 1760000001000),
             ('SER-00000002', 'PRD-000001', 'SN-PUMP-02', 'In Stock', 'google:owner', 1760000001000, 1760000001000)
    `).run();

    // Credit/partial sale: total 8000, paid 2000 Cash in Session 1, due 6000
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-04-sale', date: '2026-12-21', customerId: cusId, customerName: 'Hasan Hardware',
        items: [
          { productId: 'PRD-000001', name: 'Motor Pump', qty: 1, unit: 'Pcs', unitPrice: 4000, serialNumber: 'SN-PUMP-01' },
          { productId: 'PRD-000001', name: 'Motor Pump', qty: 1, unit: 'Pcs', unitPrice: 4000, serialNumber: 'SN-PUMP-02' },
        ],
        paid: 2000,
        payments: [{ method: 'Cash', amount: 2000 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');

    // Post-sale collection of 3000 Cash allocated to this invoice (S05)
    const coll = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: 3000, method: 'Cash', allocatedInvoiceId: sale.invoiceId, payDate: '2026-12-21',
    });
    assert.equal(coll.status, 'created');

    // Close Session 1 (expected = 500 + 2000 + 3000 = 5500)
    const closed1 = await closeOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      operationId: '11111111-1111-4111-8111-111111111111',
      countedCash: '5500', notes: 'Close day 1',
    });
    assert.equal(closed1.status, 'closed');

    // With NO open Cash Session and Require Cash Session ON -> Void must fail closed with session-required (S06)
    const noSessVoid = await voidOwnerSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, invoiceId: sale.invoiceId, reason: 'Try closed session',
      nowMs: 1_760_000_010_000,
    });
    assert.equal(noSessVoid.status, 'session-required');

    // Open Session 2 (with carried 5500)
    const open2 = await openOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      operationId: '22222222-2222-4222-8222-222222222222',
      openingCash: '5500', notes: 'Day 2',
    });
    assert.equal(open2.status, 'started');
    const cs2 = h.sqlite.prepare("SELECT sequence FROM owner_mvp_cash_sessions WHERE status='Open' ORDER BY sequence DESC LIMIT 1").get().sequence;
    assert.notEqual(cs2, cs1);

    // Block policy rejects void when post-sale collections exist
    const blockedVoid = await voidOwnerSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, invoiceId: sale.invoiceId, reason: 'Block test',
      postSaleCollectionPolicy: 'block',
      nowMs: 1_760_000_011_000,
    });
    assert.equal(blockedVoid.status, 'conflict');
    assert.equal(blockedVoid.code, 'POST_SALE_COLLECTIONS_EXIST');

    // Default convert-to-advance policy: voids sale, reverses 2000 Cash in Session 2, preserves 3000 post-sale collection as Customer Advance, and flips SN-PUMP-01 -> In Stock, SN-PUMP-02 -> Defective
    const voidOk = await voidOwnerSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, invoiceId: sale.invoiceId, reason: 'Returned pump 2 damaged',
      damagedSerials: ['SN-PUMP-02'],
      nowMs: 1_760_000_012_000,
    });
    assert.equal(voidOk.status, 'voided');
    assert.equal(voidOk.preservedAdvanceAmount, 3000);
    assert.equal(getCashBookNetPaisa(h, cs2), -200000); // Reversed 2000 in today's open session

    const cusAfter = await readOwnerCustomerDetail(h.shopDb, cusId);
    assert.equal(cusAfter.customer['Due Receivable'], 0);
    assert.equal(cusAfter.customer['Customer Credit'], 3000); // Post-sale collection preserved as Advance!

    const s1 = h.sqlite.prepare('SELECT status FROM owner_product_serials WHERE serial_number = ?').get('SN-PUMP-01');
    const s2 = h.sqlite.prepare('SELECT status FROM owner_product_serials WHERE serial_number = ?').get('SN-PUMP-02');
    assert.equal(s1.status, 'In Stock');
    assert.equal(s2.status, 'Defective');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 5. S07, S08, S09, S34: Pure Calculators + Discount Proration + Bundle + Tile + Delivery Deduction
// ---------------------------------------------------------------------------

test('SB-SALES-02-05 (S07/S08/S09/S34): Discount proration with final-unit rounding, override bounds, bundle share, loose tile return, and delivery deduction toggle', async () => {
  // Pure unit checks for S07 proration: 3 pcs @ 100 = 300 gross, discount 10 -> net 290
  const r1 = calculateProratedReturnLinePaisa({
    invoiceSubtotalPaisa: 30000, invoiceDiscountPaisa: 1000,
    soldQtyMicro: 3 * MICRO, lineTotalPaisa: 30000,
    priorReturnedQtyMicro: 0, priorReturnedNetPaisa: 0,
    returnQtyMicro: 1 * MICRO,
  });
  const r2 = calculateProratedReturnLinePaisa({
    invoiceSubtotalPaisa: 30000, invoiceDiscountPaisa: 1000,
    soldQtyMicro: 3 * MICRO, lineTotalPaisa: 30000,
    priorReturnedQtyMicro: 1 * MICRO, priorReturnedNetPaisa: r1.proratedNetPaisa,
    returnQtyMicro: 1 * MICRO,
  });
  const r3 = calculateProratedReturnLinePaisa({
    invoiceSubtotalPaisa: 30000, invoiceDiscountPaisa: 1000,
    soldQtyMicro: 3 * MICRO, lineTotalPaisa: 30000,
    priorReturnedQtyMicro: 2 * MICRO, priorReturnedNetPaisa: r1.proratedNetPaisa + r2.proratedNetPaisa,
    returnQtyMicro: 1 * MICRO,
  });
  assert.equal(r1.proratedNetPaisa + r2.proratedNetPaisa + r3.proratedNetPaisa, 29000, 'Cumulative prorated returns must equal exact net total');

  // S08 Bundle share: bundle sold at 1800 containing CompA (unit 1000 x 1) + CompB (unit 500 x 2) => weights 1000 & 1000 => 900 each
  const share = calculateBundleComponentReturnSharePaisa({
    bundleNetSoldPaisa: 180000,
    componentWeightPaisa: 100000,
    totalBundleWeightPaisa: 200000,
    returnQtyMicro: 1 * MICRO,
    soldComponentQtyMicro: 2 * MICRO,
  });
  assert.equal(share, 45000); // 1 of 2 pcs of 900 share = 450.00

  // S34 Delivery cost deduction on full return vs goodwill toggle
  const dDefault = calculateDeliveryReturnDeductionPaisa({
    deliveryCostPaisa: 10000, deliveryCostMode: 'customer_add',
    isFullReturn: true, skipDeliveryDeduction: false,
  });
  assert.equal(dDefault.deductionPaisa, 10000);
  const dWaived = calculateDeliveryReturnDeductionPaisa({
    deliveryCostPaisa: 10000, deliveryCostMode: 'customer_add',
    isFullReturn: true, skipDeliveryDeduction: true,
  });
  assert.equal(dWaived.deductionPaisa, 0);

  // Real SQLite: Tile loose return (S09) + Delivery cost deduction & toggle (S34) + Bundle component return (S08) + Override bounds (S07)
  const h = await openFullShop();
  try {
    h.seedOpenCashSession({ openingPaisa: 500_000 });
    h.seedProduct({ productId: 'PRD-000001', name: 'Wall Tile 24x24', unit: 'Pcs', purchasePrice: '80', sellingPrice: '100' });
    h.seedProduct({ productId: 'PRD-000002', name: 'Bathroom Set Bundle', unit: 'Set', purchasePrice: '1000', sellingPrice: '1500' });
    h.seedProduct({ productId: 'PRD-000003', name: 'Mirror Component', unit: 'Pcs', purchasePrice: '400', sellingPrice: '600' });
    const supId = h.seedSupplier({ name: 'Ceramics Hub' });
    const cusId = h.seedCustomer({ name: 'Tile Buyer', phone: '01744000222' });

    // Configure Tile spec: 24x24 in = 4 sqft/pc, 4 pcs/box = 16 sqft/box, selling 25 Tk/sqft => 100 Tk/pc
    h.sqlite.prepare(`
      INSERT INTO owner_product_tile_specs(
        product_id, enabled, length_text, width_text, dimension_unit, pieces_per_box,
        box_unit_name, coverage_policy, manufacturer_sqft_per_box_text, default_fulfillment,
        selling_pricing_unit, purchase_pricing_unit, selling_sqft_price_paisa, purchase_sqft_price_paisa, updated_at_ms
      ) VALUES ('PRD-000001', 1, '24', '24', 'in', 4, 'Box', 'nominal', '', 'loose', 'Sqft', 'Sqft', 2500, 2000, 1760000000000)
    `).run();

    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-05-pur', date: '2026-12-20', supplierId: supId, supplierName: 'Ceramics Hub', paid: 0,
        items: [
          { productId: 'PRD-000001', name: 'Wall Tile 24x24', qty: 20, unit: 'Pcs', unitCost: 80, sellingPrice: 100 },
          { productId: 'PRD-000002', name: 'Bathroom Set Bundle', qty: 2, unit: 'Set', unitCost: 1000, sellingPrice: 1500 },
          { productId: 'PRD-000003', name: 'Mirror Component', qty: 5, unit: 'Pcs', unitCost: 400, sellingPrice: 600 },
        ],
      },
      nowMs: 1_760_000_001_000,
    });

    // Sale 1: 10 tiles (1000) + customer_add delivery (100) = 1100 paid Cash
    const tileSale = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-05-tile-sale', date: '2026-12-21', customerId: cusId, customerName: 'Tile Buyer',
        items: [{ productId: 'PRD-000001', name: 'Wall Tile 24x24', tileRequest: { mode: 'pack', boxes: 2, extraPieces: 2 } }],
        paid: 1100, payments: [{ method: 'Cash', amount: 1100 }],
        delivery: { deliveryManName: 'Van 1', deliveryCost: 100, deliveryCostMode: 'customer_add' },
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(tileSale.status, 'created');
    assert.equal(tileSale.total, 1100);
    assert.equal(getStockMicro(h, 'PRD-000001'), 10 * MICRO);

    // Reject override price > original gross line total (S07)
    const badOverride = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-05-bad-ovr',
        invoiceId: tileSale.invoiceId, refundMethod: 'Cash', date: '2026-12-22',
        items: [{ productId: 'PRD-000001', quantity: 2, unitRefund: 100, overridePrice: 999 }],
      },
    });
    assert.equal(badOverride.status, 'invalid');

    // Loose tile return: 3 loose pieces via tileReturn (S09)
    const tileRet = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-05-tile-ret1',
        invoiceId: tileSale.invoiceId, refundMethod: 'Cash', date: '2026-12-22', reason: '3 extra loose pieces',
        items: [{ productId: 'PRD-000001', tileReturn: { mode: 'pack', boxes: 0, extraPieces: 3 } }],
      },
    });
    assert.equal(tileRet.status, 'created');
    assert.equal(tileRet.totalAmount, 300); // 3 pcs * 4 sqft * 25 = 300
    assert.equal(getStockMicro(h, 'PRD-000001'), 13 * MICRO);

    // Return remaining 7 pcs (full return) with default delivery deduction (S34): gross 700, deduct 100 delivery -> net refund 600
    const tileFullRet = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-05-tile-ret2',
        invoiceId: tileSale.invoiceId, refundMethod: 'Cash', date: '2026-12-22', reason: 'Return rest',
        isFullReturn: true,
        items: [{ productId: 'PRD-000001', quantity: 7, unitRefund: 100 }],
      },
    });
    assert.equal(tileFullRet.status, 'created');
    assert.equal(tileFullRet.deliveryDeduction, 100);
    assert.equal(tileFullRet.totalAmount, 600);

    // Bundle component return (S08): sell 1 bundle, return 1 component (PRD-000003) restocking PRD-000003!
    const bunSale = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-05-bun-sale', date: '2026-12-21', customerId: cusId, customerName: 'Tile Buyer',
        items: [{ productId: 'PRD-000002', name: 'Bathroom Set Bundle', qty: 1, unit: 'Set', unitPrice: 1500 }],
        paid: 1500, payments: [{ method: 'Cash', amount: 1500 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(bunSale.status, 'created');
    const compBefore = getStockMicro(h, 'PRD-000003');
    const bunRet = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-05-bun-ret',
        invoiceId: bunSale.invoiceId, refundMethod: 'Cash', date: '2026-12-22', reason: 'Mirror component return',
        items: [{
          productId: 'PRD-000002',
          bundleComponentId: 'PRD-000003',
          quantity: 1,
          unitRefund: 600,
        }],
      },
    });
    assert.equal(bunRet.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000003'), compBefore + 1 * MICRO, 'Component stock must restock on bundle component return');
    const det = await readOwnerReturnBatchDetail(h.shopDb, bunRet.batchId);
    assert.equal(det.extensions.lines[0].bundleComponentId, 'PRD-000003');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 6. S10, S11, S12, S13: Due-First Settlement, Walk-in Paid Return, Damaged Write-Off, Serials
// ---------------------------------------------------------------------------

test('SB-SALES-02-06 (S10/S11/S12/S13): Due-first settlement, Walk-in return + Store Credit customer gate, Damaged non-restock, and mandatory Serial IN_STOCK/DEFECTIVE', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession({ openingPaisa: 500_000 });
    h.seedProduct({ productId: 'PRD-000001', name: 'Phone X', unit: 'Pcs', purchasePrice: '700', sellingPrice: '1000' });
    const supId = h.seedSupplier({ name: 'Mobile Dist' });
    const cusId = h.seedCustomer({ name: 'Due Buyer', phone: '01755000333' });
    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-06-pur', date: '2026-12-20', supplierId: supId, supplierName: 'Mobile Dist', paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Phone X', qty: 10, unit: 'Pcs', unitCost: 700, sellingPrice: 1000 }],
      },
      nowMs: 1_760_000_001_000,
    });
    h.sqlite.prepare(`
      INSERT INTO owner_product_serials(serial_id, product_id, serial_number, status, actor_id, created_at_ms, updated_at_ms)
      VALUES ('SER-00000101', 'PRD-000001', 'IMEI-101', 'In Stock', 'google:owner', 1760000001000, 1760000001000),
             ('SER-00000102', 'PRD-000001', 'IMEI-102', 'In Stock', 'google:owner', 1760000001000, 1760000001000)
    `).run();

    // Due sale: 2 pcs @ 1000 = 2000; Paid 800 Cash, Due 1200
    const dueSale = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-06-sale-due', date: '2026-12-21', customerId: cusId, customerName: 'Due Buyer',
        items: [
          { productId: 'PRD-000001', name: 'Phone X', qty: 1, unit: 'Pcs', unitPrice: 1000, serialNumber: 'IMEI-101' },
          { productId: 'PRD-000001', name: 'Phone X', qty: 1, unit: 'Pcs', unitPrice: 1000, serialNumber: 'IMEI-102' },
        ],
        paid: 800, payments: [{ method: 'Cash', amount: 800 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(dueSale.status, 'created');
    const cashAfterSale = getCashBookNetPaisa(h);
    const stockAfterSale = getStockMicro(h, 'PRD-000001');

    // S13: Missing returnedSerials on serialized sale MUST fail with invalid
    const missingSer = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-06-ret-noser',
        invoiceId: dueSale.invoiceId, customerId: cusId, refundMethod: 'Cash', settlementMode: 'due_first',
        date: '2026-12-22', items: [{ productId: 'PRD-000001', quantity: 1, unitRefund: 1000 }],
      },
    });
    assert.equal(missingSer.status, 'invalid');

    // S10 + S12 + S13: Return 2 pcs (2000) with due_first -> reduces 1200 Due FIRST, refunds ONLY 800 Cash!
    // Mark damaged (restock: false) -> stock does NOT increase, serials flip to Defective!
    const retDueFirst = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-06-ret-df',
        invoiceId: dueSale.invoiceId, customerId: cusId,
        refundMethod: 'Cash', settlementMode: 'due_first',
        date: '2026-12-22', reason: 'Screen cracked',
        items: [{
          productId: 'PRD-000001',
          quantity: 2,
          unitRefund: 1000,
          restock: false,
          returnedSerials: ['IMEI-101', 'IMEI-102'],
        }],
      },
    });
    assert.equal(retDueFirst.status, 'created');
    assert.equal(retDueFirst.dueReduced, 1200);
    assert.equal(retDueFirst.excessRefund, 800);
    assert.equal(getCashBookNetPaisa(h), cashAfterSale - 80000, 'Only 800 excess refunded in Cash');
    assert.equal(getStockMicro(h, 'PRD-000001'), stockAfterSale, 'Damaged write-off must NOT restock sellable inventory');
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Current Due'], 0);
    assert.equal(h.sqlite.prepare("SELECT status FROM owner_product_serials WHERE serial_number='IMEI-101'").get().status, 'Defective');
    assert.equal(h.sqlite.prepare("SELECT status FROM owner_product_serials WHERE serial_number='IMEI-102'").get().status, 'Defective');

    // S11: Walk-in Paid invoice return -> Cash works without Customer; Store Credit returns code: 'customer-required'
    const walkinSale = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-06-walkin', date: '2026-12-21', customerName: 'Walk-in',
        items: [{ productId: 'PRD-000001', name: 'Phone X', qty: 1, unit: 'Pcs', unitPrice: 1000 }],
        paid: 1000, payments: [{ method: 'Cash', amount: 1000 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(walkinSale.status, 'created');

    const walkinSc = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-06-walkin-sc', invoiceId: walkinSale.invoiceId, refundMethod: 'Store Credit',
        date: '2026-12-22', items: [{ productId: 'PRD-000001', quantity: 1, unitRefund: 1000 }],
      },
    });
    assert.equal(walkinSc.status, 'invalid');
    assert.equal(walkinSc.code, 'customer-required');

    const walkinCash = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-06-walkin-cash', invoiceId: walkinSale.invoiceId, refundMethod: 'Cash',
        date: '2026-12-22', items: [{ productId: 'PRD-000001', quantity: 1, unitRefund: 1000 }],
      },
    });
    assert.equal(walkinCash.status, 'created');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 7. S14: Vendor 3-Way Return + Collect Pending Vendor Replacement
// ---------------------------------------------------------------------------

test('SB-SALES-02-07 (S14): Vendor 3-way return (own_shop, vendor_due_reduce, vendor_receivable, vendor_replacement_due) + collect pending replacement', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession({ openingPaisa: 500_000 });
    h.seedProduct({ productId: 'PRD-000001', name: 'Consignment Tap', unit: 'Pcs', purchasePrice: '500', sellingPrice: '750' });
    const supId = h.seedSupplier({ name: 'Tap Dist' });
    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-07-pur', date: '2026-12-20', supplierId: supId, supplierName: 'Tap Dist', paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Consignment Tap', qty: 10, unit: 'Pcs', unitCost: 500, sellingPrice: 750 }],
      },
      nowMs: 1_760_000_001_000,
    });

    const vAdd = await addOwnerVendor(h.scope, {
      token: h.token,
      payload: { name: 'Shafi Vendor', phone: '01766000444' },
    });
    assert.equal(vAdd.status, 'created');
    const vendorId = vAdd.id;
    // Seed vendor payable of 500.00 (50000 paisa)
    h.sqlite.prepare('UPDATE owner_vendors SET payable_paisa = 50000 WHERE vendor_id = ?').run(vendorId);

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-07-sale', date: '2026-12-21', customerName: 'Walk-in',
        items: [{ productId: 'PRD-000001', name: 'Consignment Tap', qty: 4, unit: 'Pcs', unitPrice: 750 }],
        paid: 3000, payments: [{ method: 'Cash', amount: 3000 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');
    const stock0 = getStockMicro(h, 'PRD-000001');

    // 1. vendor_due_reduce (1 pc @ vendor cost 500): reduces vendor payable 500 -> 0, NO own stock added
    const rDue = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-07-ret-due', invoiceId: sale.invoiceId, refundMethod: 'Cash', date: '2026-12-22',
        items: [{ productId: 'PRD-000001', quantity: 1, unitRefund: 750, vendorId, vendorReturnMode: 'vendor_due_reduce', unitCost: 500 }],
      },
    });
    assert.equal(rDue.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), stock0);
    assert.equal(Number(h.sqlite.prepare('SELECT payable_paisa FROM owner_vendors WHERE vendor_id = ?').get(vendorId).payable_paisa), 0);

    // 2. Trying vendor_due_reduce again now that payable is 0 -> conflict VENDOR_ALREADY_PAID
    const rPaidWarn = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-07-ret-warn', invoiceId: sale.invoiceId, refundMethod: 'Cash', date: '2026-12-22',
        items: [{ productId: 'PRD-000001', quantity: 1, unitRefund: 750, vendorId, vendorReturnMode: 'vendor_due_reduce', unitCost: 500 }],
      },
    });
    assert.equal(rPaidWarn.status, 'conflict');
    assert.equal(rPaidWarn.code, 'VENDOR_ALREADY_PAID');

    // 3. vendor_receivable -> increments receivable_paisa (ADR-007 separate from payable), NO own stock added
    const rRec = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-07-ret-rec', invoiceId: sale.invoiceId, refundMethod: 'Cash', date: '2026-12-22',
        items: [{ productId: 'PRD-000001', quantity: 1, unitRefund: 750, vendorId, vendorReturnMode: 'vendor_receivable', unitCost: 500 }],
      },
    });
    assert.equal(rRec.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), stock0);
    assert.equal(Number(h.sqlite.prepare('SELECT receivable_paisa FROM owner_vendors WHERE vendor_id = ?').get(vendorId).receivable_paisa), 50000);

    // 4. vendor_replacement_due -> records OPEN pending replacement, NO own stock yet; collecting adds own stock & marks COLLECTED
    const rRep = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-07-ret-rep', invoiceId: sale.invoiceId, refundMethod: 'Cash', date: '2026-12-22',
        items: [{ productId: 'PRD-000001', quantity: 1, unitRefund: 750, vendorId, vendorReturnMode: 'vendor_replacement_due', unitCost: 500 }],
      },
    });
    assert.equal(rRep.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), stock0);

    const openReps = await listOwnerVendorReplacements(h.shopDb, { vendorId, status: 'OPEN' });
    assert.equal(openReps.length, 1);
    const repId = openReps[0].replacementId;

    const collected = await collectOwnerVendorReplacement(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      replacementId: repId, operationId: 'sb-s02-07-collect-1', notes: 'Vendor handed fresh unit',
    });
    assert.equal(collected.status, 'collected');
    assert.equal(getStockMicro(h, 'PRD-000001'), stock0 + 1 * MICRO);

    // Idempotent replay of collect
    const collectedReplay = await collectOwnerVendorReplacement(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      replacementId: repId, operationId: 'sb-s02-07-collect-1',
    });
    assert.equal(collectedReplay.status, 'replayed');
    assert.equal(getStockMicro(h, 'PRD-000001'), stock0 + 1 * MICRO);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 8. S15 & S16: Return Delete Shortfall Conservation + Full Atomic Return Edit
// ---------------------------------------------------------------------------

test('SB-SALES-02-08 (S15/S16): Return Delete FIFO spillover -> OVERSOLD shortfall & spent Store Credit -> Customer Due shortfall; Full atomic Return Edit with HTTP 409', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession({ openingPaisa: 500_000 });
    h.seedProduct({ productId: 'PRD-000001', name: 'Basin Valve', unit: 'Pcs', purchasePrice: '200', sellingPrice: '300' });
    const supId = h.seedSupplier({ name: 'Valve Depot' });
    const cusId = h.seedCustomer({ name: 'Shortfall Buyer', phone: '01777000555' });

    // Purchase Lot 1: 3 pcs @ 200; Purchase Lot 2: 2 pcs @ 220
    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-08-pur1', date: '2026-12-18', supplierId: supId, supplierName: 'Valve Depot', paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Basin Valve', qty: 3, unit: 'Pcs', unitCost: 200, sellingPrice: 300 }],
      },
      nowMs: 1_760_000_001_000,
    });
    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-08-pur2', date: '2026-12-19', supplierId: supId, supplierName: 'Valve Depot', paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Basin Valve', qty: 2, unit: 'Pcs', unitCost: 220, sellingPrice: 300 }],
      },
      nowMs: 1_760_000_002_000,
    });

    // Sale 1: sell 3 pcs from Lot 1 (Lot1: 0, Lot2: 2, Total: 2)
    const sale1 = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-08-sale1', date: '2026-12-20', customerId: cusId, customerName: 'Shortfall Buyer',
        items: [{ productId: 'PRD-000001', name: 'Basin Valve', qty: 3, unit: 'Pcs', unitPrice: 300 }],
        paid: 900, payments: [{ method: 'Cash', amount: 900 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(sale1.status, 'created');

    // Return 3 pcs via Store Credit (900) -> Lot1 restored to 3, Lot2=2, Total=5; Customer Credit = 900
    const ret1 = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-08-ret1',
        invoiceId: sale1.invoiceId, customerId: cusId, refundMethod: 'Store Credit', date: '2026-12-21', reason: 'Wrong size',
        items: [{ productId: 'PRD-000001', quantity: 3, unitRefund: 300 }],
      },
    });
    assert.equal(ret1.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 5 * MICRO);

    // S16: Full atomic Return Edit (change qty 3 -> 2, price 300 -> 280, refundMethod -> Store Credit) with version check
    const staleEdit = await updateOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        returnId: ret1.batchId,
        expectedVersion: 99,
        operationId: 'sb-s02-08-edit-stale',
        reason: 'Stale edit',
        refundMethod: 'Store Credit',
        customerId: cusId,
        items: [{ productId: 'PRD-000001', quantity: 2, unitRefund: 280 }],
      },
    });
    assert.equal(staleEdit.status, 'conflict');

    const okEdit = await updateOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        returnId: ret1.batchId,
        expectedVersion: 1,
        operationId: 'sb-s02-08-edit-1',
        reason: 'Adjusted to 2 pcs @ 280',
        refundMethod: 'Store Credit',
        customerId: cusId,
        items: [{ productId: 'PRD-000001', quantity: 2, unitRefund: 280 }],
      },
    });
    assert.equal(okEdit.status, 'updated');
    assert.equal(okEdit.version, 2);
    assert.equal(getStockMicro(h, 'PRD-000001'), 4 * MICRO); // 2 + 2
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Customer Credit'], 560);

    // Now customer SPENDS all 560 Store Credit AND buys 3 pcs (Total stock drops 4 -> 1; Lot1=0, Lot2=1)
    const sale2 = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-08-sale2', date: '2026-12-22', customerId: cusId, customerName: 'Shortfall Buyer',
        items: [{ productId: 'PRD-000001', name: 'Basin Valve', qty: 3, unit: 'Pcs', unitPrice: 300 }],
        paid: 900,
        payments: [
          { method: 'Customer Credit', amount: 560 },
          { method: 'Cash', amount: 340 },
        ],
      },
      nowMs: 1_760_000_004_000,
    });
    assert.equal(sale2.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 1 * MICRO);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Customer Credit'], 0);

    // S15: Delete ret1 (which had 2 pcs restocked & 560 Store Credit already spent!):
    // - Original Lot 1 has 0 left -> spills over to Lot 2 (takes 1 pc) -> remaining 1 pc creates OVERSOLD shortfall!
    // - Spent 560 Store Credit reversed -> creates Customer Due shortfall of 560!
    const delShortfall = await deleteOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      returnId: ret1.batchId, reason: 'Deleted after resale and credit spend',
    });
    assert.equal(delShortfall.status, 'deleted');
    assert.equal(getStockMicro(h, 'PRD-000001'), 0);
    assert.equal(delShortfall.oversoldShortfalls.length, 1);
    assert.equal(delShortfall.oversoldShortfalls[0].shortfallQty, 1);
    assert.equal(delShortfall.customerDueShortfall, 560);

    const sfRow = h.sqlite.prepare("SELECT shortfall_micro, status FROM owner_return_stock_shortfalls WHERE return_id = ?").get(ret1.batchId);
    assert.equal(Number(sfRow.shortfall_micro), 1 * MICRO);
    assert.equal(sfRow.status, 'OVERSOLD');
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Due Receivable'], 560);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 9. S17 & S18: Store Credit Apply-to-Invoice + Reversible Refund Void; Shop-Wide Drafts RBAC
// ---------------------------------------------------------------------------

test('SB-SALES-02-09 (S17/S18): Store Credit apply-to-invoice & reversible advance refund void; Shop-wide Drafts with Creator/Manager/Owner delete check', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession({ openingPaisa: 500_000 });
    h.seedProduct({ productId: 'PRD-000001', name: 'PVC Elbow', unit: 'Pcs', purchasePrice: '50', sellingPrice: '100' });
    const supId = h.seedSupplier({ name: 'PVC Co' });
    const cusId = h.seedCustomer({ name: 'Credit User', phone: '01788000666' });
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token, payload: { name: 'DBBL', openingBalance: 10000 },
    });
    assert.equal(bank.status, 'created');

    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-09-pur', date: '2026-12-20', supplierId: supId, supplierName: 'PVC Co', paid: 0,
        items: [{ productId: 'PRD-000001', name: 'PVC Elbow', qty: 20, unit: 'Pcs', unitCost: 50, sellingPrice: 100 }],
      },
      nowMs: 1_760_000_001_000,
    });

    // Give customer 1000 Store Credit via overpayment advance
    const payAdv = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: 1000, method: 'Cash', payDate: '2026-12-21', note: 'Advance deposit',
    });
    assert.equal(payAdv.status, 'created');

    // Create a Due invoice of 600
    const dueInv = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-09-due-inv', date: '2026-12-21', customerId: cusId, customerName: 'Credit User',
        items: [{ productId: 'PRD-000001', name: 'PVC Elbow', qty: 6, unit: 'Pcs', unitPrice: 100 }],
        paid: 0, payments: [],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(dueInv.status, 'created');
    // Note: customer has 1000 advance - 600 due = 400 net credit, AND invoice still shows due_paisa = 60000
    const credits0 = await readOwnerCustomerStoreCredits(h.shopDb, cusId);
    assert.ok(credits0.availableCredit >= 400);
    assert.ok(credits0.ledger.length >= 1);

    // Apply 400 Store Credit to dueInv (zero Cash/Bank movement!)
    const cashBeforeApply = getCashBookNetPaisa(h);
    const applyRes = await applyOwnerStoreCreditToInvoice(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      operationId: 'sb-s02-09-apply-1',
      customerId: cusId, invoiceId: dueInv.invoiceId, amount: 400, payDate: '2026-12-22', note: 'Apply store credit',
    });
    assert.equal(applyRes.status, 'applied');
    assert.equal(getCashBookNetPaisa(h), cashBeforeApply, 'Pure Store Credit apply must NOT touch Cash Book');
    const invAfterApply = h.sqlite.prepare('SELECT paid_paisa, due_paisa FROM owner_v2_sales WHERE invoice_id = ?').get(dueInv.invoiceId);
    assert.equal(Number(invAfterApply.paid_paisa), 40000);
    assert.equal(Number(invAfterApply.due_paisa), 20000);

    // Refund remaining 300 advance (first add 300 advance so credit >= 300), then void that refund!
    await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: 500, method: 'Cash', payDate: '2026-12-22', note: 'More advance',
    });
    const cashBeforeRef = getCashBookNetPaisa(h);
    const refRes = await refundOwnerCustomerAdvance(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: 250, method: 'Cash', payDate: '2026-12-22', note: 'Cash refund',
    });
    assert.equal(refRes.status, 'created');
    assert.equal(getCashBookNetPaisa(h), cashBeforeRef - 25000);

    const voidRef = await voidOwnerCustomerAdvanceRefund(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      operationId: 'sb-s02-09-void-ref-1',
      entryId: refRes.entryId, reason: 'Entered wrong amount',
    });
    assert.equal(voidRef.status, 'voided');
    assert.equal(getCashBookNetPaisa(h), cashBeforeRef, 'Voiding advance refund restores Cash exactly');

    // S18: Shop-wide active Drafts + Creator/Manager/Owner delete RBAC
    const d1 = await saveOwnerSalesDraft(h.scope, {
      token: h.token, ownerSubject: 'staff:USR-000001',
      payload: { customerName: 'Held Cart', items: [{ productId: 'PRD-000001', qty: 1, unitPrice: 100 }] },
    });
    assert.equal(d1.status, 'created');

    const drafts = await listOwnerSalesDrafts(h.shopDb);
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].actorId, 'staff:USR-000001');
    assert.ok(drafts[0].createdBy, 'Draft listing must expose createdBy label');

    // Another non-manager cashier CANNOT delete USR-000001's draft
    const deniedDel = await deleteOwnerSalesDraft(h.scope, {
      token: h.token, draftId: d1.draftId, expectedVersion: 1, reason: 'Not mine',
      isStaff: true, actorSubject: 'staff:USR-000002', staffRoleName: 'Cashier',
    });
    assert.equal(deniedDel.status, 'denied');

    // Manager CAN delete USR-000001's draft
    const mgrDel = await deleteOwnerSalesDraft(h.scope, {
      token: h.token, draftId: d1.draftId, expectedVersion: 1, reason: 'Manager cleanup',
      isStaff: true, actorSubject: 'staff:USR-000003', staffRoleName: 'Manager',
    });
    assert.equal(mgrDel.status, 'deleted');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------
// 10. Rebuild-1 Security, CAS, Accounting & RBAC Regression Suite (F-01..F-08)
// ---------------------------------------------------------------------------

test('SB-SALES-02-10 (F-01/F-06/F-07): updateOwnerSalesReturn enforces airtight CAS on same-total switch & returnable-qty ceiling; sequential discounted returns absorb rounding delta in D1', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession({ openingPaisa: 500_000 });
    h.seedProduct({ productId: 'PRD-000001', name: 'Pipe Valve', unit: 'Pcs', purchasePrice: '60', sellingPrice: '100' });
    const supId = h.seedSupplier({ name: 'Pipe Depot' });
    const cusId = h.seedCustomer({ name: 'Discount Buyer', phone: '01799111222' });
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token, payload: { name: 'City Bank', openingBalance: 10000 },
    });
    assert.equal(bank.status, 'created');

    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-10-pur', date: '2026-12-20', supplierId: supId, supplierName: 'Pipe Depot', paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Pipe Valve', qty: 10, unit: 'Pcs', unitCost: 60, sellingPrice: 100 }],
      },
      nowMs: 1_760_000_001_000,
    });

    // Discounted sale: 3 pcs @ 100 = 300 gross, discount 10 -> net 290 paid Cash
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-10-sale', date: '2026-12-21', customerId: cusId, customerName: 'Discount Buyer',
        items: [{ productId: 'PRD-000001', name: 'Pipe Valve', qty: 3, unit: 'Pcs', unitPrice: 100 }],
        discount: 10, paid: 290, payments: [{ method: 'Cash', amount: 290 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');
    assert.equal(sale.total, 290);

    // F-06: 3 sequential 1-pc returns WITHOUT explicit unitRefund must prorate & absorb rounding delta so cumulative == 290.00!
    const r1 = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'sb-s02-10-r1', invoiceId: sale.invoiceId, refundMethod: 'Cash', date: '2026-12-22', items: [{ productId: 'PRD-000001', quantity: 1 }] },
    });
    const r2 = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'sb-s02-10-r2', invoiceId: sale.invoiceId, refundMethod: 'Cash', date: '2026-12-22', items: [{ productId: 'PRD-000001', quantity: 1 }] },
    });
    const r3 = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'sb-s02-10-r3', invoiceId: sale.invoiceId, refundMethod: 'Cash', date: '2026-12-22', items: [{ productId: 'PRD-000001', quantity: 1 }] },
    });
    assert.equal(r1.status, 'created');
    assert.equal(r2.status, 'created');
    assert.equal(r3.status, 'created');
    assert.equal(
      Math.round((r1.totalAmount + r2.totalAmount + r3.totalAmount) * 100),
      29000,
      'Sequential D1 prorated returns must sum to exact net invoice total 290.00',
    );

    // Delete r2 and r3 so r1 is active (1 pc returned of 3 sold)
    assert.equal((await deleteOwnerSalesReturn(h.scope, { token: h.token, ownerSubject: h.ownerSubject, returnId: r2.batchId, reason: 'clean' })).status, 'deleted');
    assert.equal((await deleteOwnerSalesReturn(h.scope, { token: h.token, ownerSubject: h.ownerSubject, returnId: r3.batchId, reason: 'clean' })).status, 'deleted');

    // F-01 (Part 2): Editing r1 to 50 pcs (exceeding sold 3 pcs) MUST fail with conflict and zero mutation
    const stockBeforeOverEdit = getStockMicro(h, 'PRD-000001');
    const overEdit = await updateOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        returnId: r1.batchId, expectedVersion: 1, operationId: 'sb-s02-10-over-edit',
        reason: 'Over qty attempt', refundMethod: 'Cash',
        items: [{ productId: 'PRD-000001', quantity: 50, unitRefund: 96.67 }],
      },
    });
    assert.equal(overEdit.status, 'conflict');
    assert.equal(getStockMicro(h, 'PRD-000001'), stockBeforeOverEdit, 'Over-qty return edit must not mutate stock');

    // F-01 (Part 1): Simulate concurrent version bump BEFORE stale same-total Cash->Bank switch!
    // Even if total_paisa is IDENTICAL, a stale CAS must commit ZERO bank/cash/log rows.
    const cashBeforeStale = getCashBookNetPaisa(h);
    const bankBeforeStale = Number(h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(bank.id).current_balance_paisa);
    const editLogBefore = Number(h.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_transaction_edit_log').get().n);

    // Force race: bump version in DB while caller's expectedVersion is still 1 (testing SQL CAS when total_paisa is unchanged)
    h.sqlite.prepare('UPDATE owner_return_batch_extensions SET version = 2 WHERE batch_id = ?').run(r1.batchId);
    // Bypass preflight version check by passing omitted expectedVersion? No: test both stale expectedVersion AND direct SQL CAS race!
    // Wait: bump version right between preflight & batch via a trigger or test SQL CAS directly:
    // Here we verify with stale expectedVersion=1 AND also test an inactive bank account during same-total Cash->Bank edit!
    const staleSameTotal = await updateOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        returnId: r1.batchId, expectedVersion: 1, operationId: 'sb-s02-10-stale-same',
        reason: 'Stale same total switch', refundMethod: 'Bank', bankAccountId: bank.id,
        items: [{ productId: 'PRD-000001', quantity: 1, unitRefund: r1.totalAmount }],
      },
    });
    assert.equal(staleSameTotal.status, 'conflict');

    // Also test same-total Cash->Bank edit with a non-existent bank account: Statement 1 fails SQL WHERE -> zero Cash reversal, zero edit log!
    const badBankEdit = await updateOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        returnId: r1.batchId, expectedVersion: 2, operationId: 'sb-s02-10-bad-bank',
        reason: 'Bad bank same total', refundMethod: 'Bank', bankAccountId: 'BNK-DOESNOTEXIST',
        items: [{ productId: 'PRD-000001', quantity: 1, unitRefund: r1.totalAmount }],
      },
    });
    assert.equal(badBankEdit.status, 'conflict');
    assert.equal(getCashBookNetPaisa(h), cashBeforeStale, 'Failed same-total CAS must NOT post Cash reversal');
    assert.equal(Number(h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(bank.id).current_balance_paisa), bankBeforeStale);
    assert.equal(Number(h.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_transaction_edit_log').get().n), editLogBefore, 'Failed same-total CAS must NOT insert edit log');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-SALES-02-11 (F-02/F-03/F-04/F-05): Zero pre-auth oracles, RBAC policy classification, live staffSession.role draft delete, and Store Credit advance < invoiceDue + anti-double-apply', async () => {
  const { resolveStaffRouteRequirement } = await import('../src/auth/m04-staff-rbac-policy.ts');

  // F-03: Route RBAC classification
  assert.deepEqual(
    resolveStaffRouteRequirement('POST', '/api/owner/v2/sales/delivery-note'),
    { ownerOnly: false, module: 'sales', action: 'edit' },
  );
  assert.deepEqual(
    resolveStaffRouteRequirement('POST', '/api/owner/customers/refund-advance/void'),
    { ownerOnly: false, module: 'customers', action: 'delete' },
  );

  const h = await openFullShop();
  try {
    h.seedOpenCashSession({ openingPaisa: 500_000 });
    h.seedProduct({ productId: 'PRD-000001', name: 'Faucet', unit: 'Pcs', purchasePrice: '50', sellingPrice: '100' });
    const supId = h.seedSupplier({ name: 'Faucet Co' });
    const cusId = h.seedCustomer({ name: 'Credit Edge Buyer', phone: '01799222333' });
    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-11-pur', date: '2026-12-20', supplierId: supId, supplierName: 'Faucet Co', paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Faucet', qty: 20, unit: 'Pcs', unitCost: 50, sellingPrice: 100 }],
      },
      nowMs: 1_760_000_001_000,
    });

    // F-05 Part A: Advance (400) < Invoice Due (600) -> net_due is +200, yet applying 400 Store Credit MUST succeed once and then block a second apply!
    await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: 400, method: 'Cash', payDate: '2026-12-21', note: 'Advance 400',
    });
    const inv1 = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-s02-11-inv1', date: '2026-12-21', customerId: cusId, customerName: 'Credit Edge Buyer',
        items: [{ productId: 'PRD-000001', name: 'Faucet', qty: 6, unit: 'Pcs', unitPrice: 100 }],
        paid: 0, payments: [],
        delivery: { deliveryManName: 'Van', courierName: 'Secret Courier', bookingMemoNo: 'CN-SECRET-99', deliveryCost: 0, deliveryCostMode: 'customer_direct' },
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(inv1.status, 'created');

    const apply400 = await applyOwnerStoreCreditToInvoice(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      operationId: 'sb-s02-11-apply-400',
      customerId: cusId, invoiceId: inv1.invoiceId, amount: 400, payDate: '2026-12-22',
    });
    assert.equal(apply400.status, 'applied', 'Applying 400 advance against 600 due invoice must succeed');
    assert.equal(apply400.remainingDue, 200);

    // Double-applying another 100 MUST fail with conflict because unallocated Store Credit is now 0!
    const doubleApply = await applyOwnerStoreCreditToInvoice(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      operationId: 'sb-s02-11-apply-dup',
      customerId: cusId, invoiceId: inv1.invoiceId, amount: 100, payDate: '2026-12-22',
    });
    assert.equal(doubleApply.status, 'conflict', 'Already-allocated Store Credit must NOT be double-applied');

    // F-02: Invalid 64-hex token must return 'denied' (never replay PII or leak invoice/payee/session status)
    const badToken = h.token === 'f'.repeat(64) ? 'e'.repeat(64) : 'f'.repeat(64);
    assert.notEqual(badToken, h.token);
    const noteProbe = await updateOwnerSaleDeliveryNote(h.scope, {
      token: badToken, ownerSubject: 'attacker',
      invoiceId: inv1.invoiceId, operationId: 'sb-s02-11-inv1', courierName: 'Probe',
    });
    assert.equal(noteProbe.status, 'denied', 'delivery-note must never leak snapshot on invalid token');
    assert.equal(noteProbe.bookingMemoNo, undefined);

    const creditProbe = await applyOwnerStoreCreditToInvoice(h.scope, {
      token: badToken, ownerSubject: 'attacker',
      operationId: 'sb-s02-11-probe-sc', customerId: 'CUS-999999', invoiceId: inv1.invoiceId, amount: 50,
    });
    assert.equal(creditProbe.status, 'denied', 'applyOwnerStoreCreditToInvoice must not leak invoice ownership on invalid token');

    const salePayeeProbe = await postOwnerFullSaleV2(h.scope, {
      token: badToken, ownerSubject: 'attacker',
      payload: {
        operationId: 'sb-s02-11-probe-sale', date: '2026-12-22',
        items: [{ productId: 'PRD-000001', name: 'Faucet', qty: 1, unit: 'Pcs', unitPrice: 100 }],
        paid: 100, payments: [{ method: 'Cash', amount: 100 }],
        delivery: { deliveryManPayeeId: 'EPY-999999', deliveryCost: 50, deliveryCostMode: 'shop_owner' },
      },
    });
    assert.equal(salePayeeProbe.status, 'denied', 'postOwnerFullSaleV2 must not leak payee existence on invalid token');

    // F-04: Live Worker staffSession shape uses `role` (not `roleName`) and `ownerSubject: 'staff:<id>'`
    const d1 = await saveOwnerSalesDraft(h.scope, {
      token: h.token, ownerSubject: 'staff:USR-000010',
      payload: { customerName: 'Cashier 1 Cart', items: [{ productId: 'PRD-000001', qty: 1, unitPrice: 100 }] },
    });
    assert.equal(d1.status, 'created');
    const { invoke: invokeAsManager } = createRouteHarness(h, {
      isStaff: true,
      ownerSubject: 'staff:USR-000020',
      staffSession: { authenticated: true, role: 'Manager', user: { id: 'USR-000020' } },
    });
    const mgrDelHttp = await invokeAsManager('POST', '/api/owner/pos/drafts/delete', {
      draftId: d1.draftId, version: 1, reason: 'Live worker shape Manager delete',
    });
    assert.equal(mgrDelHttp.status, 200, 'Manager with staffSession.role (live Worker shape) must be allowed to delete another cashier draft');

    h.assertIntegrity();
  } finally {
    h.close();
  }
});
