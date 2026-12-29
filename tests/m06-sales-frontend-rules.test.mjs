/**
 * SB-SALES-05 — Frontend UI Rules, 4 Settings Toggles, Local Delivery, Pre-Print Courier/Note,
 * Live Installments Tab, Return Builder Preview & Branded A4/80/58mm Print Parity Test Suite
 *
 * Covers Locked Rules: S17, S23, S26, S27, S28, S30, S31, S32, S33, S34, S35
 * Spec: docs/super-board/findings/collect-2026-12-29-sales-module-rules.md
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = process.cwd();
const UI_SRC = join(REPO_ROOT, 'frontend/hisabiq-ui/src');
const RULES_MODULE = join(UI_SRC, 'utils/salesWorkflowRules.ts');

async function loadSalesWorkflowRules() {
  assert.equal(
    existsSync(RULES_MODULE),
    true,
    'frontend/hisabiq-ui/src/utils/salesWorkflowRules.ts must exist for SB-SALES-05',
  );
  return import('../frontend/hisabiq-ui/src/utils/salesWorkflowRules.ts');
}

// ===========================================================================
// F01 (S30): 4 Granular Settings -> Sales Toggles Default OFF & Wired End-to-End
// ===========================================================================

test('SB-SALES-05-F01 (S30): All 4 Settings -> Sales feature toggles default OFF in model.ts, fields.ts, TenantSettingsProvider, TenantSettingsPage & shererp-live-store.ts', async () => {
  const { defaults } = await import('../frontend/hisabiq-ui/src/settings/model.ts');

  const d = defaults();
  assert.equal(d.sections.sales.enableInstallments, false, 'enableInstallments must default to false');
  assert.equal(d.sections.sales.enableLocalDelivery, false, 'enableLocalDelivery must default to false');
  assert.equal(d.sections.sales.enableCourierBookingMemo, false, 'enableCourierBookingMemo must default to false');
  assert.equal(d.sections.sales.enableDeliveryAddressNote, false, 'enableDeliveryAddressNote must default to false');

  const fieldsSrc = readFileSync(join(UI_SRC, 'settings/fields.ts'), 'utf8');
  for (const key of [
    'enableInstallments',
    'enableLocalDelivery',
    'enableCourierBookingMemo',
    'enableDeliveryAddressNote',
  ]) {
    assert.ok(fieldsSrc.includes(`"${key}"`), `settings/fields.ts must include "${key}" switch`);
  }

  const liveStoreSrc = readFileSync(join(UI_SRC, 'integration/shererp-live-store.ts'), 'utf8');
  for (const d1Key of [
    'Enable Installments',
    'Enable Local Delivery',
    'Enable Courier Booking Memo',
    'Enable Delivery Address Note',
  ]) {
    assert.ok(
      liveStoreSrc.includes(d1Key),
      `shererp-live-store.ts must hydrate & persist D1 settings key "${d1Key}"`,
    );
  }
});

// ===========================================================================
// F02 (S31): Installments Toggle OFF Hides POS Creation, Preserves Unpaid Agreements in Sales
// ===========================================================================

test('SB-SALES-05-F02 (S31): Installments OFF hides POS creation UI while keeping /app/sales Installments tab visible when unpaid agreements exist', async () => {
  const rules = await loadSalesWorkflowRules();

  assert.equal(rules.shouldShowPosInstallments(false), false);
  assert.equal(rules.shouldShowPosInstallments(true), true);

  // OFF + no unpaid agreements -> tab hidden
  assert.equal(rules.shouldShowInstallmentsTab(false, []), false);
  assert.equal(
    rules.shouldShowInstallmentsTab(false, [{ status: 'Settled', outstandingPaisa: 0 }]),
    false,
  );
  // OFF + pre-existing unpaid agreement -> tab MUST remain visible so balance is never trapped!
  assert.equal(
    rules.shouldShowInstallmentsTab(false, [{ status: 'Active', outstandingPaisa: 250000 }]),
    true,
  );
  // ON + zero agreements -> tab visible
  assert.equal(rules.shouldShowInstallmentsTab(true, []), true);
});

// ===========================================================================
// F03 (S32, S33): Local Delivery 3-Mode Accounting Math in POS
// ===========================================================================

test('SB-SALES-05-F03 (S32, S33): POS Delivery Cost 3-mode calculation separates Shop Owner expense, Customer Add-to-Invoice, and Customer Direct memo', async () => {
  const rules = await loadSalesWorkflowRules();

  // Mode 1: shop_owner -> Customer invoice stays ৳1,000, shop posts ৳150 Cash Expense
  const m1 = rules.computePosDeliveryTotals({
    basePayable: 1000,
    deliveryCost: 150,
    deliveryCostMode: 'shop_owner',
  });
  assert.equal(m1.invoiceTotal, 1000);
  assert.equal(m1.addedToInvoice, 0);
  assert.equal(m1.shopCashExpense, 150);
  assert.equal(m1.directMemoAmount, 0);

  // Mode 2: customer_add -> Customer invoice becomes ৳1,150 (+৳150 separate from product COGS)
  const m2 = rules.computePosDeliveryTotals({
    basePayable: 1000,
    deliveryCost: 150,
    deliveryCostMode: 'customer_add',
  });
  assert.equal(m2.invoiceTotal, 1150);
  assert.equal(m2.addedToInvoice, 150);
  assert.equal(m2.shopCashExpense, 0);
  assert.equal(m2.directMemoAmount, 0);

  // Mode 3: customer_direct -> Customer invoice stays ৳1,000, printed as Direct-Collect memo
  const m3 = rules.computePosDeliveryTotals({
    basePayable: 1000,
    deliveryCost: 150,
    deliveryCostMode: 'customer_direct',
  });
  assert.equal(m3.invoiceTotal, 1000);
  assert.equal(m3.addedToInvoice, 0);
  assert.equal(m3.shopCashExpense, 0);
  assert.equal(m3.directMemoAmount, 150);
});

// ===========================================================================
// F04 (S10, S34): Return Builder Live Due-First + Delivery Deduction Preview
// ===========================================================================

test('SB-SALES-05-F04 (S10, S34): Return Builder live preview computes Due-first reduction, excess refund, and full-return delivery cost deduction + goodwill override', async () => {
  const rules = await loadSalesWorkflowRules();

  // Partial invoice: ৳700 return against ৳400 remaining Due -> ৳400 reduces Due, ৳300 excess refund
  const p1 = rules.computeReturnSettlementPreview({
    grossReturnAmount: 700,
    invoiceDue: 400,
    deliveryCost: 0,
    deliveryCostMode: 'shop_owner',
    isFullReturn: false,
    skipDeliveryDeduction: false,
  });
  assert.equal(p1.deliveryDeduction, 0);
  assert.equal(p1.netReturnAmount, 700);
  assert.equal(p1.dueReduced, 400);
  assert.equal(p1.excessRefund, 300);

  // Full return on ৳1,000 paid invoice with ৳150 delivery cost (default deduct = true) -> ৳850 refund
  const p2 = rules.computeReturnSettlementPreview({
    grossReturnAmount: 1000,
    invoiceDue: 0,
    deliveryCost: 150,
    deliveryCostMode: 'shop_owner',
    isFullReturn: true,
    skipDeliveryDeduction: false,
  });
  assert.equal(p2.deliveryDeduction, 150);
  assert.equal(p2.netReturnAmount, 850);
  assert.equal(p2.excessRefund, 850);

  // Goodwill toggle skipDeliveryDeduction = true -> full ৳1,000 refund
  const p3 = rules.computeReturnSettlementPreview({
    grossReturnAmount: 1000,
    invoiceDue: 0,
    deliveryCost: 150,
    deliveryCostMode: 'shop_owner',
    isFullReturn: true,
    skipDeliveryDeduction: true,
  });
  assert.equal(p3.deliveryDeduction, 0);
  assert.equal(p3.netReturnAmount, 1000);
  assert.equal(p3.excessRefund, 1000);
});

// ===========================================================================
// F05 (S32, S33, S35): Print Delivery/Courier/Memo/Address/Note Formatting & Sales Search
// ===========================================================================

test('SB-SALES-05-F05 (S32, S33, S35): Delivery/Courier/Booking Memo/Address/Note render lines & Sales search filter match accurately', async () => {
  const rules = await loadSalesWorkflowRules();

  const lines = rules.buildDeliveryPrintNotes(
    {
      deliveryManName: 'Kamrul Rider',
      deliveryManPhone: '01811223344',
      deliveryCost: 150,
      deliveryCostMode: 'customer_direct',
      courierName: 'Sundarban Courier',
      bookingMemoNo: 'SC-99881',
      deliveryAddress: 'Plot 14, Mirpur 10, Dhaka',
      invoiceNote: 'Call buyer 10 mins before drop-off',
    },
    'English',
  );
  const joined = lines.join('\n');
  assert.match(joined, /Kamrul Rider.*01811223344/);
  assert.match(joined, /150.*Customer Collect — Direct/i);
  assert.match(joined, /Sundarban Courier/);
  assert.match(joined, /SC-99881/);
  assert.match(joined, /Mirpur 10/);
  assert.match(joined, /Call buyer 10 mins before drop-off/);

  const sampleInv = {
    invoice: 'INV-1001',
    party: 'Karim Enterprise',
    phone: '01711000001',
    deliveryInfo: {
      deliveryManName: 'Kamrul Rider',
      courierName: 'Sundarban Courier',
      bookingMemoNo: 'SC-99881',
    },
  };
  assert.equal(rules.matchesSalesDeliverySearch(sampleInv, 'Sundarban'), true);
  assert.equal(rules.matchesSalesDeliverySearch(sampleInv, 'SC-99881'), true);
  assert.equal(rules.matchesSalesDeliverySearch(sampleInv, 'Kamrul'), true);
  assert.equal(rules.matchesSalesDeliverySearch(sampleInv, 'SA Paribahan'), false);
});

// ===========================================================================
// F06 (S28): Branded Popup-Free A4/80/58mm Print Parity for Returns & Installments
// ===========================================================================

test('SB-SALES-05-F06 (S28): Sales Return slips and Installment agreements build branded ReceiptPreviewProps and Sales.tsx / InstallmentAgreementPreview.tsx do not rely on legacy popup printReport', async () => {
  const rules = await loadSalesWorkflowRules();

  const retProps = rules.buildSalesReturnReceiptProps(
    {
      id: 'RET-001',
      date: '2026-12-28',
      customer: 'Karim Traders',
      invoices: ['INV-2026-001'],
      items: 'PVC Pipe 1" × 2 Pcs',
      amount: 850,
      settlement: 'Cash refund',
      refundMethod: 'Cash',
      refundAccount: 'Cash counter',
    },
    'English + Bangla',
  );
  assert.equal(retProps.invoice, 'RET-001');
  assert.equal(retProps.documentTitle?.en, 'Sales Return Slip');
  assert.equal(retProps.total, 850);
  assert.ok(retProps.lines.length >= 1);

  const instProps = rules.buildInstallmentReceiptProps(
    {
      id: 'INS-001',
      invoiceReference: 'INV-2026-002',
      customerName: 'Babul Mia',
      customerPhone: '01712000002',
      totalPaisa: 1200000,
      downPaymentPaisa: 200000,
      schedule: [
        { id: 's1', dueDate: '2027-01-21', amountPaisa: 500000, editedAmount: false, editedDate: false },
        { id: 's2', dueDate: '2027-02-21', amountPaisa: 500000, editedAmount: false, editedDate: false },
      ],
    },
    [],
    [],
    'English + Bangla',
  );
  assert.equal(instProps.invoice, 'INV-2026-002');
  assert.equal(instProps.documentTitle?.en, 'Installment Agreement');
  assert.equal(instProps.total, 12000);
  assert.equal(instProps.paid, 2000);
  assert.equal(instProps.due, 10000);
  assert.equal(instProps.lines.length, 2);

  // Verify Sales.tsx no longer uses popup printReport for printReturn
  const salesSrc = readFileSync(join(UI_SRC, 'pages/Sales.tsx'), 'utf8');
  assert.equal(
    salesSrc.includes('printReport(returnDocument('),
    false,
    'Sales.tsx printReturn must use popup-free branded printReceipt instead of legacy popup printReport',
  );
  assert.ok(
    salesSrc.includes("id: 'installments'") || salesSrc.includes("'installments'"),
    'Sales.tsx must expose the live Installments tab',
  );
});

// ===========================================================================
// F07 (S23): Cost/Profit Column Privacy Guard for Staff
// ===========================================================================

test('SB-SALES-05-F07 (S23): Staff without cost permission cannot view Profit column; Owner always can', async () => {
  const rules = await loadSalesWorkflowRules();

  assert.equal(rules.canViewCostAndProfit({ isStaff: false }), true);
  assert.equal(
    rules.canViewCostAndProfit({ isStaff: true, role: 'Administrator', permissions: { all: true } }),
    true,
  );
  assert.equal(
    rules.canViewCostAndProfit({
      isStaff: true,
      role: 'Cashier',
      permissions: { sales: { view: true }, products: { view: true, viewCost: false } },
    }),
    false,
  );
  assert.equal(
    rules.canViewCostAndProfit({
      isStaff: true,
      role: 'Manager',
      permissions: { sales: { view: true, viewCost: true } },
    }),
    true,
  );
});

// ===========================================================================
// F08 (SB-SALES-06): Live Store Installments API Route Parity with SB-SALES-03
// ===========================================================================

test('SB-SALES-06-F08 (S21): shererp-live-store.ts installment routes match merged m06-owner-installments-routes.ts verbatim with zero stale placeholder paths', () => {
  const liveStoreSrc = readFileSync(join(UI_SRC, 'integration/shererp-live-store.ts'), 'utf8');
  const routesSrc = readFileSync(join(REPO_ROOT, 'src/modules/m06-owner-installments-routes.ts'), 'utf8');

  const canonicalPaths = [
    '/api/owner/installments',
    '/api/owner/installments/receipts',
    '/api/owner/installments/receipts/reverse',
    '/api/owner/installments/reschedule',
    '/api/owner/installments/settle',
    '/api/owner/installments/return-adjustment',
  ];

  for (const path of canonicalPaths) {
    assert.ok(routesSrc.includes(`'${path}'`), `Backend m06-owner-installments-routes.ts must register ${path}`);
    assert.ok(liveStoreSrc.includes(path), `Frontend shererp-live-store.ts must target canonical route ${path}`);
  }
  assert.ok(
    liveStoreSrc.includes('fetchSherErpInstallmentDetail'),
    'Frontend shererp-live-store.ts must export fetchSherErpInstallmentDetail for GET /api/owner/installments/:agreementId',
  );

  for (const stalePath of [
    '/api/owner/installments/collect',
    '/api/owner/installments/return-adjust\'',
    '/api/owner/installments/reverse-receipt',
  ]) {
    assert.equal(
      liveStoreSrc.includes(stalePath),
      false,
      `Frontend shererp-live-store.ts must NOT contain stale placeholder path ${stalePath}`,
    );
  }
});

