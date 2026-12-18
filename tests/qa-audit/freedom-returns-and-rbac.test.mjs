import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import { openOwnerCashSession } from '../../src/db/m03-owner-mvp-purchase.js';
import { addOwnerBankAccount, setOwnerBankAccountStatus } from '../../src/db/m03-owner-bank-cash.js';
import {
  postOwnerFullSaleV2,
  postOwnerFullPurchaseV2,
  deleteOwnerPurchaseV2,
  postOwnerSupplierPaymentV2,
} from '../../src/db/m03-owner-full-transactions-v2.js';
import {
  readOwnerCustomerInvoicesForReturn,
  completeOwnerReturnBatch,
  deleteOwnerSalesReturn,
} from '../../src/db/m03-owner-returns-edits.js';
import { readOwnerCustomerDetail } from '../../src/db/m03-owner-party-counter.js';
import { evaluateStaffRouteAccess } from '../../src/auth/m04-staff-rbac-policy.js';

const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0032_owner_import_and_purchase_drafts.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
];

async function openFullShop() {
  const h = await openRealOwnerShopDb();
  for (const file of EXTRA_MIGRATIONS) {
    h.sqlite.exec(readFileSync(file, 'utf8'));
  }
  return h;
}

const getStockMicro = (h, pid) =>
  Number(h.sqlite.prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?').get(pid)?.quantity_micro ?? 0);
const getBankBalancePaisa = (h, accId) =>
  Number(h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(accId)?.current_balance_paisa ?? 0);
const getCashBookNetPaisa = (h) =>
  Number(h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book').get()?.net ?? 0);

test('QA-FREE-01: Freedom-mode V2 Full-Due invoice return with caution prompt, partial returns, over-return guard & return deletion', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    const supId = h.seedSupplier();
    const cusId = h.seedCustomer({ name: 'Due Customer', phone: '01712340001' });
    const cs = await openOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      openingCash: '5000',
      notes: 'Freedom return session',
    });
    assert.equal(cs.status, 'started');
    h.seedCreditPurchase({ supplierId: supId, cashSequence: 1 }); // 10 bags

    // Full-due (unpaid) V2 sale of 5 bags @ 500 = 2500
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-free-due-sale',
        date: '2026-11-28',
        customerId: cusId,
        customerName: 'Due Customer',
        customerPhone: '01712340001',
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 5, unitPrice: 500 }],
        paid: 0,
      },
    });
    assert.equal(sale.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 5_000_000);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Current Due'], 2500);

    // Customer returnable invoices MUST include the V2 full-due invoice with INVOICE_FULL_DUE caution
    const invoices = await readOwnerCustomerInvoicesForReturn(h.shopDb, cusId);
    const v2Inv = invoices.find(i => i.invoiceId === sale.invoiceId);
    assert.ok(v2Inv, 'V2 full-due invoice must appear in readOwnerCustomerInvoicesForReturn');
    assert.equal(v2Inv.due, 2500);
    assert.equal(v2Inv.paid, 0);
    assert.ok(v2Inv.cautions.some(c => c.code === 'INVOICE_FULL_DUE'), 'Must flag INVOICE_FULL_DUE caution');
    assert.equal(v2Inv.items[0].returnableQty, 5);

    // 1. With requireCautionConfirmation=true and NO confirmCaution -> returns caution-required & writes nothing
    const caution = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        items: [{ productId: 'PRD-000001', qty: 2, unitRefund: 500 }],
        refundMethod: 'Store Credit',
        requireCautionConfirmation: true,
        reason: 'Damaged 2 bags',
        date: '2026-11-28',
      },
    });
    assert.equal(caution.status, 'caution-required');
    assert.ok(caution.cautions.some(c => c.code === 'INVOICE_FULL_DUE'));
    assert.equal(getStockMicro(h, 'PRD-000001'), 5_000_000);

    // 2. Confirm caution -> freedom mode allows Store Credit return of 2 bags (1000)
    const ret1 = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        items: [{ productId: 'PRD-000001', qty: 2, unitRefund: 500 }],
        refundMethod: 'Store Credit',
        requireCautionConfirmation: true,
        confirmCaution: true,
        reason: 'Damaged 2 bags confirmed',
        date: '2026-11-28',
      },
    });
    assert.equal(ret1.status, 'created');
    assert.ok(ret1.cautions.some(c => c.code === 'INVOICE_FULL_DUE'));
    assert.equal(getStockMicro(h, 'PRD-000001'), 7_000_000);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Current Due'], 1500);

    // 3. Freedom mode ALSO allows Cash refund of 1 more bag (500) on the same full-due invoice
    const ret2 = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        items: [{ productId: 'PRD-000001', qty: 1, unitRefund: 500 }],
        refundMethod: 'Cash',
        reason: 'Cash refund on full-due invoice',
        date: '2026-11-28',
      },
    });
    assert.equal(ret2.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 8_000_000);
    assert.equal(getCashBookNetPaisa(h), -50000);

    // 4. Attempting to return 3 more bags (only 2 returnable left!) MUST be blocked with conflict
    const overRet = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        items: [{ productId: 'PRD-000001', qty: 3, unitRefund: 500 }],
        refundMethod: 'Cash',
        reason: 'Exceed returnable qty',
        date: '2026-11-28',
      },
    });
    assert.equal(overRet.status, 'conflict');

    // 5. Delete ret1 (Store Credit) -> stock 6, customer due back to 2500
    const del1 = await deleteOwnerSalesReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: ret1.batchId,
      reason: 'Undo return 1',
    });
    assert.equal(del1.status, 'deleted');
    assert.equal(getStockMicro(h, 'PRD-000001'), 6_000_000);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Current Due'], 2500);

    h.assertIntegrity();
  } finally { h.close(); }
});

test('QA-FREE-02: Multiple invoices returned at once (split-payment + full-due) in one atomic batch, plus full batch deletion', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    h.seedProduct({ productId: 'PRD-000002', name: 'Rod 12mm', unit: 'Kg' });
    const supId = h.seedSupplier();
    const cusId = h.seedCustomer({ name: 'Multi Inv Buyer', phone: '01712340002' });
    await openOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      openingCash: '5000',
      notes: 'Multi invoice session',
    });
    h.seedCreditPurchase({ supplierId: supId, cashSequence: 1 }); // 10 PRD-1
    h.seedCreditPurchase({
      supplierId: supId,
      cashSequence: 1,
      items: [{ productId: 'PRD-000002', productName: 'Rod 12mm', unit: 'Kg', qtyMicro: 10_000_000, unitPricePaisa: 8000, sellPricePaisa: 10000, unitRevision: 0 }],
    });
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'bKash Biz', bankName: 'bKash', accountType: 'MFS', openingBalance: '2000' },
    });

    // Invoice A: Split payment (Cash 1000 + bKash 500 = 1500 paid, 800 due), 4 PRD-1 @ 500 + 3 PRD-2 @ 100 = 2300
    const invA = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-free-multi-a',
        date: '2026-11-28',
        customerId: cusId,
        customerName: 'Multi Inv Buyer',
        items: [
          { productId: 'PRD-000001', name: 'Cement 50kg', qty: 4, unitPrice: 500 },
          { productId: 'PRD-000002', name: 'Rod 12mm', qty: 3, unitPrice: 100 },
        ],
        paid: 1500,
        payments: [
          { method: 'Cash', amount: 1000 },
          { method: 'bKash', bankAccountId: bank.id, amount: 500 },
        ],
      },
    });
    // Invoice B: Full due (0 paid, 2500 due), 5 PRD-1 @ 500 = 2500
    const invB = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-free-multi-b',
        date: '2026-11-28',
        customerId: cusId,
        customerName: 'Multi Inv Buyer',
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 5, unitPrice: 500 }],
        paid: 0,
      },
    });
    assert.equal(invA.status, 'created');
    assert.equal(invB.status, 'created');
    // Stock now: PRD-1 = 10 - 4 - 5 = 1; PRD-2 = 10 - 3 = 7. Customer due = 800 + 2500 = 3300.
    assert.equal(getStockMicro(h, 'PRD-000001'), 1_000_000);
    assert.equal(getStockMicro(h, 'PRD-000002'), 7_000_000);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Current Due'], 3300);

    // Return BOTH Invoice A (2 PRD-1 + 1 PRD-2 = 1100) and Invoice B (3 PRD-1 = 1500) in ONE batch (Total = 2600)
    const multiRet = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        customerId: cusId,
        invoices: [
          {
            invoiceId: invA.invoiceId,
            items: [
              { productId: 'PRD-000001', qty: 2, unitRefund: 500 },
              { productId: 'PRD-000002', qty: 1, unitRefund: 100 },
            ],
          },
          {
            invoiceId: invB.invoiceId,
            items: [
              { productId: 'PRD-000001', qty: 3, unitRefund: 500 },
            ],
          },
        ],
        refundMethod: 'Store Credit',
        reason: 'Combined multi-invoice return',
        date: '2026-11-28',
      },
    });
    assert.equal(multiRet.status, 'created');
    assert.equal(multiRet.totalAmount, 2600);
    assert.ok(multiRet.cautions.some(c => c.code === 'INVOICE_FULL_DUE' && c.invoiceId === invB.invoiceId));
    assert.ok(multiRet.cautions.some(c => c.code === 'INVOICE_PARTIAL_DUE' && c.invoiceId === invA.invoiceId));
    assert.ok(multiRet.cautions.some(c => c.code === 'INVOICE_SPLIT_PAYMENT' && c.invoiceId === invA.invoiceId));

    // Stock: PRD-1 = 1 + 2 + 3 = 6; PRD-2 = 7 + 1 = 8. Customer due: 3300 - 2600 = 700.
    assert.equal(getStockMicro(h, 'PRD-000001'), 6_000_000);
    assert.equal(getStockMicro(h, 'PRD-000002'), 8_000_000);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Current Due'], 700);

    // Delete the multi-invoice return batch -> MUST reverse ALL aggregated stock (PRD-1: 6->1, PRD-2: 8->7) and due (700->3300)!
    const delMulti = await deleteOwnerSalesReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: multiRet.batchId,
      reason: 'Undo multi-invoice return',
    });
    assert.equal(delMulti.status, 'deleted');
    assert.equal(getStockMicro(h, 'PRD-000001'), 1_000_000);
    assert.equal(getStockMicro(h, 'PRD-000002'), 7_000_000);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Current Due'], 3300);

    h.assertIntegrity();
  } finally { h.close(); }
});

test('QA-FREE-03: Strict refundMethod validation rejects unknown methods (no silent coercion to Cash)', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    const supId = h.seedSupplier();
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs });
    const sale = h.seedCashSale({ cashSequence: cs, lotSequence: 1, qtyMicro: 2_000_000, unitPricePaisa: 52000 });

    const bad = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        items: [{ productId: 'PRD-000001', qty: 1, unitRefund: 520 }],
        refundMethod: 'CryptoWallet',
        reason: 'Invalid refund method',
        date: '2026-11-28',
      },
    });
    assert.equal(bad.status, 'invalid');
  } finally { h.close(); }
});

test('QA-FREE-04: Deep V2 fixes — same-product multi-line FIFO COGS, inactive bankAccountId rejection, and bank reversal by label on purchase delete', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag', purchasePrice: '450', sellingPrice: '520' });
    const supId = h.seedSupplier();
    const cs = h.seedOpenCashSession();
    // Lot 1: 2 bags @ 400; Lot 2: 5 bags @ 500
    h.seedCreditPurchase({
      supplierId: supId,
      cashSequence: cs,
      date: '2026-11-01',
      items: [{ productId: 'PRD-000001', productName: 'Cement', unit: 'Bag', qtyMicro: 2_000_000, unitPricePaisa: 40000, sellPricePaisa: 52000, unitRevision: 0 }],
    });
    h.seedCreditPurchase({
      supplierId: supId,
      cashSequence: cs,
      date: '2026-11-10',
      items: [{ productId: 'PRD-000001', productName: 'Cement', unit: 'Bag', qtyMicro: 5_000_000, unitPricePaisa: 50000, sellPricePaisa: 52000, unitRevision: 0 }],
    });

    // 1. Same product on 2 lines (2 bags + 2 bags = 4 bags): true FIFO COGS = 2*400 + 2*500 = 1800 (NOT 2*400 + 2*400 = 1600!)
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-deep-same-prod-fifo',
        date: '2026-11-28',
        items: [
          { productId: 'PRD-000001', name: 'Cement', qty: 2, unitPrice: 520 },
          { productId: 'PRD-000001', name: 'Cement', qty: 2, unitPrice: 520 },
        ],
        paid: 0,
      },
    });
    assert.equal(sale.status, 'created');
    assert.equal(sale.cogs, 1800, `Expected sequential FIFO COGS 1800 across duplicate product lines, got ${sale.cogs}`);

    // 2. Inactive bankAccountId explicitly passed to V2 Sale/Purchase/SupplierPay MUST fail with conflict (not silently drop bank entry)
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Closed Bank', bankName: 'City', accountType: 'Bank', openingBalance: '5000' },
    });
    await setOwnerBankAccountStatus(h.scope, { token: h.token, bankAccountId: bank.id, status: 'Inactive' });

    const badBankSale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-deep-inactive-bank-sale',
        date: '2026-11-28',
        items: [{ productId: 'PRD-000001', name: 'Cement', qty: 1, unitPrice: 520 }],
        paid: 520,
        payments: [{ method: 'Bank', bankAccountId: bank.id, amount: 520 }],
      },
    });
    assert.equal(badBankSale.status, 'conflict');

    const badBankPur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-deep-inactive-bank-pur',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement', qty: 1, unitCost: 400 }],
        paid: 400,
        payments: [{ method: 'Bank', bankAccountId: bank.id, amount: 400 }],
      },
    });
    assert.equal(badBankPur.status, 'conflict');

    const badBankSupPay = await postOwnerSupplierPaymentV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-deep-inactive-bank-spay',
        supplierId: supId,
        date: '2026-11-28',
        amount: 200,
        payments: [{ method: 'Bank', bankAccountId: bank.id, amount: 200 }],
      },
    });
    assert.equal(badBankSupPay.status, 'conflict');

    // 3. Active bank paid via accountName (no bankAccountId) on V2 Purchase -> deleteOwnerPurchaseV2 MUST reverse bank balance!
    const activeBank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Nagad Biz', bankName: 'Nagad', accountType: 'MFS', openingBalance: '3000' },
    });
    const labelPur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-deep-label-pur',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement', qty: 2, unitCost: 400 }],
        paid: 800,
        payments: [{ method: 'Nagad Biz', amount: 800 }],
      },
    });
    assert.equal(labelPur.status, 'created');
    assert.equal(getBankBalancePaisa(h, activeBank.id), 220000);

    const delLabelPur = await deleteOwnerPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: labelPur.purchaseId,
      reason: 'Reverse label-paid purchase',
    });
    assert.equal(delLabelPur.status, 'deleted');
    assert.equal(getBankBalancePaisa(h, activeBank.id), 300000, 'deleteOwnerPurchaseV2 failed to reverse bank balance for label-resolved payment');

    h.assertIntegrity();
  } finally { h.close(); }
});

test('QA-FREE-05: Owner can explicitly restrict Cashier returns/delete permissions in Settings without alias leakage from pos:add', () => {
  const cashierRestricted = {
    authenticated: true,
    role: 'Cashier',
    permissions: {
      pos: { view: true, add: true, edit: false, delete: false },
      returns: { view: true, add: false, edit: false, delete: false },
    },
  };

  // Cashier CAN create POS sales and view returns
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/v2/sales', cashierRestricted).allowed, true);
  assert.equal(evaluateStaffRouteAccess('GET', '/api/owner/returns/history', cashierRestricted).allowed, true);

  // Cashier MUST be denied creating/editing/deleting returns because Owner explicitly set returns.add=false & returns.delete=false!
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/returns/batch', cashierRestricted).allowed, false,
    'Explicit returns.add=false must NOT be bypassed by pos.add=true alias!');
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/returns/delete', cashierRestricted).allowed, false);
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/delete-engine/delete', cashierRestricted).allowed, false);

  // When Owner enables returns.add=true (keeping delete=false), Cashier can create returns but still cannot delete them
  const cashierCanReturn = {
    authenticated: true,
    role: 'Cashier',
    permissions: {
      pos: { view: true, add: true, edit: false, delete: false },
      returns: { view: true, add: true, edit: false, delete: false },
    },
  };
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/returns/batch', cashierCanReturn).allowed, true);
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/returns/delete', cashierCanReturn).allowed, false);

  // Owner / Administrator always has full freedom
  const adminSession = { authenticated: true, role: 'Administrator', permissions: { all: true } };
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/returns/batch', adminSession).allowed, true);
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/returns/delete', adminSession).allowed, true);
});
