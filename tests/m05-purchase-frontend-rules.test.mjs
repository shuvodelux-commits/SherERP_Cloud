/**
 * SB-PURCHASE-04 — Frontend Purchase UI Rules, 3 Default-OFF Toggles, By-Value Landed Cost Preview,
 * Margin % Helper, Cheque/Advance Gating, Return Split Preview, Guardrail Badges & Branded Print Parity
 *
 * Covers Locked Rules: P01, P02, P03, P04, P05, P07, P08, P09, P11, P14, P16
 * Spec: docs/super-board/findings/collect-2026-12-29-purchase-module-rules.md
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = process.cwd();
const UI_SRC = join(REPO_ROOT, 'frontend/hisabiq-ui/src');
const RULES_MODULE = join(UI_SRC, 'utils/purchaseWorkflowRules.ts');

async function loadPurchaseWorkflowRules() {
  assert.equal(
    existsSync(RULES_MODULE),
    true,
    'frontend/hisabiq-ui/src/utils/purchaseWorkflowRules.ts must exist for SB-PURCHASE-04',
  );
  return import('../frontend/hisabiq-ui/src/utils/purchaseWorkflowRules.ts');
}

// ===========================================================================
// F01 (P01-P03): 3 Granular Settings -> Purchases Toggles Default OFF & Wired
// ===========================================================================

test('SB-PURCHASE-04-F01 (P01-P03): All 3 Settings -> Purchases toggles default OFF across model.ts, fields.ts, TenantSettingsProvider & shererp-live-store.ts', async () => {
  const { defaults } = await import('../frontend/hisabiq-ui/src/settings/model.ts');

  const d = defaults();
  assert.equal(
    d.sections.purchases.enablePurchaseExtraCosts,
    false,
    'enablePurchaseExtraCosts must default to false',
  );
  assert.equal(
    d.sections.purchases.showPurchaseLotSellingPrice,
    false,
    'showPurchaseLotSellingPrice must default to false',
  );
  assert.equal(
    d.sections.purchases.enablePurchaseChequeAdvance,
    false,
    'enablePurchaseChequeAdvance must default to false',
  );

  const fieldsSrc = readFileSync(join(UI_SRC, 'settings/fields.ts'), 'utf8');
  for (const key of [
    'enablePurchaseExtraCosts',
    'showPurchaseLotSellingPrice',
    'enablePurchaseChequeAdvance',
  ]) {
    assert.ok(fieldsSrc.includes(`"${key}"`), `settings/fields.ts must include "${key}" switch`);
  }

  const providerSrc = readFileSync(join(UI_SRC, 'settings/TenantSettingsProvider.tsx'), 'utf8');
  for (const key of [
    'enablePurchaseExtraCosts',
    'showPurchaseLotSellingPrice',
    'enablePurchaseChequeAdvance',
  ]) {
    assert.ok(
      providerSrc.includes(key),
      `TenantSettingsProvider.tsx must hydrate "${key}" from live settings`,
    );
  }

  const liveStoreSrc = readFileSync(join(UI_SRC, 'integration/shererp-live-store.ts'), 'utf8');
  for (const d1Key of [
    'Enable Purchase Extra Costs',
    'Show Purchase Lot Selling Price',
    'Enable Purchase Cheque Advance',
  ]) {
    assert.ok(
      liveStoreSrc.includes(d1Key),
      `shererp-live-store.ts must hydrate & persist D1 settings key "${d1Key}"`,
    );
  }
});

// ===========================================================================
// F02 (P01, P04, P05): By-Value Extra Cost + Bill Discount Landed Cost Preview
// ===========================================================================

test('SB-PURCHASE-04-F02 (P01, P04, P05): computePurchaseUiLandedPreview allocates By-Value with 0 paisa drift and keeps Extra Costs out of Supplier Payable', async () => {
  const rules = await loadPurchaseWorkflowRules();

  // 3 lines with prime/odd extra cost total ৳100.01 (10001 paisa) + ৳300 bill discount
  const preview = rules.computePurchaseUiLandedPreview({
    lines: [
      { id: 'l1', baseQty: 10, baseUnitCost: 100 }, // gross 1000
      { id: 'l2', baseQty: 20, baseUnitCost: 100 }, // gross 2000 (largest)
      { id: 'l3', baseQty: 10, baseUnitCost: 100 }, // gross 1000
    ],
    billDiscount: 300,
    extraCosts: [
      { id: 'ec1', category: 'Transport', amount: 70.01, method: 'Cash' },
      { id: 'ec2', category: 'Labour', amount: 30.0, method: 'Bank', bankAccountId: 'acc-dbbl' },
    ],
  });

  // Supplier bill subtotal = 4000, discount = 300 => Supplier Payable = 3700 (NEVER 3800.01!)
  assert.equal(preview.supplierSubtotal, 4000);
  assert.equal(preview.billDiscount, 300);
  assert.equal(preview.supplierPayableTotal, 3700);
  assert.equal(preview.extraCostTotal, 100.01);
  assert.equal(preview.totalLandedInventoryValue, 3800.01);

  // Conservation check: sum of per-line allocated extra costs equals exact 100.01 (0 paisa drift)
  const sumExtraPaisa = preview.lines.reduce((s, l) => s + l.allocatedExtraCostPaisa, 0);
  assert.equal(sumExtraPaisa, 10001);

  const sumDiscountPaisa = preview.lines.reduce((s, l) => s + l.allocatedDiscountPaisa, 0);
  assert.equal(sumDiscountPaisa, 30000);

  // Largest net line (l2) gets 50% + odd 1 paisa remainder = 5001 paisa (৳50.01)
  const l1 = preview.lines.find((l) => l.id === 'l1');
  const l2 = preview.lines.find((l) => l.id === 'l2');
  const l3 = preview.lines.find((l) => l.id === 'l3');
  assert.equal(l1.allocatedExtraCostPaisa, 2500);
  assert.equal(l2.allocatedExtraCostPaisa, 5001);
  assert.equal(l3.allocatedExtraCostPaisa, 2500);

  // Effective landed unit cost for l1: (1000 - 75 + 25) / 10 = 95.00
  assert.equal(l1.effectiveLandedUnitCost, 95);
  // Multi-unit test: 2 Box (24 Pcs) @ ৳1200/Box = ৳100/Pcs + ৳120 Transport => ৳105/Pcs
  const multi = rules.computePurchaseUiLandedPreview({
    lines: [{ id: 'm1', baseQty: 24, baseUnitCost: 100 }],
    billDiscount: 0,
    extraCosts: [{ id: 'ec1', category: 'Transport', amount: 120, method: 'Cash' }],
  });
  assert.equal(multi.lines[0].effectiveLandedUnitCost, 105);
});

// ===========================================================================
// F03 (P02, P11): Lot Selling Price Toggle, +% Margin Helper & 3-Mode Sync
// ===========================================================================

test('SB-PURCHASE-04-F03 (P02, P11): Margin % helper computes on Effective Landed Cost and Update Master checkbox appears only in master_price mode', async () => {
  const rules = await loadPurchaseWorkflowRules();

  assert.equal(rules.shouldShowLotSellingPriceColumn(false), false);
  assert.equal(rules.shouldShowLotSellingPriceColumn(undefined), false);
  assert.equal(rules.shouldShowLotSellingPriceColumn(true), true);

  // Landed cost ৳110 + 20% margin = ৳132
  assert.equal(rules.computeMarginSellPrice(110, 20), 132);
  // Landed cost ৳95.50 + 15% margin = ৳109.83
  assert.equal(rules.computeMarginSellPrice(95.5, 15), 109.83);
  assert.equal(rules.computeMarginSellPrice(0, 20), 0);

  // Update master selling price checkbox ONLY shown in master_price mode
  assert.equal(rules.shouldShowUpdateMasterCheckbox('master_price'), true);
  assert.equal(rules.shouldShowUpdateMasterCheckbox('per_lot_price'), false);
  assert.equal(rules.shouldShowUpdateMasterCheckbox('latest_lot_price'), false);
});

// ===========================================================================
// F04 (P03): Purchase Cheque & Supplier Advance Toggle Gating
// ===========================================================================

test('SB-PURCHASE-04-F04 (P03): Cheque and Supplier Advance methods are hidden when toggle OFF and validated when toggle ON', async () => {
  const rules = await loadPurchaseWorkflowRules();

  const methodsOff = rules.purchasePaymentMethodsForToggle(false);
  assert.ok(methodsOff.includes('Cash'));
  assert.ok(methodsOff.includes('Bank'));
  assert.equal(methodsOff.includes('Cheque'), false, 'Cheque must be hidden when toggle OFF');
  assert.equal(
    methodsOff.includes('Supplier Advance'),
    false,
    'Supplier Advance must be hidden when toggle OFF',
  );

  const methodsOn = rules.purchasePaymentMethodsForToggle(true);
  assert.ok(methodsOn.includes('Cheque'), 'Cheque must be unlocked when toggle ON');
  assert.ok(
    methodsOn.includes('Supplier Advance'),
    'Supplier Advance must be unlocked when toggle ON',
  );

  // Cheque validation requires chequeNumber, bankName, and chequeDate
  assert.ok(
    rules.validatePurchasePaymentExtras([
      { method: 'Cheque', amount: 5000, chequeNumber: '', bankName: 'DBBL', chequeDate: '2026-12-30' },
    ]),
    'Missing cheque number must return validation error',
  );
  assert.equal(
    rules.validatePurchasePaymentExtras([
      {
        method: 'Cheque',
        amount: 5000,
        chequeNumber: 'CHQ-1001',
        bankName: 'DBBL',
        chequeDate: '2026-12-30',
      },
    ]),
    null,
  );
});

// ===========================================================================
// F05 (P09): Purchase Return Live Due-First + Prorated Landed Cost Reversal
// ===========================================================================

test('SB-PURCHASE-04-F05 (P09): computePurchaseReturnUiPreview splits Supplier Invoice Due-First vs Prorated Landed Cost Cash/Bank reversal', async () => {
  const rules = await loadPurchaseWorkflowRules();

  // Original purchase: 10 units @ ৳100 net invoice = ৳1,000 + ৳100 Transport (৳10/unit)
  // Bill Due = ৳300. Returning 5 units => Invoice Credit ৳500 (Due -৳300, Excess Refund ৳200)
  // + Prorated Landed Cost Cash/Bank reversal = ৳50
  const splitDefault = rules.computePurchaseReturnUiPreview({
    lines: [
      {
        originalQty: 10,
        returnQty: 5,
        netInvoiceLineTotal: 1000,
        allocatedExtraCost: 100,
      },
    ],
    purchaseDue: 300,
    supplierReimbursesLandedCost: false,
  });

  assert.equal(splitDefault.supplierInvoiceCredit, 500);
  assert.equal(splitDefault.dueReduction, 300);
  assert.equal(splitDefault.excessSupplierSettlement, 200);
  assert.equal(splitDefault.proratedLandedCostReversal, 50);
  assert.equal(splitDefault.totalReturnInventoryValue, 550);

  // When supplier explicitly reimburses landed cost on their ledger:
  const splitReimbursed = rules.computePurchaseReturnUiPreview({
    lines: [
      {
        originalQty: 10,
        returnQty: 5,
        netInvoiceLineTotal: 1000,
        allocatedExtraCost: 100,
      },
    ],
    purchaseDue: 300,
    supplierReimbursesLandedCost: true,
  });

  assert.equal(splitReimbursed.supplierInvoiceCredit, 550);
  assert.equal(splitReimbursed.dueReduction, 300);
  assert.equal(splitReimbursed.excessSupplierSettlement, 250);
  assert.equal(splitReimbursed.proratedLandedCostReversal, 0);
  assert.equal(splitReimbursed.totalReturnInventoryValue, 550);
});

// ===========================================================================
// F06 (P07, P08): Bilingual Warning Badges for Blocked Delete / Edit Floor
// ===========================================================================

test('SB-PURCHASE-04-F06 (P07, P08): describePurchaseGuardError returns clear bilingual warnings for sold-lot, active-return, cleared-cheque, qty-floor & lock-date blocks', async () => {
  const rules = await loadPurchaseWorkflowRules();

  const sold = rules.describePurchaseGuardError('Cannot delete purchase: stock lot already sold');
  assert.equal(sold.code, 'SOLD_LOT');
  assert.ok(sold.en.toLowerCase().includes('sold'));
  assert.ok(sold.bn.length > 5);

  const ret = rules.describePurchaseGuardError('Cannot delete purchase with active purchase return');
  assert.equal(ret.code, 'ACTIVE_RETURN');

  const chq = rules.describePurchaseGuardError('Cannot delete purchase: linked supplier cheque is CLEARED');
  assert.equal(chq.code, 'CLEARED_CHEQUE');

  const floor = rules.describePurchaseGuardError('QTY_BELOW_CONSUMED: cannot reduce below sold + returned');
  assert.equal(floor.code, 'QTY_BELOW_CONSUMED');

  const lock = rules.describePurchaseGuardError('Blocked by accounting lockDate');
  assert.equal(lock.code, 'LOCK_DATE');
});

// ===========================================================================
// F07 (P14): Staff Cost Privacy Guard
// ===========================================================================

test('SB-PURCHASE-04-F07 (P14): canViewPurchaseCost hides purchase cost & margin for Staff without cost permission', async () => {
  const rules = await loadPurchaseWorkflowRules();

  assert.equal(rules.canViewPurchaseCost({ isStaff: false }), true);
  assert.equal(rules.canViewPurchaseCost({ isStaff: true, role: 'Owner' }), true);
  assert.equal(rules.canViewPurchaseCost({ isStaff: true, role: 'Administrator' }), true);
  assert.equal(
    rules.canViewPurchaseCost({ isStaff: true, role: 'Cashier', permissions: { purchases: { view: true } } }),
    false,
  );
  assert.equal(
    rules.canViewPurchaseCost({ isStaff: true, role: 'Manager', permissions: { purchases: { viewCost: true } } }),
    true,
  );
  assert.equal(
    rules.canViewPurchaseCost({ isStaff: true, role: 'Manager', permissions: ['inventory.cost.view'] }),
    true,
  );
});

// ===========================================================================
// F08 (P16): Branded Popup-Free A4/80mm/58mm Purchase Bill & Return Print Parity
// ===========================================================================

test('SB-PURCHASE-04-F08 (P16): Purchase Bill & Return Slip print builders produce branded ReceiptPreviewProps and UI uses popup-free printReceipt', async () => {
  const rules = await loadPurchaseWorkflowRules();

  const billProps = rules.buildPurchaseBillReceiptProps({
    ref: 'PUR-000201',
    date: '30 Dec 2026',
    supplier: 'Bismillah Steel House',
    items: 'MS Angle 1.5" · 10 Kg',
    subtotal: 1000,
    discount: 50,
    rounding: 0,
    total: 950,
    paid: 500,
    payments: [{ id: 'p1', method: 'Cash', account: 'Cash counter', amount: 500 }],
    extraCosts: [
      { id: 'ec1', category: 'Transport', amount: 120, method: 'Cash', payeeName: 'Rahim Van' },
    ],
    lines: [{ name: 'MS Angle 1.5"', qty: '10 Kg', unitCost: 100, landedUnitCost: 107, total: 1000 }],
    language: 'English + Bangla',
  });

  assert.equal(billProps.invoice, 'PUR-000201');
  assert.equal(billProps.customer, 'Bismillah Steel House');
  assert.equal(billProps.documentTitle.en, 'Purchase Bill');
  assert.equal(billProps.total, 950);
  assert.equal(billProps.paid, 500);
  assert.equal(billProps.due, 450);
  assert.ok(
    billProps.deliveryNoteLines.some((l) => l.includes('Transport') && l.includes('120')),
    'Extra cost breakdown must appear on branded Purchase Bill print',
  );

  const returnProps = rules.buildPurchaseReturnReceiptProps({
    returnId: 'PR-000042',
    purchaseRef: 'PUR-000201',
    date: '30 Dec 2026',
    supplier: 'Bismillah Steel House',
    items: 'MS Angle 1.5" · 2 Kg',
    amount: 190,
    dueReduction: 190,
    excessRefund: 0,
    proratedLandedCostReversal: 24,
    method: 'Supplier credit',
    language: 'English + Bangla',
  });

  assert.equal(returnProps.invoice, 'PR-000042');
  assert.equal(returnProps.documentTitle.en, 'Purchase Return Slip');
  assert.ok(
    returnProps.deliveryNoteLines.some((l) => l.includes('PUR-000201')),
    'Return slip must reference original purchase bill',
  );

  // Static parity check: BillDetailDialog.tsx & Purchases.tsx must use popup-free printReceipt, not legacy printReport
  const dialogSrc = readFileSync(join(UI_SRC, 'components/purchases/BillDetailDialog.tsx'), 'utf8');
  assert.ok(dialogSrc.includes('printReceipt'), 'BillDetailDialog.tsx must use branded popup-free printReceipt');
  assert.equal(dialogSrc.includes('printReport('), false, 'BillDetailDialog.tsx must not call legacy popup printReport');

  const purchasesSrc = readFileSync(join(UI_SRC, 'pages/Purchases.tsx'), 'utf8');
  assert.ok(purchasesSrc.includes('printReceipt'), 'Purchases.tsx must use branded popup-free printReceipt');
  assert.equal(purchasesSrc.includes('printReport('), false, 'Purchases.tsx must not call legacy popup printReport');
});


// ===========================================================================
// F09 (P16 Thermal Polish & Live Hydration): Return Split Print, >=9px 58mm,
// Supplier Label, Thousands Separators & Purchases.tsx Live Hydration
// ===========================================================================

test('SB-PURCHASE-04-F09 (P16): Purchase Bill & Return Slip thermal polish (Supplier label, thousands separators, hideDue on Return Slip, >=9px 58mm CSS, 80mm/58mm return print & live hydration)', async () => {
  const rules = await loadPurchaseWorkflowRules();

  // 1. Purchase Bill uses Supplier / সরবরাহকারী partyLabel and formats thousands separators in Extra Cost summary
  const billProps = rules.buildPurchaseBillReceiptProps({
    ref: 'PUR-V2-000101',
    date: '30 Dec 2026',
    supplier: 'Bismillah Steel House',
    items: 'PVC Pipe · 10 Pcs',
    subtotal: 4700,
    discount: 200,
    rounding: 0,
    total: 4500,
    paid: 2000,
    extraCosts: [
      { id: 'ec1', category: 'Transport', amount: 1200, method: 'Cash', payeeName: 'Rahim Van' },
    ],
    language: 'English + Bangla',
  });
  assert.deepEqual(billProps.partyLabel, { en: 'Supplier', bn: 'সরবরাহকারী' });
  assert.ok(
    billProps.deliveryNoteLines.some((l) => l.includes('৳1,200.00')),
    `Expected formatted ৳1,200.00 in extra cost lines, got: ${billProps.deliveryNoteLines.join(' | ')}`,
  );
  assert.ok(
    billProps.deliveryNoteLines.some((l) => l.includes('৳5,700.00') && l.includes('৳4,500.00')),
    `Expected formatted ৳5,700.00 and ৳4,500.00 in summary line, got: ${billProps.deliveryNoteLines.join(' | ')}`,
  );

  // 2. Purchase Return Slip sets hideDue=true, Supplier partyLabel, and formats split lines with thousands separators
  const returnProps = rules.buildPurchaseReturnReceiptProps({
    returnId: 'PR-000091',
    purchaseRef: 'PUR-V2-000101',
    date: '30 Dec 2026',
    supplier: 'Bismillah Steel House',
    items: 'PVC Pipe · 4 Pcs',
    amount: 1800,
    dueReduction: 1200,
    excessRefund: 600,
    proratedLandedCostReversal: 240,
    method: 'Cash',
    reason: 'Damaged batch',
    language: 'English + Bangla',
  });
  assert.equal(returnProps.hideDue, true, 'Purchase Return Slip must suppress misleading Due row');
  assert.deepEqual(returnProps.partyLabel, { en: 'Supplier', bn: 'সরবরাহকারী' });
  assert.ok(
    returnProps.deliveryNoteLines.some((l) => l.includes('৳1,200.00')),
    'Return slip must include formatted Due reduction line',
  );
  assert.ok(
    returnProps.deliveryNoteLines.some((l) => l.includes('৳600.00')),
    'Return slip must include formatted Excess refund line',
  );
  assert.ok(
    returnProps.deliveryNoteLines.some((l) => l.includes('৳240.00')),
    'Return slip must include formatted Prorated Landed Cost Reversal line',
  );

  // 3. 58mm thermal ink CSS enforces >= 9px for 0.82em Bangla sub-labels and full opacity:1 pure-black ink
  const printReceiptSrc = readFileSync(join(UI_SRC, 'components/brand/printReceipt.tsx'), 'utf8');
  assert.ok(printReceiptSrc.includes('0\\\\.82em'), '58mm thermal CSS must clamp .text-[0.82em] Bangla sub-labels to >= 9px');
  assert.ok(printReceiptSrc.includes('opacity:1!important'), 'Thermal CSS must force opacity:1!important for pure-black ink');

  // 4. Purchases.tsx subscribes to live hydration, passes split fields to printPurchaseReturn, and exposes 80mm/58mm buttons
  const purchasesSrc = readFileSync(join(UI_SRC, 'pages/Purchases.tsx'), 'utf8');
  assert.ok(
    purchasesSrc.includes('subscribePurchasesPreview'),
    'Purchases.tsx must subscribe to subscribePurchasesPreview for direct-load Phase 2 hydration',
  );
  assert.ok(
    purchasesSrc.includes('dueReduction:') && purchasesSrc.includes('proratedLandedCostReversal:'),
    'Purchases.tsx must pass dueReduction and proratedLandedCostReversal to buildPurchaseReturnReceiptProps',
  );
  assert.ok(
    purchasesSrc.includes('data-print-purchase-return-80mm') && purchasesSrc.includes('data-print-purchase-return-58mm'),
    'Purchases.tsx Return History must expose 80mm and 58mm thermal print buttons',
  );

  // 5. shererp-live-store.ts hydrates bundle.purchaseReturns and replaces client event IDs with server PR-... IDs
  const liveStoreSrc = readFileSync(join(UI_SRC, 'integration/shererp-live-store.ts'), 'utf8');
  assert.ok(
    liveStoreSrc.includes('hydratePurchaseReturnsStore'),
    'shererp-live-store.ts must hydrate bundle.purchaseReturns into Purchase Return History store',
  );
  assert.ok(
    liveStoreSrc.includes('replacePreviewPurchaseEventId'),
    'shererp-live-store.ts must replace client purchase-event ID with server returnId (PR-...)',
  );
});
