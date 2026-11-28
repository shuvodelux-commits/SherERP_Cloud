import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { createOwnerSupplier } from '../src/db/m03-owner-supplier-create.js';
import { createOwnerCustomer } from '../src/db/m03-owner-customer.js';
import { receiveOwnerCustomerPayment } from '../src/db/m03-owner-party-counter.js';
import { addOwnerFinanceTransaction, addOwnerExpense } from '../src/db/m03-owner-expense-finance.js';
import { addOwnerBankAccount } from '../src/db/m03-owner-bank-cash.js';
import { recordOwnerVendorEntry } from '../src/db/m03-owner-staff-vendors.js';
import { readOwnerPartiesDirectory, readOwnerPartyDetail, readOwnerPartyRoleLedger } from '../src/db/m03-owner-parties-read.js';
import { createOwnerParty, updateOwnerParty, searchOwnerPartyMatches } from '../src/db/m03-owner-parties-write.js';
import { registerOwnerPartiesRoutes } from '../src/modules/m03-owner-parties-routes.js';
import { normalizePartyDirectory } from '../src/ui/hisabiq/party-workspace.mjs';

const TODAY = new Date().toISOString().slice(0, 10);

test('Slice 1 RED/GREEN: migration 0026_owner_party_profiles.sql exists, is idempotent, and preserves CLEAN_SOURCE for legacy Supplier/Customer creators', async () => {
  const migPath = 'staging-migrations/shop-owner-write/0026_owner_party_profiles.sql';
  assert.equal(existsSync(migPath), true, 'Missing 0026_owner_party_profiles.sql');
  const h = await openRealOwnerShopDb();
  try {
    const sql = readFileSync(migPath, 'utf8');
    // Idempotent replay
    h.sqlite.exec(sql);
    const tables = h.sqlite.prepare(`
      SELECT name FROM sqlite_master WHERE type='table'
        AND name IN ('owner_party_profiles','owner_party_role_links','owner_party_create_receipts')
      ORDER BY name
    `).all().map(r => r.name);
    assert.deepEqual(tables, [
      'owner_party_create_receipts',
      'owner_party_profiles',
      'owner_party_role_links',
    ]);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('Slice 1 RED/GREEN: createOwnerParty creates multi-role Party atomically, replays idempotently, never auto-merges same name/phone, and keeps legacy Supplier/Customer creators working', async () => {
  const h = await openRealOwnerShopDb();
  try {
    await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'DBBL Main', bankName: 'DBBL', accountType: 'Bank', openingBalance: '1000' },
    });

    const op1 = '11111111-2222-4333-8444-555555555501';
    const created = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: op1,
        displayName: 'Rahim Traders',
        nameBn: 'রহিম ট্রেডার্স',
        phone: '01711223344',
        address: 'Chawk Bazar, Dhaka',
        notes: 'Key multi-role partner',
        roles: ['Customer', 'Supplier', 'Vendor', 'Lender', 'Payee'],
      },
    });
    assert.equal(created.status, 'created');
    assert.match(created.partyId, /^PTY-5[0-9]{5,}$/);
    assert.match(created.sourceIds.Customer, /^CUS-5[0-9]{5,}$/);
    assert.match(created.sourceIds.Supplier, /^SUP-5[0-9]{5,}$/);
    assert.match(created.sourceIds.Vendor, /^VND-/);
    assert.match(created.sourceIds.Lender, /^FINP-/);
    assert.match(created.sourceIds.Payee, /^PAY-/);

    // Idempotent replay returns exact same partyId & sourceIds
    const replay = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: op1,
        displayName: 'Rahim Traders',
        nameBn: 'রহিম ট্রেডার্স',
        phone: '01711223344',
        address: 'Chawk Bazar, Dhaka',
        notes: 'Key multi-role partner',
        roles: ['Customer', 'Supplier', 'Vendor', 'Lender', 'Payee'],
      },
    });
    assert.equal(replay.status, 'replayed');
    assert.equal(replay.partyId, created.partyId);

    // Duplicate-awareness search finds potential match, but creating a different Customer with same name/phone stays separate
    const matches = await searchOwnerPartyMatches(h.shopDb, { name: 'Rahim', phone: '01711223344' });
    assert.equal(matches.length, 1);
    assert.equal(matches[0].partyId, created.partyId);

    const second = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: '11111111-2222-4333-8444-555555555502',
        displayName: 'Rahim Traders',
        phone: '01711223344',
        roles: ['Customer'],
      },
    });
    assert.equal(second.status, 'created');
    assert.notEqual(second.partyId, created.partyId);

    // Legacy createOwnerSupplier & createOwnerCustomer still work cleanly (CLEAN_SOURCE preserved)
    const legacySup = await createOwnerSupplier(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      input: { operationId: '11111111-2222-4333-8444-555555555503', name: 'Legacy Cement', phone: '01811112222', openingBalance: '0' },
    });
    assert.equal(legacySup.status, 'created');
    const legacyCus = await createOwnerCustomer(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      input: { operationId: '11111111-2222-4333-8444-555555555504', name: 'Legacy Buyer', phone: '01811113333', openingBalance: '0' },
    });
    assert.equal(legacyCus.status, 'created');

    // Directory includes all 4 distinct parties, active bankAccounts, and passes UI normalizePartyDirectory cleanly
    const dir = await readOwnerPartiesDirectory(h.shopDb, { includeCustomers: true });
    assert.equal(dir.parties.length, 4);
    assert.equal(dir.bankAccounts.length, 1);
    const normalized = normalizePartyDirectory({ success: true, data: dir });
    assert.equal(normalized.length, 4);
    const rahim = normalized.find(p => p.partyId === created.partyId);
    assert.equal(rahim.nameBn, 'রহিম ট্রেডার্স');
    assert.deepEqual(rahim.roles, ['Customer', 'Supplier', 'Vendor', 'Lender', 'Payee']);
    assert.equal(rahim.sourceIds.Vendor, created.sourceIds.Vendor);

    const det = await readOwnerPartyDetail(h.shopDb, created.partyId);
    assert.equal(det.partyId, created.partyId);
    assert.equal(det.notes, 'Key multi-role partner');
    h.assertIntegrity();
  } finally { h.close(); }
});

test('Slice 1 RED/GREEN: updateOwnerParty edits profile and attaches Supplier + Lender to an existing Customer Party on the SAME partyId without rekeying or cross-role netting', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedOpenCashSession();
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });

    const cusId = h.seedCustomer({ name: 'Rahim Mia', phone: '01722334455' });
    const partyRow = h.sqlite.prepare(`SELECT party_id FROM owner_customer_master WHERE customer_id=?`).get(cusId);
    const partyId = partyRow.party_id;

    // Seed Customer credit sale (1000) + payment (400 Cash) -> Customer Receivable = 600
    h.sqlite.prepare(`
      INSERT INTO owner_customer_ledger(
        entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
        discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
        status, actor_id, created_at_ms
      ) VALUES ('CSL-SEED01', ?, ?, 'Sale', 100000, 0, 0, '', '', 'INV-000001', 'Credit sale', 'Active', 'google:owner-test-1', ?)
    `).run(cusId, TODAY, Date.now());
    assert.equal((await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, customerId: cusId, amount: '400', method: 'Cash', payDate: TODAY,
    })).status, 'created');

    // Edit Rahim's contact/Bangla name and attach Supplier + Lender + Vendor + Payee on the SAME partyId
    const upd = await updateOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId,
      payload: {
        displayName: 'Rahim Mia Enterprise',
        nameBn: 'রহিম মিয়া এন্টারপ্রাইজ',
        phone: '01722334499',
        address: 'Motijheel, Dhaka',
        notes: 'Attached roles cleanly',
        attachRoles: ['Supplier', 'Lender', 'Vendor', 'Payee'],
      },
    });
    assert.equal(upd.status, 'updated');
    assert.equal(upd.partyId, partyId);
    assert.equal(upd.sourceIds.Customer, cusId, 'Customer ID must never rekey');
    assert.match(upd.sourceIds.Supplier, /^SUP-5[0-9]{5,}$/);
    assert.match(upd.sourceIds.Lender, /^FINP-/);
    assert.match(upd.sourceIds.Vendor, /^VND-/);
    assert.match(upd.sourceIds.Payee, /^PAY-/);

    // Post independent activity on each attached role
    h.seedCreditPurchase({ supplierId: upd.sourceIds.Supplier, cashSequence: 1 }); // 4500 Supplier Payable
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: upd.sourceIds.Lender, roleType: 'Lender', type: 'Loan Received', amount: '2000', paymentMethod: 'Cash', date: TODAY },
    })).status, 'created');
    h.sqlite.prepare(`UPDATE owner_vendors SET payable_paisa=70000 WHERE vendor_id=?`).run(upd.sourceIds.Vendor);
    assert.equal((await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: upd.sourceIds.Vendor,
      entryType: 'Vendor Issue', items: [{ productId: 'PRD-000001', quantity: 1, unitValue: 500 }], entryDate: TODAY,
    })).status, 'created');
    assert.equal((await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryName: 'Transport', payeeId: upd.sourceIds.Payee, payeeName: 'Rahim Mia Enterprise', amount: '150', paymentMethod: 'Cash', date: TODAY },
    })).status, 'created');

    // Verify independent gross role balances on ONE Party
    const detail = await readOwnerPartyDetail(h.shopDb, partyId);
    assert.equal(detail.displayName, 'Rahim Mia Enterprise');
    assert.equal(detail.nameBn, 'রহিম মিয়া এন্টারপ্রাইজ');
    const byRole = Object.fromEntries(detail.roleBalances.map(b => [b.role, b]));
    assert.deepEqual(byRole.Customer, { role: 'Customer', receivablePaisa: 60000, payablePaisa: 0 });
    assert.deepEqual(byRole.Supplier, { role: 'Supplier', receivablePaisa: 0, payablePaisa: 450000 });
    assert.deepEqual(byRole.Lender, { role: 'Lender', receivablePaisa: 0, payablePaisa: 200000 });
    assert.deepEqual(byRole.Vendor, { role: 'Vendor', receivablePaisa: 50000, payablePaisa: 70000 });
    assert.deepEqual(byRole.Payee, { role: 'Payee', receivablePaisa: 0, payablePaisa: 0 });

    // Verify unified per-role ledger reads across all 5 roles
    const cusLed = await readOwnerPartyRoleLedger(h.shopDb, partyId, 'Customer');
    assert.equal(cusLed.role, 'Customer');
    assert.equal(cusLed.entries.length, 2);
    assert.equal(cusLed.closingBalancePaisa, 60000);

    const supLed = await readOwnerPartyRoleLedger(h.shopDb, partyId, 'Supplier');
    assert.equal(supLed.role, 'Supplier');
    assert.equal(supLed.entries.length, 1);
    assert.equal(supLed.closingBalancePaisa, 450000);

    const lenLed = await readOwnerPartyRoleLedger(h.shopDb, partyId, 'Lender');
    assert.equal(lenLed.role, 'Lender');
    assert.equal(lenLed.entries.length, 1);
    assert.equal(lenLed.closingBalancePaisa, 200000);

    const vndLed = await readOwnerPartyRoleLedger(h.shopDb, partyId, 'Vendor');
    assert.equal(vndLed.role, 'Vendor');
    assert.equal(vndLed.entries.length, 1);
    assert.equal(vndLed.payablePaisa, 70000);
    assert.equal(vndLed.receivablePaisa, 50000);

    const payLed = await readOwnerPartyRoleLedger(h.shopDb, partyId, 'Payee');
    assert.equal(payLed.role, 'Payee');
    assert.equal(payLed.entries.length, 1);
    assert.equal(payLed.closingBalancePaisa, 0);

    h.assertIntegrity();
  } finally { h.close(); }
});

test('Slice 1 RED/GREEN: Unified Parties HTTP routes enforce 404/401/403 guards, use zero query strings, and mount in Owner Worker', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const routes = new Map();
    const app = {
      get(path, ...handlers) { routes.set('GET ' + path, handlers); },
      post(path, ...handlers) { routes.set('POST ' + path, handlers); },
    };
    let env = { OWNER_PARTIES_ENABLED: 'false', OWNER_CLEAN_PRODUCTS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' };
    let authed = true;
    let tok = h.token;
    registerOwnerPartiesRoutes(app, {
      protectLogin: async (c, next) => { c.env = env; return next(); },
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => authed ? { token: tok, ownerSubject: h.ownerSubject, scope: h.scope } : null,
    });
    const invoke = async (method, path, body = undefined, params = {}) => {
      const handlers = routes.get(method + ' ' + path);
      assert.ok(handlers, 'Missing route ' + method + ' ' + path);
      const c = {
        env,
        req: {
          header: n => (n.toLowerCase() === 'content-type' && body !== undefined ? 'application/json' : undefined),
          param: k => params[k],
          json: async () => body,
        },
        json: (payload, status = 200) => ({ status, body: payload }),
        notFound: () => ({ status: 404, body: null }),
      };
      let i = 0;
      const next = async () => (handlers[i] ? handlers[i++](c, next) : undefined);
      return next();
    };

    // Flag OFF -> 404
    assert.equal((await invoke('POST', '/api/owner/parties', {})).status, 404);
    env = { OWNER_PARTIES_ENABLED: 'true', OWNER_CLEAN_PRODUCTS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true', OWNER_CUSTOMERS_ENABLED: 'true' };

    // Unauthenticated -> 401
    authed = false;
    assert.equal((await invoke('POST', '/api/owner/parties', {})).status, 401);
    authed = true;

    // Invalid write grant token -> 403
    tok = 'b'.repeat(64);
    const deniedRes = await invoke('POST', '/api/owner/parties', {
      operationId: '22222222-3333-4444-8555-666666666600',
      displayName: 'Denied Party',
      roles: ['Customer'],
    });
    assert.equal(deniedRes.status, 403);
    tok = h.token;

    // Create + Detail + Matches + Update + Ledger (all zero query strings)
    const createRes = await invoke('POST', '/api/owner/parties', {
      operationId: '22222222-3333-4444-8555-666666666601',
      displayName: 'API Test Party',
      nameBn: 'এপিআই পার্টি',
      phone: '01911223344',
      roles: ['Customer', 'Supplier'],
    });
    assert.equal(createRes.status, 201);
    const pid = createRes.body.data.partyId;

    const detRes = await invoke('GET', '/api/owner/parties/:partyId', undefined, { partyId: pid });
    assert.equal(detRes.status, 200);
    assert.equal(detRes.body.data.displayName, 'API Test Party');

    const matchRes = await invoke('POST', '/api/owner/parties/matches', { name: 'API Test' });
    assert.equal(matchRes.status, 200);
    assert.equal(matchRes.body.data.length, 1);

    const updRes = await invoke('POST', '/api/owner/parties/:partyId/update', {
      displayName: 'API Test Party Updated',
      attachRoles: ['Payee'],
    }, { partyId: pid });
    assert.equal(updRes.status, 200);
    assert.ok(updRes.body.data.sourceIds.Payee);

    const ledRes = await invoke('GET', '/api/owner/parties/:partyId/ledger/:role', undefined, { partyId: pid, role: 'Customer' });
    assert.equal(ledRes.status, 200);
    assert.equal(ledRes.body.data.role, 'Customer');

    const workerSrc = readFileSync(new URL('../src/m03-owner-redemption-worker.js', import.meta.url), 'utf8');
    assert.match(workerSrc, /registerOwnerPartiesRoutes/);

    h.assertIntegrity();
  } finally { h.close(); }
});
