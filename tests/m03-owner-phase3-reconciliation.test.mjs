import test from 'node:test';
import assert from 'node:assert/strict';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  addOwnerBankAccount,
  transferOwnerBankAccounts,
  addOwnerBankManualEntry,
  reverseOwnerBankEntry,
} from '../src/db/m03-owner-bank-cash.js';
import {
  readOwnerCashSession,
  closeOwnerCashSession,
} from '../src/db/m03-owner-mvp-purchase.js';
import {
  addOwnerExpense,
  updateOwnerExpense,
  addOwnerFinancePerson,
  addOwnerFinanceTransaction,
} from '../src/db/m03-owner-expense-finance.js';
import {
  receiveOwnerCustomerPayment,
  refundOwnerCustomerAdvance,
  readOwnerCustomerDetail,
} from '../src/db/m03-owner-party-counter.js';
import {
  addOwnerVendor,
  recordOwnerVendorEntry,
  readOwnerVendorDetail,
} from '../src/db/m03-owner-staff-vendors.js';
import {
  completeOwnerPurchaseReturn,
  completeOwnerReturnBatch,
  deleteOwnerSalesReturn,
} from '../src/db/m03-owner-returns-edits.js';
import {
  deleteOwnerRecord,
} from '../src/db/m03-owner-delete-engine.js';
import { loadOwnerOperationalSnapshot } from '../src/db/m03-owner-analytics-snapshot.js';
import { projectDayBookCompleteSnapshot } from '../src/modules/daybook-complete-snapshot.js';
import { projectSalesReport } from '../src/modules/sales-report-read.js';
import { projectPurchaseReport } from '../src/modules/purchase-report-read.js';
import { projectStockReport } from '../src/modules/stock-report-read.js';
import { projectCashBankReport } from '../src/modules/cash-bank-report-read.js';
import { projectProfitReport } from '../src/modules/profit-report-read.js';
import { projectBalanceSheetReport } from '../src/modules/balance-sheet-report-read.js';
import { registerOwnerAnalyticsRoutes } from '../src/modules/m09-owner-analytics-routes.js';
import { dhakaTodayIso } from '../src/db/m03-owner-dhaka-date.js';

const TODAY = dhakaTodayIso();

test('PR 3.6 RED/GREEN: loadOwnerOperationalSnapshot wires live Expenses, Bank, Unified Cash, Purchase Returns, Finance, Customers, and Vendors into Dashboard, DayBook, and all 6 Reports', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'Padma Cement' });
    const cusId = h.seedCustomer({ name: 'Hasan Hardware', phone: '01811000055' });
    const cs = h.seedOpenCashSession();

    // Credit purchase: 10 bags @ 450 = 4500.00 (Supplier payable = 4500.00, stock = 10)
    const pur = h.seedCreditPurchase({ supplierId: supId, cashSequence: cs, date: TODAY });
    // Cash sale: 4 bags @ 520 = 2080.00 (Cash drawer = 2080.00, stock = 6, COGS = 4 * 450 = 1800.00)
    const sale = h.seedCashSale({ cashSequence: cs, lotSequence: 1, qtyMicro: 4_000_000, unitPricePaisa: 52000 });

    // Bank accounts: DBBL (Bank, 5000.00), bKash (MFS -> Mobile Banking, 1000.00)
    const dbbl = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'DBBL Main', bankName: 'DBBL', accountType: 'Bank', openingBalance: '5000' },
    });
    const bkash = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'bKash Biz', bankName: 'bKash', accountType: 'MFS', openingBalance: '1000' },
    });
    assert.equal((await transferOwnerBankAccounts(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { fromAccountId: dbbl.id, toAccountId: bkash.id, amount: '500', date: TODAY, notes: 'Float' },
    })).status, 'created');
    // DBBL = 4500, bKash = 1500

    // Finance: Owner Investment +3000 Cash, Loan Received +2000 Bank (DBBL), Borrower Loan -1000 Cash
    const fp = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Karim Partner', roles: ['Owner', 'Lender', 'Borrower'], phone: '01899000001' },
    });
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: fp.id, roleType: 'Owner', type: 'Owner Investment', amount: '3000', paymentMethod: 'Cash', date: TODAY },
    })).status, 'created');
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: fp.id, roleType: 'Lender', type: 'Loan Received', amount: '2000', paymentMethod: 'Bank', bankAccountId: dbbl.id, date: TODAY },
    })).status, 'created');
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: fp.id, roleType: 'Borrower', type: 'Borrower Loan', amount: '1000', paymentMethod: 'Cash', date: TODAY },
    })).status, 'created');
    // Cash: 2080 + 3000 - 1000 = 4080; DBBL: 4500 + 2000 = 6500

    // Expenses: 300 Cash (Rent), 200 Bank (DBBL, Internet)
    assert.equal((await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryName: 'Rent', payeeName: 'Landlord', amount: '300', paymentMethod: 'Cash', date: TODAY },
    })).status, 'created');
    assert.equal((await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryName: 'Internet', payeeName: 'ISP', amount: '200', paymentMethod: 'Bank', bankAccountId: dbbl.id, date: TODAY },
    })).status, 'created');
    // Cash: 4080 - 300 = 3780; DBBL: 6500 - 200 = 6300

    // Purchase Return (Supplier Credit): 1 bag @ 450 = 450.00 -> stock 6->5, supplier due 4500->4050
    assert.equal((await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { purchaseId: pur.purchaseId, refundMethod: 'Supplier Credit', date: TODAY, reason: 'Torn bag', items: [{ productId: 'PRD-000001', quantity: 1, unitCost: 450 }] },
    })).status, 'created');

    // Customer credit sale debit (1000.00) + partial payment (600 Cash + 50 discount) -> due 350.00, Cash +600 = 4380
    h.sqlite.prepare(`
      INSERT INTO owner_customer_ledger(
        entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
        discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
        status, actor_id, created_at_ms
      ) VALUES ('CSL-SEED01', ?, ?, 'Sale', 100000, 0, 0, '', '', ?, 'Credit balance', 'Active', 'google:owner-test-1', ?)
    `).run(cusId, TODAY, sale.invoiceId, Date.now());
    assert.equal((await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: '600', discountAmount: '50', method: 'Cash', payDate: TODAY,
    })).status, 'created');

    // Vendor: seed payable 800, issue 1 bag @ 500 -> stock 5->4, payable=800, receivable=500
    const vnd = await addOwnerVendor(h.scope, { token: h.token, payload: { name: 'Side Vendor' } });
    h.sqlite.prepare(`UPDATE owner_vendors SET payable_paisa=80000 WHERE vendor_id=?`).run(vnd.id);
    assert.equal((await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Issue', items: [{ productId: 'PRD-000001', quantity: 1, unitValue: 500 }], entryDate: TODAY,
    })).status, 'created');

    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today: TODAY });

    // 1. Dashboard Stats reflect live Phase 3 data
    assert.equal(snap.dashboardStats.todaySalesTotal, 2080);
    assert.equal(snap.dashboardStats.todayCollectionTotal, 2680); // 2080 cash sale + 600 customer payment
    assert.equal(snap.dashboardStats.todayExpenseTotal, 500); // 300 cash + 200 bank
    assert.equal(snap.dashboardStats.todayPurchaseTotal, 4500);
    assert.equal(snap.dashboardStats.dueReceivable, 350);
    assert.equal(snap.dashboardStats.supplierPayable, 4050);
    assert.equal(snap.dashboardStats.ownerCapital === undefined, true); // exact 11-key Dashboard contract preserved
    assert.equal(snap.dashboardStats.outstandingLoan, 2000);
    assert.equal(snap.dashboardStats.borrowerReceivable, 1000);
    assert.equal(snap.dashboardStats.cashBalance, 4380);

    // 2. DayBook Complete Snapshot executes cleanly on live data without TypeError!
    const daybook = projectDayBookCompleteSnapshot(snap.daybookSnapshot, { dateFrom: TODAY, dateTo: TODAY }, true);
    assert.ok(daybook.rows.length >= 8, 'Expected DayBook rows across Sales, Purchase, Purchase Return, Expense, Finance, Customer Payment, and Bank Transfer');
    assert.ok(daybook.rows.some(r => r.module === 'Expense'));
    assert.ok(daybook.rows.some(r => r.module === 'Finance'));
    assert.ok(daybook.rows.some(r => r.module === 'Purchase Return' && r.paymentMethod === 'Supplier Credit'));
    assert.ok(daybook.rows.some(r => r.module === 'Customer Payment'));
    assert.ok(daybook.rows.some(r => r.module === 'Bank Transfer'));

    // 3. All 6 Reports execute cleanly and reconcile exact figures!
    const salesRpt = projectSalesReport(snap, { from: TODAY, to: TODAY }, TODAY);
    assert.equal(salesRpt.totals.netSales, 2080);

    const purRpt = projectPurchaseReport(snap, { from: TODAY, to: TODAY }, TODAY);
    assert.equal(purRpt.totals.grossPurchases, 4500);
    assert.equal(purRpt.totals.returned, 450);
    assert.equal(purRpt.totals.netPurchases, 4050);
    assert.equal(purRpt.totals.due, 4050);

    const stockRpt = projectStockReport(snap);
    assert.equal(stockRpt.products.length, 1);

    const cbRpt = projectCashBankReport(snap, { from: TODAY, to: TODAY }, TODAY);
    assert.equal(cbRpt.cash.closing, 4380);
    assert.equal(cbRpt.bankTotals.closing, 7800); // DBBL 6300 + bKash 1500
    assert.equal(cbRpt.combined.closing, 12180);

    const profitRpt = projectProfitReport(snap, { from: TODAY, to: TODAY }, TODAY);
    assert.equal(profitRpt.totals.netRevenue, 2080);
    assert.equal(profitRpt.totals.cogs, 1800);
    assert.equal(profitRpt.totals.grossProfit, 280);
    assert.equal(profitRpt.totals.expenses, 500);
    assert.equal(profitRpt.totals.customerSettlementDiscount, 50);
    assert.equal(profitRpt.totals.netProfit, -270); // 280 - 500 - 50

    const bsRpt = projectBalanceSheetReport(snap, TODAY);
    assert.equal(bsRpt.assets.cash, 4380);
    assert.equal(bsRpt.assets.bank, 6300);
    assert.equal(bsRpt.assets.mobileBanking, 1500);
    assert.equal(bsRpt.liabilities.outstandingLoan, 2000);
    assert.equal(bsRpt.equity.ownerCapital, 3000);

    // 4. Vendor snapshot preserves independent gross Payable and Receivable
    assert.equal(snap.vendorSummary.totalPayable, 800);
    assert.equal(snap.vendorSummary.totalReceivable, 500);

    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.6 RED/GREEN: End-to-end conservation proof (Purchase -> Sale -> Return -> Expense -> Finance -> Bank -> Customer -> Vendor -> Reversals -> Close Day -> Analytics HTTP) holds exact zero variance', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'Padma Cement' });
    const cusId = h.seedCustomer({ name: 'Rahim Traders', phone: '01777000077' });
    const cs = h.seedOpenCashSession();

    // 1. Purchase 10 bags @ 450 = 4500.00 (Stock=10, SupDue=4500)
    const pur = h.seedCreditPurchase({ supplierId: supId, cashSequence: cs, date: TODAY });
    // 2. Sale 4 bags @ 520 = 2080.00 Cash IN (Stock=6, Cash=2080)
    const sale = h.seedCashSale({ cashSequence: cs, lotSequence: 1, qtyMicro: 4_000_000, unitPricePaisa: 52000 });
    // 3. Batch Sales Return 1 bag @ 520 Cash OUT, then delete/reverse it (net Stock=6, net Cash=2080)
    const rb = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { invoiceId: sale.invoiceId, refundMethod: 'Cash', date: TODAY, reason: 'Check', items: [{ productId: 'PRD-000001', quantity: 1, unitRefund: 520 }] },
    });
    assert.equal(rb.status, 'created');
    assert.equal((await deleteOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, returnId: rb.batchId, reason: 'Mistaken return',
    })).status, 'deleted');
    // Stock back to 6, Cash back to 2080

    // 4. Purchase Return 1 bag @ 450 Cash IN (Stock=5, Cash=2530, SupDue still 4500)
    assert.equal((await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { purchaseId: pur.purchaseId, refundMethod: 'Cash', date: TODAY, reason: 'Refunded cash', items: [{ productId: 'PRD-000001', quantity: 1, unitCost: 450 }] },
    })).status, 'created');

    // 5. Bank accounts + Transfer + Manual Credit + Reversal
    const b1 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'DBBL Main', bankName: 'DBBL', accountType: 'Bank', openingBalance: '10000' },
    });
    const b2 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'bKash Biz', bankName: 'bKash', accountType: 'MFS', openingBalance: '2000' },
    });
    assert.equal((await transferOwnerBankAccounts(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { fromAccountId: b1.id, toAccountId: b2.id, amount: '1500', date: TODAY, notes: 'Rebalance' },
    })).status, 'created');
    const man = await addOwnerBankManualEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { bankAccountId: b1.id, direction: 'credit', amount: '700', date: TODAY, description: 'Temp deposit' },
    });
    assert.equal(man.status, 'created');
    assert.equal((await reverseOwnerBankEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, entryId: man.entryId, reason: 'Reversed temp deposit',
    })).status, 'reversed');
    // DBBL = 8500, bKash = 3500

    // 6. Expense create (500 Cash), update down to 350 Cash, plus second expense (200 Cash) deleted -> net Cash -350 => 2180
    const exp1 = await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryName: 'Utilities', amount: '500', paymentMethod: 'Cash', date: TODAY },
    });
    assert.equal((await updateOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, expenseId: exp1.expenseId,
      payload: { categoryName: 'Utilities', amount: '350', notes: 'Adjusted' },
    })).status, 'updated');
    const exp2 = await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryName: 'Snacks', amount: '200', paymentMethod: 'Cash', date: TODAY },
    });
    assert.equal((await deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, moduleKey: 'expense', recordId: exp2.expenseId, reason: 'Duplicate',
    })).status, 'deleted');
    // Cash: 2530 - 350 = 2180

    // 7. Finance: Owner Investment +4000 Cash, Loan Received +1000 Bank (DBBL), Owner Withdrawal -500 Cash
    const fp = await addOwnerFinancePerson(h.scope, {
      token: h.token, payload: { name: 'Founder', roles: ['Owner', 'Lender'] },
    });
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: fp.id, roleType: 'Owner', type: 'Owner Investment', amount: '4000', paymentMethod: 'Cash', date: TODAY },
    })).status, 'created');
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: fp.id, roleType: 'Lender', type: 'Loan Received', amount: '1000', paymentMethod: 'Bank', bankAccountId: b1.id, date: TODAY },
    })).status, 'created');
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: fp.id, roleType: 'Owner', type: 'Owner Withdrawal', amount: '500', paymentMethod: 'Cash', date: TODAY },
    })).status, 'created');
    // Cash: 2180 + 4000 - 500 = 5680; DBBL: 8500 + 1000 = 9500; OwnerCapital=3500, Loan=1000

    // 8. Customer Advance +900 Cash, then Advance Refund -250 Cash -> Cash = 5680 + 900 - 250 = 6330, CusCredit = 650
    assert.equal((await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, customerId: cusId, amount: '900', method: 'Cash', payDate: TODAY,
    })).status, 'created');
    assert.equal((await refundOwnerCustomerAdvance(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, customerId: cusId, amount: '250', method: 'Cash', payDate: TODAY,
    })).status, 'created');

    // 9. Vendor dual-balance: seed payable=1200, Vendor Pay 400 Cash (Cash=5930, Payable=800),
    //    Vendor Issue 2 bags @ 500 = 1000 (Stock 5->3, Receivable=1000),
    //    Vendor Receipt 300 Bank into bKash (bKash 3500->3800, Receivable=700).
    const vnd = await addOwnerVendor(h.scope, { token: h.token, payload: { name: 'Two-Way Vendor' } });
    h.sqlite.prepare(`UPDATE owner_vendors SET payable_paisa=120000 WHERE vendor_id=?`).run(vnd.id);
    assert.equal((await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Pay', amount: '400', method: 'Cash', entryDate: TODAY,
    })).status, 'created');
    assert.equal((await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Issue', items: [{ productId: 'PRD-000001', quantity: 2, unitValue: 500 }], entryDate: TODAY,
    })).status, 'created');
    assert.equal((await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Receipt', amount: '300', method: 'Bank', bankAccountId: b2.id, entryDate: TODAY,
    })).status, 'created');

    // === CONSERVATION ASSERTIONS ===
    // Expected Cash = 5930.00
    const liveSess = await readOwnerCashSession(h.shopDb);
    assert.equal(liveSess.expectedCash, 5930);

    // Close Day reconciles to exact 5930.00 with 0.00 variance!
    const closed = await closeOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      operationId: '78787878-7878-4787-8787-787878787878',
      countedCash: '5930', notes: 'Zero-variance Phase 3 conservation proof',
    });
    assert.equal(closed.status, 'closed');
    assert.equal(closed.expected, 5930);
    assert.equal(closed.variance, 0);

    // Stock = 3 bags; Customer = -650 (650 credit); Vendor = Payable 800 & Receivable 700 (never netted!)
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 3_000_000);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Current Due'], -650);
    const vDet = await readOwnerVendorDetail(h.shopDb, vnd.id);
    assert.equal(vDet.vendor.Payable, 800);
    assert.equal(vDet.vendor.Receivable, 700);

    // Every M09 HTTP analytics endpoint returns 200 on this real populated Shop D1 and matches Cash/Bank/Finance!
    const routes = new Map();
    const app = {
      get(path, ...handlers) { routes.set('GET ' + path, handlers); },
      post(path, ...handlers) { routes.set('POST ' + path, handlers); },
    };
    const env = { OWNER_ANALYTICS_ENABLED: 'true', OWNER_CATALOG_ENABLED: 'true', OWNER_MVP_PURCHASE_ENABLED: 'true' };
    registerOwnerAnalyticsRoutes(app, {
      protectLogin: async (c, next) => { c.env = env; return next(); },
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => ({ scope: h.scope }),
    });
    const invoke = async (method, path, body = undefined) => {
      const handlers = routes.get(method + ' ' + path);
      const c = {
        env,
        req: {
          header: n => (n.toLowerCase() === 'content-type' && body !== undefined ? 'application/json' : undefined),
          json: async () => body,
        },
        json: (payload, status = 200) => ({ status, body: payload }),
        notFound: () => ({ status: 404, body: null }),
      };
      let i = 0;
      const next = async () => (handlers[i] ? handlers[i++](c, next) : undefined);
      return next();
    };

    const dash = await invoke('GET', '/api/owner/dashboard');
    assert.equal(dash.status, 200);
    assert.equal(dash.body.data.cashBalance, 5930);
    assert.equal(dash.body.data.todayExpenseTotal, 350);
    assert.equal(dash.body.data.outstandingLoan, 1000);

    const dbRes = await invoke('POST', '/api/owner/daybook/transactions', { dateFrom: TODAY, dateTo: TODAY });
    assert.equal(dbRes.status, 200, 'DayBook route must succeed on live populated Phase 3 D1');
    assert.ok(dbRes.body.data.rows.length >= 6);

    const cbRes = await invoke('POST', '/api/owner/reports/cash-bank', { from: TODAY, to: TODAY });
    assert.equal(cbRes.status, 200);
    assert.equal(cbRes.body.data.cash.closing, 5930);
    assert.equal(cbRes.body.data.bankTotals.closing, 13300); // DBBL 9500 + bKash 3800
    assert.equal(cbRes.body.data.combined.closing, 19230);

    const bsRes = await invoke('POST', '/api/owner/reports/balance-sheet', { asOf: TODAY });
    assert.equal(bsRes.status, 200);
    assert.equal(bsRes.body.data.assets.cash, 5930);
    assert.equal(bsRes.body.data.assets.bank, 9500);
    assert.equal(bsRes.body.data.assets.mobileBanking, 3800);
    assert.equal(bsRes.body.data.liabilities.outstandingLoan, 1000);
    assert.equal(bsRes.body.data.equity.ownerCapital, 3500);

    for (const path of ['/api/owner/reports/sales', '/api/owner/reports/purchase', '/api/owner/reports/profit']) {
      const r = await invoke('POST', path, { from: TODAY, to: TODAY });
      assert.equal(r.status, 200, 'Expected 200 for ' + path);
    }
    const stRes = await invoke('GET', '/api/owner/reports/stock');
    assert.equal(stRes.status, 200);

    h.assertIntegrity();
  } finally { h.close(); }
});

test('T7 RED/GREEN: closed-session shortage and overage variances reconcile across Dashboard, Cash & Bank Report, Balance Sheet, DayBook, and live Cash Session expectedCash', async () => {
  const { openOwnerCashSession } = await import('../src/db/m03-owner-mvp-purchase.js');
  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'Variance Cement' });

    // Session 1: opens first-ever drawer with 500.00 (carried_opening_paisa), 2 bags cash sale = 1540.00 expected cash.
    const open1 = await openOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      operationId: '71717171-7171-4717-8717-717171717100',
      openingCash: '500', notes: 'First-day drawer float',
    });
    assert.equal(open1.status, 'started');
    const cs1 = h.sqlite.prepare(`SELECT sequence FROM owner_mvp_cash_sessions WHERE status='Open'`).get().sequence;
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs1, date: TODAY });
    h.seedCashSale({ cashSequence: cs1, lotSequence: 1, qtyMicro: 2_000_000, unitPricePaisa: 52000 });
    assert.equal((await readOwnerCashSession(h.shopDb)).expectedCash, 1540);

    // Close Session 1 with a -50.00 shortage (counted = 1490.00).
    const close1 = await closeOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      operationId: '71717171-7171-4717-8717-717171717101',
      countedCash: '1490', notes: 'Shortage on count',
    });
    assert.equal(close1.status, 'closed');
    assert.equal(close1.variance, -50);

    const snap1 = await loadOwnerOperationalSnapshot(h.shopDb, { today: TODAY });
    assert.equal(snap1.dashboardStats.cashBalance, 1490, 'Dashboard cashBalance must reflect first-day opening + closed-session shortage');
    assert.equal(projectCashBankReport(snap1, { from: TODAY, to: TODAY }, TODAY).cash.closing, 1490, 'Cash & Bank Report must reflect first-day opening + closed-session shortage');
    assert.equal(projectBalanceSheetReport(snap1, TODAY).assets.cash, 1490, 'Balance Sheet cash must reflect first-day opening + closed-session shortage');
    const db1 = projectDayBookCompleteSnapshot(snap1.daybookSnapshot, { dateFrom: TODAY, dateTo: TODAY }, true);
    assert.ok(db1.rows.length >= 2);

    // Session 2: opens carrying 1490.00 counted cash, +1 bag cash sale (520.00) => 2010.00 expected cash.
    const open2 = await openOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      operationId: '71717171-7171-4717-8717-717171717102',
      openingCash: '1490', notes: 'Day 2 open',
    });
    assert.equal(open2.status, 'started');
    const cs2 = h.sqlite.prepare(`SELECT sequence FROM owner_mvp_cash_sessions WHERE status='Open'`).get().sequence;
    h.seedCashSale({ cashSequence: cs2, lotSequence: 1, qtyMicro: 1_000_000, unitPricePaisa: 52000 });
    assert.equal((await readOwnerCashSession(h.shopDb)).expectedCash, 2010);

    // Close Session 2 with a +25.00 overage (counted = 2035.00).
    const close2 = await closeOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      operationId: '71717171-7171-4717-8717-717171717103',
      countedCash: '2035', notes: 'Overage on count',
    });
    assert.equal(close2.status, 'closed');
    assert.equal(close2.variance, 25);

    // Session 3 opens carrying 2035.00 -> live expectedCash and all Analytics projections must match at 2035.00!
    const open3 = await openOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      operationId: '71717171-7171-4717-8717-717171717104',
      openingCash: '2035', notes: 'Day 3 open',
    });
    assert.equal(open3.status, 'started');
    const liveSess = await readOwnerCashSession(h.shopDb);
    assert.equal(liveSess.expectedCash, 2035);

    const snap3 = await loadOwnerOperationalSnapshot(h.shopDb, { today: TODAY });
    assert.equal(snap3.dashboardStats.cashBalance, liveSess.expectedCash);
    assert.equal(projectCashBankReport(snap3, { from: TODAY, to: TODAY }, TODAY).cash.closing, liveSess.expectedCash);
    assert.equal(projectBalanceSheetReport(snap3, TODAY).assets.cash, liveSess.expectedCash);
    const db3 = projectDayBookCompleteSnapshot(snap3.daybookSnapshot, { dateFrom: TODAY, dateTo: TODAY }, true);
    assert.ok(db3.rows.length >= 3);

    h.assertIntegrity();
  } finally { h.close(); }
});
