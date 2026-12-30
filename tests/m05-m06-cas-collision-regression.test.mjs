/**
 * Regression suite for atomic D1 batch CAS guards (transient casToken + finalize).
 *
 * Proves that even under worst-case zero-entropy concurrent races (identical `nowMs`
 * AND constant stubbed `crypto.getRandomValues`), a losing concurrent batch NEVER
 * executes dependent stock/ledger/line/audit statements and NEVER leaks a transient
 * sentinel into persisted `updated_at_ms`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  postOwnerFullPurchaseV2,
  updateOwnerPurchaseV2,
} from '../src/db/m03-owner-full-transactions-v2.ts';
import {
  saveOwnerQuotation,
  transitionOwnerQuotationStatus,
} from '../src/db/m06-owner-quotations.ts';
import {
  createOwnerWarrantyCase,
  updateOwnerWarrantyCaseStatus,
} from '../src/db/m03-owner-warranty-serials.ts';

const REPO_ROOT = process.cwd();
const FULL_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0032_owner_import_and_purchase_drafts.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
  'staging-migrations/shop-owner-write/0036_owner_tile_measurements.sql',
  'staging-migrations/shop-owner-write/0038_owner_v2_stock_lots.sql',
  'staging-migrations/shop-owner-write/0039_owner_v2_lot_pricing_and_draws.sql',
  'staging-migrations/shop-owner-write/0040_owner_sales_delivery_and_return_extensions.sql',
  'staging-migrations/shop-owner-write/0041_owner_installments.sql',
  'staging-migrations/shop-owner-write/0042_owner_purchase_landed_costs.sql',
];

async function openFullShop() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const rel of FULL_MIGRATIONS) {
    h.sqlite.exec(readFileSync(join(REPO_ROOT, rel), 'utf8'));
  }
  return h;
}

/** Forces async interleaving between preflight reads and atomic batch() commits. */
function withAsyncInterleaving(scope) {
  const inner = scope.shopDb;
  const wrapStmt = (st) => ({
    bind(...args) {
      return wrapStmt(st.bind(...args));
    },
    async first(...args) {
      await new Promise((r) => setTimeout(r, 2));
      return st.first(...args);
    },
    async all(...args) {
      await new Promise((r) => setTimeout(r, 2));
      return st.all(...args);
    },
    async run(...args) {
      await new Promise((r) => setTimeout(r, 2));
      return st.run(...args);
    },
    _exec() {
      return st._exec();
    },
  });
  return {
    ...scope,
    shopDb: {
      prepare(sql) {
        return wrapStmt(inner.prepare(sql));
      },
      async batch(stmts) {
        await new Promise((r) => setTimeout(r, 2));
        return inner.batch(stmts);
      },
    },
  };
}

/** Runs `fn` with `crypto.getRandomValues` deterministically filling constant bytes. */
async function withConstantRandom(byteVal, fn) {
  const orig = crypto.getRandomValues.bind(crypto);
  crypto.getRandomValues = (arr) => {
    const view = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    view.fill(byteVal);
    return arr;
  };
  try {
    return await fn();
  } finally {
    crypto.getRandomValues = orig;
  }
}

test('CAS-01: Concurrent updateOwnerPurchaseV2 with zero-entropy collision never double-applies stock or due', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const supId = h.seedSupplier();
    h.seedOpenCashSession();

    const baseNow = 1_798_600_000_000;
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      nowMs: baseNow,
      payload: {
        operationId: 'cas01-init-pur',
        date: '2026-12-30',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement', qty: 10, unitCost: 400 }],
        paid: 0,
      },
    });
    assert.equal(pur.status, 'created');

    const asyncScope = withAsyncInterleaving(h.scope);
    const editNow = baseNow + 5000;
    const [u1, u2] = await withConstantRandom(42, () =>
      Promise.all([
        updateOwnerPurchaseV2(asyncScope, {
          token: h.token,
          ownerSubject: h.ownerSubject,
          purchaseId: pur.purchaseId,
          nowMs: editNow,
          payload: {
            items: [{ productId: 'PRD-000001', name: 'Cement', qty: 12, unitCost: 400 }],
            reason: 'Edit A',
          },
        }),
        updateOwnerPurchaseV2(asyncScope, {
          token: h.token,
          ownerSubject: h.ownerSubject,
          purchaseId: pur.purchaseId,
          nowMs: editNow,
          payload: {
            items: [{ productId: 'PRD-000001', name: 'Cement', qty: 12, unitCost: 400 }],
            reason: 'Edit B',
          },
        }),
      ]),
    );

    const statuses = [u1.status, u2.status].sort();
    assert.deepEqual(statuses, ['conflict', 'updated'], `Expected 1 updated + 1 conflict, got ${statuses.join(', ')}`);

    const stockMicro = Number(
      h.sqlite.prepare("SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'").get()?.quantity_micro || 0,
    );
    assert.equal(stockMicro, 12_000_000, `Stock drifted to ${stockMicro / 1e6} instead of 12!`);

    const supDuePaisa = Number(
      h.sqlite.prepare('SELECT current_due_paisa FROM owner_supplier_master WHERE supplier_id=?').get(supId)?.current_due_paisa || 0,
    );
    assert.equal(supDuePaisa, 480_000, `Supplier due drifted to ${supDuePaisa} paisa instead of 480000!`);

    const editLogCount = Number(
      h.sqlite
        .prepare("SELECT COUNT(*) AS n FROM owner_audit_events WHERE source_module='purchases_v2' AND action='UPDATE_PURCHASE' AND reference_id=?")
        .get(pur.purchaseId)?.n || 0,
    );
    assert.equal(editLogCount, 1, `Expected 1 UPDATE_PURCHASE audit row, got ${editLogCount}`);

    const updatedAtMs = Number(
      h.sqlite.prepare('SELECT updated_at_ms FROM owner_v2_purchases WHERE purchase_id=?').get(pur.purchaseId)?.updated_at_ms || 0,
    );
    assert.equal(updatedAtMs, editNow, `Expected persisted updated_at_ms=${editNow} (no sentinel leak), got ${updatedAtMs}`);
  } finally {
    h.close();
  }
});

test('CAS-02: Concurrent Draft quotation edits with zero-entropy collision produce 1 updated + 1 conflict and exact lines', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const baseNow = 1_798_600_100_000;
    const created = await saveOwnerQuotation(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      nowMs: baseNow,
      payload: {
        operationId: 'cas02-init-qt',
        quoteDate: '2026-12-30',
        validUntil: '2027-01-15',
        customerName: 'Walk-in',
        items: [{ productId: 'PRD-000001', productName: 'Cement', unitName: 'Bag', qty: 2, unitPrice: 500 }],
      },
    });
    assert.equal(created.status, 'created');

    const asyncScope = withAsyncInterleaving(h.scope);
    const editNow = baseNow + 5000;
    const [q1, q2] = await withConstantRandom(17, () =>
      Promise.all([
        saveOwnerQuotation(asyncScope, {
          token: h.token,
          ownerSubject: h.ownerSubject,
          nowMs: editNow,
          payload: {
            quoteId: created.quoteId,
            quoteDate: '2026-12-30',
            validUntil: '2027-01-15',
            customerName: 'Walk-in A',
            items: [{ productId: 'PRD-000001', productName: 'Cement', unitName: 'Bag', qty: 3, unitPrice: 500 }],
          },
        }),
        saveOwnerQuotation(asyncScope, {
          token: h.token,
          ownerSubject: h.ownerSubject,
          nowMs: editNow,
          payload: {
            quoteId: created.quoteId,
            quoteDate: '2026-12-30',
            validUntil: '2027-01-15',
            customerName: 'Walk-in B',
            items: [{ productId: 'PRD-000001', productName: 'Cement', unitName: 'Bag', qty: 4, unitPrice: 500 }],
          },
        }),
      ]),
    );

    const statuses = [q1.status, q2.status].sort();
    assert.deepEqual(statuses, ['conflict', 'updated'], `Expected 1 updated + 1 conflict, got ${statuses.join(', ')}`);

    const row = h.sqlite.prepare('SELECT sequence, updated_at_ms FROM owner_quotations WHERE quote_id=?').get(created.quoteId);
    const lineCount = Number(
      h.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_quotation_lines WHERE quote_sequence=?').get(row.sequence)?.n || 0,
    );
    assert.equal(lineCount, 1, `Expected 1 quotation line, got ${lineCount}`);
    assert.equal(Number(row.updated_at_ms), editNow, `Expected updated_at_ms=${editNow}, got ${row.updated_at_ms}`);
  } finally {
    h.close();
  }
});

test('CAS-03: Concurrent quotation status transitions with zero-entropy collision emit exactly 1 audit event', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const baseNow = 1_798_600_200_000;
    const created = await saveOwnerQuotation(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      nowMs: baseNow,
      payload: {
        operationId: 'cas03-init-qt',
        quoteDate: '2026-12-30',
        validUntil: '2027-01-15',
        customerName: 'Walk-in',
        items: [{ productId: 'PRD-000001', productName: 'Cement', unitName: 'Bag', qty: 2, unitPrice: 500 }],
      },
    });
    assert.equal(created.status, 'created');

    const asyncScope = withAsyncInterleaving(h.scope);
    const statusNow = baseNow + 5000;
    const [s1, s2] = await withConstantRandom(9, () =>
      Promise.all([
        transitionOwnerQuotationStatus(asyncScope, {
          token: h.token,
          ownerSubject: h.ownerSubject,
          quoteId: created.quoteId,
          status: 'Sent',
          nowMs: statusNow,
        }),
        transitionOwnerQuotationStatus(asyncScope, {
          token: h.token,
          ownerSubject: h.ownerSubject,
          quoteId: created.quoteId,
          status: 'Sent',
          nowMs: statusNow,
        }),
      ]),
    );

    const statuses = [s1.status, s2.status].sort();
    assert.deepEqual(statuses, ['conflict', 'updated'], `Expected 1 updated + 1 conflict, got ${statuses.join(', ')}`);

    const audCount = Number(
      h.sqlite
        .prepare("SELECT COUNT(*) AS n FROM owner_audit_events WHERE source_module='quotations' AND action='UPDATE_STATUS'")
        .get()?.n || 0,
    );
    assert.equal(audCount, 1, `Expected 1 UPDATE_STATUS audit row, got ${audCount}`);

    const updatedAtMs = Number(
      h.sqlite.prepare('SELECT updated_at_ms FROM owner_quotations WHERE quote_id=?').get(created.quoteId)?.updated_at_ms || 0,
    );
    assert.equal(updatedAtMs, statusNow, `Expected updated_at_ms=${statusNow}, got ${updatedAtMs}`);
  } finally {
    h.close();
  }
});

test('CAS-04: Concurrent warranty Direct Replacement delivery with identical nowMs emits exactly 1 event and deducts 1 unit', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Inverter', unit: 'Pcs' });
    const supId = h.seedSupplier();
    h.seedOpenCashSession();
    const baseNow = 1_798_600_300_000;
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      nowMs: baseNow,
      payload: {
        operationId: 'cas04-init-pur',
        date: '2026-12-30',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Inverter', qty: 5, unitCost: 1000 }],
        paid: 0,
      },
    });
    assert.equal(pur.status, 'created');

    const wCase = await createOwnerWarrantyCase(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      nowMs: baseNow + 1000,
      payload: {
        productId: 'PRD-000001',
        productName: 'Inverter',
        customerName: 'Karim',
        customerPhone: '01711111111',
        issue: 'No power',
        route: 'Direct Replacement',
      },
    });
    assert.equal(wCase.status, 'created');

    const asyncScope = withAsyncInterleaving(h.scope);
    const delivNow = baseNow + 5000;
    const [w1, w2] = await Promise.all([
      updateOwnerWarrantyCaseStatus(asyncScope, {
        token: h.token,
        ownerSubject: h.ownerSubject,
        nowMs: delivNow,
        payload: { caseId: wCase.caseId, status: 'Delivered', route: 'Direct Replacement', resolutionNotes: 'Replaced A', operationId: 'cas04-op-11111111' },
      }),
      updateOwnerWarrantyCaseStatus(asyncScope, {
        token: h.token,
        ownerSubject: h.ownerSubject,
        nowMs: delivNow,
        payload: { caseId: wCase.caseId, status: 'Delivered', route: 'Direct Replacement', resolutionNotes: 'Replaced B', operationId: 'cas04-op-22222222' },
      }),
    ]);

    const statuses = [w1.status, w2.status].sort();
    assert.deepEqual(statuses, ['conflict', 'updated'], `Expected 1 updated + 1 conflict, got ${statuses.join(', ')}`);

    const evCount = Number(
      h.sqlite
        .prepare("SELECT COUNT(*) AS n FROM owner_warranty_events WHERE case_id=? AND action='STATUS_CHANGE'")
        .get(wCase.caseId)?.n || 0,
    );
    assert.equal(evCount, 1, `Expected 1 STATUS_CHANGE warranty event, got ${evCount}`);

    const stockMicro = Number(
      h.sqlite.prepare("SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'").get()?.quantity_micro || 0,
    );
    assert.equal(stockMicro, 4_000_000, `Expected stock=4 after 1 replacement, got ${stockMicro / 1e6}`);

    const updatedAtMs = Number(
      h.sqlite.prepare('SELECT updated_at_ms FROM owner_warranty_cases WHERE case_id=?').get(wCase.caseId)?.updated_at_ms || 0,
    );
    assert.equal(updatedAtMs, delivNow, `Expected updated_at_ms=${delivNow}, got ${updatedAtMs}`);
  } finally {
    h.close();
  }
});
