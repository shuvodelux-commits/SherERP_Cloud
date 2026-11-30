import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { loadOwnerOperationalSnapshot } from '../src/db/m03-owner-analytics-snapshot.js';

// 2026-11-28T20:30:00.000Z === 2026-11-29 02:30:00 Asia/Dhaka (UTC+6)
const DHAKA_AFTER_MIDNIGHT_MS = Date.UTC(2026, 10, 28, 20, 30, 0);
const EXPECTED_DHAKA_DATE = '2026-11-29';
const EXPECTED_DHAKA_STAMP = '2026-11-29T02:30:00';

test('T17 RED/GREEN: loadOwnerOperationalSnapshot defaults today and projects ms timestamps in Asia/Dhaka (UTC+6) between 00:00 and 05:59 local time', async t => {
  const h = await openRealOwnerShopDb();
  t.mock.timers.enable({ apis: ['Date'], now: DHAKA_AFTER_MIDNIGHT_MS });
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'Dhaka Supplier' });
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs, date: EXPECTED_DHAKA_DATE });
    h.seedCashSale({
      cashSequence: cs,
      lotSequence: 1,
      qtyMicro: 2_000_000,
      unitPricePaisa: 52000,
      customerName: 'Night Customer',
      customerPhone: '01711002233',
    });

    // seedOpenCashSession and seedCashSale record timestamps using mocked Date.now() === DHAKA_AFTER_MIDNIGHT_MS
    const snap = await loadOwnerOperationalSnapshot(h.shopDb);
    assert.equal(snap.today, EXPECTED_DHAKA_DATE, 'Snapshot default today must be Asia/Dhaka (UTC+6)');
    assert.equal(
      snap.reportsBootstrap?.defaultTo,
      EXPECTED_DHAKA_DATE,
      'reportsBootstrap.defaultTo must use Asia/Dhaka date'
    );
    assert.equal(snap.allSales.length, 1);
    assert.equal(snap.allSales[0]['Date'], EXPECTED_DHAKA_DATE, 'Projected sale Date must use Asia/Dhaka (UTC+6)');
    assert.equal(
      snap.allSales[0]['Created At'],
      EXPECTED_DHAKA_STAMP,
      'Projected sale Created At must use Asia/Dhaka (UTC+6)'
    );
    assert.equal(snap.daybookSnapshot.sales[0]['Date'], EXPECTED_DHAKA_DATE);
    assert.equal(
      snap.dashboardStats.todaySalesTotal,
      1040,
      'Dashboard todaySalesTotal must include sales recorded between 00:00 and 05:59 Asia/Dhaka'
    );
  } finally {
    h.close();
  }
});

test('T17 static guard: m03-owner-analytics-snapshot.js never uses raw UTC new Date(...).toISOString().slice(0, 10|19)', () => {
  const src = readFileSync(new URL('../src/db/m03-owner-analytics-snapshot.js', import.meta.url), 'utf8');
  assert.doesNotMatch(
    src,
    /new Date\([^)]*\)\.toISOString\(\)\.slice\(0,\s*(?:10|19)\)/,
    'm03-owner-analytics-snapshot.js must use Asia/Dhaka (UTC+6) helpers instead of raw UTC toISOString().slice(...)'
  );
});
