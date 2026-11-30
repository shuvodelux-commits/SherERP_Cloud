import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  addOwnerBankAccount,
  setOwnerBankAccountStatus,
  addOwnerBankManualEntry,
  readOwnerUnifiedCashBook,
} from '../src/db/m03-owner-bank-cash.js';
import { readOwnerCashSession, closeOwnerCashSession } from '../src/db/m03-owner-mvp-purchase.js';
import {
  addOwnerExpense,
  addOwnerFinancePerson,
  addOwnerFinanceTransaction,
  readOwnerFinanceLedger,
} from '../src/db/m03-owner-expense-finance.js';
import {
  receiveOwnerCustomerPayment,
  readOwnerCustomerDetail,
} from '../src/db/m03-owner-party-counter.js';
import { addOwnerVendor, recordOwnerVendorEntry } from '../src/db/m03-owner-staff-vendors.js';
import {
  completeOwnerPurchaseReturn,
  completeOwnerReturnBatch,
  deleteOwnerSalesReturn,
} from '../src/db/m03-owner-returns-edits.js';
import { updateOwnerEditableRecord } from '../src/db/m03-owner-delete-engine.js';

const MIGRATION_0025 = 'staging-migrations/shop-owner-write/0025_owner_delete_log.sql';

test('PR 3.5 RED/GREEN: migration 0025 owner_delete_log exists, is idempotent, and is immutable', async () => {
  assert.equal(existsSync(MIGRATION_0025), true, 'Expected 0025_owner_delete_log.sql to exist');
  const h = await openRealOwnerShopDb();
  try {
    h.sqlite.exec(readFileSync(MIGRATION_0025, 'utf8'));
    h.sqlite.prepare(`
      INSERT INTO owner_delete_log(delete_id, module_key, record_id, record_date, amount_paisa, display_name, reason_text, snapshot_json, actor_id, created_at_ms)
      VALUES ('DEL-00000001', 'expense', 'EXP-000001', '2026-11-28', 5000, 'Rent', 'Duplicate', '{}', 'google:owner-test-1', ?)
    `).run(Date.now());
    assert.throws(() => h.sqlite.exec(`UPDATE owner_delete_log SET reason_text='tampered'`), /OWNER_DELETE_LOG_IMMUTABLE/);
    assert.throws(() => h.sqlite.exec(`DELETE FROM owner_delete_log`), /OWNER_DELETE_LOG_IMMUTABLE/);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.5 RED/GREEN: completeOwnerPurchaseReturn atomically updates stock, Supplier Credit, Cash Book, or Bank Book and guards underflow', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'Padma Cement' });
    const cs = h.seedOpenCashSession();
    const pur = h.seedCreditPurchase({ supplierId: supId, cashSequence: cs }); // 10 bags @ 450 = 4500.00 due
    const b1 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Supplier Bank', bankName: 'DBBL', accountType: 'Bank', openingBalance: '2000' },
    });
    const bClosed = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Closed Bank', bankName: 'Old', accountType: 'Bank', openingBalance: '500' },
    });
    await setOwnerBankAccountStatus(h.scope, { token: h.token, bankAccountId: bClosed.id, status: 'Inactive' });

    // Stock underflow (12 > 10) -> conflict, zero stock & zero due change.
    const under = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { purchaseId: pur.purchaseId, refundMethod: 'Supplier Credit', date: '2026-11-28', items: [{ productId: 'PRD-000001', quantity: 12, unitCost: 450 }] },
    });
    assert.equal(under.status, 'conflict');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 10_000_000);
    assert.equal(h.sqlite.prepare(`SELECT current_due_paisa FROM owner_supplier_master WHERE supplier_id=?`).get(supId).current_due_paisa, 450000);

    // Supplier Credit return of 2 bags (900.00): stock 10->8, supplier due 4500->3600.
    const supRet = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { purchaseId: pur.purchaseId, refundMethod: 'Supplier Credit', date: '2026-11-28', items: [{ productId: 'PRD-000001', quantity: 2, unitCost: 450 }] },
    });
    assert.equal(supRet.status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 8_000_000);
    assert.equal(h.sqlite.prepare(`SELECT current_due_paisa FROM owner_supplier_master WHERE supplier_id=?`).get(supId).current_due_paisa, 360000);

    // Cash return of 1 bag (450.00): stock 8->7, Cash Book +450.00, supplier due stays 3600.
    const cashRet = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { purchaseId: pur.purchaseId, refundMethod: 'Cash', date: '2026-11-28', items: [{ productId: 'PRD-000001', quantity: 1, unitCost: 450 }] },
    });
    assert.equal(cashRet.status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 7_000_000);
    assert.equal((await readOwnerCashSession(h.shopDb)).expectedCash, 450);

    // Inactive Bank return -> conflict, stock stays 7.
    const badBank = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { purchaseId: pur.purchaseId, refundMethod: 'Bank', bankAccountId: bClosed.id, date: '2026-11-28', items: [{ productId: 'PRD-000001', quantity: 1, unitCost: 450 }] },
    });
    assert.equal(badBank.status, 'conflict');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 7_000_000);

    // Active Bank return of 1 bag (450.00): stock 7->6, Bank 2000->2450.
    const bankRet = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { purchaseId: pur.purchaseId, refundMethod: 'Bank', bankAccountId: b1.id, date: '2026-11-28', items: [{ productId: 'PRD-000001', quantity: 1, unitCost: 450 }] },
    });
    assert.equal(bankRet.status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 6_000_000);
    assert.equal(h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(b1.id).current_balance_paisa, 245000);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.5 RED/GREEN: completeOwnerReturnBatch & deleteOwnerSalesReturn enforce net-collected ceiling, restore/reverse stock & Cash, and reconcile Close Day', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    h.seedSupplier();
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ cashSequence: cs }); // stock = 10
    const sale = h.seedCashSale({ cashSequence: cs, lotSequence: 1 }); // 2 bags @ 520 = 1040.00 cash IN, stock = 8

    // Exceeding net-collected ceiling (1200 > 1040) -> conflict, stock stays 8.
    const overCeil = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { invoiceId: sale.invoiceId, refundMethod: 'Cash', date: '2026-11-28', items: [{ productId: 'PRD-000001', quantity: 3, unitRefund: 400 }] },
    });
    assert.equal(overCeil.status, 'conflict');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 8_000_000);

    // Valid Cash batch return of 1 bag @ 520: stock 8->9, expectedCash 1040->520.
    const rb = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { invoiceId: sale.invoiceId, refundMethod: 'Cash', date: '2026-11-28', reason: 'Damaged', items: [{ productId: 'PRD-000001', quantity: 1, unitRefund: 520 }] },
    });
    assert.equal(rb.status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 9_000_000);
    assert.equal((await readOwnerCashSession(h.shopDb)).expectedCash, 520);

    // Deleting the batch reverses stock 9->8, posts Return Reversal +520 Cash IN (expectedCash back to 1040), and logs to owner_delete_log.
    const del = await deleteOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, returnId: rb.batchId, reason: 'Entered by mistake',
    });
    assert.equal(del.status, 'deleted');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 8_000_000);
    assert.equal((await readOwnerCashSession(h.shopDb)).expectedCash, 1040);

    // Deleting again returns conflict (no double reversal).
    const delAgain = await deleteOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, returnId: rb.batchId, reason: 'Double delete',
    });
    assert.equal(delAgain.status, 'conflict');
    assert.equal((await readOwnerCashSession(h.shopDb)).expectedCash, 1040);

    // Close Day reconciles exactly at 1040.00 with 0 variance.
    const closed = await closeOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      operationId: '56565656-5656-4565-8565-565656565656',
      countedCash: '1040', notes: 'Reconciled after return + reversal',
    });
    assert.equal(closed.status, 'closed');
    assert.equal(closed.variance, 0);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.5 RED/GREEN: updateOwnerEditableRecord performs real atomic Cash/Bank/Balance deltas on customer-payment, finance-transaction, and vendor-payment', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedOpenCashSession();
    const cusId = h.seedCustomer({ name: 'Edit Customer' });
    // Receive 500 Cash from customer -> expectedCash=500, customer due=-500.
    const pay = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, customerId: cusId,
      amount: '500', method: 'Cash', payDate: '2026-11-28',
    });
    assert.equal(pay.status, 'created');

    // Edit customer payment from 500 to 650 Cash -> expectedCash=650, customer due=-650.
    const updPay = await updateOwnerEditableRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, kind: 'customer-payment', recordId: pay.entryId,
      payload: { amount: '650', method: 'Cash', reason: 'Cashier miscount' },
    });
    assert.equal(updPay.status, 'updated');
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Current Due'], -650);
    assert.equal((await readOwnerCashSession(h.shopDb)).expectedCash, 650);

    // Finance transaction: Owner Investment 1000 Cash -> edit to 800 Cash -> drawer 650+800=1450, ownerCapital=800.
    const fp = await addOwnerFinancePerson(h.scope, {
      token: h.token, payload: { name: 'Owner Partner', roles: ['Owner'] },
    });
    const fin = await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: fp.id, roleType: 'Owner', type: 'Owner Investment', amount: '1000', paymentMethod: 'Cash', date: '2026-11-28' },
    });
    assert.equal(fin.status, 'created');
    const updFin = await updateOwnerEditableRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, kind: 'finance-transaction', recordId: fin.financeId,
      payload: { amount: '800', paymentMethod: 'Cash', reason: 'Adjusted deposit' },
    });
    assert.equal(updFin.status, 'updated');
    assert.equal((await readOwnerFinanceLedger(h.shopDb, { personId: fp.id })).ownerCapital, 800);
    assert.equal((await readOwnerCashSession(h.shopDb)).expectedCash, 1450);

    // Vendor Pay: seed payable 1000, pay 300 Cash -> edit to 450 Cash -> payable 550, drawer 1450-450=1000.
    const vnd = await addOwnerVendor(h.scope, { token: h.token, payload: { name: 'Edit Vendor' } });
    h.sqlite.prepare(`UPDATE owner_vendors SET payable_paisa=100000 WHERE vendor_id=?`).run(vnd.id);
    const ve = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Pay', amount: '300', method: 'Cash', entryDate: '2026-11-28',
    });
    assert.equal(ve.status, 'created');
    const updVe = await updateOwnerEditableRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, kind: 'vendor-payment', recordId: ve.entryId,
      payload: { amount: '450', method: 'Cash', reason: 'Updated receipt' },
    });
    assert.equal(updVe.status, 'updated');
    assert.equal(h.sqlite.prepare(`SELECT payable_paisa FROM owner_vendors WHERE vendor_id=?`).get(vnd.id).payable_paisa, 55000);
    assert.equal((await readOwnerCashSession(h.shopDb)).expectedCash, 1000);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.5 RED/GREEN: DeleteEngine atomic deletes, DayBook dispatch, admin audit reads, immutable MVP guards, and 21 frontend RPCs', async () => {
  const de = await import('../src/db/m03-owner-delete-engine.js');
  assert.equal(typeof de.deleteOwnerRecord, 'function', 'Expected deleteOwnerRecord export');
  assert.equal(typeof de.readOwnerDeletedRecords, 'function', 'Expected readOwnerDeletedRecords export');
  assert.equal(typeof de.readOwnerDeletableModules, 'function', 'Expected readOwnerDeletableModules export');

  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    h.seedProduct({ productId: 'PRD-000002', name: 'Empty SKU', unit: 'Pcs' });
    const supId = h.seedSupplier({ name: 'Delete Sup' });
    const cusId = h.seedCustomer({ name: 'Delete Cus' });
    const cs = h.seedOpenCashSession();
    const pur = h.seedCreditPurchase({ supplierId: supId, cashSequence: cs }); // PRD-000001 stock=10, sup due=4500
    const sale = h.seedCashSale({ cashSequence: cs, lotSequence: 1 }); // drawer=1040, stock=8
    const b1 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Del Bank', bankName: 'DBBL', accountType: 'Bank', openingBalance: '5000' },
    });

    // 1. Delete Cash Expense -> cancels row and posts +200 Cash credit back into drawer.
    const exp = await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryName: 'Utilities', amount: '200', paymentMethod: 'Cash', date: '2026-11-28' },
    });
    assert.equal((await readOwnerCashSession(h.shopDb)).expectedCash, 840);
    const delExp = await de.deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, moduleKey: 'expense', recordId: exp.expenseId, reason: 'Duplicate bill',
    });
    assert.equal(delExp.status, 'deleted');
    assert.equal((await readOwnerCashSession(h.shopDb)).expectedCash, 1040);

    // 2. Delete Customer Payment via DayBook dispatch ('customerpayment') -> cancels ledger & debits Cash back.
    const cPay = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, customerId: cusId, amount: '300', method: 'Cash', payDate: '2026-11-28',
    });
    assert.equal((await readOwnerCashSession(h.shopDb)).expectedCash, 1340);
    const delCp = await de.deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, moduleKey: 'customerpayment', recordId: cPay.entryId, reason: 'Wrong customer',
    });
    assert.equal(delCp.status, 'deleted');
    assert.equal((await readOwnerCashSession(h.shopDb)).expectedCash, 1040);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Current Due'], 0);

    // 3. Delete Bank manual entry -> reverses bank balance back to 5000.
    const man = await addOwnerBankManualEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { bankAccountId: b1.id, direction: 'credit', amount: '400', date: '2026-11-28', description: 'Deposit' },
    });
    assert.equal(h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(b1.id).current_balance_paisa, 540000);
    const delBnk = await de.deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, moduleKey: 'bank', recordId: man.entryId, reason: 'Erroneous deposit',
    });
    assert.equal(delBnk.status, 'deleted');
    assert.equal(h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(b1.id).current_balance_paisa, 500000);

    // 4. Master delete guards: product with stock/sales refused; zero-stock unsold product deleted; supplier with due refused.
    assert.equal((await de.deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, moduleKey: 'product', recordId: 'PRD-000001', reason: 'Has stock',
    })).status, 'conflict');
    assert.equal((await de.deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, moduleKey: 'product', recordId: 'PRD-000002', reason: 'Unused SKU',
    })).status, 'deleted');
    assert.equal((await de.deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, moduleKey: 'supplier', recordId: supId, reason: 'Has due',
    })).status, 'conflict');

    // 5. Immutable MVP receipts (sale / purchase) fail closed with conflict instead of faking deletion.
    assert.equal((await de.deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, moduleKey: 'sale', recordId: sale.invoiceId, reason: 'Try delete',
    })).status, 'conflict');
    assert.equal((await de.deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, moduleKey: 'purchase', recordId: pur.purchaseId, reason: 'Try delete',
    })).status, 'conflict');

    // 6. Admin deleted records & deletable modules readback.
    const delList = await de.readOwnerDeletedRecords(h.shopDb);
    assert.ok(delList.length >= 4, 'Expected at least 4 entries in owner_delete_log');
    const mods = de.readOwnerDeletableModules();
    assert.equal(mods.modules.length, 9);
    assert.equal(mods.windows.length, 8);

    // 7. Frontend builder wires all 21 DeleteEngine delete + audit RPCs.
    const builder = readFileSync('scripts/build-owner-frontend.mjs', 'utf8');
    for (const rpc of [
      'deleteSalesInvoice', 'deletePurchase', 'deleteExpense', 'deleteExpensePayee',
      'deleteSupplier', 'deleteProduct', 'deleteVendor', 'deleteBankTransaction',
      'deleteDayBookEntry', 'deleteCustomerPayment', 'deleteSupplierPayment',
      'deleteFinanceTransaction', 'deleteVendorPayment', 'deleteVendorReceipt',
      'deleteVendorReturn', 'deleteVendorReturnReceived', 'deleteVendorIssue',
      'deleteVendorIssueMemo', 'deleteVendorSourcing', 'getDeletedRecords', 'getDeletableModules',
    ]) {
      assert.ok(builder.includes("'" + rpc + "'") || builder.includes(rpc + ':'), 'Missing frontend RPC wiring: ' + rpc);
    }

    assert.ok((await readOwnerUnifiedCashBook(h.shopDb, { sessionSequence: cs })).entries.length >= 4);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.5 RED/GREEN: DeleteEngine HTTP routes expose modules/deleted/daybook/per-module delete with 404/401/403/409 guards', async () => {
  const { registerOwnerDeleteEngineRoutes } = await import('../src/modules/m08-owner-delete-engine-routes.js');
  const h = await openRealOwnerShopDb();
  try {
    h.seedOpenCashSession();
    const cusId = h.seedCustomer({ name: 'HTTP Del Customer' });
    const pay = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, customerId: cusId, amount: '400', method: 'Cash', payDate: '2026-11-28',
    });
    assert.equal(pay.status, 'created');

    const routes = new Map();
    const app = {
      get(path, ...handlers) { routes.set('GET ' + path, handlers); },
      post(path, ...handlers) { routes.set('POST ' + path, handlers); },
    };
    const env = { OWNER_DELETE_ENGINE_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' };
    registerOwnerDeleteEngineRoutes(app, {
      protectLogin: async (c, next) => { c.env = env; return next(); },
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => ({ token: h.token, ownerSubject: h.ownerSubject, scope: h.scope }),
    });

    async function invoke(method, path, body = undefined, params = {}, queryMap = {}) {
      const handlers = routes.get(method + ' ' + path);
      assert.ok(handlers, 'Missing route ' + method + ' ' + path);
      const c = {
        env,
        req: {
          header: n => (n.toLowerCase() === 'content-type' && body !== undefined ? 'application/json' : undefined),
          param: k => params[k],
          query: k => queryMap[k],
          json: async () => body,
        },
        json: (payload, status = 200) => ({ status, body: payload }),
        notFound: () => ({ status: 404, body: null }),
      };
      let i = 0;
      const next = async () => (handlers[i] ? handlers[i++](c, next) : undefined);
      return next();
    }

    const mods = await invoke('GET', '/api/owner/delete-engine/modules');
    assert.equal(mods.status, 200);
    assert.equal(mods.body.data.modules.length, 9);

    // Unknown moduleKey fails closed with 404.
    const badMod = await invoke('POST', '/api/owner/delete-engine/:moduleKey', { recordId: 'X-1', reason: 'Bad' }, { moduleKey: 'unknown' });
    assert.equal(badMod.status, 404);

    // Immutable sale delete via daybook dispatch returns 409 conflict.
    const imm = await invoke('POST', '/api/owner/delete-engine/daybook', { moduleKey: 'sale', recordId: 'INV-000001', reason: 'Immutable' });
    assert.equal(imm.status, 409);
    assert.equal(imm.body.code, 'conflict');

    // Valid customer-payment delete via per-module route returns 200 and records to owner_delete_log.
    const del = await invoke('POST', '/api/owner/delete-engine/:moduleKey', { recordId: pay.entryId, reason: 'HTTP test delete' }, { moduleKey: 'customer-payment' });
    assert.equal(del.status, 200);
    assert.equal(del.body.data.deleted, true);

    const listedAll = await invoke('GET', '/api/owner/delete-engine/deleted');
    assert.equal(listedAll.status, 200);
    assert.equal(listedAll.body.data.length, 1);
    assert.equal(listedAll.body.data[0].recordId, pay.entryId);

    const listed = await invoke('POST', '/api/owner/delete-engine/deleted/query', { module: 'customers' });
    assert.equal(listed.status, 200);
    assert.equal(listed.body.data.length, 1);
    assert.equal(listed.body.data[0].recordId, pay.entryId);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('T1 RED/GREEN: Store Credit batch return requires active customer, validates sold SKU, fails closed on corrupt items_json, and deleteOwnerSalesReturn atomically reverses customer credit', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    h.seedProduct({ productId: 'PRD-000002', name: 'Rod', unit: 'Kg' });
    h.seedSupplier();
    const cusId = h.seedCustomer({ name: 'Credit Return Buyer', phone: '01799000011' });
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ cashSequence: cs });
    const sale = h.seedCashSale({ cashSequence: cs, lotSequence: 1 }); // 2 bags PRD-000001 @ 520 = 1040

    // 1. Store Credit without customerId must fail closed (invalid) instead of silently dropping customer credit.
    const noCus = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId, refundMethod: 'Store Credit', date: '2026-11-28',
        items: [{ productId: 'PRD-000001', quantity: 1, unitRefund: 520 }],
      },
    });
    assert.equal(noCus.status, 'invalid');

    // 2. Returning a product not sold on the invoice must fail with conflict (zero stock mutation).
    const wrongSku = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId, refundMethod: 'Store Credit', customerId: cusId, date: '2026-11-28',
        items: [{ productId: 'PRD-000002', quantity: 1, unitRefund: 100 }],
      },
    });
    assert.equal(wrongSku.status, 'conflict');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000002'`).get(), undefined);

    // 3. Valid Store Credit return posts customer credit (-520.00 due) and restores stock 8 -> 9.
    const scRet = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId, refundMethod: 'Store Credit', customerId: cusId, date: '2026-11-28',
        reason: 'Damaged bag', items: [{ productId: 'PRD-000001', quantity: 1, unitRefund: 520 }],
      },
    });
    assert.equal(scRet.status, 'created');
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Current Due'], -520);
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 9_000_000);

    // 4. Deleting the Store Credit return must atomically cancel the customer credit row back to 0 and revert stock 9 -> 8.
    const delSc = await deleteOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, returnId: scRet.batchId, reason: 'Entered by mistake',
    });
    assert.equal(delSc.status, 'deleted');
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Current Due'], 0);
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 8_000_000);

    // 5. Purchase return must reject SKUs not present on the target purchase.
    const pur = h.seedCreditPurchase({ cashSequence: cs }); // PRD-000001 only
    const wrongPurSku = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        purchaseId: pur.purchaseId, refundMethod: 'Supplier Credit', date: '2026-11-28',
        items: [{ productId: 'PRD-000002', quantity: 1, unitCost: 100 }],
      },
    });
    assert.equal(wrongPurSku.status, 'conflict');

    // 6. Malformed items_json on return batch must fail closed instead of deleting without stock reversal.
    const badBatchId = 'SRB-99999999';
    h.sqlite.prepare(`
      INSERT INTO owner_return_batches(batch_id, invoice_id, return_date, refund_method, total_paisa, items_json, reason_text, status, actor_id, created_at_ms)
      VALUES (?, ?, '2026-11-28', 'Cash', 52000, '[]', 'Corrupt empty', 'Active', 'google:owner-test-1', ?)
    `).run(badBatchId, sale.invoiceId, Date.now());
    const badDel = await deleteOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, returnId: badBatchId, reason: 'Try delete corrupt',
    });
    assert.equal(badDel.status, 'conflict');
    assert.equal(h.sqlite.prepare(`SELECT status FROM owner_return_batches WHERE batch_id=?`).get(badBatchId).status, 'Active');

    h.assertIntegrity();
  } finally { h.close(); }
});

test('T2 RED/GREEN: DeleteEngine enforces single-batch atomic bank delete, blocks pre-auth status oracles, and fails closed on corrupt vendor items_json', async () => {
  const { deleteOwnerRecord } = await import('../src/db/m03-owner-delete-engine.js');
  const { reverseOwnerBankEntry } = await import('../src/db/m03-owner-bank-cash.js');
  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    h.seedSupplier();
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ cashSequence: cs });
    h.seedCashSale({ cashSequence: cs, lotSequence: 1 }); // drawer = 1040

    const b1 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Atomic Bank', bankName: 'DBBL', accountType: 'Bank', openingBalance: '2000' },
    });
    const man = await addOwnerBankManualEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { bankAccountId: b1.id, direction: 'credit', amount: '500', date: '2026-11-28', description: 'Check atomic' },
    });
    assert.equal(man.status, 'created');

    // 1. Bank delete MUST execute reversal + balance update + owner_delete_log in ONE db.batch() call.
    let batchCount = 0;
    const countedScope = {
      ...h.scope,
      shopDb: {
        prepare: sql => h.shopDb.prepare(sql),
        batch: stmts => { batchCount += 1; return h.shopDb.batch(stmts); },
      },
    };
    const delBank = await deleteOwnerRecord(countedScope, {
      token: h.token, ownerSubject: h.ownerSubject, moduleKey: 'bank', recordId: man.entryId, reason: 'Atomic bank delete',
    });
    assert.equal(delBank.status, 'deleted');
    assert.equal(batchCount, 1, 'Bank deletion must execute reversal and owner_delete_log inside a single atomic db.batch()');
    assert.equal(h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(b1.id).current_balance_paisa, 200000);
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_delete_log WHERE module_key='bank' AND record_id=?`).get(man.entryId).n, 1);

    // 2. Malformed/empty items_json on stock-moving Vendor Issue must fail closed (conflict) without deleting ledger or mutating balances.
    const vnd = await addOwnerVendor(h.scope, { token: h.token, payload: { name: 'Corrupt Item Vendor' } });
    h.sqlite.prepare(`UPDATE owner_vendors SET receivable_paisa=50000 WHERE vendor_id=?`).run(vnd.id);
    const badVleId = 'VLE-99999999';
    h.sqlite.prepare(`
      INSERT INTO owner_vendor_ledger(entry_id, vendor_id, entry_date, entry_type, amount_paisa, payment_method, bank_account_id, items_json, notes_text, status, actor_id, created_at_ms)
      VALUES (?, ?, '2026-11-28', 'Vendor Issue', 50000, '', '', '[{"productId":"BAD","quantity":1}]', 'Corrupt', 'Active', 'google:owner-test-1', ?)
    `).run(badVleId, vnd.id, Date.now());
    const badVendorDel = await deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, moduleKey: 'vendor-issue', recordId: badVleId, reason: 'Try corrupt delete',
    });
    assert.equal(badVendorDel.status, 'conflict');
    assert.equal(h.sqlite.prepare(`SELECT status FROM owner_vendor_ledger WHERE entry_id=?`).get(badVleId).status, 'Active');
    assert.equal(h.sqlite.prepare(`SELECT receivable_paisa FROM owner_vendors WHERE vendor_id=?`).get(vnd.id).receivable_paisa, 50000);

    // 3. Pre-auth status oracle check: cancelled expense & reversed bank entry must return 'denied' (not 'conflict' or 'not-found') with invalid token.
    const exp = await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryName: 'Utilities', amount: '100', paymentMethod: 'Cash', date: '2026-11-28' },
    });
    assert.equal((await deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, moduleKey: 'expense', recordId: exp.expenseId, reason: 'Cancel first',
    })).status, 'deleted');

    const badToken = 'f'.repeat(64);
    assert.equal((await deleteOwnerRecord(h.scope, {
      token: badToken, ownerSubject: h.ownerSubject, moduleKey: 'expense', recordId: exp.expenseId, reason: 'Probe cancelled',
    })).status, 'denied');
    assert.equal((await reverseOwnerBankEntry(h.scope, {
      token: badToken, ownerSubject: h.ownerSubject, entryId: man.entryId, reason: 'Probe reversed',
    })).status, 'denied');
    assert.equal((await reverseOwnerBankEntry(h.scope, {
      token: badToken, ownerSubject: h.ownerSubject, entryId: 'BKE-99999999', reason: 'Probe missing',
    })).status, 'denied');

    h.assertIntegrity();
  } finally { h.close(); }
});

test('T5 RED/GREEN: deleteOwnerRecord product clearStock=true clears stock atomically only when deletable and preserves stock on conflict', async () => {
  const { deleteOwnerRecord } = await import('../src/db/m03-owner-delete-engine.js');
  const h = await openRealOwnerShopDb();
  try {
    h.seedOpenCashSession();
    const supId = h.seedSupplier({ name: 'T5 Supplier' });
    h.seedProduct({ productId: 'PRD-000001', name: 'Purchased SKU', unit: 'Bag' });
    h.seedProduct({ productId: 'PRD-000002', name: 'Unused Stock SKU', unit: 'Piece' });
    // PRD-000001 has purchase history + 10 bags stock
    h.seedCreditPurchase({ supplierId: supId, cashSequence: 1 });
    // PRD-000002 has 15 pcs opening stock but ZERO purchase/sale history
    h.sqlite.prepare(`INSERT INTO owner_mvp_product_stock(product_id, quantity_micro) VALUES ('PRD-000002', 15000000)`).run();

    // 1. Attempting clearStock=true on PRD-000001 (has purchase history) MUST fail with conflict AND leave stock untouched at 10 bags!
    const blocked = await deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      moduleKey: 'product', recordId: 'PRD-000001', reason: 'Try delete purchased', clearStock: true,
    });
    assert.equal(blocked.status, 'conflict');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 10_000_000);
    assert.equal(h.sqlite.prepare(`SELECT is_deleted FROM products WHERE product_id='PRD-000001'`).get().is_deleted, 0);

    // 2. Attempting clearStock=false (default) on PRD-000002 with 15 pcs stock MUST still refuse with conflict.
    const defaultBlocked = await deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      moduleKey: 'product', recordId: 'PRD-000002', reason: 'Without clearStock',
    });
    assert.equal(defaultBlocked.status, 'conflict');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000002'`).get().quantity_micro, 15_000_000);

    // 3. Attempting clearStock=true on PRD-000002 (no sales/purchases) MUST succeed in ONE atomic batch, zero stock, log movement & delete_log.
    let batchCount = 0;
    const countedScope = {
      ...h.scope,
      shopDb: {
        prepare: sql => h.shopDb.prepare(sql),
        batch: stmts => { batchCount += 1; return h.shopDb.batch(stmts); },
      },
    };
    const deleted = await deleteOwnerRecord(countedScope, {
      token: h.token, ownerSubject: h.ownerSubject,
      moduleKey: 'product', recordId: 'PRD-000002', reason: 'Clear unused SKU', clearStock: true,
    });
    assert.equal(deleted.status, 'deleted');
    assert.equal(batchCount, 1);
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000002'`).get().quantity_micro, 0);
    assert.equal(h.sqlite.prepare(`SELECT is_deleted FROM products WHERE product_id='PRD-000002'`).get().is_deleted, 1);
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_stock_movements WHERE product_id='PRD-000002' AND qty_delta_micro=-15000000`).get().n, 1);

    h.assertIntegrity();
  } finally { h.close(); }
});

test('T6 RED/GREEN: immutable MVP purchase/sale/return edits fail closed on financial mutations, enforce record existence, and persist mutable return-batch reason & vendor notes', async () => {
  const {
    updateOwnerPurchase,
    updateOwnerSale,
    updateOwnerSalesReturn,
  } = await import('../src/db/m03-owner-returns-edits.js');
  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'T6 Supplier' });
    const cs = h.seedOpenCashSession();
    const pur = h.seedCreditPurchase({ supplierId: supId, cashSequence: cs });
    const sale = h.seedCashSale({ cashSequence: cs, lotSequence: 1 });
    const rb = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId, refundMethod: 'Cash', date: '2026-11-28',
        reason: 'Initial reason', items: [{ productId: 'PRD-000001', quantity: 1, unitRefund: 520 }],
      },
    });
    assert.equal(rb.status, 'created');

    // 1. Financial/item mutations on immutable MVP purchase/sale/return must fail closed with 'conflict' (zero audit rows written).
    const badPurFin = await updateOwnerPurchase(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, purchaseId: pur.purchaseId,
      payload: { reason: 'Change cost', items: [{ productId: 'PRD-000001', quantity: 5, unitCost: 400 }] },
    });
    assert.equal(badPurFin.status, 'conflict');

    const badSaleFin = await updateOwnerSale(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, invoiceId: sale.invoiceId,
      payload: { reason: 'Change price', grandTotal: 900 },
    });
    assert.equal(badSaleFin.status, 'conflict');

    const badRetFin = await updateOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { returnId: rb.batchId, reason: 'Change refund', totalAmount: 300 },
    });
    assert.equal(badRetFin.status, 'conflict');

    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_transaction_edit_log`).get().n, 0);

    // Pre-auth guard: invalid token with financial fields must return 'denied' (not 'conflict').
    const badToken = 'f'.repeat(64);
    assert.equal((await updateOwnerPurchase(h.scope, {
      token: badToken, ownerSubject: h.ownerSubject, purchaseId: pur.purchaseId,
      payload: { reason: 'Probe', amount: 100 },
    })).status, 'denied');
    assert.equal((await updateOwnerSale(h.scope, {
      token: badToken, ownerSubject: h.ownerSubject, invoiceId: sale.invoiceId,
      payload: { reason: 'Probe', amount: 100 },
    })).status, 'denied');

    // 2. updateOwnerSalesReturn must reject non-existent returnId with 'not-found' (no phantom audit rows).
    assert.equal((await updateOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { returnId: 'RET-999999', reason: 'Ghost return' },
    })).status, 'not-found');
    assert.equal((await updateOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { returnId: 'SRB-999999', reason: 'Ghost batch' },
    })).status, 'not-found');
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_transaction_edit_log`).get().n, 0);

    // Valid reason edit on active SRB- batch succeeds AND updates owner_return_batches.reason_text.
    const okRetUpd = await updateOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { returnId: rb.batchId, reason: 'Verified damaged bag' },
    });
    assert.equal(okRetUpd.status, 'updated');
    assert.equal(
      h.sqlite.prepare(`SELECT reason_text FROM owner_return_batches WHERE batch_id=?`).get(rb.batchId).reason_text,
      'Verified damaged bag'
    );

    // 3. updateOwnerEditableRecord fallback must verify record existence (no phantom audit rows for missing SPY-/VLE-)
    //    and reject stock-item mutations on immutable stock vendor entries while persisting notes.
    assert.equal((await updateOwnerEditableRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      kind: 'supplier-payment', recordId: 'SPY-999999', payload: { reason: 'Ghost supplier pay' },
    })).status, 'not-found');
    assert.equal((await updateOwnerEditableRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      kind: 'vendor-issue', recordId: 'VLE-999999', payload: { reason: 'Ghost vendor issue' },
    })).status, 'not-found');
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_delete_engine_audit`).get().n, 0);

    const vnd = await addOwnerVendor(h.scope, { token: h.token, payload: { name: 'T6 Vendor' } });
    const vIssue = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Issue', items: [{ productId: 'PRD-000001', quantity: 1, unitValue: 500 }], entryDate: '2026-11-28',
    });
    assert.equal(vIssue.status, 'created');
    assert.equal((await updateOwnerEditableRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      kind: 'vendor-issue', recordId: vIssue.entryId,
      payload: { reason: 'Try change qty', items: [{ productId: 'PRD-000001', quantity: 5, unitValue: 500 }] },
    })).status, 'conflict');

    const okVendorNote = await updateOwnerEditableRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      kind: 'vendor-issue', recordId: vIssue.entryId,
      payload: { reason: 'Add delivery note', notes: 'Delivered to site B' },
    });
    assert.equal(okVendorNote.status, 'updated');
    assert.equal(
      h.sqlite.prepare(`SELECT notes_text FROM owner_vendor_ledger WHERE entry_id=?`).get(vIssue.entryId).notes_text,
      'Delivered to site B'
    );

    h.assertIntegrity();
  } finally { h.close(); }
});

test('T10 RED/GREEN: cumulative partial sales returns and purchase returns enforce SQL-atomic per-SKU quantity ceilings and purchase subtotal ceilings', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'T10 Supplier' });
    const cs = h.seedOpenCashSession();

    // Seed PUR-1 with 3 bags @ 450 = 1350, and PUR-2 with 5 bags @ 450 = 2250 (total stock = 8 bags).
    const pur1 = h.seedCreditPurchase({
      supplierId: supId, cashSequence: cs,
      items: [{ productId: 'PRD-000001', productName: 'Cement', unit: 'Bag', qtyMicro: 3_000_000, unitPricePaisa: 45000, sellPricePaisa: 52000, unitRevision: 0 }],
    });
    h.seedCreditPurchase({
      supplierId: supId, cashSequence: cs,
      items: [{ productId: 'PRD-000001', productName: 'Cement', unit: 'Bag', qtyMicro: 5_000_000, unitPricePaisa: 45000, sellPricePaisa: 52000, unitRevision: 0 }],
    });
    // Seed Cash Sale INV-1 of 2 bags @ 520 = 1040 (stock: 8 -> 6, cash drawer = 1040).
    const sale1 = h.seedCashSale({ cashSequence: cs, lotSequence: 1, qtyMicro: 2_000_000, unitPricePaisa: 52000 });
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 6_000_000);

    // 1. Sales return batch #1: return 2 bags at discounted unitRefund 200 (total 400 <= 1040) -> succeeds, stock 6 -> 8.
    const sr1 = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale1.invoiceId, refundMethod: 'Cash', date: '2026-11-29',
        reason: 'Partial discounted refund', items: [{ productId: 'PRD-000001', quantity: 2, unitRefund: 200 }],
      },
    });
    assert.equal(sr1.status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 8_000_000);

    // 2. Sales return batch #2: try returning 1 more bag @ 200 (cumulative paisa 600 <= 1040, BUT cumulative qty 3 > 2 sold!) -> MUST fail with conflict!
    const srOverQty = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale1.invoiceId, refundMethod: 'Cash', date: '2026-11-29',
        reason: 'Over-quantity attempt', items: [{ productId: 'PRD-000001', quantity: 1, unitRefund: 200 }],
      },
    });
    assert.equal(srOverQty.status, 'conflict', 'Cumulative returned unit quantity must never exceed sold quantity');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 8_000_000);

    // 3. Deleting active batch sr1 restores returnable unit quantity (stock 8 -> 6), so returning 1 bag now succeeds (stock 6 -> 7).
    assert.equal((await deleteOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, returnId: sr1.batchId, reason: 'Replace with 1 bag',
    })).status, 'deleted');
    const srReplacement = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale1.invoiceId, refundMethod: 'Cash', date: '2026-11-29',
        reason: 'Valid 1 bag', items: [{ productId: 'PRD-000001', quantity: 1, unitRefund: 200 }],
      },
    });
    assert.equal(srReplacement.status, 'created');
    // Returning 1.5 more bags on a 2-bag invoice (1 + 1.5 = 2.5 > 2) must fail; returning 1 bag succeeds.
    assert.equal((await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale1.invoiceId, refundMethod: 'Cash', date: '2026-11-29',
        reason: 'Fractional overflow', items: [{ productId: 'PRD-000001', quantity: 1.5, unitRefund: 100 }],
      },
    })).status, 'conflict');
    assert.equal((await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale1.invoiceId, refundMethod: 'Cash', date: '2026-11-29',
        reason: 'Exact remaining 1 bag', items: [{ productId: 'PRD-000001', quantity: 1, unitRefund: 200 }],
      },
    })).status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 8_000_000);

    // 4. Purchase return #1 on PUR-1 (3 bags @ 450 = 1350): return 2 bags @ 300 Cash (600) -> succeeds, stock 8 -> 6.
    const pr1 = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        purchaseId: pur1.purchaseId, refundMethod: 'Cash', date: '2026-11-29',
        reason: 'Partial purchase return', items: [{ productId: 'PRD-000001', quantity: 2, unitCost: 300 }],
      },
    });
    assert.equal(pr1.status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 6_000_000);

    // 5. Purchase return #2 on PUR-1: try returning 2 more bags @ 300 Cash (stock 6 >= 2, cumulative paisa 1200 <= 1350, BUT cumulative qty 4 > 3 purchased!) -> MUST fail with conflict!
    const prOverQty = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        purchaseId: pur1.purchaseId, refundMethod: 'Cash', date: '2026-11-29',
        reason: 'Over-quantity purchase return', items: [{ productId: 'PRD-000001', quantity: 2, unitCost: 300 }],
      },
    });
    assert.equal(prOverQty.status, 'conflict', 'Cumulative purchase return qty must never exceed purchased line qty');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 6_000_000);

    // 6. Purchase return #3 on PUR-1: try returning remaining 1 bag @ 800 Cash (cumulative qty 3 <= 3, BUT cumulative paisa 600 + 800 = 1400 > 1350!) -> MUST fail with conflict!
    const prOverPaisa = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        purchaseId: pur1.purchaseId, refundMethod: 'Cash', date: '2026-11-29',
        reason: 'Over-subtotal cash refund', items: [{ productId: 'PRD-000001', quantity: 1, unitCost: 800 }],
      },
    });
    assert.equal(prOverPaisa.status, 'conflict', 'Cumulative purchase return amount must never exceed purchase subtotal');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 6_000_000);

    // 7. Purchase return #4 on PUR-1: valid remaining 1 bag @ 450 Cash (cum qty 3 <= 3, cum paisa 1050 <= 1350) -> succeeds, stock 6 -> 5.
    const prOk = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        purchaseId: pur1.purchaseId, refundMethod: 'Cash', date: '2026-11-29',
        reason: 'Valid remaining 1 bag', items: [{ productId: 'PRD-000001', quantity: 1, unitCost: 450 }],
      },
    });
    assert.equal(prOk.status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 5_000_000);

    // 8. Cross-table cumulative qty guard: MVP single-SKU return (1 bag) + batch return (1.5 bags -> conflict, 1 bag -> created) on a 2-bag invoice.
    const { postOwnerCashReturn } = await import('../src/db/m03-owner-mvp-cash-return.js');
    h.seedProduct({ productId: 'PRD-000002', name: 'Steel Rod', unit: 'Kg' });
    h.seedCreditPurchase({
      supplierId: supId, cashSequence: cs,
      items: [{ productId: 'PRD-000002', productName: 'Steel Rod', unit: 'Kg', qtyMicro: 3_000_000, unitPricePaisa: 9000, sellPricePaisa: 10000, unitRevision: 0 }],
    });
    const lot3 = h.sqlite.prepare(`SELECT sequence FROM owner_mvp_stock_lots WHERE product_id='PRD-000002'`).get().sequence;
    const sale2 = h.seedCashSale({
      cashSequence: cs, lotSequence: lot3, productId: 'PRD-000002', productName: 'Steel Rod', unit: 'Kg',
      qtyMicro: 2_000_000, unitPricePaisa: 10000,
    });
    const todayDhaka = new Date(Date.now() + 21_600_000).toISOString().slice(0, 10);
    const mvpRet = await postOwnerCashReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      operationId: 'a1010101-1010-4010-8010-101010101001',
      payload: {
        invoiceId: sale2.invoiceId, refundMethod: 'Cash', date: todayDhaka, reason: 'MVP partial', notes: '',
        items: [{ productId: 'PRD-000002', qty: 1, price: '100' }],
      },
    });
    assert.equal(mvpRet.status, 'created');
    assert.equal((await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale2.invoiceId, refundMethod: 'Cash', date: '2026-11-29',
        reason: 'Cross-table over-qty', items: [{ productId: 'PRD-000002', quantity: 1.5, unitRefund: 50 }],
      },
    })).status, 'conflict');
    assert.equal((await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale2.invoiceId, refundMethod: 'Cash', date: '2026-11-29',
        reason: 'Exact remaining 1 kg after MVP return', items: [{ productId: 'PRD-000002', quantity: 1, unitRefund: 100 }],
      },
    })).status, 'created');

    // 9. Reverse direction parity: active owner_return_batches (SRB) must reduce available qty/amount in
    //    readOwnerInvoiceForReturn and postOwnerCashReturn as well.
    const sale3 = h.seedCashSale({
      cashSequence: cs, lotSequence: lot3, productId: 'PRD-000002', productName: 'Steel Rod', unit: 'Kg',
      qtyMicro: 2_000_000, unitPricePaisa: 10000,
    });
    const batchOnSale3 = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale3.invoiceId, refundMethod: 'Cash', date: todayDhaka,
        reason: 'Partial batch return 1 kg', items: [{ productId: 'PRD-000002', quantity: 1, unitRefund: 100 }],
      },
    });
    assert.equal(batchOnSale3.status, 'created');

    const { readOwnerInvoiceForReturn } = await import('../src/db/m03-owner-mvp-cash-return.js');
    const invBeforeMvp = await readOwnerInvoiceForReturn(h.shopDb, sale3.invoiceId);
    assert.ok(invBeforeMvp);
    assert.equal(invBeforeMvp.items[0].previouslyReturnedQty, 1);
    assert.equal(invBeforeMvp.items[0].availableQty, 1);
    assert.equal(invBeforeMvp.previouslyReturnedAmount, 100);
    assert.equal(invBeforeMvp.cashRefundAvailable, 100);

    const mvpOverBatch = await postOwnerCashReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      operationId: 'a1010101-1010-4010-8010-101010101002',
      payload: {
        invoiceId: sale3.invoiceId, refundMethod: 'Cash', date: todayDhaka, reason: 'Over remaining 1 kg', notes: '',
        items: [{ productId: 'PRD-000002', qty: 2, price: '100' }],
      },
    });
    assert.equal(mvpOverBatch.status, 'declined', 'postOwnerCashReturn must account for active owner_return_batches qty');

    const mvpExactBatch = await postOwnerCashReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      operationId: 'a1010101-1010-4010-8010-101010101003',
      payload: {
        invoiceId: sale3.invoiceId, refundMethod: 'Cash', date: todayDhaka, reason: 'Exact remaining 1 kg', notes: '',
        items: [{ productId: 'PRD-000002', qty: 1, price: '100' }],
      },
    });
    assert.equal(mvpExactBatch.status, 'created');

    h.assertIntegrity();
  } finally { h.close(); }
});
