import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { openRealOwnerShopDb, OWNER_WRITE_OVERLAY_MIGRATIONS } from './fixtures/m03-owner-real-sqlite-harness.mjs';

const MIGRATION_0029 = 'staging-migrations/shop-owner-write/0029_owner_returns_indexes.sql';

test('T21 RED/GREEN: migration 0029 exists, is idempotent, and eliminates full table scans on owner_return_batches & owner_purchase_returns', async () => {
  assert.equal(existsSync(MIGRATION_0029), true, 'Expected 0029_owner_returns_indexes.sql to exist');
  assert.ok(OWNER_WRITE_OVERLAY_MIGRATIONS.includes(MIGRATION_0029), 'Expected 0029 to be registered in OWNER_WRITE_OVERLAY_MIGRATIONS');

  const h = await openRealOwnerShopDb();
  try {
    // Re-applying migration 0029 must be completely idempotent
    const sql = readFileSync(MIGRATION_0029, 'utf8');
    h.sqlite.exec(sql);

    const expectedIndexes = [
      'idx_owner_return_batches_invoice_status',
      'idx_owner_return_batches_status_time',
      'idx_owner_purchase_returns_purchase_status',
      'idx_owner_purchase_returns_supplier_status',
      'idx_owner_purchase_returns_status_time',
    ];
    const present = new Set(
      h.sqlite.prepare(`SELECT name FROM sqlite_master WHERE type='index'`).all().map(r => r.name)
    );
    for (const idx of expectedIndexes) {
      assert.equal(present.has(idx), true, `Expected index ${idx} to exist in SQLite`);
    }

    // 1. owner_return_batches lookup by invoice_id + status='Active' uses idx_owner_return_batches_invoice_status
    const planBatchByInvoice = h.sqlite.prepare(`
      EXPLAIN QUERY PLAN
      SELECT SUM(total_paisa)
      FROM owner_return_batches
      WHERE invoice_id=? AND status='Active'
    `).all('INV-000001').map(r => r.detail).join(' | ');
    assert.match(
      planBatchByInvoice,
      /USING INDEX idx_owner_return_batches_invoice_status/,
      'owner_return_batches invoice lookup must use idx_owner_return_batches_invoice_status, got: ' + planBatchByInvoice
    );

    // 2. owner_return_batches stock history read uses idx_owner_return_batches_status_time without TEMP B-TREE
    const planBatchTime = h.sqlite.prepare(`
      EXPLAIN QUERY PLAN
      SELECT batch_id, return_date, items_json, reason_text, created_at_ms
      FROM owner_return_batches
      WHERE status='Active'
      ORDER BY created_at_ms DESC LIMIT 300
    `).all().map(r => r.detail).join(' | ');
    assert.match(
      planBatchTime,
      /USING INDEX idx_owner_return_batches_status_time/,
      'owner_return_batches time-ordered read must use idx_owner_return_batches_status_time, got: ' + planBatchTime
    );
    assert.doesNotMatch(planBatchTime, /TEMP B-TREE/i);

    // 3. owner_purchase_returns lookup by purchase_sequence + status='Active' uses idx_owner_purchase_returns_purchase_status
    const planPurBySeq = h.sqlite.prepare(`
      EXPLAIN QUERY PLAN
      SELECT SUM(total_paisa)
      FROM owner_purchase_returns
      WHERE purchase_sequence=? AND status='Active'
    `).all(1).map(r => r.detail).join(' | ');
    assert.match(
      planPurBySeq,
      /USING INDEX idx_owner_purchase_returns_purchase_status/,
      'owner_purchase_returns purchase_sequence lookup must use idx_owner_purchase_returns_purchase_status, got: ' + planPurBySeq
    );

    // 4. owner_purchase_returns supplier ledger lookup uses idx_owner_purchase_returns_supplier_status without TEMP B-TREE
    const planPurBySup = h.sqlite.prepare(`
      EXPLAIN QUERY PLAN
      SELECT return_id, return_date, total_paisa, refund_method, reason_text, created_at_ms
      FROM owner_purchase_returns
      WHERE supplier_id=? AND status='Active' AND refund_method='Supplier Credit'
      ORDER BY sequence DESC LIMIT 501
    `).all('SUP-000001').map(r => r.detail).join(' | ');
    assert.match(
      planPurBySup,
      /USING INDEX idx_owner_purchase_returns_supplier_status/,
      'owner_purchase_returns supplier ledger lookup must use idx_owner_purchase_returns_supplier_status, got: ' + planPurBySup
    );
    assert.doesNotMatch(planPurBySup, /TEMP B-TREE/i);

    // 5. owner_purchase_returns stock history read uses idx_owner_purchase_returns_status_time without TEMP B-TREE
    const planPurTime = h.sqlite.prepare(`
      EXPLAIN QUERY PLAN
      SELECT return_id, return_date, items_json, reason_text, created_at_ms
      FROM owner_purchase_returns
      WHERE status='Active'
      ORDER BY created_at_ms DESC LIMIT 300
    `).all().map(r => r.detail).join(' | ');
    assert.match(
      planPurTime,
      /USING INDEX idx_owner_purchase_returns_status_time/,
      'owner_purchase_returns time-ordered read must use idx_owner_purchase_returns_status_time, got: ' + planPurTime
    );
    assert.doesNotMatch(planPurTime, /TEMP B-TREE/i);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});
