import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CashSessionStore } from '../../frontend/hisabiq-ui/src/finance/cashSession.ts';

const auth = {
  tenantId: 'tenant-1',
  actorId: 'owner-1',
  enabled: true,
  permissions: ['cash.daily.view', 'cash.session.start', 'cash.session.close'],
};

const accounts = [
  { id: 'acc-cash', name: 'Cash counter', active: true, drawer: true },
  { id: 'acc-owner', name: 'Owner capital', active: true, drawer: false },
];

test('LIVE-CASH-01: CashSessionStore allows starting a new session on the same businessDate when allowMultipleSameDay is true', () => {
  const store = new CashSessionStore('tenant-1');
  store.start(auth, {
    revision: store.snapshot().revision,
    operationId: 'op-start-1',
    businessDate: '2026-12-18',
    amount: '1000',
    counterpart: 'acc-owner',
    note: 'Morning shift',
    accounts,
  });
  store.count(auth, {
    revision: store.snapshot().revision,
    operationId: 'op-close-1',
    counted: '1000',
    note: 'Midday close',
    close: true,
  });

  // Preview mode (default) still blocks same-day restart
  assert.throws(
    () =>
      store.start(auth, {
        revision: store.snapshot().revision,
        operationId: 'op-start-preview-blocked',
        businessDate: '2026-12-18',
        amount: '1000',
        counterpart: '',
        note: 'Blocked in preview',
        accounts,
      }),
    /already has a closed session/i,
  );

  // Live SherERP mode without a reason is rejected
  assert.throws(
    () =>
      store.start(auth, {
        revision: store.snapshot().revision,
        operationId: 'op-start-no-reason',
        businessDate: '2026-12-18',
        amount: '1000',
        counterpart: '',
        note: '   ',
        accounts,
        allowMultipleSameDay: true,
      }),
    /valid reason/i,
  );

  // Live SherERP mode (allowMultipleSameDay: true) with a valid reason succeeds
  store.start(auth, {
    revision: store.snapshot().revision,
    operationId: 'op-start-2',
    businessDate: '2026-12-18',
    amount: '1000',
    counterpart: '',
    note: 'Evening shift',
    accounts,
    allowMultipleSameDay: true,
  });

  const snap = store.snapshot();
  assert.equal(snap.sessions.length, 2);
  assert.equal(snap.sessions[0].status, 'Closed');
  assert.equal(snap.sessions[1].status, 'Open');
  assert.equal(snap.sessions[1].openingNote, 'Evening shift');
});

test('LIVE-CASH-03: CashSessionDialog requires a valid reason for same-day subsequent sessions', () => {
  const dlg = fs.readFileSync(
    'frontend/hisabiq-ui/src/components/layout/CashSessionDialog.tsx',
    'utf8',
  );
  assert.match(dlg, /needsSameDayReason/);
  assert.match(dlg, /needsSameDayReason\s*&&\s*!note\.trim\(\)/);
});

test('LIVE-CASH-02: CashSessionContext unblocks startBlocked and passes allowMultipleSameDay in live shererp mode', () => {
  const src = fs.readFileSync(
    'frontend/hisabiq-ui/src/contexts/CashSessionContext.tsx',
    'utf8',
  );
  assert.match(
    src,
    /integrationMode !== 'shererp'/,
    'startBlocked must not permanently disable Start cash session in live shererp mode after closing',
  );
  assert.match(
    src,
    /allowMultipleSameDay:\s*integrationMode === 'shererp'/,
    'startSession must pass allowMultipleSameDay: integrationMode === "shererp" to store.start',
  );
});
