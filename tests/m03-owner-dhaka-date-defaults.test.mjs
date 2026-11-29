import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  addOwnerExpense,
  updateOwnerExpense,
  addOwnerFinancePerson,
  addOwnerFinanceTransaction,
} from '../src/db/m03-owner-expense-finance.js';
import {
  receiveOwnerCustomerPayment,
  refundOwnerCustomerAdvance,
} from '../src/db/m03-owner-party-counter.js';
import {
  addOwnerVendor,
  recordOwnerVendorEntry,
} from '../src/db/m03-owner-staff-vendors.js';
import { readOwnerCashReconciliationRows } from '../src/db/m03-owner-bank-cash.js';
import {
  readOwnerSaleForUpdate,
  readOwnerCustomerInvoicesForReturn,
} from '../src/db/m03-owner-returns-edits.js';
import { findOwnerSalesByPhone } from '../src/db/m03-owner-pos-drafts.js';

// 2026-11-28T20:30:00.000Z === 2026-11-29 02:30:00 Asia/Dhaka (UTC+6)
const DHAKA_AFTER_MIDNIGHT_MS = Date.UTC(2026, 10, 28, 20, 30, 0);
const EXPECTED_DHAKA_DATE = '2026-11-29';

test('T14 RED/GREEN: all 6 Owner adapters default and project dates in Asia/Dhaka (UTC+6) between 00:00 and 05:59 local time', async t => {
  const h = await openRealOwnerShopDb();
  t.mock.timers.enable({ apis: ['Date'], now: DHAKA_AFTER_MIDNIGHT_MS });
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'Dhaka Supplier' });
    const cusId = h.seedCustomer({ name: 'Dhaka Buyer', phone: '01755001122' });
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs, date: EXPECTED_DHAKA_DATE });
    const sale = h.seedCashSale({
      cashSequence: cs, lotSequence: 1, qtyMicro: 2_000_000, unitPricePaisa: 52000,
      customerName: 'Dhaka Buyer', customerPhone: '01755001122',
    });

    // 1. m03-owner-expense-finance.js: addOwnerExpense, updateOwnerExpense, addOwnerFinanceTransaction
    const exp = await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryName: 'Utilities', amount: '100', paymentMethod: 'Cash', notes: 'Night bill' },
    });
    assert.equal(exp.status, 'created');
    assert.equal(
      h.sqlite.prepare(`SELECT expense_date FROM owner_expenses WHERE expense_id=?`).get(exp.expenseId).expense_date,
      EXPECTED_DHAKA_DATE,
      'addOwnerExpense must default to Dhaka date'
    );

    const expUpd = await updateOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, expenseId: exp.expenseId,
      payload: { categoryName: 'Utilities', amount: '150', paymentMethod: 'Cash', notes: 'Adjusted night bill' },
    });
    assert.equal(expUpd.status, 'updated');
    assert.equal(
      h.sqlite.prepare(`SELECT entry_date FROM owner_cash_book WHERE source_module='Expense Update' AND source_id=?`).get(exp.expenseId).entry_date,
      EXPECTED_DHAKA_DATE,
      'updateOwnerExpense cash delta must use Dhaka date'
    );

    const fp = await addOwnerFinancePerson(h.scope, {
      token: h.token, payload: { name: 'Night Lender', roles: ['Lender'] },
    });
    assert.equal(fp.status, 'created');
    const ftx = await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: fp.id, roleType: 'Lender', type: 'Loan Received', amount: '500', paymentMethod: 'Cash' },
    });
    assert.equal(ftx.status, 'created');
    assert.equal(
      h.sqlite.prepare(`SELECT tx_date FROM owner_finance_transactions WHERE finance_id=?`).get(ftx.financeId).tx_date,
      EXPECTED_DHAKA_DATE,
      'addOwnerFinanceTransaction must default to Dhaka date'
    );

    // 2. m03-owner-party-counter.js: receiveOwnerCustomerPayment, refundOwnerCustomerAdvance
    const pay = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: '300', method: 'Cash',
    });
    assert.equal(pay.status, 'created');
    assert.equal(
      h.sqlite.prepare(`SELECT entry_date FROM owner_customer_ledger WHERE entry_id=?`).get(pay.entryId).entry_date,
      EXPECTED_DHAKA_DATE,
      'receiveOwnerCustomerPayment must default to Dhaka date'
    );

    const ref = await refundOwnerCustomerAdvance(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: '100', method: 'Cash',
    });
    assert.equal(ref.status, 'created');
    assert.equal(
      h.sqlite.prepare(`SELECT entry_date FROM owner_customer_ledger WHERE entry_id=?`).get(ref.entryId).entry_date,
      EXPECTED_DHAKA_DATE,
      'refundOwnerCustomerAdvance must default to Dhaka date'
    );

    // 3. m03-owner-staff-vendors.js: recordOwnerVendorEntry
    const vnd = await addOwnerVendor(h.scope, { token: h.token, payload: { name: 'Night Vendor' } });
    assert.equal(vnd.status, 'created');
    const ve = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      vendorId: vnd.id, entryType: 'Vendor Issue',
      items: [{ productId: 'PRD-000001', quantity: 1, unitValue: 500 }],
    });
    assert.equal(ve.status, 'created');
    assert.equal(
      h.sqlite.prepare(`SELECT entry_date FROM owner_vendor_ledger WHERE entry_id=?`).get(ve.entryId).entry_date,
      EXPECTED_DHAKA_DATE,
      'recordOwnerVendorEntry must default to Dhaka date'
    );

    // 4. m03-owner-bank-cash.js: readOwnerCashReconciliationRows
    const recon = await readOwnerCashReconciliationRows(h.shopDb);
    assert.equal(recon.rows[0].date, EXPECTED_DHAKA_DATE, 'readOwnerCashReconciliationRows must format session date in Dhaka timezone');

    // 5. m03-owner-returns-edits.js: readOwnerSaleForUpdate, readOwnerCustomerInvoicesForReturn
    const saleForEdit = await readOwnerSaleForUpdate(h.shopDb, sale.invoiceId);
    assert.equal(saleForEdit.date, EXPECTED_DHAKA_DATE, 'readOwnerSaleForUpdate must format sale date in Dhaka timezone');
    const cusInvs = await readOwnerCustomerInvoicesForReturn(h.shopDb, cusId);
    assert.equal(cusInvs[0].date, EXPECTED_DHAKA_DATE, 'readOwnerCustomerInvoicesForReturn must format sale date in Dhaka timezone');

    // 6. m03-owner-pos-drafts.js: findOwnerSalesByPhone
    const phoneSales = await findOwnerSalesByPhone(h.shopDb, { phone: '01755001122' });
    assert.equal(phoneSales[0].date, EXPECTED_DHAKA_DATE, 'findOwnerSalesByPhone must format sale date in Dhaka timezone');

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('T14 static guard: the 6 Owner adapters never fall back to raw UTC new Date(...).toISOString().slice(0, 10)', () => {
  const files = [
    'src/db/m03-owner-expense-finance.js',
    'src/db/m03-owner-party-counter.js',
    'src/db/m03-owner-staff-vendors.js',
    'src/db/m03-owner-bank-cash.js',
    'src/db/m03-owner-returns-edits.js',
    'src/db/m03-owner-pos-drafts.js',
  ];
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    assert.doesNotMatch(
      src,
      /new Date\((?:[^)+]*)\)\.toISOString\(\)\.slice\(0,\s*10\)/,
      `${file} must use dhakaTodayIso() instead of raw UTC .toISOString().slice(0, 10)`
    );
  }
});
