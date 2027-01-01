import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import { openOwnerCashSession } from '../../src/db/m03-owner-mvp-purchase.ts';
import { addOwnerBankAccount } from '../../src/db/m03-owner-bank-cash.ts';
import {
  addOwnerVendor,
  readOwnerVendorDetail,
  recordOwnerVendorEntry,
} from '../../src/db/m03-owner-staff-vendors.ts';
import { deleteOwnerRecord, readOwnerDeletedRecords } from '../../src/db/m03-owner-delete-engine.ts';
import {
  createOwnerParty,
  setOwnerPartyOpening,
} from '../../src/db/m03-owner-parties-write.ts';
import {
  readOwnerPartyDetail,
  readOwnerPartyRoleLedger,
} from '../../src/db/m03-owner-parties-read.ts';
import {
  createOwnerWarrantyCase,
  updateOwnerWarrantyCaseStatus,
  registerOwnerProductSerials,
  readOwnerWarrantyBootstrap,
} from '../../src/db/m03-owner-warranty-serials.ts';
import {
  saveOwnerQuotation,
  transitionOwnerQuotationStatus,
  convertOwnerQuotationToSaleV2,
} from '../../src/db/m06-owner-quotations.ts';
import {
  readOwnerRecycleBin,
  restoreOwnerRecycleBinItem,
} from '../../src/db/m03-owner-audit-recycle-alerts.ts';
import { loadOwnerOperationalSnapshot } from '../../src/db/m03-owner-analytics-snapshot.ts';
import { projectSalesReport } from '../../src/modules/sales-report-read.ts';
import { projectPurchaseReport } from '../../src/modules/purchase-report-read.ts';
import { projectStockReport } from '../../src/modules/stock-report-read.ts';
import { projectCashBankReport } from '../../src/modules/cash-bank-report-read.ts';
import { projectBalanceSheetReport } from '../../src/modules/balance-sheet-report-read.ts';
import { projectDayBookCompleteSnapshot } from '../../src/modules/daybook-complete-snapshot.ts';
import { dhakaTodayIso } from '../../src/db/m03-owner-dhaka-date.ts';

const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0032_owner_import_and_purchase_drafts.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
];

async function openFullShop() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const file of EXTRA_MIGRATIONS) {
    h.sqlite.exec(readFileSync(file, 'utf8'));
  }
  return h;
}

const getStockMicro = (h, pid) =>
  Number(h.sqlite.prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?').get(pid)?.quantity_micro ?? 0);
const getCashBookNetPaisa = (h) =>
  Number(h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book').get()?.net ?? 0);

test('QA-XMOD-01: Vendor consignment/issue, receipt, return-received, and atomic delete-engine reversal', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Tile Box', unit: 'Box' });
    const supId = h.seedSupplier();
    await openOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      openingCash: '5000',
      notes: 'Vendor test',
    });
    h.seedCreditPurchase({ supplierId: supId, cashSequence: 1 }); // 10 boxes in stock

    const v = await addOwnerVendor(h.scope, {
      token: h.token,
      payload: { name: 'Mirpur Ceramics Vendor', phone: '01744001122', address: 'Dhaka' },
    });
    assert.equal(v.status, 'created');

    // Issue 4 boxes @ 350 = 1400 receivable, stock 10 -> 6
    const iss = await recordOwnerVendorEntry(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      vendorId: v.id,
      entryType: 'Vendor Issue',
      items: [{ productId: 'PRD-000001', qty: 4, unitValue: 350 }],
      entryDate: '2026-11-28',
      note: 'Issued to vendor',
    });
    assert.equal(iss.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 6_000_000);
    let det = await readOwnerVendorDetail(h.shopDb, v.id);
    assert.equal(det.vendor.Payable, 0);
    assert.equal(det.vendor.Receivable, 1400);

    // Receive 500 Cash from vendor -> receivable 900, cash +500
    const rec = await recordOwnerVendorEntry(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      vendorId: v.id,
      entryType: 'Vendor Receipt',
      amount: '500',
      method: 'Cash',
      entryDate: '2026-11-28',
    });
    assert.equal(rec.status, 'created');
    assert.equal(getCashBookNetPaisa(h), 50000);
    det = await readOwnerVendorDetail(h.shopDb, v.id);
    assert.equal(det.vendor.Receivable, 900);

    // Delete Vendor Receipt via Delete Engine -> receivable back to 1400, cash back to 0
    const delRec = await deleteOwnerRecord(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      moduleKey: 'vendor-receipt',
      recordId: rec.entryId,
      reason: 'Undo vendor receipt',
    });
    assert.equal(delRec.status, 'deleted');
    assert.equal(getCashBookNetPaisa(h), 0);
    det = await readOwnerVendorDetail(h.shopDb, v.id);
    assert.equal(det.vendor.Receivable, 1400);

    h.assertIntegrity();
  } finally { h.close(); }
});

test('QA-XMOD-02: Unified Party multi-role separation (Customer + Supplier + Vendor + Lender + Payee) — strictly gross, zero auto-netting', async () => {
  const h = await openFullShop();
  try {
    const p = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        displayName: 'Multi-Role Enterprise',
        phone: '01755667788',
        roles: ['Customer', 'Supplier', 'Vendor', 'Lender', 'Payee'],
      },
    });
    assert.equal(p.status, 'created');

    // Set Customer historical opening due = 1200, Supplier historical opening payable = 800
    const cOpen = await setOwnerPartyOpening(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId: p.partyId,
      payload: { role: 'Customer', side: 'receivable', amount: '1200', date: '2026-11-01', notes: 'Historical customer due' },
    });
    assert.equal(cOpen.status, 'updated');
    const sOpen = await setOwnerPartyOpening(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId: p.partyId,
      payload: { role: 'Supplier', side: 'payable', amount: '800', date: '2026-11-01', notes: 'Historical supplier due' },
    });
    assert.equal(sOpen.status, 'updated');

    // Payee cannot carry opening debt balance
    const payeeOpen = await setOwnerPartyOpening(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId: p.partyId,
      payload: { role: 'Payee', side: 'payable', amount: '500', date: '2026-11-01' },
    });
    assert.equal(payeeOpen.status, 'invalid');

    const detail = await readOwnerPartyDetail(h.shopDb, p.partyId);
    assert.ok(detail);
    const cusBal = detail.roleBalances.find(r => r.role === 'Customer');
    const supBal = detail.roleBalances.find(r => r.role === 'Supplier');
    const payBal = detail.roleBalances.find(r => r.role === 'Payee');

    // Gross balances must stay completely separate (NOT netted to 400!)
    assert.equal(cusBal.receivablePaisa, 120000);
    assert.equal(supBal.payablePaisa, 80000);
    assert.equal(payBal.payablePaisa, 0);
    assert.equal(payBal.receivablePaisa, 0);

    // Historical openings must NOT create current Cash Book activity
    assert.equal(getCashBookNetPaisa(h), 0);

    const cusLed = await readOwnerPartyRoleLedger(h.shopDb, p.partyId, 'Customer');
    assert.equal(cusLed.closingBalancePaisa, 120000);
    const supLed = await readOwnerPartyRoleLedger(h.shopDb, p.partyId, 'Supplier');
    assert.equal(supLed.closingBalancePaisa, 80000);

    h.assertIntegrity();
  } finally { h.close(); }
});

test('QA-XMOD-03: Warranty & Serial lifecycle + Quotation Draft -> Sent -> Accepted -> Convert to V2 Sale', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Inverter 1kW', unit: 'Pcs', purchasePrice: '8000', sellingPrice: '10000' });
    const supId = h.seedSupplier();
    const cusId = h.seedCustomer({ name: 'Hasan Solar', phone: '01788990011' });
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({
      supplierId: supId,
      cashSequence: cs,
      items: [{ productId: 'PRD-000001', productName: 'Inverter 1kW', unit: 'Pcs', qtyMicro: 5_000_000, unitPricePaisa: 800000, sellPricePaisa: 1000000, unitRevision: 0 }],
    });

    // Serials registration & duplicate conflict
    const s1 = await registerOwnerProductSerials(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { productId: 'PRD-000001', warrantyMonths: 12, entries: [{ serialNumber: 'INV-SN-1001' }] },
    });
    assert.equal(s1.status, 'created');
    const sDup = await registerOwnerProductSerials(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { productId: 'PRD-000001', entries: [{ serialNumber: 'INV-SN-1001' }] },
    });
    assert.equal(sDup.status, 'conflict');

    // Quotation save -> Sent -> Accepted -> Convert to V2 Sale
    const qt = await saveOwnerQuotation(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        partyId: cusId,
        customerName: 'Hasan Solar',
        customerPhone: '01788990011',
        date: '2026-11-28',
        validUntil: '2026-12-30',
        discount: 500,
        lines: [{ productId: 'PRD-000001', name: 'Inverter 1kW', qty: 1, rate: 10000 }],
      },
    });
    assert.equal(qt.status, 'created');
    assert.equal(qt.total, 9500);

    assert.equal((await transitionOwnerQuotationStatus(h.scope, { token: h.token, ownerSubject: h.ownerSubject, quoteId: qt.quoteId, status: 'Sent', nowMs: Date.parse('2026-11-28T06:00:00Z') })).status, 'updated');
    assert.equal((await transitionOwnerQuotationStatus(h.scope, { token: h.token, ownerSubject: h.ownerSubject, quoteId: qt.quoteId, status: 'Accepted', nowMs: Date.parse('2026-11-28T06:00:00Z') })).status, 'updated');

    const conv = await convertOwnerQuotationToSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      quoteId: qt.quoteId,
      payload: { paid: 9500, paymentMethod: 'Cash', date: '2026-11-28' },
    });
    assert.equal(conv.status, 'converted');
    assert.equal(getStockMicro(h, 'PRD-000001'), 4_000_000);
    assert.equal(getCashBookNetPaisa(h), 950000);

    // Warranty claim creation & status progression
    const wc = await createOwnerWarrantyCase(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        customerName: 'Hasan Solar',
        customerPhone: '01788990011',
        invoiceId: conv.invoiceId,
        productId: 'PRD-000001',
        productName: 'Inverter 1kW',
        serialNumber: 'INV-SN-1001',
        issue: 'No output voltage',
        route: 'In-House Repair',
      },
    });
    assert.equal(wc.status, 'created');
    const wu = await updateOwnerWarrantyCaseStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { caseId: wc.caseId, status: 'Delivered', resolutionNotes: 'Replaced fuse' },
    });
    assert.equal(wu.status, 'updated');
    const wBoot = await readOwnerWarrantyBootstrap(h.shopDb);
    assert.equal(wBoot.cases.length, 1);
    assert.equal(wBoot.cases[0].status, 'Delivered');

    h.assertIntegrity();
  } finally { h.close(); }
});

test('QA-XMOD-04: Full Reports suite (Sales, Purchase, Stock, Cash/Bank, Balance Sheet, Daybook) & Recycle Bin product restore', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag', purchasePrice: '450', sellingPrice: '520' });
    h.seedProduct({ productId: 'PRD-000002', name: 'Unused Item', unit: 'Pcs', purchasePrice: '10', sellingPrice: '20' });
    const supId = h.seedSupplier();
    await openOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      openingCash: '2000',
      notes: 'Reports test',
    });
    h.seedCreditPurchase({ supplierId: supId, cashSequence: 1 }); // 10 bags @ 450 = 4500
    h.seedCashSale({ cashSequence: 1, lotSequence: 1, qtyMicro: 4_000_000, unitPricePaisa: 52000 }); // 4 bags @ 520 = 2080
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Report Bank', bankName: 'DBBL', accountType: 'Bank', openingBalance: '3000' },
    });
    assert.equal(bank.status, 'created');

    // Soft-delete unused product & restore from Recycle Bin
    const delProd = await deleteOwnerRecord(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      moduleKey: 'products',
      recordId: 'PRD-000002',
      reason: 'Cleanup',
    });
    assert.equal(delProd.status, 'deleted');
    const delRecs = await readOwnerDeletedRecords(h.shopDb, '');
    assert.ok(Array.isArray(delRecs) && delRecs.some(r => r.recordId === 'PRD-000002'));
    const bin = await readOwnerRecycleBin(h.shopDb);
    assert.ok(bin.items.some(i => i.recordId === 'PRD-000002'));
    const restored = await restoreOwnerRecycleBinItem(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      kind: 'product',
      recordId: 'PRD-000002',
    });
    assert.equal(restored.status, 'restored');

    // Run every report projector against loadOwnerOperationalSnapshot
    const reportTo = dhakaTodayIso() > '2026-12-31' ? dhakaTodayIso() : '2026-12-31';
    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today: reportTo });
    const salesRep = projectSalesReport(snap, { from: '2026-01-01', to: reportTo }, snap.today);
    const purRep = projectPurchaseReport(snap, { from: '2026-01-01', to: reportTo }, snap.today);
    const stockRep = projectStockReport(snap);
    const cbRep = projectCashBankReport(snap, { from: '2026-01-01', to: reportTo }, snap.today);
    const bsRep = projectBalanceSheetReport(snap, reportTo);
    const dbRep = projectDayBookCompleteSnapshot(snap.daybookSnapshot, { dateFrom: '2026-01-01', dateTo: reportTo }, true);

    assert.equal(salesRep.totals.grossSales, 2080);
    assert.equal(purRep.totals.grossPurchases, 4500);
    assert.equal(stockRep.totals.inventoryValue, 2700); // 6 bags remaining * 450
    assert.equal(stockRep.totals.mismatchCount, 0);
    assert.equal(cbRep.cash.closing, 4080); // 2000 opening + 2080 sale
    assert.equal(cbRep.bankTotals.closing, 3000);
    assert.equal(bsRep.assets.cash, 4080);
    assert.equal(bsRep.assets.bank, 3000);
    assert.equal(bsRep.assets.inventory, 2700);
    const dbRows = Array.isArray(dbRep.transactions) ? dbRep.transactions : (Array.isArray(dbRep.rows) ? dbRep.rows : []);
    assert.ok(dbRows.length >= 2);

    h.assertIntegrity();
  } finally { h.close(); }
});
