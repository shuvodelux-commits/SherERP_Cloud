import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { OWNER_READY_SHOP_MIGRATION_PLAN } from '../../src/db/m03-owner-ready-shop-migrations.js';
import { publishOwnerWriteGrant } from '../../src/db/shop-owner-write-grant.js';

export const OWNER_WRITE_OVERLAY_MIGRATIONS = Object.freeze([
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
  'staging-migrations/shop-owner-write/0024_owner_unified_cash_book.sql',
  'staging-migrations/shop-owner-write/0025_owner_delete_log.sql',
  'staging-migrations/shop-owner-write/0026_owner_party_profiles.sql',
  'staging-migrations/shop-owner-write/0027_owner_products_bilingual_and_units.sql',
  'staging-migrations/shop-owner-write/0028_owner_party_notes.sql',
  'staging-migrations/shop-owner-write/0029_owner_returns_indexes.sql',
]);

export function createRealD1Adapter(sqlite) {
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
      async run() {
        const res = sqlite.prepare(sql).run(...args);
        return { success: true, meta: { changes: res.changes, last_row_id: Number(res.lastInsertRowid || 0) } };
      },
      _exec() {
        const stmt = sqlite.prepare(sql);
        if (/\bRETURNING\b/i.test(sql) || /^\s*(?:SELECT|PRAGMA|WITH)\b/i.test(sql)) {
          const rows = stmt.all(...args);
          return { success: true, results: rows.map(r => ({ ...r })) };
        }
        const res = stmt.run(...args);
        return { success: true, results: [], meta: { changes: res.changes } };
      },
    };
  }
  return {
    prepare(sql) {
      return {
        bind(...args) { return makeBound(sql, args); },
        async first() { return makeBound(sql, []).first(); },
        async all() { return makeBound(sql, []).all(); },
        async run() { return makeBound(sql, []).run(); },
        _exec() { return makeBound(sql, [])._exec(); },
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

export async function openRealOwnerShopDb({
  includeExpenseCategories = false,
  overlays = OWNER_WRITE_OVERLAY_MIGRATIONS,
} = {}) {
  const sqlite = new DatabaseSync(':memory:');
  const shopId = '11111111-1111-4111-8111-111111111111';
  const databaseId = '22222222-2222-4222-8222-222222222222';
  const databaseMarker = '33333333-3333-4333-8333-333333333333';
  const token = 'a'.repeat(64);
  const ownerSubject = 'owner-test-1';

  for (const step of OWNER_READY_SHOP_MIGRATION_PLAN) {
    sqlite.exec(readFileSync(step.name, 'utf8'));
    if (step.name.endsWith('0001_shop_identity.sql')) {
      sqlite.prepare(`
        INSERT INTO shop_identity(singleton, shop_id, database_id, database_marker)
        VALUES(1, ?, ?, ?)
      `).run(shopId, databaseId, databaseMarker);
    }
  }
  if (includeExpenseCategories) {
    sqlite.exec(readFileSync('migrations/0005_expense_categories.sql', 'utf8'));
  }
  for (const file of overlays) {
    if (existsSync(file)) sqlite.exec(readFileSync(file, 'utf8'));
  }

  const shopDb = createRealD1Adapter(sqlite);
  const scope = { shopId, databaseId, databaseMarker, shopDb };
  const granted = await publishOwnerWriteGrant(shopDb, scope, token, 1, Date.now() + 3_600_000);
  assert.equal(granted, true, 'Owner write grant must activate cleanly');

  let opSeq = 1;
  const nextOp = prefix => `${prefix}-${opSeq++}`;
  const now = () => Date.now();

  function seedProduct({
    productId = 'PRD-000001',
    name = 'Cement 50kg',
    category = 'Building',
    unit = 'Bag',
    purchasePrice = '450',
    sellingPrice = '520',
    minStock = '5',
  } = {}) {
    sqlite.prepare(`
      INSERT INTO products(
        product_id, product_name, category_name, base_unit_name,
        purchase_price_text, selling_price_text, minimum_stock_text,
        product_type_text, status, source_profile, record_version, is_deleted
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Standard', 'Active', 'new', 1, 0)
    `).run(productId, name, category, unit, purchasePrice, sellingPrice, minStock);
    return productId;
  }

  function seedSupplier({ name = 'Acme Supplier', phone = '01711000001', address = 'Dhaka', notes = '' } = {}) {
    const res = sqlite.prepare(`
      INSERT INTO owner_supplier_create_receipts(operation_id, actor_id, intent_hash, name_key, payload, created_at_ms)
      VALUES (?, ?, ?, ?, ?, ?)
      RETURNING sequence
    `).get(nextOp('op-sup'), 'google:' + ownerSubject, '1'.repeat(64), name.toLowerCase(),
      JSON.stringify({ name, phone, address, notes }), now());
    return 'SUP-' + String(res.sequence).padStart(6, '0');
  }

  function seedCustomer({ name = 'Karim Uddin', phone = '01811000001', address = 'Mirpur', fatherName = 'Rahman', relationType = 'Father', notes = '' } = {}) {
    const res = sqlite.prepare(`
      INSERT INTO owner_customer_create_receipts(operation_id, actor_id, intent_hash, payload, created_at_ms)
      VALUES (?, ?, ?, ?, ?)
      RETURNING sequence
    `).get(nextOp('op-cus'), 'google:' + ownerSubject, '2'.repeat(64),
      JSON.stringify({ name, phone, address, fatherName, relationType, notes }), now());
    return 'CUS-' + String(res.sequence).padStart(6, '0');
  }

  function seedOpenCashSession() {
    const res = sqlite.prepare(`
      INSERT INTO owner_mvp_cash_sessions(operation_id, actor_id, status, opening_paisa, started_at_ms)
      VALUES (?, ?, 'Open', 0, ?)
      RETURNING sequence
    `).get(nextOp('op-cs'), 'google:' + ownerSubject, now());
    return res.sequence;
  }

  function seedCreditPurchase({
    supplierId = 'SUP-000001',
    cashSequence = 1,
    date = '2026-11-28',
    items = [{ productId: 'PRD-000001', productName: 'Cement 50kg', unit: 'Bag', qtyMicro: 10_000_000, unitPricePaisa: 45000, sellPricePaisa: 52000, unitRevision: 0 }],
  } = {}) {
    const subtotalPaisa = items.reduce((s, it) => s + Math.trunc((it.qtyMicro * it.unitPricePaisa) / 1_000_000), 0);
    const res = sqlite.prepare(`
      INSERT INTO owner_mvp_purchase_receipts(operation_id, actor_id, intent_hash, supplier_id, cash_sequence, purchase_date, payload, subtotal_paisa, created_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING sequence
    `).get(nextOp('op-pur'), 'google:' + ownerSubject, '3'.repeat(64), supplierId, cashSequence, date, JSON.stringify({ items }), subtotalPaisa, now());
    return { sequence: res.sequence, purchaseId: 'PUR-' + String(res.sequence).padStart(6, '0') };
  }

  function seedCashSale({
    cashSequence = 1,
    lotSequence = 1,
    productId = 'PRD-000001',
    productName = 'Cement 50kg',
    unitName = 'Bag',
    qtyMicro = 2_000_000,
    unitPricePaisa = 52000,
    customerName = 'Karim Uddin',
    customerPhone = '01811000001',
    shopName = 'Test Shop',
  } = {}) {
    const subtotalPaisa = Math.trunc((qtyMicro / 1_000_000) * unitPricePaisa);
    const res = sqlite.prepare(`
      INSERT INTO owner_mvp_sale_receipts(
        operation_id, actor_id, intent_hash, cash_sequence, lot_sequence,
        product_id, product_name, unit_name, quantity_micro, unit_price_paisa,
        subtotal_paisa, customer_name, customer_phone, shop_name, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING sequence
    `).get(nextOp('op-sale'), 'google:' + ownerSubject, '4'.repeat(64), cashSequence, lotSequence,
      productId, productName, unitName, qtyMicro, unitPricePaisa, subtotalPaisa,
      customerName, customerPhone, shopName, now());
    return { sequence: res.sequence, invoiceId: 'INV-' + String(res.sequence).padStart(6, '0') };
  }

  function assertIntegrity() {
    assert.equal(sqlite.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  }

  return {
    sqlite,
    shopDb,
    token,
    ownerSubject,
    scope,
    seedProduct,
    seedSupplier,
    seedCustomer,
    seedOpenCashSession,
    seedCreditPurchase,
    seedCashSale,
    assertIntegrity,
    close() { sqlite.close(); },
  };
}
