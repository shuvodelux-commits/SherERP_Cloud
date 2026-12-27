/**
 * SB-LOT-08 (RED -> GREEN):
 * 1. Full Stock History for a selected product (raises per-product query limit past 300,
 *    populates V2 sale `lotId` from `owner_v2_sale_lot_draws`, reconstructs exact running
 *    `balanceAfter`, and fetches `/api/owner/products/history/query` on product selection).
 * 2. Searchable Product selector (`SearchSelect`) for Stock Lots & Stock History.
 * 3. Clickable/typeable Stock movement audit trail `<Input type="search">` replacing static `<div>`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { readOwnerStockHistory } from '../src/db/m03-owner-products-master.ts';
import {
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
} from '../src/db/m03-owner-full-transactions-v2.ts';
import { completeOwnerReturnBatch } from '../src/db/m03-owner-returns-edits.ts';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[a-z0-9]+$/i.test(specifier) &&
      context.parentURL?.startsWith('file:')
    ) {
      const base = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
      for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
        if (existsSync(base + ext)) {
          return nextResolve(pathToFileURL(base + ext).href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { createMemoryOfflineDb } = await import(
  '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts'
);
const liveStoreMod = await import(
  '../frontend/hisabiq-ui/src/integration/shererp-live-store.ts'
);


const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0038_owner_v2_stock_lots.sql',
  'staging-migrations/shop-owner-write/0039_owner_v2_lot_pricing_and_draws.sql',
];
async function openFullShopWith0039() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const file of EXTRA_MIGRATIONS) {
    h.sqlite.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  }
  return h;
}

const readUi = (rel) =>
  readFileSync(new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url), 'utf8');

test('SB-LOT-08 RED/GREEN: readOwnerStockHistory reconstructs running balanceAfter, attaches V2 sale lotId from draws, and returns >300 rows for a selected product', async () => {
  const h = await openFullShopWith0039();
  try {
    h.seedOpenCashSession();
    h.seedProduct({
      productId: 'PRD-000001',
      name: 'Granite Tile 24x24',
      unit: 'Pcs',
      purchasePrice: '550',
      sellingPrice: '700',
    });
    const supId = h.seedSupplier({ name: 'Padma Ceramics' });
    const cusId = h.seedCustomer({ name: 'Karim Enterprise' });

    const p1 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sblot08-pur-1',
        date: '2026-12-01',
        supplierId: supId,
        supplierName: 'Padma Ceramics',
        total: 5500,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Granite Tile 24x24', qty: 10, unit: 'Pcs', unitCost: 550, sellingPrice: 700 }],
      },
      nowMs: 1_760_000_001_000,
    });
    assert.equal(p1.status, 'created');

    const s1 = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sblot08-sale-1',
        date: '2026-12-02',
        customerId: cusId,
        customerName: 'Karim Enterprise',
        subtotal: 4900,
        total: 4900,
        paid: 4900,
        payments: [{ method: 'Cash', amount: 4900 }],
        items: [{ productId: 'PRD-000001', name: 'Granite Tile 24x24', qty: 7, unit: 'Pcs', unitPrice: 700 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(s1.status, 'created');

    const r1 = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: s1.invoiceId,
        customerId: cusId,
        date: '2026-12-03',
        refundMethod: 'Store Credit',
        reason: 'Customer return',
        items: [{ productId: 'PRD-000001', qty: 2, unitRefund: 700 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(r1.status, 'created');

    // Verify exact running balance reconstruction & V2 sale lotId badge
    const hist = await readOwnerStockHistory(h.shopDb, { productId: 'PRD-000001' });
    assert.equal(hist.movements.length, 3);
    const ordered = hist.movements.slice().reverse(); // oldest -> newest
    assert.deepEqual(
      ordered.map((m) => [m.type, m.qtyDelta, m.balanceAfter]),
      [
        ['Purchase', 10, 10],
        ['Sale', -7, 3],
        ['Return', 2, 5],
      ],
      'Running balanceAfter must be accurately reconstructed across Purchase (+10 -> 10), Sale (-7 -> 3), Return (+2 -> 5)',
    );
    const saleEv = ordered[1];
    assert.match(
      String(saleEv.lotId || ''),
      /^LOT-V2-000001$/,
      'V2 Sale history row must include drawn lotId from owner_v2_sale_lot_draws',
    );

    // Verify selected-product history is NOT truncated at 300 rows (e.g. 310 movements)
    const insMov = h.sqlite.prepare(`
      INSERT INTO owner_stock_movements(
        product_id, movement_date, movement_type, qty_delta_micro, balance_after_micro,
        unit_cost_paisa, reference_id, reason_text, notes_text, actor_id, created_at_ms
      ) VALUES ('PRD-000001', '2026-12-04', 'Adjustment', 1000000, ?, 55000, ?, 'Audit check', '', 'google:owner-test-1', ?)
    `);
    for (let i = 1; i <= 310; i += 1) {
      insMov.run((5 + i) * 1_000_000, `ADJ-${String(i).padStart(4, '0')}`, 1_760_000_010_000 + i * 1000);
    }
    const fullHist = await readOwnerStockHistory(h.shopDb, { productId: 'PRD-000001' });
    assert.equal(
      fullHist.movements.length,
      313,
      'Selected product history must return all 313 movements without truncating at 300',
    );
  } finally {
    h.close();
  }
});

test('SB-LOT-08 RED/GREEN: fetchSherErpProductStockHistory queries /api/owner/products/history/query and maps full product movements', async () => {
  assert.equal(
    typeof liveStoreMod.fetchSherErpProductStockHistory,
    'function',
    'fetchSherErpProductStockHistory must be exported from shererp-live-store.ts',
  );

  const db = createMemoryOfflineDb();
  let capturedQueryBody = null;

  const fetchImpl = async (input, init) => {
    const url = typeof input === 'string' ? input : String(input);
    const method = (init?.method || 'GET').toUpperCase();
    if (url === '/api/owner/products/history/query' && method === 'POST') {
      capturedQueryBody = JSON.parse(String(init?.body || '{}'));
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            movements: [
              {
                id: 'V2SAL-INV-V2-000001-1',
                productId: 'PRD-000001',
                date: '2026-12-02',
                type: 'Sale',
                qtyDelta: -7,
                balanceAfter: 3,
                reference: 'INV-V2-000001',
                lotId: 'LOT-V2-000001',
                unitCost: 550,
                note: 'Karim Enterprise',
                createdAtMs: 1_760_000_002_000,
              },
              {
                id: 'V2PUR-PUR-V2-000001-1',
                productId: 'PRD-000001',
                date: '2026-12-01',
                type: 'Purchase',
                qtyDelta: 10,
                balanceAfter: 10,
                reference: 'PUR-V2-000001',
                lotId: 'LOT-V2-000001',
                unitCost: 550,
                note: 'Padma Ceramics',
                createdAtMs: 1_760_000_001_000,
              },
            ],
            count: 2,
          },
        }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
  };

  await liveStoreMod.hydrateSherErpLiveStores({ db, fetchImpl, isOnline: () => true });
  const res = await liveStoreMod.fetchSherErpProductStockHistory('PRD-000001');
  assert.equal(res.ok, true);
  assert.deepEqual(capturedQueryBody, { productId: 'PRD-000001' });
  assert.equal(res.data?.length, 2);
  assert.equal(res.data?.[0].lotId, 'LOT-V2-000001');
  assert.equal(res.data?.[0].balance, 3);
  assert.equal(res.data?.[0].createdAtMs, 1_760_000_002_000);
});

test('SB-LOT-08 RED/GREEN: ProductFilterSelect is searchable via SearchSelect, audit trail search is a real clickable Input, and Products.tsx loads full selected-product history', () => {
  const views = readUi('components/products/ProductInventoryViews.tsx');
  assert.match(views, /import\s*\{\s*SearchSelect\b/, 'ProductInventoryViews must import SearchSelect for searchable product filtering');
  assert.match(views, /<SearchSelect\b/, 'ProductFilterSelect must render SearchSelect instead of non-searchable AppSelect');
  assert.match(views, /data-stock-history-search/, 'StockHistoryView must render a real clickable search Input with data-stock-history-search');
  assert.doesNotMatch(
    views,
    /<div[^>]*>\{pl\('Stock movement audit trail'\)\}<\/div>/,
    'Static non-clickable audit trail div must be replaced with an interactive search Input',
  );

  const products = readUi('pages/Products.tsx');
  assert.match(
    products,
    /fetchSherErpProductStockHistory/,
    'Products.tsx must call fetchSherErpProductStockHistory to load full history for the selected product',
  );
});
