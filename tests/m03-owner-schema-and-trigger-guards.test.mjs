import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { OWNER_READY_SHOP_MIGRATION_PLAN } from '../src/db/m03-owner-ready-shop-migrations.js';
import { publishOwnerWriteGrant } from '../src/db/shop-owner-write-grant.js';
import {
  updateOwnerProduct,
  readOwnerProductLots,
  readOwnerUnpricedStockLots,
  correctOwnerStockLotCosts,
} from '../src/db/m03-owner-products-master.js';
import {
  addOwnerExpenseCategory,
  updateOwnerExpenseCategory,
  setOwnerExpenseCategoryStatus,
  readOwnerExpenseSettingsBootstrap,
} from '../src/db/m03-owner-expense-finance.js';
import { readOwnerCounterBootstrap } from '../src/db/m03-owner-party-counter.js';

const OVERLAY_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0010_owner_supplier_cash_pay.sql',
  'staging-migrations/shop-owner-write/0011_owner_supplier_cash_reconciliation.sql',
  'staging-migrations/shop-owner-write/0012_owner_first_day_cash_opening.sql',
  'staging-migrations/shop-owner-write/0013_owner_supplier_historical_opening.sql',
  'staging-migrations/shop-owner-write/0014_support_product_permit.sql',
  'staging-migrations/shop-owner-write/0015_owner_customer_master.sql',
  'staging-migrations/shop-owner-write/0016_owner_sales_drafts.sql',
  'staging-migrations/shop-owner-write/0017_owner_bank_and_cash_reconciliation.sql',
  'staging-migrations/shop-owner-write/0018_owner_expense_and_finance.sql',
  'staging-migrations/shop-owner-write/0019_owner_customer_ledger.sql',
  'staging-migrations/shop-owner-write/0020_owner_purchase_returns_and_edits.sql',
  'staging-migrations/shop-owner-write/0021_owner_staff_and_vendors.sql',
  'staging-migrations/shop-owner-write/0022_owner_delete_engine_audit.sql',
  'staging-migrations/shop-owner-write/0023_owner_expense_categories_and_lot_cost_corrections.sql',
];

function createD1Adapter(sqlite) {
  function makeBound(sql, args) {
    return {
      async first() {
        const row = sqlite.prepare(sql).get(...args);
        return row === undefined ? null : { ...row };
      },
      async all() {
        const rows = sqlite.prepare(sql).all(...args);
        return { success: true, results: rows.map(r => ({ ...r })) };
      },
      _exec() {
        const stmt = sqlite.prepare(sql);
        if (/\bRETURNING\b/i.test(sql) || /^\s*(?:SELECT|PRAGMA|WITH)\b/i.test(sql)) {
          const rows = stmt.all(...args);
          return { success: true, results: rows.map(r => ({ ...r })) };
        }
        stmt.run(...args);
        return { success: true, results: [] };
      },
    };
  }
  return {
    prepare(sql) {
      return {
        bind(...args) { return makeBound(sql, args); },
        async first() { return makeBound(sql, []).first(); },
        async all() { return makeBound(sql, []).all(); },
      };
    },
    async batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const out = statements.map(s => s._exec());
        sqlite.exec('COMMIT');
        return out;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
  };
}

async function openRealShopDb() {
  const sqlite = new DatabaseSync(':memory:');
  const shopId = '11111111-1111-4111-8111-111111111111';
  const databaseId = '22222222-2222-4222-8222-222222222222';
  const databaseMarker = '33333333-3333-4333-8333-333333333333';
  const token = 'a'.repeat(64);
  for (const step of OWNER_READY_SHOP_MIGRATION_PLAN) {
    sqlite.exec(readFileSync(step.name, 'utf8'));
    if (step.name.endsWith('0001_shop_identity.sql')) {
      sqlite.prepare(`
        INSERT INTO shop_identity(singleton, shop_id, database_id, database_marker)
        VALUES(1, ?, ?, ?)
      `).run(shopId, databaseId, databaseMarker);
    }
  }
  for (const file of OVERLAY_MIGRATIONS) {
    if (existsSync(file)) sqlite.exec(readFileSync(file, 'utf8'));
  }
  const shopDb = createD1Adapter(sqlite);
  const scope = { shopId, databaseId, databaseMarker, shopDb };
  const granted = await publishOwnerWriteGrant(shopDb, scope, token, 1, Date.now() + 3_600_000);
  assert.equal(granted, true, 'Owner write grant must activate cleanly');
  return { sqlite, token, scope };
}

test('real SQLite: updateOwnerProduct respects trg_products_catalog_source_sealed', async () => {
  const { sqlite, token, scope } = await openRealShopDb();
  sqlite.prepare(`
    INSERT INTO products(
      product_id, product_name, category_name, base_unit_name,
      purchase_price_text, selling_price_text, minimum_stock_text,
      product_type_text, status, source_profile, record_version, is_deleted
    ) VALUES ('PRD-000001', 'Cement 50kg', 'Building', 'Bag', '450', '520', '10', 'Standard', 'Active', 'new', 1, 0)
  `).run();

  const ok = await updateOwnerProduct(scope, {
    token,
    productId: 'PRD-000001',
    payload: { name: 'Cement 50kg OPC', sellingPrice: '540', purchasePrice: '460', minStock: '12' },
  });
  assert.equal(ok.status, 'updated');
  const row = sqlite.prepare(`SELECT product_name, base_unit_name, selling_price_text FROM products WHERE product_id='PRD-000001'`).get();
  assert.equal(row.product_name, 'Cement 50kg OPC');
  assert.equal(row.base_unit_name, 'Bag');
  assert.equal(row.selling_price_text, '540');

  const unitChange = await updateOwnerProduct(scope, {
    token,
    productId: 'PRD-000001',
    payload: { name: 'Cement 50kg OPC', unit: 'Box', sellingPrice: '540', purchasePrice: '460', minStock: '12' },
  });
  assert.equal(unitChange.status, 'conflict');
  sqlite.close();
});

test('real SQLite: correctOwnerStockLotCosts preserves immutable lot trigger via append-only corrections', async () => {
  const { sqlite, token, scope } = await openRealShopDb();
  const now = Date.now();
  sqlite.prepare(`
    INSERT INTO products(
      product_id, product_name, category_name, base_unit_name,
      purchase_price_text, selling_price_text, minimum_stock_text,
      product_type_text, status, source_profile, record_version, is_deleted
    ) VALUES
      ('PRD-000001', 'Cement', 'Building', 'Bag', '0', '520', '5', 'Standard', 'Active', 'new', 1, 0),
      ('PRD-000002', 'Sand', 'Building', 'Cft', '100', '120', '5', 'Standard', 'Active', 'new', 1, 0)
  `).run();
  sqlite.prepare(`
    INSERT INTO owner_supplier_create_receipts(operation_id, actor_id, intent_hash, name_key, payload, created_at_ms)
    VALUES ('op-sup-1', 'google:owner-1', ?, 'acme supplier', ?, ?)
  `).run('1'.repeat(64), JSON.stringify({ name: 'Acme Supplier', phone: '01700000000', address: 'Dhaka', notes: '' }), now);
  sqlite.prepare(`
    INSERT INTO owner_mvp_cash_sessions(operation_id, actor_id, status, opening_paisa, started_at_ms)
    VALUES ('op-cs-1', 'google:owner-1', 'Open', 0, ?)
  `).run(now);
  const purchasePayload = JSON.stringify({
    items: [
      { productId: 'PRD-000001', productName: 'Cement', unit: 'Bag', qtyMicro: 10_000_000, unitPricePaisa: 0, sellPricePaisa: 52000, unitRevision: 0 },
      { productId: 'PRD-000002', productName: 'Sand', unit: 'Cft', qtyMicro: 1_000_000, unitPricePaisa: 10000, sellPricePaisa: 12000, unitRevision: 0 },
    ],
  });
  sqlite.prepare(`
    INSERT INTO owner_mvp_purchase_receipts(operation_id, actor_id, intent_hash, supplier_id, cash_sequence, purchase_date, payload, subtotal_paisa, created_at_ms)
    VALUES ('op-pur-1', 'google:owner-1', ?, 'SUP-000001', 1, '2026-11-27', ?, 10000, ?)
  `).run('2'.repeat(64), purchasePayload, now);

  const beforeUnpriced = await readOwnerUnpricedStockLots(scope.shopDb);
  assert.equal(beforeUnpriced.count, 1);
  assert.equal(beforeUnpriced.lots[0].lotId, 'LOT-000001');

  const res = await correctOwnerStockLotCosts(scope, {
    token,
    ownerSubject: 'owner-1',
    entries: [{ lotId: 'LOT-000001', newPurchasePrice: '495.50', reason: 'Supplier invoice verified' }],
  });
  assert.equal(res.status, 'corrected');
  assert.equal(res.correctedCount, 1);

  const rawLot = sqlite.prepare(`SELECT unit_cost_paisa FROM owner_mvp_stock_lots WHERE sequence=1`).get();
  assert.equal(rawLot.unit_cost_paisa, 0);

  const lots = await readOwnerProductLots(scope.shopDb, 'PRD-000001');
  assert.equal(lots[0].unitCost, 495.5);
  assert.equal(lots[0].isUnpriced, false);

  const afterUnpriced = await readOwnerUnpricedStockLots(scope.shopDb);
  assert.equal(afterUnpriced.count, 0);

  // Subsequent correction chains old_unit_cost_paisa from previous effective cost (49550 -> 51000).
  const second = await correctOwnerStockLotCosts(scope, {
    token,
    ownerSubject: 'owner-1',
    entries: [{ lotId: 'LOT-000001', newPurchasePrice: '510', reason: 'Freight added' }],
  });
  assert.equal(second.status, 'corrected');
  const hist = sqlite.prepare(`SELECT old_unit_cost_paisa, new_unit_cost_paisa FROM owner_stock_lot_cost_corrections ORDER BY sequence ASC`).all();
  assert.deepEqual(hist.map(r => [r.old_unit_cost_paisa, r.new_unit_cost_paisa]), [[0, 49550], [49550, 51000]]);
  assert.equal((await readOwnerProductLots(scope.shopDb, 'PRD-000001'))[0].unitCost, 510);

  // Revoked token is denied without inserting a row.
  const deniedRes = await correctOwnerStockLotCosts(scope, {
    token: 'b'.repeat(64),
    ownerSubject: 'owner-1',
    entries: [{ lotId: 'LOT-000001', newPurchasePrice: '520', reason: 'Unauthorized' }],
  });
  assert.equal(deniedRes.status, 'denied');
  assert.equal(sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_stock_lot_cost_corrections`).get().n, 2);

  assert.throws(() => sqlite.exec(`UPDATE owner_stock_lot_cost_corrections SET new_unit_cost_paisa=1`), /immutable/i);
  assert.throws(() => sqlite.exec(`DELETE FROM owner_stock_lot_cost_corrections`), /immutable/i);
  sqlite.close();
});

test('real SQLite: 0023 migration is idempotent when applied on top of 0005_expense_categories.sql', async () => {
  const { sqlite } = await openRealShopDb();
  // Re-applying 0023 on an already-migrated Shop D1 must succeed cleanly.
  sqlite.exec(readFileSync('staging-migrations/shop-owner-write/0023_owner_expense_categories_and_lot_cost_corrections.sql', 'utf8'));
  const check = sqlite.prepare('PRAGMA quick_check').get();
  assert.equal(check.quick_check, 'ok');
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  sqlite.close();
});

test('real SQLite: 0023 migration enables expense_categories CRUD and counter bootstrap', async () => {
  assert.equal(
    existsSync('staging-migrations/shop-owner-write/0023_owner_expense_categories_and_lot_cost_corrections.sql'),
    true,
    'Expected 0023 migration file to exist'
  );
  const { sqlite, token, scope } = await openRealShopDb();
  const created = await addOwnerExpenseCategory(scope, {
    token,
    payload: { name: 'Electricity', description: 'DESCO' },
  });
  assert.equal(created.status, 'created');
  const updated = await updateOwnerExpenseCategory(scope, {
    token,
    categoryId: created.id,
    payload: { name: 'Power Bill', description: 'DESCO Rajshahi' },
  });
  assert.equal(updated.status, 'updated');
  const toggled = await setOwnerExpenseCategoryStatus(scope, {
    token,
    categoryId: created.id,
    status: 'Active',
  });
  assert.equal(toggled.status, 'updated');

  const settings = await readOwnerExpenseSettingsBootstrap(scope.shopDb);
  assert.equal(settings.categories.length, 1);
  assert.equal(settings.categories[0].name, 'Power Bill');

  const counter = await readOwnerCounterBootstrap(scope.shopDb);
  assert.equal(counter.expenseCategories.length, 1);
  assert.equal(counter.expenseCategories[0].name, 'Power Bill');
  sqlite.close();
});
