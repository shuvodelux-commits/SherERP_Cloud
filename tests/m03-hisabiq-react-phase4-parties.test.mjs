import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryOfflineDb } from '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts';
import {
  PARTIES_SNAPSHOT_KEY,
  fetchSherErpParties,
  normalizeSherErpParties,
} from '../frontend/hisabiq-ui/src/integration/shererp-parties-adapter.ts';

test('Phase 4 RED/GREEN: fetchSherErpParties caches live /api/owner/parties into IndexedDB and restores cleanly offline without cross-role netting', async () => {
  const db = createMemoryOfflineDb();

  // 1. Empty offline device returns empty-offline (never fabricated demo parties)
  const emptyOffline = await fetchSherErpParties({
    db,
    isOnline: () => false,
    fetchImpl: async () => { throw new Error('Should not call fetch while offline'); },
  });
  assert.equal(emptyOffline.source, 'empty-offline');
  assert.equal(emptyOffline.data, null);

  // 2. Online fetch hits /api/owner/parties (same-origin, zero query params)
  const seenRequests = [];
  const onlineFetch = async (url, init) => {
    seenRequests.push({ url, method: init?.method, credentials: init?.credentials });
    return new Response(JSON.stringify({
      success: true,
      data: {
        parties: [
          {
            partyId: 'PTY-000014',
            displayName: 'Rahim Traders',
            nameBn: 'রহিম ট্রেডার্স',
            phone: '01711000000',
            address: 'Dhaka',
            status: 'Active',
            roles: ['Customer', 'Supplier', 'Lender'],
            sourceIds: { Customer: 'CUS-000001', Supplier: 'SUP-000007' },
            roleBalances: [
              { role: 'Customer', receivablePaisa: 500000, payablePaisa: 0 },
              { role: 'Supplier', receivablePaisa: 0, payablePaisa: 120055 },
              { role: 'Lender', receivablePaisa: 0, payablePaisa: 2000000 },
            ],
          },
          {
            partyId: 'PTY-000015',
            displayName: 'Karim Hardware',
            phone: '01812000000',
            status: 'Active',
            roles: ['Borrower'],
            sourceIds: {},
            roleBalances: [
              { role: 'Borrower', receivablePaisa: 350000, payablePaisa: 0 },
            ],
          },
        ],
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const live = await fetchSherErpParties({ db, fetchImpl: onlineFetch, isOnline: () => true });
  assert.equal(live.source, 'live');
  assert.deepEqual(seenRequests, [
    { url: '/api/owner/parties', method: 'GET', credentials: 'same-origin' },
  ]);
  assert.equal(live.data.parties.length, 2);
  assert.equal(live.data.summary.totalParties, 2);
  assert.equal(live.data.summary.activeParties, 2);
  assert.equal(live.data.summary.multiRoleParties, 1);

  // Strict non-netting gross totals per role
  assert.equal(live.data.summary.grossByRole.Customer.receivablePaisa, 500000);
  assert.equal(live.data.summary.grossByRole.Customer.receivable, 5000);
  assert.equal(live.data.summary.grossByRole.Supplier.payablePaisa, 120055);
  assert.equal(live.data.summary.grossByRole.Supplier.payable, 1200.55);
  assert.equal(live.data.summary.grossByRole.Lender.payablePaisa, 2000000);
  assert.equal(live.data.summary.grossByRole.Lender.payable, 20000);
  assert.equal(live.data.summary.grossByRole.Borrower.receivablePaisa, 350000);
  assert.equal(live.data.summary.grossByRole.Borrower.receivable, 3500);
  assert.ok(await db.getSnapshot(PARTIES_SNAPSHOT_KEY), 'Parties snapshot must be persisted in IndexedDB');

  // 3. Offline restore returns exact cached directory & gross totals
  const cached = await fetchSherErpParties({
    db,
    isOnline: () => false,
    fetchImpl: async () => { throw new Error('Should not call fetch while offline'); },
  });
  assert.equal(cached.source, 'offline-cache');
  assert.equal(cached.data.parties.length, 2);
  assert.equal(cached.data.parties[0].partyId, 'PTY-000014');
  assert.equal(cached.data.summary.grossByRole.Supplier.payablePaisa, 120055);
  assert.equal(typeof cached.updatedAtMs, 'number');

  // 4. Online 401 fails closed without leaking cached snapshot
  const unauth = await fetchSherErpParties({
    db,
    isOnline: () => true,
    fetchImpl: async () => new Response(JSON.stringify({ error: 'Owner session required.' }), { status: 401 }),
  });
  assert.equal(unauth.source, 'unauthorized');
  assert.equal(unauth.data, null);
});

test('Phase 4 RED/GREEN: normalizeSherErpParties deduplicates roles, ignores unknown roles, and preserves integer paisa', () => {
  const payload = normalizeSherErpParties({
    success: true,
    data: {
      parties: [
        {
          partyId: 'PTY-000001',
          displayName: 'Multi Role Co',
          roles: ['Customer', 'Customer', 'Owner', 'UnknownRole'],
          status: 'Inactive',
          roleBalances: [
            { role: 'Customer', receivablePaisa: 60000, payablePaisa: 0 },
            { role: 'Owner', receivablePaisa: 0, payablePaisa: 37500000 },
          ],
        },
        {
          partyId: 'PTY-000001',
          displayName: 'Duplicate Party ID Should Be Skipped',
          roles: ['Supplier'],
          roleBalances: [{ role: 'Supplier', receivablePaisa: 0, payablePaisa: 99999 }],
        },
      ],
    },
  });

  assert.equal(payload.parties.length, 1);
  assert.deepEqual(payload.parties[0].roles, ['Customer', 'Owner']);
  assert.equal(payload.summary.activeParties, 0);
  assert.equal(payload.summary.multiRoleParties, 1);
  assert.equal(payload.summary.grossByRole.Customer.receivablePaisa, 60000);
  assert.equal(payload.summary.grossByRole.Owner.payablePaisa, 37500000);
  assert.equal(payload.summary.grossByRole.Supplier.payablePaisa, 0);
});
