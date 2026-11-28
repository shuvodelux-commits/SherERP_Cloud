import test from 'node:test';
import assert from 'node:assert/strict';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { readOwnerPartiesDirectory } from '../src/db/m03-owner-parties-read.js';
import { loadOwnerOperationalSnapshot } from '../src/db/m03-owner-analytics-snapshot.js';
import {
  readOwnerSettingsBootstrap,
  readOwnerInvoiceDesignBootstrap,
  updateOwnerSettings,
  uploadOwnerInvoiceLogo,
  removeOwnerInvoiceLogo,
} from '../src/db/m03-owner-settings.js';
import {
  setOwnerProductStatus,
  adjustOwnerProductStock,
  addOwnerProductCategory,
  setOwnerProductCategoryStatus,
  addOwnerProductUnit,
  setOwnerProductUnitStatus,
  readOwnerProductLots,
  readOwnerUnpricedStockLots,
} from '../src/db/m03-owner-products-master.js';
import {
  listOwnerSalesDrafts,
  readOwnerSalesDraft,
  readOwnerSalesDraftPreview,
  saveOwnerSalesDraft,
  updateOwnerSalesDraft,
  deleteOwnerSalesDraft,
  findOwnerSalesByPhone,
  previewOwnerPosProfit,
} from '../src/db/m03-owner-pos-drafts.js';
import {
  readOwnerBankAccountsBootstrap,
  readOwnerSalesBankAccounts,
  addOwnerBankAccount,
  updateOwnerBankAccount,
  setOwnerBankAccountStatus,
  readOwnerBankTransfers,
  transferOwnerBankAccounts,
  readOwnerBankLedger,
  addOwnerBankManualEntry,
  reverseOwnerBankEntry,
  readOwnerCashReconciliationRows,
  readOwnerCashReconciliationCandidates,
  saveOwnerCashReconciliationExplanation,
} from '../src/db/m03-owner-bank-cash.js';
import {
  readOwnerExpenseSettingsBootstrap,
  readOwnerExpensePayees,
  addOwnerExpenseCategory,
  updateOwnerExpenseCategory,
  setOwnerExpenseCategoryStatus,
  addOwnerExpensePayee,
  updateOwnerExpensePayee,
  setOwnerExpensePayeeStatus,
  readOwnerExpenseBootstrap,
  addOwnerExpense,
  readOwnerExpenseLedger,
  readOwnerExpenseDetail,
  updateOwnerExpense,
  readOwnerFinanceBootstrap,
  addOwnerFinancePerson,
  updateOwnerFinancePerson,
  setOwnerFinancePersonStatus,
  addOwnerFinanceTransaction,
  readOwnerFinanceLedger,
} from '../src/db/m03-owner-expense-finance.js';
import {
  readOwnerCustomerDetail,
  updateOwnerCustomer,
  deleteOwnerCustomer,
  receiveOwnerCustomerPayment,
  refundOwnerCustomerAdvance,
  readOwnerCustomerPaymentContext,
  readOwnerInvoicePaymentContext,
  updateOwnerSupplier,
  setOwnerSupplierStatus,
  readOwnerCounterBootstrap,
  readOwnerCounterCustomers,
  readOwnerCounterSuppliers,
  readOwnerCustomerLedgerPage,
  readOwnerCustomerLedgerStatement,
  readOwnerSupplierLedgerPage,
  readOwnerSupplierLedgerStatement,
} from '../src/db/m03-owner-party-counter.js';
import {
  readOwnerPurchaseForUpdate,
  updateOwnerPurchase,
  searchOwnerPurchasesForReturn,
  readOwnerPurchaseForReturn,
  completeOwnerPurchaseReturn,
  readOwnerPurchaseReturnHistory,
  readOwnerPurchaseReturnDetail,
  readOwnerSaleForUpdate,
  updateOwnerSale,
  searchOwnerCustomersForReturn,
  readOwnerCustomerInvoicesForReturn,
  completeOwnerReturnBatch,
  readOwnerReturnHistory,
  readOwnerReturnDetail,
  readOwnerReturnBatchDetail,
  updateOwnerSalesReturn,
  deleteOwnerSalesReturn,
} from '../src/db/m03-owner-returns-edits.js';
import {
  readOwnerRolesBootstrap,
  addOwnerRole,
  updateOwnerRole,
  setOwnerRoleStatus,
  deleteOwnerRole,
  readOwnerUsersBootstrap,
  createOwnerUser,
  updateOwnerUser,
  resetOwnerUserPassword,
  setOwnerUserStatus,
  deleteOwnerUser,
  readOwnerVendorsBootstrap,
  addOwnerVendor,
  updateOwnerVendor,
  setOwnerVendorStatus,
  readOwnerVendorDetail,
  recordOwnerVendorEntry,
} from '../src/db/m03-owner-staff-vendors.js';
import {
  readOwnerRecordForEdit,
  updateOwnerEditableRecord,
} from '../src/db/m03-owner-delete-engine.js';
import { registerOwnerStaffVendorsRoutes } from '../src/modules/m04-owner-staff-vendors-routes.js';
import { registerOwnerPartyCounterRoutes } from '../src/modules/m08-owner-party-counter-routes.js';

test('1. m03-owner-parties-read (#901): reads unified Suppliers + Customers from real SQLite', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedSupplier({ name: 'Bengal Traders', phone: '01711111111' });
    h.seedCustomer({ name: 'Rahim Builders', phone: '01822222222' });
    const dir = await readOwnerPartiesDirectory(h.shopDb, { includeCustomers: true });
    assert.equal(dir.parties.length, 2);
    assert.ok(dir.parties.some(p => p.roles.includes('Supplier')));
    assert.ok(dir.parties.some(p => p.roles.includes('Customer')));
    h.assertIntegrity();
  } finally { h.close(); }
});

test('2. m03-owner-analytics-snapshot (#902/#911): loads live operational snapshot from real SQLite', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct();
    h.seedSupplier();
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ cashSequence: cs });
    h.seedCashSale({ cashSequence: cs, lotSequence: 1 });
    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today: '2026-11-28' });
    assert.equal(snap.activeProducts.length, 1);
    assert.equal(snap.activeProducts[0]['Current Stock'], 8);
    assert.equal(snap.activePurchases.length, 1);
    assert.equal(snap.allSales.length, 1);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('3. m03-owner-settings (#903): reads and updates settings & invoice logo on real SQLite', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const boot = await readOwnerSettingsBootstrap(h.shopDb);
    assert.ok(boot && typeof boot === 'object');
    const upd = await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: { shop_name: 'Kathmohol Hardware', currency_symbol: '৳' },
    });
    assert.equal(upd.status, 'saved');
    const design = await readOwnerInvoiceDesignBootstrap(h.shopDb);
    assert.ok(design && typeof design === 'object');
    const logoUp = await uploadOwnerInvoiceLogo(h.scope, {
      token: h.token,
      base64: Buffer.from('fake-png-bytes').toString('base64'),
      mimeType: 'image/png',
    });
    assert.equal(logoUp.status, 'saved');
    const logoRm = await removeOwnerInvoiceLogo(h.scope, { token: h.token });
    assert.equal(logoRm.status, 'removed');
    h.assertIntegrity();
  } finally { h.close(); }
});

test('4. m03-owner-products-master (#904/#913): categories, units, status, stock adjust, and lots on real SQLite', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    h.seedSupplier();
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ cashSequence: cs });

    const cat = await addOwnerProductCategory(h.scope, { token: h.token, name: 'Cement & Sand' });
    assert.equal(cat.status, 'created');
    assert.equal((await setOwnerProductCategoryStatus(h.scope, { token: h.token, categoryId: cat.id, status: 'Inactive' })).status, 'updated');

    const unit = await addOwnerProductUnit(h.scope, { token: h.token, name: 'Truck' });
    assert.equal(unit.status, 'created');
    assert.equal((await setOwnerProductUnitStatus(h.scope, { token: h.token, unitId: unit.id, status: 'Inactive' })).status, 'updated');

    assert.equal((await setOwnerProductStatus(h.scope, { token: h.token, productId: 'PRD-000001', status: 'Inactive' })).status, 'updated');
    assert.equal((await setOwnerProductStatus(h.scope, { token: h.token, productId: 'PRD-000001', status: 'Active' })).status, 'updated');

    const adj = await adjustOwnerProductStock(h.scope, { token: h.token, productId: 'PRD-000001', delta: 5, note: 'Audit count' });
    assert.equal(adj.status, 'adjusted');
    assert.equal(adj.stock, 15);
    assert.equal((await adjustOwnerProductStock(h.scope, { token: h.token, productId: 'PRD-000001', delta: -50, note: 'Underflow' })).status, 'conflict');

    const lots = await readOwnerProductLots(h.shopDb, 'PRD-000001');
    assert.equal(lots.length, 1);
    assert.equal(lots[0].unitCost, 450);
    const unpriced = await readOwnerUnpricedStockLots(h.shopDb);
    assert.equal(unpriced.count, 0);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('5. m03-owner-pos-drafts (#905): draft CRUD, phone history, and profit preview on real SQLite', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct();
    h.seedSupplier();
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ cashSequence: cs });
    h.seedCashSale({ cashSequence: cs, lotSequence: 1, customerPhone: '01811000001' });

    const saved = await saveOwnerSalesDraft(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        customerName: 'Karim Uddin',
        customerPhone: '01811000001',
        items: [{ productId: 'PRD-000001', productName: 'Cement 50kg', qty: 2, unitPrice: 520 }],
      },
    });
    assert.equal(saved.status, 'created');
    assert.equal((await listOwnerSalesDrafts(h.shopDb)).length, 1);
    const read = await readOwnerSalesDraft(h.shopDb, saved.draftId);
    assert.equal(read.version, 1);
    const preview = await readOwnerSalesDraftPreview(h.shopDb, saved.draftId);
    assert.equal(preview.grandTotal, 1040);

    const upd = await updateOwnerSalesDraft(h.scope, {
      token: h.token,
      draftId: saved.draftId,
      expectedVersion: 1,
      payload: {
        customerName: 'Karim Uddin',
        customerPhone: '01811000001',
        items: [{ productId: 'PRD-000001', productName: 'Cement 50kg', qty: 3, unitPrice: 520 }],
      },
    });
    assert.equal(upd.status, 'updated');
    assert.equal(upd.version, 2);

    const byPhone = await findOwnerSalesByPhone(h.shopDb, { phone: '01811000001' });
    assert.equal(byPhone.length, 1);

    const profit = await previewOwnerPosProfit(h.shopDb, {
      items: [{ productId: 'PRD-000001', qty: 2, unitPrice: 520 }],
    });
    assert.equal(profit.totalRevenue, 1040);
    assert.equal(profit.grossProfit, 140);

    const del = await deleteOwnerSalesDraft(h.scope, {
      token: h.token,
      draftId: saved.draftId,
      expectedVersion: 2,
      reason: 'Customer cancelled',
    });
    assert.equal(del.status, 'deleted');
    h.assertIntegrity();
  } finally { h.close(); }
});

test('6. m03-owner-bank-cash (#906): bank accounts, transfers, manual entry/reversal, and cash recon on real SQLite', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const cs = h.seedOpenCashSession();
    const b1 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Main DBBL', bankName: 'DBBL', accountType: 'Bank', accountNumber: '101', openingBalance: '10000' },
    });
    assert.equal(b1.status, 'created');
    const b2 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'bKash Merchant', bankName: 'bKash', accountType: 'MFS', accountNumber: '01711', openingBalance: '2000' },
    });
    assert.equal(b2.status, 'created');
    assert.equal((await updateOwnerBankAccount(h.scope, {
      token: h.token,
      bankAccountId: b1.id,
      payload: { accountName: 'Main DBBL Corp', bankName: 'DBBL', accountType: 'Bank', accountNumber: '101' },
    })).status, 'updated');
    assert.equal((await setOwnerBankAccountStatus(h.scope, { token: h.token, bankAccountId: b2.id, status: 'Active' })).status, 'updated');
    assert.equal((await readOwnerSalesBankAccounts(h.shopDb)).length, 2);

    const xfer = await transferOwnerBankAccounts(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { fromAccountId: b1.id, toAccountId: b2.id, amount: '1500', date: '2026-11-28', note: 'Top up' },
    });
    assert.equal(xfer.status, 'created');
    assert.equal((await readOwnerBankTransfers(h.shopDb)).length, 1);

    const manual = await addOwnerBankManualEntry(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { bankAccountId: b1.id, direction: 'credit', amount: '500', date: '2026-11-28', note: 'Interest' },
    });
    assert.equal(manual.status, 'created');
    const ledger = await readOwnerBankLedger(h.shopDb, { bankAccountId: b1.id });
    assert.equal(ledger.status, 'ok');
    assert.ok(ledger.data.entries.length >= 2);
    const rev = await reverseOwnerBankEntry(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      entryId: manual.entryId,
      reason: 'Posted in error',
    });
    assert.equal(rev.status, 'reversed');

    const reconRows = await readOwnerCashReconciliationRows(h.shopDb);
    assert.equal(reconRows.rows.length, 1);
    const sid = 'CS-' + String(cs).padStart(6, '0');
    const cands = await readOwnerCashReconciliationCandidates(h.shopDb, { sessionId: sid, phase: 'Closing' });
    assert.equal(cands.status, 'ok');
    const savedRecon = await saveOwnerCashReconciliationExplanation(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      sessionId: sid,
      phase: 'Closing',
      entryIds: ['ENT-1'],
    });
    assert.equal(savedRecon.status, 'saved');
    h.assertIntegrity();
  } finally { h.close(); }
});

test('7. m03-owner-expense-finance (#907/#913): categories, payees, expenses, and finance persons/tx on real SQLite', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedOpenCashSession();
    const cat = await addOwnerExpenseCategory(h.scope, { token: h.token, payload: { name: 'Electricity', description: 'DESCO' } });
    assert.equal(cat.status, 'created');
    assert.equal((await updateOwnerExpenseCategory(h.scope, { token: h.token, categoryId: cat.id, payload: { name: 'Power Bill', description: 'DESCO' } })).status, 'updated');
    assert.equal((await setOwnerExpenseCategoryStatus(h.scope, { token: h.token, categoryId: cat.id, status: 'Active' })).status, 'updated');

    const payee = await addOwnerExpensePayee(h.scope, { token: h.token, payload: { name: 'DESCO Office', phone: '01700000001' } });
    assert.equal(payee.status, 'created');
    assert.equal((await updateOwnerExpensePayee(h.scope, { token: h.token, payeeId: payee.id, payload: { name: 'DESCO Rajshahi', phone: '01700000001' } })).status, 'updated');
    assert.equal((await setOwnerExpensePayeeStatus(h.scope, { token: h.token, payeeId: payee.id, status: 'Active' })).status, 'updated');

    assert.equal((await readOwnerExpenseSettingsBootstrap(h.shopDb)).categories.length, 1);
    assert.equal((await readOwnerExpensePayees(h.shopDb)).length, 1);
    assert.equal((await readOwnerExpenseBootstrap(h.shopDb)).categories.length, 1);

    const fp = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Rahim Mia', roles: ['Lender', 'Borrower'], phone: '01800000001' },
    });
    assert.equal(fp.status, 'created');
    assert.equal((await updateOwnerFinancePerson(h.scope, { token: h.token, personId: fp.id, payload: { name: 'Rahim Mia', roles: ['Lender', 'Borrower'] } })).status, 'updated');
    assert.equal((await setOwnerFinancePersonStatus(h.scope, { token: h.token, personId: fp.id, status: 'Active' })).status, 'updated');
    assert.equal((await readOwnerFinanceBootstrap(h.shopDb)).persons.length, 1);

    // Fund drawer via canonical Loan Received before recording Cash expense.
    const tx1 = await addOwnerFinanceTransaction(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { personId: fp.id, roleType: 'Lender', type: 'Loan Received', amount: '50000', date: '2026-11-28' },
    });
    assert.equal(tx1.status, 'created');
    const finLed = await readOwnerFinanceLedger(h.shopDb, { personId: fp.id });
    assert.equal(finLed.roleTotals.Lender, 50000);

    const exp = await addOwnerExpense(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { categoryId: cat.id, categoryName: 'Power Bill', payeeId: payee.id, payeeName: 'DESCO Rajshahi', amount: '1250.50', date: '2026-11-28' },
    });
    assert.equal(exp.status, 'created');
    assert.ok(await readOwnerExpenseDetail(h.shopDb, exp.expenseId));
    assert.equal((await updateOwnerExpense(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      expenseId: exp.expenseId,
      payload: { categoryName: 'Power Bill', amount: '1300' },
    })).status, 'updated');
    assert.equal((await readOwnerExpenseLedger(h.shopDb, { dateFrom: '2026-11-01', dateTo: '2026-11-30' })).totalAmount, 1300);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('8. m03-owner-party-counter (#908): customer/supplier detail, updates, payments, counter, and ledgers on real SQLite', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct();
    const supId = h.seedSupplier();
    const cusId = h.seedCustomer();
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs });
    const sale = h.seedCashSale({ cashSequence: cs, lotSequence: 1 });

    assert.ok(await readOwnerCustomerDetail(h.shopDb, cusId));
    assert.equal((await updateOwnerCustomer(h.scope, {
      token: h.token,
      customerId: cusId,
      payload: { name: 'Karim Traders', phone: '01811000001', address: 'Mirpur 10', fatherName: 'Rahman', relationType: 'Father', notes: '' },
    })).status, 'updated');

    const pay = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, customerId: cusId, amount: '500', method: 'Cash', note: 'Advance', payDate: '2026-11-28',
    });
    assert.equal(pay.status, 'created');
    const ref = await refundOwnerCustomerAdvance(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, customerId: cusId, amount: '100', method: 'Cash', note: 'Partial refund', payDate: '2026-11-28',
    });
    assert.equal(ref.status, 'created');

    assert.ok(await readOwnerCustomerPaymentContext(h.shopDb, cusId));
    assert.ok(await readOwnerInvoicePaymentContext(h.shopDb, sale.invoiceId));
    assert.equal((await updateOwnerSupplier(h.scope, {
      token: h.token, supplierId: supId, payload: { name: 'Acme Cement Ltd', phone: '01711000001', address: 'Dhaka', notes: '' },
    })).status, 'updated');
    assert.equal((await setOwnerSupplierStatus(h.scope, { token: h.token, supplierId: supId, status: 'Active' })).status, 'updated');

    assert.ok(await readOwnerCounterBootstrap(h.shopDb));
    assert.equal((await readOwnerCounterCustomers(h.shopDb)).length, 1);
    assert.equal((await readOwnerCounterSuppliers(h.shopDb)).length, 1);
    assert.equal((await readOwnerCustomerLedgerPage(h.shopDb, { partyId: cusId })).rows.length, 2);
    assert.ok(await readOwnerCustomerLedgerStatement(h.shopDb, { partyId: cusId, from: '2026-11-01', to: '2026-11-30' }));
    assert.equal((await readOwnerSupplierLedgerPage(h.shopDb, { partyId: supId })).rows.length, 1);
    assert.ok(await readOwnerSupplierLedgerStatement(h.shopDb, { partyId: supId, from: '2026-11-01', to: '2026-11-30' }));

    assert.equal((await deleteOwnerCustomer(h.scope, { token: h.token, customerId: cusId })).status, 'conflict');
    assert.equal((await refundOwnerCustomerAdvance(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, customerId: cusId, amount: '400', method: 'Cash', note: 'Final refund', payDate: '2026-11-28',
    })).status, 'created');
    assert.equal((await deleteOwnerCustomer(h.scope, { token: h.token, customerId: cusId })).status, 'deleted');
    h.assertIntegrity();
  } finally { h.close(); }
});

test('9. m03-owner-returns-edits (#909): purchase/sale edits, purchase returns, and batch returns on real SQLite', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct();
    const supId = h.seedSupplier();
    const cusId = h.seedCustomer({ phone: '01811000001' });
    const cs = h.seedOpenCashSession();
    const pur = h.seedCreditPurchase({ supplierId: supId, cashSequence: cs });
    const sale = h.seedCashSale({ cashSequence: cs, lotSequence: 1, customerPhone: '01811000001' });

    assert.ok(await readOwnerPurchaseForUpdate(h.shopDb, pur.purchaseId));
    assert.equal((await updateOwnerPurchase(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, purchaseId: pur.purchaseId, payload: { reason: 'Note fix' },
    })).status, 'updated');
    assert.equal((await searchOwnerPurchasesForReturn(h.shopDb, 'PUR')).length, 1);
    assert.ok(await readOwnerPurchaseForReturn(h.shopDb, pur.purchaseId));

    const pr = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { purchaseId: pur.purchaseId, date: '2026-11-28', refundMethod: 'Cash', reason: 'Damaged', items: [{ productId: 'PRD-000001', quantity: 1, unitCost: 450 }] },
    });
    assert.equal(pr.status, 'created');
    assert.equal((await readOwnerPurchaseReturnHistory(h.shopDb)).length, 1);
    assert.ok(await readOwnerPurchaseReturnDetail(h.shopDb, pr.returnId));

    assert.ok(await readOwnerSaleForUpdate(h.shopDb, sale.invoiceId));
    assert.equal((await updateOwnerSale(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, invoiceId: sale.invoiceId, payload: { reason: 'Phone correction' },
    })).status, 'updated');

    assert.equal((await searchOwnerCustomersForReturn(h.shopDb, 'Karim')).length, 1);
    assert.equal((await readOwnerCustomerInvoicesForReturn(h.shopDb, cusId)).length, 1);

    const rb = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { invoiceId: sale.invoiceId, date: '2026-11-28', refundMethod: 'Cash', reason: 'Returned bag', items: [{ productId: 'PRD-000001', quantity: 1, unitPrice: 520 }] },
    });
    assert.equal(rb.status, 'created');
    assert.ok((await readOwnerReturnHistory(h.shopDb)).length >= 1);
    assert.ok(await readOwnerReturnDetail(h.shopDb, rb.batchId));
    assert.ok(await readOwnerReturnBatchDetail(h.shopDb, rb.batchId));
    assert.equal((await updateOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, payload: { returnId: rb.batchId, reason: 'Clarified note' },
    })).status, 'updated');
    assert.equal((await deleteOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, returnId: rb.batchId, reason: 'Duplicate entry',
    })).status, 'deleted');
    h.assertIntegrity();
  } finally { h.close(); }
});

test('10. m03-owner-staff-vendors (#910): roles, users with last-admin guard, and vendors on real SQLite', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const role = await addOwnerRole(h.scope, { token: h.token, payload: { name: 'Cashier', permissions: { pos: true } } });
    assert.equal(role.status, 'created');
    assert.equal((await updateOwnerRole(h.scope, { token: h.token, roleId: role.id, payload: { name: 'Senior Cashier', permissions: { pos: true, reports: true } } })).status, 'updated');
    assert.equal((await setOwnerRoleStatus(h.scope, { token: h.token, roleId: role.id, status: 'Active' })).status, 'updated');
    assert.equal((await readOwnerRolesBootstrap(h.shopDb)).roles.length, 1);

    const admin = await createOwnerUser(h.scope, {
      token: h.token, payload: { name: 'Shop Admin', mobile: '01711000010', role: 'Administrator', password: 'StrongPassword1' },
    });
    assert.equal(admin.status, 'created');
    assert.equal((await setOwnerUserStatus(h.scope, { token: h.token, userId: admin.id, status: 'Inactive' })).status, 'conflict');
    assert.equal((await deleteOwnerUser(h.scope, { token: h.token, userId: admin.id })).status, 'conflict');

    const clerk = await createOwnerUser(h.scope, {
      token: h.token, payload: { name: 'Sales Clerk', mobile: '01711000011', role: 'Senior Cashier', password: 'ClerkPassword1' },
    });
    assert.equal(clerk.status, 'created');
    assert.equal((await updateOwnerUser(h.scope, { token: h.token, userId: clerk.id, payload: { name: 'Sales Clerk 2', mobile: '01711000011', role: 'Senior Cashier' } })).status, 'updated');
    assert.equal((await resetOwnerUserPassword(h.scope, { token: h.token, userId: clerk.id, password: 'NewClerkPassword2' })).status, 'updated');
    assert.equal((await setOwnerUserStatus(h.scope, { token: h.token, userId: clerk.id, status: 'Inactive' })).status, 'updated');
    assert.equal((await readOwnerUsersBootstrap(h.shopDb)).users.length, 2);
    assert.equal((await deleteOwnerUser(h.scope, { token: h.token, userId: clerk.id })).status, 'deleted');
    assert.equal((await deleteOwnerRole(h.scope, { token: h.token, roleId: role.id })).status, 'deleted');

    const vnd = await addOwnerVendor(h.scope, { token: h.token, payload: { name: 'Metro Ceramics', phone: '01911000001' } });
    assert.equal(vnd.status, 'created');
    assert.equal((await updateOwnerVendor(h.scope, { token: h.token, vendorId: vnd.id, payload: { name: 'Metro Ceramics Ltd', phone: '01911000001' } })).status, 'updated');
    assert.equal((await setOwnerVendorStatus(h.scope, { token: h.token, vendorId: vnd.id, status: 'Active' })).status, 'updated');
    assert.equal((await readOwnerVendorsBootstrap(h.shopDb)).vendors.length, 1);

    h.seedOpenCashSession();
    const cusFund = h.seedCustomer({ name: 'Drawer Funder' });
    assert.equal((await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, customerId: cusFund, amount: '5000', method: 'Cash', payDate: '2026-11-28',
    })).status, 'created');
    h.sqlite.prepare(`UPDATE owner_vendors SET payable_paisa=300000 WHERE vendor_id=?`).run(vnd.id);

    const ve = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id, entryType: 'Vendor Pay', amount: '2500', method: 'Cash', note: 'Advance', entryDate: '2026-11-28',
    });
    assert.equal(ve.status, 'created');
    assert.equal((await readOwnerVendorDetail(h.shopDb, vnd.id)).ledger.length, 1);

    const badType = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id, entryType: 'Vendor Payment', amount: '100', method: 'Cash', entryDate: '2026-11-28',
    });
    assert.equal(badType.status, 'invalid');
    h.assertIntegrity();
  } finally { h.close(); }
});

test('11. m03-owner-delete-engine (#911): read-for-edit and audited update on real SQLite', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedOpenCashSession();
    const cusId = h.seedCustomer();
    const pay = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, customerId: cusId, amount: '1500', method: 'Cash', note: 'Initial', payDate: '2026-11-28',
    });
    assert.equal(pay.status, 'created');
    const forEdit = await readOwnerRecordForEdit(h.shopDb, 'customer-payment', pay.entryId);
    assert.equal(forEdit.recordId, pay.entryId);
    assert.equal(forEdit.record.amount, 1500);

    const upd = await updateOwnerEditableRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, kind: 'customer-payment', recordId: pay.entryId,
      payload: { amount: 1550, reason: 'Corrected receipt' },
    });
    assert.equal(upd.status, 'updated');

    const vnd = await addOwnerVendor(h.scope, { token: h.token, payload: { name: 'Vendor Edit Test' } });
    h.sqlite.prepare(`UPDATE owner_vendors SET payable_paisa=150000 WHERE vendor_id=?`).run(vnd.id);
    const ve = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id, entryType: 'Vendor Pay', amount: '1000', method: 'Cash', entryDate: '2026-11-28',
    });
    assert.equal(ve.status, 'created');
    const vEdit = await readOwnerRecordForEdit(h.shopDb, 'vendor-payment', ve.entryId);
    assert.equal(vEdit.recordId, ve.entryId);
    const vUpd = await updateOwnerEditableRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, kind: 'vendor-payment', recordId: ve.entryId,
      payload: { amount: 1100, reason: 'Typo fix' },
    });
    assert.equal(vUpd.status, 'updated');
    h.assertIntegrity();
  } finally { h.close(); }
});

test('12. route security on real SQLite: client JSON body cannot spoof ownerSubject, token, or vendor entryType', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedOpenCashSession();
    const cusId = h.seedCustomer();
    const vnd = await addOwnerVendor(h.scope, { token: h.token, payload: { name: 'Guard Vendor' } });
    h.sqlite.prepare(`UPDATE owner_vendors SET payable_paisa=50000 WHERE vendor_id=?`).run(vnd.id);
    assert.equal((await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, customerId: cusId, amount: '500', method: 'Cash', payDate: '2026-11-28',
    })).status, 'created');
    const routes = new Map();
    const app = {
      get(path, ...handlers) { routes.set('GET ' + path, handlers); },
      post(path, ...handlers) { routes.set('POST ' + path, handlers); },
    };
    const env = {
      OWNER_STAFF_VENDORS_ENABLED: 'true',
      OWNER_PARTY_COUNTER_ENABLED: 'true',
      OWNER_WRITE_GRANTS_ENABLED: 'true',
    };
    const protectLogin = async (c, next) => { c.env = env; return next(); };
    const limitBody = async (_c, next) => next();
    const currentOwnerContext = async () => ({
      token: h.token,
      ownerSubject: h.ownerSubject,
      scope: h.scope,
    });
    registerOwnerStaffVendorsRoutes(app, { protectLogin, limitBody, currentOwnerContext });
    registerOwnerPartyCounterRoutes(app, { protectLogin, limitBody, currentOwnerContext });

    async function invoke(method, path, body) {
      const handlers = routes.get(method + ' ' + path);
      assert.ok(handlers, 'Missing route ' + method + ' ' + path);
      const c = {
        env,
        req: {
          header(name) { return name.toLowerCase() === 'content-type' ? 'application/json' : undefined; },
          param() { return ''; },
          async json() { return body; },
        },
        json(payload, status = 200) { return { status, body: payload }; },
        notFound() { return { status: 404, body: null }; },
      };
      let i = 0;
      const next = async () => (handlers[i] ? handlers[i++](c, next) : undefined);
      return next();
    }

    const vRes = await invoke('POST', '/api/owner/vendors/pay', {
      vendorId: vnd.id,
      amount: '250',
      method: 'Cash',
      entryDate: '2026-11-28',
      entryType: 'Vendor Receipt',
      ownerSubject: 'spoofed-attacker',
      token: 'b'.repeat(64),
    });
    assert.equal(vRes.status, 201);
    const vRow = h.sqlite.prepare(`SELECT entry_type, actor_id FROM owner_vendor_ledger WHERE entry_id=?`).get(vRes.body.data.entryId);
    assert.equal(vRow.entry_type, 'Vendor Pay');
    assert.equal(vRow.actor_id, 'google:' + h.ownerSubject);

    const cPay = await invoke('POST', '/api/owner/customers/receive-payment', {
      customerId: cusId,
      amount: '300',
      method: 'Cash',
      payDate: '2026-11-28',
      ownerSubject: 'spoofed-attacker',
      token: 'b'.repeat(64),
    });
    assert.equal(cPay.status, 201);
    const cPayRow = h.sqlite.prepare(`SELECT actor_id FROM owner_customer_ledger WHERE entry_id=?`).get(cPay.body.data.entryId);
    assert.equal(cPayRow.actor_id, 'google:' + h.ownerSubject);

    const cRef = await invoke('POST', '/api/owner/customers/refund-advance', {
      customerId: cusId,
      amount: '50',
      method: 'Cash',
      payDate: '2026-11-28',
      ownerSubject: 'spoofed-attacker',
      token: 'b'.repeat(64),
    });
    assert.equal(cRef.status, 201);
    const cRefRow = h.sqlite.prepare(`SELECT actor_id FROM owner_customer_ledger WHERE entry_id=?`).get(cRef.body.data.entryId);
    assert.equal(cRefRow.actor_id, 'google:' + h.ownerSubject);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('13. same-millisecond burst writes never collide on UNIQUE record IDs across owner modules', async () => {
  const h = await openRealOwnerShopDb();
  const realNow = Date.now;
  try {
    h.seedOpenCashSession();
    const cusId = h.seedCustomer();
    const fixedNow = realNow();
    Date.now = () => fixedNow;

    const b1 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Burst Bank A', bankName: 'DBBL', accountType: 'Bank', openingBalance: '100' },
    });
    const b2 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Burst Bank B', bankName: 'Brac', accountType: 'Bank', openingBalance: '200' },
    });
    assert.equal(b1.status, 'created');
    assert.equal(b2.status, 'created');
    assert.notEqual(b1.id, b2.id);

    const p1 = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, customerId: cusId, amount: '50', method: 'Cash', payDate: '2026-11-28',
    });
    const p2 = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, customerId: cusId, amount: '60', method: 'Cash', payDate: '2026-11-28',
    });
    assert.equal(p1.status, 'created');
    assert.equal(p2.status, 'created');
    assert.notEqual(p1.entryId, p2.entryId);

    const a1 = await updateOwnerEditableRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, kind: 'customer-payment', recordId: p1.entryId,
      payload: { amount: 55, reason: 'Burst 1' },
    });
    const a2 = await updateOwnerEditableRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, kind: 'customer-payment', recordId: p2.entryId,
      payload: { amount: 65, reason: 'Burst 2' },
    });
    assert.equal(a1.status, 'updated');
    assert.equal(a2.status, 'updated');
    assert.notEqual(a1.auditId, a2.auditId);

    const d1 = await saveOwnerSalesDraft(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { customerName: 'A', items: [{ productId: 'PRD-000001', qty: 1, unitPrice: 100 }] },
    });
    const d2 = await saveOwnerSalesDraft(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { customerName: 'B', items: [{ productId: 'PRD-000001', qty: 1, unitPrice: 100 }] },
    });
    assert.equal(d1.status, 'created');
    assert.equal(d2.status, 'created');
    assert.notEqual(d1.draftId, d2.draftId);
    assert.match(d1.draftId, /^DRF-[0-9]{6,}$/);

    const c1 = await addOwnerProductCategory(h.scope, { token: h.token, name: 'Burst Cat 1' });
    const c2 = await addOwnerProductCategory(h.scope, { token: h.token, name: 'Burst Cat 2' });
    assert.equal(c1.status, 'created');
    assert.equal(c2.status, 'created');
    assert.notEqual(c1.id, c2.id);

    h.assertIntegrity();
  } finally {
    Date.now = realNow;
    h.close();
  }
});
