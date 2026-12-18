/**
 * Wave 4A Regression Suite — Cheques, Tile Quotations, Warranty/Serials,
 * Purchase Drafts / Bulk Import, and Recycle Bin / Operational Alerts.
 *
 * Verifies all 12 Wave 4A transaction integrity & concurrency fixes against
 * real SQLite + Shop D1 migrations (0002–0038).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import { addOwnerBankAccount, setOwnerBankAccountStatus } from '../../src/db/m03-owner-bank-cash.js';
import {
  addOwnerProductCategory,
  addOwnerProductUnit,
  createOwnerProductWithMetadata,
} from '../../src/db/m03-owner-products-master.js';
import { postOwnerFullPurchaseV2 } from '../../src/db/m03-owner-full-transactions-v2.js';
import {
  createOwnerCheque,
  updateOwnerCheque,
  transitionOwnerChequeStatus,
} from '../../src/db/m08-owner-cheques.js';
import {
  saveOwnerQuotation,
  readOwnerQuotations,
  transitionOwnerQuotationStatus,
  convertOwnerQuotationToSaleV2,
} from '../../src/db/m06-owner-quotations.js';
import {
  registerOwnerProductSerials,
  createOwnerWarrantyCase,
  updateOwnerWarrantyCaseStatus,
  readOwnerWarrantyBootstrap,
} from '../../src/db/m03-owner-warranty-serials.js';
import {
  saveOwnerPurchaseDraft,
  setOwnerPurchaseDraftStatus,
  commitOwnerBulkImport,
} from '../../src/db/m03-owner-import-purchase-drafts.js';
import {
  restoreOwnerRecycleBinItem,
  readOwnerAuditLedger,
  readOwnerOperationalAlerts,
} from '../../src/db/m03-owner-audit-recycle-alerts.js';
import { registerOwnerImportDraftsRoutes } from '../../src/modules/m05-owner-import-drafts-routes.js';
import { registerOwnerQuotationsChequesRoutes } from '../../src/modules/m06-owner-quotations-cheques-routes.js';

const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0027_owner_products_bilingual_and_units.sql',
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0032_owner_import_and_purchase_drafts.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
  'staging-migrations/shop-owner-write/0036_owner_tile_measurements.sql',
  'staging-migrations/shop-owner-write/0038_owner_v2_stock_lots.sql',
];

async function openFullShop() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const file of EXTRA_MIGRATIONS) {
    h.sqlite.exec(readFileSync(file, 'utf8'));
  }
  return h;
}

const getBankBalancePaisa = (h, accId) =>
  Number(h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(accId)?.current_balance_paisa ?? 0);

test('QA-W4A-01: Cheques reject Inactive/missing explicit bank accounts, enforce direction transitions, and always reverse Bounced/Returned on the original cleared bank', async () => {
  const h = await openFullShop();
  try {
    const bankA = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Bank A', bankName: 'DBBL', accountType: 'Bank', openingBalance: '5000' },
    });
    const bankB = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Bank B', bankName: 'City', accountType: 'Bank', openingBalance: '5000' },
    });
    const inactiveBank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Closed Bank', bankName: 'Old', accountType: 'Bank', openingBalance: '1000' },
    });
    assert.equal(bankA.status, 'created');
    assert.equal(bankB.status, 'created');
    assert.equal(inactiveBank.status, 'created');
    await setOwnerBankAccountStatus(h.scope, { token: h.token, bankAccountId: inactiveBank.id, status: 'Inactive' });

    // Creating a cheque pointing at an Inactive bank account MUST conflict
    const badCreate = await createOwnerCheque(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4a-chq-bad-bank',
        direction: 'Received',
        chequeNumber: 'CHQ-BAD-1',
        bankName: 'Old',
        partyName: 'Client A',
        amount: 1000,
        depositAccountId: inactiveBank.id,
        chequeDate: '2026-11-28',
      },
    });
    assert.equal(badCreate.status, 'conflict');

    // Valid Received cheque on Bank A
    const chq = await createOwnerCheque(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4a-chq-good-1',
        direction: 'Received',
        chequeNumber: 'CHQ-GOOD-1',
        bankName: 'DBBL',
        partyName: 'Client A',
        amount: 2000,
        depositAccountId: bankA.id,
        chequeDate: '2026-11-28',
      },
    });
    assert.equal(chq.status, 'created');

    // Clearing into Inactive bank MUST conflict (not silently skip bank posting)
    const badClear = await transitionOwnerChequeStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: chq.chequeId,
      nextStatus: 'Cleared',
      depositAccountId: inactiveBank.id,
    });
    assert.equal(badClear.status, 'conflict');
    assert.equal(getBankBalancePaisa(h, bankA.id), 500000);

    // Clear on Bank A -> Bank A becomes 7000
    const cleared = await transitionOwnerChequeStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: chq.chequeId,
      nextStatus: 'Cleared',
      depositAccountId: bankA.id,
    });
    assert.equal(cleared.status, 'updated');
    assert.equal(getBankBalancePaisa(h, bankA.id), 700000);

    // Editing a Cleared cheque MUST conflict
    const editCleared = await updateOwnerCheque(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: chq.chequeId,
      payload: { chequeNumber: 'CHQ-EDITED', bankName: 'DBBL', partyName: 'Client A', amount: 9999, chequeDate: '2026-11-28' },
    });
    assert.equal(editCleared.status, 'conflict');

    // Bouncing the cleared cheque while caller passes Bank B MUST STILL reverse Bank A (NOT drain Bank B!)
    const bounced = await transitionOwnerChequeStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: chq.chequeId,
      nextStatus: 'Bounced',
      depositAccountId: bankB.id,
      reason: 'NSF',
    });
    assert.equal(bounced.status, 'updated');
    assert.equal(getBankBalancePaisa(h, bankA.id), 500000, 'Cheque bounce must reverse original cleared Bank A');
    assert.equal(getBankBalancePaisa(h, bankB.id), 500000, 'Cheque bounce must NOT drain unrelated Bank B');

    // Direction guard: Received cheque in Bounced state cannot become Stopped or Presented
    const badDir = await transitionOwnerChequeStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: chq.chequeId,
      nextStatus: 'Stopped',
    });
    assert.equal(badDir.status, 'conflict');

    // HTTP route maps cheque creation conflict to 409
    const app = new Hono();
    registerOwnerQuotationsChequesRoutes(app, {
      protectLogin: async (_c, next) => next(),
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => ({ scope: h.scope, token: h.token, ownerSubject: h.ownerSubject, isStaff: false }),
    });
    const env = { OWNER_WRITE_GRANTS_ENABLED: 'true', OWNER_QUOTATIONS_CHEQUES_ENABLED: 'true' };
    const httpRes = await app.request('https://owner.example.test/api/owner/cheques', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        direction: 'Received',
        chequeNumber: 'CHQ-HTTP-BAD',
        bankName: 'Old',
        partyName: 'Client A',
        amount: 500,
        depositAccountId: inactiveBank.id,
        chequeDate: '2026-11-28',
      }),
    }, env);
    assert.equal(httpRes.status, 409);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4A-02: Editing a Tile Quotation replaces owner_quotation_line_tiles cleanly without UNIQUE constraint crash and blocks edits after conversion', async () => {
  const h = await openFullShop();
  try {
    await addOwnerProductCategory(h.scope, { token: h.token, name: 'Tiles', nameBn: 'টাইলস' });
    await addOwnerProductUnit(h.scope, { token: h.token, name: 'Pcs', nameBn: 'পিস', shortName: 'Pcs' });

    const tileProd = await createOwnerProductWithMetadata(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        name: '24x24 Porcelain Tile',
        unit: 'Pcs',
        category: 'Tiles',
        brand: '',
        barcode: '',
        purchasePrice: '100',
        sellingPrice: '150',
        stock: '0',
        minStock: '0',
        productType: 'Standard',
        components: [],
        tileSpec: {
          length: '24',
          width: '24',
          dimensionUnit: 'in',
          piecesPerBox: 4,
          boxUnitName: 'Box',
          coveragePolicy: 'nominal',
          defaultFulfillment: 'box-only',
          sellingPricingUnit: 'Sqft',
          purchasePricingUnit: 'Sqft',
          sellingSqftPrice: 100,
          purchaseSqftPrice: 70,
        },
      },
    });
    assert.equal(tileProd.status, 'created');

    // Create tile quotation for 100 sqft
    const qt1 = await saveOwnerQuotation(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        customerName: 'Tile Client',
        date: '2026-11-28',
        validUntil: '2026-12-30',
        lines: [{
          productId: tileProd.id,
          name: '24x24 Porcelain Tile',
          tileRequest: { mode: 'area', requestedSqft: '100', fulfillment: 'box-only', pricingUnit: 'Sqft' },
        }],
      },
    });
    assert.equal(qt1.status, 'created');

    // Edit the SAME tile quotation to 160 sqft -> MUST replace owner_quotation_line_tiles without UNIQUE constraint error
    const qtUpd = await saveOwnerQuotation(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        quoteId: qt1.quoteId,
        customerName: 'Tile Client Updated',
        date: '2026-11-28',
        validUntil: '2026-12-30',
        lines: [{
          productId: tileProd.id,
          name: '24x24 Porcelain Tile',
          tileRequest: { mode: 'area', requestedSqft: '160', fulfillment: 'box-only', pricingUnit: 'Sqft' },
        }],
      },
    });
    assert.equal(qtUpd.status, 'updated');
    const quotes = await readOwnerQuotations(h.shopDb);
    const updated = quotes.find(q => q.quoteId === qt1.quoteId);
    assert.ok(updated?.lines[0]?.tileSnapshot);
    assert.equal(updated.lines[0].tileSnapshot.requestedSqft, '160');

    // Convert quotation to V2 Sale -> editing afterwards MUST conflict
    assert.equal((await transitionOwnerQuotationStatus(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, quoteId: qt1.quoteId, status: 'Sent',
    })).status, 'updated');
    const conv = await convertOwnerQuotationToSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, quoteId: qt1.quoteId, payload: { paid: 0, date: '2026-11-28' },
    });
    assert.equal(conv.status, 'converted');
    const editAfterConv = await saveOwnerQuotation(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        quoteId: qt1.quoteId,
        customerName: 'Should Fail',
        date: '2026-11-28',
        validUntil: '2026-12-30',
        lines: [{ productId: tileProd.id, name: '24x24 Porcelain Tile', qty: 1, rate: 100 }],
      },
    });
    assert.equal(editAfterConv.status, 'conflict');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4A-03: Warranty Direct Replacement delivered without re-sending route marks serial Replaced; Rejected marks Sold; unauthorized probe denied', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Inverter 2kW', unit: 'Pcs' });
    assert.equal((await registerOwnerProductSerials(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { productId: 'PRD-000001', entries: [{ serialNumber: 'SN-REP-1' }, { serialNumber: 'SN-REJ-1' }] },
    })).status, 'created');

    // Case 1: Direct Replacement delivered WITHOUT passing route in status update -> serial MUST become 'Replaced'
    const c1 = await createOwnerWarrantyCase(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        customerName: 'Buyer 1',
        productId: 'PRD-000001',
        productName: 'Inverter 2kW',
        serialNumber: 'SN-REP-1',
        issue: 'Dead unit',
        route: 'Direct Replacement',
      },
    });
    assert.equal(c1.status, 'created');
    const u1 = await updateOwnerWarrantyCaseStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { caseId: c1.caseId, status: 'Delivered', resolutionNotes: 'Replaced with new unit' },
    });
    assert.equal(u1.status, 'updated');

    // Case 2: Direct Replacement REJECTED -> serial MUST return to 'Sold' (not 'Replaced')
    const c2 = await createOwnerWarrantyCase(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        customerName: 'Buyer 2',
        productId: 'PRD-000001',
        productName: 'Inverter 2kW',
        serialNumber: 'SN-REJ-1',
        issue: 'Water damage',
        route: 'Direct Replacement',
      },
    });
    assert.equal(c2.status, 'created');
    const u2 = await updateOwnerWarrantyCaseStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { caseId: c2.caseId, status: 'Rejected', resolutionNotes: 'Void warranty' },
    });
    assert.equal(u2.status, 'updated');

    const boot = await readOwnerWarrantyBootstrap(h.shopDb);
    assert.equal(boot.serials.find(s => s.serialNumber === 'SN-REP-1')?.status, 'Replaced');
    assert.equal(boot.serials.find(s => s.serialNumber === 'SN-REJ-1')?.status, 'Sold');

    // Unauthenticated caller probing nonexistent caseId MUST get 'denied' (no pre-auth existence oracle)
    const unauthProbe = await updateOwnerWarrantyCaseStatus(h.scope, {
      token: 'b'.repeat(64),
      ownerSubject: 'attacker',
      payload: { caseId: 'WRN-DOES-NOT-EXIST', status: 'Delivered' },
    });
    assert.equal(unauthProbe.status, 'denied');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4A-04: Converted Purchase Draft cannot be reopened/deleted (returns conflict / HTTP 409) & Bulk Import replay is idempotent', async () => {
  const h = await openFullShop();
  try {
    const saved = await saveOwnerPurchaseDraft(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { supplierName: 'Draft Sup', purchaseDate: '2026-11-28', items: [{ name: 'Item A', qty: 2, unitCost: 100 }] },
    });
    assert.equal(saved.status, 'saved');

    const conv = await setOwnerPurchaseDraftStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      draftId: saved.draftId,
      nextStatus: 'Converted',
      convertedPurchaseRef: 'PUR-V2-0001',
    });
    assert.equal(conv.status, 'updated');

    // Reopening or deleting an already-Converted purchase draft MUST return conflict
    const reopen = await setOwnerPurchaseDraftStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      draftId: saved.draftId,
      nextStatus: 'Draft',
    });
    assert.equal(reopen.status, 'conflict');

    // HTTP route maps conflict -> 409
    const app = new Hono();
    registerOwnerImportDraftsRoutes(app, {
      protectLogin: async (_c, next) => next(),
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => ({ scope: h.scope, token: h.token, ownerSubject: h.ownerSubject, isStaff: false }),
    });
    const env = { OWNER_WRITE_GRANTS_ENABLED: 'true', OWNER_IMPORT_DRAFTS_ENABLED: 'true' };
    const httpRes = await app.request('https://owner.example.test/api/owner/purchase-drafts/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ draftId: saved.draftId, nextStatus: 'Deleted' }),
    }, env);
    assert.equal(httpRes.status, 409);

    // Bulk import idempotent replay
    const opId = crypto.randomUUID();
    const imp1 = await commitOwnerBulkImport(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { importKind: 'products', operationId: opId, rows: [{ name: 'Bulk Bolt', unit: 'Pcs', purchasePrice: '10', sellingPrice: '15' }] },
    });
    const imp2 = await commitOwnerBulkImport(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { importKind: 'products', operationId: opId, rows: [{ name: 'Bulk Bolt', unit: 'Pcs', purchasePrice: '10', sellingPrice: '15' }] },
    });
    assert.equal(imp1.status, 'created');
    assert.equal(imp2.status, 'replayed');
    assert.equal(imp2.batchId, imp1.batchId);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4A-05: Recycle Bin restore writes ZERO fake audit events when record is missing/active, and Alerts detect unpriced owner_v2_stock_lots', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Active Pipe', unit: 'Pcs', purchasePrice: '0', sellingPrice: '100' });
    h.seedProduct({ productId: 'PRD-000002', name: 'Priced Valve', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    const supId = h.seedSupplier({ name: 'Free Sample Sup' });
    h.seedOpenCashSession();

    // Restoring an already-active or nonexistent product MUST return not-found AND write 0 RESTORE audit rows
    const miss1 = await restoreOwnerRecycleBinItem(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      kind: 'product',
      recordId: 'PRD-000001',
    });
    const miss2 = await restoreOwnerRecycleBinItem(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      kind: 'product',
      recordId: 'PRD-999999',
    });
    assert.equal(miss1.status, 'not-found');
    assert.equal(miss2.status, 'not-found');

    const ledger = await readOwnerAuditLedger(h.shopDb, { sourceFilter: 'recycle_bin' });
    assert.equal(ledger.events.length, 0, 'Failed Recycle Bin restore wrote fake RESTORE audit event!');

    // Unpriced V2 purchase line (unitCost = 0 alongside a priced line) -> Operational Alerts MUST report unpriced_stock_lots!
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4a-unpriced-v2-lot',
        date: '2026-11-28',
        supplierId: supId,
        items: [
          { productId: 'PRD-000001', name: 'Active Pipe', qty: 5, unitCost: 0 },
          { productId: 'PRD-000002', name: 'Priced Valve', qty: 1, unitCost: 100 },
        ],
        paid: 0,
      },
    });
    assert.equal(pur.status, 'created');

    const alerts = await readOwnerOperationalAlerts(h.shopDb, { todayIso: '2026-11-28' });
    const unpricedAlert = alerts.alerts.find(a => a.alertKey === 'unpriced_stock_lots');
    assert.ok(unpricedAlert, 'Operational Alerts missed unpriced owner_v2_stock_lots');
    assert.match(unpricedAlert.title, /1 unpriced stock lot/);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});
