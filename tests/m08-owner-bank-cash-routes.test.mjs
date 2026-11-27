import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerOwnerBankCashRoutes } from '../src/modules/m08-owner-bank-cash-routes.js';

function createBankDb({ allowed = true } = {}) {
  const accounts = new Map([
    ['BNK-000001', { account_id: 'BNK-000001', account_name: 'DBBL Main', bank_name: 'DBBL', account_type: 'Bank', account_number: '111', opening_paisa: 100000, current_balance_paisa: 100000, status: 'Active', notes: '' }],
    ['BNK-000002', { account_id: 'BNK-000002', account_name: 'bKash Merchant', bank_name: 'bKash', account_type: 'MFS', account_number: '222', opening_paisa: 50000, current_balance_paisa: 50000, status: 'Active', notes: '' }],
  ]);
  const book = [];
  const transfers = [];
  const explanations = new Map();
  return {
    accounts, book, transfers, explanations,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes('sqlite_master')) return { ok: 1 };
              if (sql.includes('FROM owner_bank_accounts')) return accounts.get(args[0]) || null;
              if (sql.includes('FROM owner_bank_book WHERE entry_id=?')) return book.find(e => e.entry_id === args[0]) || null;
              if (sql.includes('FROM owner_cash_reconciliation_explanations')) {
                const v = explanations.get(args[0] + ':' + args[1]);
                return v ? { entry_ids_json: v } : null;
              }
              return null;
            },
            async all() {
              if (sql.includes('FROM owner_bank_book')) {
                return { success: true, results: book.filter(e => e.bank_account_id === args[0]) };
              }
              return { success: true, results: [] };
            },
            _sql: sql,
            _args: args,
          };
        },
        async all() {
          if (sql.includes('FROM owner_bank_accounts')) return { success: true, results: Array.from(accounts.values()) };
          if (sql.includes('FROM owner_bank_transfers')) return { success: true, results: transfers };
          if (sql.includes('FROM owner_mvp_cash_sessions')) {
            return { success: true, results: [{ sequence: 1, status: 'Open', opening_paisa: 10000, started_at_ms: Date.UTC(2026, 10, 27), closed_at_ms: null }] };
          }
          return { success: true, results: [] };
        },
      };
    },
    async batch(statements) {
      return statements.map(stmt => {
        if (stmt._sql.includes('AS allowed')) return { success: true, results: [{ allowed: allowed ? 1 : 0 }] };
        if (!allowed) return { success: true, results: [] };
        if (stmt._sql.includes('INSERT INTO owner_bank_accounts')) {
          const [account_id, account_name, bank_name, account_type, account_number, opening_paisa, current_balance_paisa, notes] = stmt._args;
          accounts.set(account_id, { account_id, account_name, bank_name, account_type, account_number, opening_paisa, current_balance_paisa, status: 'Active', notes });
          return { success: true, results: [{ account_id }] };
        }
        if (stmt._sql.includes('UPDATE owner_bank_accounts SET status=?')) {
          const acc = accounts.get(stmt._args[1]);
          if (!acc) return { success: true, results: [] };
          acc.status = stmt._args[0];
          return { success: true, results: [{ account_id: acc.account_id }] };
        }
        if (stmt._sql.includes('UPDATE owner_bank_accounts') && stmt._sql.includes('account_name=?')) {
          const acc = accounts.get(stmt._args[5]);
          if (!acc) return { success: true, results: [] };
          acc.account_name = stmt._args[0];
          return { success: true, results: [{ account_id: acc.account_id }] };
        }
        if (stmt._sql.includes('INSERT INTO owner_bank_transfers')) {
          const [transfer_id, from_account_id, to_account_id, amount_paisa, transfer_date, reference_text, notes_text] = stmt._args;
          transfers.push({ transfer_id, from_account_id, to_account_id, amount_paisa, transfer_date, reference_text, notes_text });
          return { success: true, results: [{ transfer_id }] };
        }
        if (stmt._sql.includes('INSERT INTO owner_bank_book')) {
          const [entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa, reference_text, description_text, notes_text] = stmt._args;
          book.push({ entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa, reference_text, description_text, notes_text, reversal_of: '', is_reversed: 0 });
          return { success: true, results: [{ entry_id }] };
        }
        if (stmt._sql.includes('UPDATE owner_bank_book SET is_reversed=1')) {
          const e = book.find(x => x.entry_id === stmt._args[0] && x.is_reversed === 0);
          if (!e) return { success: true, results: [] };
          e.is_reversed = 1;
          return { success: true, results: [{ entry_id: e.entry_id }] };
        }
        if (stmt._sql.includes('current_balance_paisa - ?')) {
          const acc = accounts.get(stmt._args[1]);
          if (acc) acc.current_balance_paisa -= stmt._args[0];
          return { success: true, results: [] };
        }
        if (stmt._sql.includes('current_balance_paisa + ?')) {
          const acc = accounts.get(stmt._args[1]);
          if (acc) acc.current_balance_paisa += stmt._args[0];
          return { success: true, results: [] };
        }
        if (stmt._sql.includes('INSERT INTO owner_cash_reconciliation_explanations')) {
          explanations.set(stmt._args[0] + ':' + stmt._args[1], stmt._args[2]);
          return { success: true, results: [] };
        }
        return { success: true, results: [] };
      });
    },
  };
}

function createHarness({ enabled = true, authed = true, allowed = true } = {}) {
  const routes = new Map();
  const app = {
    get(path, ...handlers) { routes.set('GET ' + path, handlers); },
    post(path, ...handlers) { routes.set('POST ' + path, handlers); },
  };
  const db = createBankDb({ allowed });
  const env = enabled
    ? { OWNER_BANK_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }
    : {};
  const protectLogin = async (c, next) => { c.env = env; return next(); };
  const limitBody = async (_c, next) => next();
  const currentOwnerContext = async () => authed
    ? { token: 'd'.repeat(64), ownerSubject: 'owner-1', scope: { shopId: 'SHP-1', databaseId: 'DB-1', databaseMarker: 'MK-1', shopDb: db } }
    : null;
  registerOwnerBankCashRoutes(app, { protectLogin, limitBody, currentOwnerContext });

  const invoke = async (method, path, body = undefined) => {
    const handlers = routes.get(method + ' ' + path);
    assert.ok(handlers, 'Route not registered: ' + method + ' ' + path);
    const c = {
      env,
      req: {
        header(name) {
          return name.toLowerCase() === 'content-type' && body !== undefined ? 'application/json' : undefined;
        },
        async json() { return body; },
      },
      json(payload, status = 200) { return { status, body: payload }; },
      notFound() { return { status: 404, body: null }; },
    };
    let idx = 0;
    const next = async () => {
      const fn = handlers[idx++];
      return fn ? fn(c, next) : undefined;
    };
    return next();
  };
  return { invoke, db };
}

test('bank and cash reconciliation routes fail closed with 404 when off and 401 when unauthenticated', async () => {
  const { invoke: off } = createHarness({ enabled: false });
  assert.equal((await off('GET', '/api/owner/bank/accounts')).status, 404);
  const { invoke: unauth } = createHarness({ enabled: true, authed: false });
  assert.equal((await unauth('GET', '/api/owner/bank/accounts')).status, 401);
});

test('bank accounts, transfers, manual entry, reversal, and cash reconciliation work end-to-end', async () => {
  const { invoke, db } = createHarness({ enabled: true, authed: true, allowed: true });

  const list = await invoke('GET', '/api/owner/bank/accounts');
  assert.equal(list.status, 200);
  assert.equal(list.body.data.totalBalance, 1500);

  const created = await invoke('POST', '/api/owner/bank/accounts', { accountName: 'Nagad', bankName: 'Nagad', accountType: 'MFS', openingBalance: '250.50' });
  assert.equal(created.status, 201);

  assert.equal((await invoke('POST', '/api/owner/bank/accounts/update', { bankAccountId: 'BNK-000001', payload: { accountName: 'DBBL Corporate' } })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/bank/accounts/status', { bankAccountId: 'BNK-000002', status: 'Active' })).status, 200);

  const tx = await invoke('POST', '/api/owner/bank/transfers', { fromAccountId: 'BNK-000001', toAccountId: 'BNK-000002', amount: '200', date: '2026-11-27' });
  assert.equal(tx.status, 201);
  assert.equal(db.accounts.get('BNK-000001').current_balance_paisa, 80000);
  assert.equal(db.accounts.get('BNK-000002').current_balance_paisa, 70000);

  assert.equal((await invoke('GET', '/api/owner/bank/transfers')).status, 200);
  assert.equal((await invoke('GET', '/api/owner/bank/ledger/bootstrap')).status, 200);

  const man = await invoke('POST', '/api/owner/bank/ledger/manual', { bankAccountId: 'BNK-000001', direction: 'credit', amount: '100', description: 'Deposit' });
  assert.equal(man.status, 201);
  const entryId = man.body.data.entryId;

  const led = await invoke('POST', '/api/owner/bank/ledger', { bankAccountId: 'BNK-000001' });
  assert.equal(led.status, 200);
  assert.ok(led.body.data.entries.length >= 2);

  const rev = await invoke('POST', '/api/owner/bank/ledger/reverse', { entryId, reason: 'Duplicate deposit' });
  assert.equal(rev.status, 200);
  assert.equal((await invoke('POST', '/api/owner/bank/ledger/reverse', { entryId, reason: 'Again' })).status, 409);

  assert.equal((await invoke('POST', '/api/owner/cash-reconciliation/rows', {})).status, 200);
  assert.equal((await invoke('POST', '/api/owner/cash-reconciliation/explain', { sessionId: 'CS-000001', phase: 'Closing', entryIds: ['E-1'] })).status, 200);
  const cand = await invoke('POST', '/api/owner/cash-reconciliation/candidates', { sessionId: 'CS-000001', phase: 'Closing' });
  assert.equal(cand.status, 200);
  assert.deepEqual(cand.body.data.selectedEntryIds, ['E-1']);
});

test('bank writes return 403 when Shop write grant is denied', async () => {
  const { invoke } = createHarness({ enabled: true, authed: true, allowed: false });
  assert.equal((await invoke('POST', '/api/owner/bank/accounts', { accountName: 'Denied' })).status, 403);
});

test('Owner Worker registers bank/cash routes and frontend gates all 13 RPCs', () => {
  const worker = readFileSync(new URL('../src/m03-owner-redemption-worker.js', import.meta.url), 'utf8');
  assert.match(worker, /registerOwnerBankCashRoutes/);
  assert.match(worker, /bankCashEnabled:true/);
  const builder = readFileSync(new URL('../scripts/build-owner-frontend.mjs', import.meta.url), 'utf8');
  assert.match(builder, /__ownerBankCashEnabled/);
  for (const rpc of [
    'getBankAccountsBootstrap', 'addBankAccount', 'updateBankAccount', 'setBankAccountStatus',
    'getBankTransferHistory', 'transferBetweenBankAccounts',
    'getBankLedgerBootstrap', 'getBankLedger', 'addBankManualEntry', 'reverseBankEntry',
    'getCashReconciliationRows', 'getCashReconciliationCandidates', 'saveCashReconciliationExplanation',
  ]) {
    assert.ok(builder.includes("'" + rpc + "'"), 'Missing frontend RPC mapping: ' + rpc);
  }
});
