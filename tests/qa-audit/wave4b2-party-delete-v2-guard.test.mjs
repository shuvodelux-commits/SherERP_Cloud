/**
 * Wave 4B-2 Regression Suite — QA-W4-11: Unified Party Delete V2 Transaction Guard.
 *
 * Verifies that `deleteOwnerParty` refuses to archive/delete any Customer or Supplier
 * with posted `owner_v2_sales`, `owner_v2_purchases`, `owner_v2_supplier_payments`,
 * or active/cleared `owner_cheques` (even when net balance is ৳0), closes pre-auth
 * oracles, and still deletes genuinely unused Parties cleanly.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import { createOwnerParty, deleteOwnerParty } from '../../src/db/m03-owner-parties-write.js';
import {
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
  postOwnerSupplierPaymentV2,
} from '../../src/db/m03-owner-full-transactions-v2.js';
import { createOwnerCheque, transitionOwnerChequeStatus } from '../../src/db/m08-owner-cheques.ts';

const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
  'staging-migrations/shop-owner-write/0038_owner_v2_stock_lots.sql',
];

async function openFullShop() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const file of EXTRA_MIGRATIONS) {
    h.sqlite.exec(readFileSync(file, 'utf8'));
  }
  return h;
}

test('QA-W4-11: deleteOwnerParty blocks deletion when Customer/Supplier has settled V2 sales, V2 purchases, V2 supplier payments, or active cheques', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Tile Box', unit: 'Pcs', purchasePrice: '400', sellingPrice: '500' });
    const cs = h.seedOpenCashSession();
    // Fund cash drawer float so Cash purchase & supplier payment post cleanly
    h.sqlite.prepare(`
      INSERT INTO owner_cash_book(
        entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
        debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
      ) VALUES ('CSH-W4B2-1', 'op-w4b2-float-1', ?, '2026-12-01', 'Manual Adjustment', 'FLOAT-W4B2', 0, 1000000, 'Drawer float', '', 'google:owner-1', ?)
    `).run(cs, Date.now());

    // 1. Supplier with fully-paid V2 Purchase (balance = 0, but posted V2 Purchase exists)
    const supParty = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: { operationId: crypto.randomUUID(), displayName: 'V2 Purchase Supplier', roles: ['Supplier'] },
    });
    assert.equal(supParty.status, 'created');

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4-11-v2-pur-1',
        date: '2026-12-01',
        supplierId: supParty.sourceIds.Supplier,
        supplierName: 'V2 Purchase Supplier',
        items: [{ productId: 'PRD-000001', name: 'Tile Box', qty: 5, unitCost: 400 }],
        paid: 2000,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(pur.status, 'created');

    const delSup = await deleteOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId: supParty.partyId,
    });
    assert.equal(delSup.status, 'conflict', 'Supplier with posted V2 Purchase must NOT be deletable!');

    // 2. Customer with fully-paid V2 Sale (balance = 0, but posted V2 Sale exists)
    const cusParty = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: { operationId: crypto.randomUUID(), displayName: 'V2 Sale Customer', roles: ['Customer'] },
    });
    assert.equal(cusParty.status, 'created');

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4-11-v2-sale-1',
        date: '2026-12-01',
        customerId: cusParty.sourceIds.Customer,
        customerName: 'V2 Sale Customer',
        items: [{ productId: 'PRD-000001', name: 'Tile Box', qty: 2, rate: 500 }],
        paid: 1000,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(sale.status, 'created');

    const delCus = await deleteOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId: cusParty.partyId,
    });
    assert.equal(delCus.status, 'conflict', 'Customer with posted V2 Sale must NOT be deletable!');

    // 3. Party with active Cheque (balance = 0, but active Received cheque exists)
    const chqParty = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: { operationId: crypto.randomUUID(), displayName: 'Cheque Holder', roles: ['Customer'] },
    });
    assert.equal(chqParty.status, 'created');
    const chq = await createOwnerCheque(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4-11-chq-1',
        direction: 'Received',
        chequeNumber: 'CHQ-1105',
        bankName: 'DBBL',
        partyId: chqParty.partyId,
        partyName: 'Cheque Holder',
        amount: 500,
        chequeDate: '2026-12-10',
      },
    });
    assert.equal(chq.status, 'created');

    const delChqActive = await deleteOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId: chqParty.partyId,
    });
    assert.equal(delChqActive.status, 'conflict', 'Party with active Cheque must NOT be deletable!');

    // Once the cheque is Cancelled, the unused party CAN be deleted cleanly
    assert.equal((await transitionOwnerChequeStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: chq.chequeId,
      nextStatus: 'Cancelled',
    })).status, 'updated');
    const delChqCancelled = await deleteOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId: chqParty.partyId,
    });
    assert.equal(delChqCancelled.status, 'deleted');

    // 4. Unauthorized caller probing an active Party gets 'denied' (no balance/history oracle)
    const unauth = await deleteOwnerParty(h.scope, {
      token: 'b'.repeat(64),
      ownerSubject: 'attacker',
      partyId: supParty.partyId,
    });
    assert.equal(unauth.status, 'denied');

    // 5. Supplier with settled credit purchase + V2 supplier payment also blocked even if purchase is Voided
    const supPayParty = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: { operationId: crypto.randomUUID(), displayName: 'V2 Pay Supplier', roles: ['Supplier'] },
    });
    assert.equal(supPayParty.status, 'created');
    assert.equal((await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4-11-v2-pur-2',
        date: '2026-12-02',
        supplierId: supPayParty.sourceIds.Supplier,
        supplierName: 'V2 Pay Supplier',
        items: [{ productId: 'PRD-000001', name: 'Tile Box', qty: 1, unitCost: 400 }],
        paid: 0,
      },
    })).status, 'created');
    assert.equal((await postOwnerSupplierPaymentV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4-11-v2-spay-1',
        date: '2026-12-02',
        supplierId: supPayParty.sourceIds.Supplier,
        supplierName: 'V2 Pay Supplier',
        amount: 400,
        paymentMethod: 'Cash',
      },
    })).status, 'created');
    h.sqlite.prepare("UPDATE owner_v2_purchases SET status='Voided' WHERE supplier_id=?").run(supPayParty.sourceIds.Supplier);
    const delSupPay = await deleteOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId: supPayParty.partyId,
    });
    assert.equal(delSupPay.status, 'conflict', 'Supplier with posted V2 Supplier Payment must NOT be deletable!');

    h.assertIntegrity();
  } finally {
    h.close();
  }
});
