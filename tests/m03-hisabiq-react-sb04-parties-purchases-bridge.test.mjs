import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryOfflineDb } from '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts';
import { createSherErpFetchBridge } from '../frontend/hisabiq-ui/src/integration/shererp-api-bridge.ts';
import {
  PARTIES_BRIDGE_SNAPSHOT_KEY,
  PURCHASES_BRIDGE_SNAPSHOT_KEY,
  registerSherErpPartiesPurchasesBridge,
} from '../frontend/hisabiq-ui/src/integration/shererp-parties-purchases-bridge.ts';
import {
  decodeHistoricalPartyOpening,
  decodeTradingLedger,
  decodeTradingPartyDetail,
  decodeTradingPartyList,
} from '../frontend/hisabiq-ui/src/integration/party-reads.ts';
import { decodePartySetup } from '../frontend/hisabiq-ui/src/integration/party-setup.ts';
import {
  decodePurchase,
  decodePurchaseList,
} from '../frontend/hisabiq-ui/src/integration/purchases.ts';
import { decodePurchaseReturnHistory } from '../frontend/hisabiq-ui/src/integration/purchase-return-history.ts';

function makeFixtureFetch(state) {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    state.calls.push({ url, method });
    if (state.force401) {
      return new Response(JSON.stringify({ message: 'Denied' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === '/api/owner/parties' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          parties: [
            {
              partyId: 'PTY-000014',
              displayName: 'Rahim Traders',
              phone: '01711000000',
              address: 'Dhaka',
              status: 'Active',
              roles: ['Customer', 'Supplier'],
              roleBalances: [
                { role: 'Customer', receivablePaisa: 500000, payablePaisa: 0 },
                { role: 'Supplier', receivablePaisa: 0, payablePaisa: 120055 },
              ],
            },
            {
              partyId: 'PTY-000015',
              displayName: 'BSRM Steels Ltd',
              phone: '01812000000',
              address: 'Chattogram',
              status: 'Active',
              roles: ['Supplier', 'Vendor'],
              roleBalances: [
                { role: 'Supplier', receivablePaisa: 0, payablePaisa: 1400000 },
                { role: 'Vendor', receivablePaisa: 0, payablePaisa: 250000 },
              ],
            },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/purchases' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          {
            purchaseId: 'PUR-000010',
            date: '2026-11-28',
            supplierName: 'BSRM Steels Ltd',
            supplierId: 'PTY-000015',
            supplierBillRef: 'BILL-889',
            total: 44000,
            paid: 30000,
            due: 14000,
            paymentMethod: 'Bank',
            items: [
              { productId: 'PRD-000001', name: 'BSRM MS Rod 12mm', qty: 500, unit: 'Kg', unitCost: 88, lineTotal: 44000 },
            ],
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/purchase-returns' && method === 'GET') {
      return new Response(JSON.stringify({ success: true, data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('Not found', { status: 404 });
  };
}

test('SB-04 RED/GREEN: V2 Parties (CUSTOMER/SUPPLIER/VENDOR), party-setup, detail/opening/ledger, Purchases list/detail, drafts & returns pass strict HisabIQ_ui decoders and restore offline', async () => {
  const unregister = registerSherErpPartiesPurchasesBridge();
  const db = createMemoryOfflineDb();
  let online = true;
  const state = { calls: [], force401: false };
  const baseFetch = makeFixtureFetch(state);

  try {
    const bridgedFetch = createSherErpFetchBridge(baseFetch, { db, isOnline: () => online });

    // 1. Party setup
    const setup = decodePartySetup(await (await bridgedFetch('/api/v1/party-setup')).json());
    assert.equal(setup.data.features.vendors, true);
    assert.equal(setup.data.features.customerGroups, false);

    // 2. V2 Parties — CUSTOMER (gross non-netting balance)
    const custList = decodeTradingPartyList(
      await (await bridgedFetch('/api/v2/parties?role=CUSTOMER&limit=50')).json(),
      'CUSTOMER',
    );
    assert.equal(custList.data.length, 1);
    assert.equal(custList.data[0].name, 'Rahim Traders');
    assert.equal(custList.data[0].balance.direction, 'RECEIVABLE');
    assert.equal(custList.data[0].balance.outstandingMinor, 500000);
    assert.equal(custList.summary.ungrouped, 1);
    assert.ok(await db.getSnapshot(PARTIES_BRIDGE_SNAPSHOT_KEY));

    // 3. V2 Parties — SUPPLIER (ungrouped MUST be null; payable stays separate from Customer receivable)
    const supList = decodeTradingPartyList(
      await (await bridgedFetch('/api/v2/parties?role=SUPPLIER&limit=50')).json(),
      'SUPPLIER',
    );
    assert.equal(supList.data.length, 2);
    assert.equal(supList.summary.ungrouped, null);
    const rahimSup = supList.data.find(p => p.name === 'Rahim Traders');
    assert.equal(rahimSup.balance.direction, 'PAYABLE');
    assert.equal(rahimSup.balance.netMinor, -120055);
    assert.equal(rahimSup.balance.advanceMinor, 120055);

    // 4. V2 Party detail, opening, ledger
    const detail = decodeTradingPartyDetail(
      await (await bridgedFetch(`/api/v2/parties/${rahimSup.id}?role=SUPPLIER`)).json(),
      'SUPPLIER',
    );
    assert.equal(detail.data.name, 'Rahim Traders');

    const opening = decodeHistoricalPartyOpening(
      await (await bridgedFetch(`/api/v2/parties/${rahimSup.id}/opening?role=SUPPLIER`)).json(),
      'SUPPLIER',
    );
    assert.equal(opening.data, null);

    const ledger = decodeTradingLedger(
      await (await bridgedFetch(`/api/v2/parties/${rahimSup.id}/ledger?role=SUPPLIER`)).json(),
      'SUPPLIER',
      rahimSup.id,
    );
    assert.equal(ledger.partyId, rahimSup.id);

    // 5. Purchases list & detail
    const purchases = decodePurchaseList(
      await (await bridgedFetch('/api/v1/purchases?limit=50')).json(),
    );
    assert.equal(purchases.data.length, 1);
    assert.equal(purchases.data[0].number, 'PUR-000010');
    assert.equal(purchases.data[0].grandTotalMinor, 4400000);
    assert.equal(purchases.data[0].dueMinor, 1400000);
    assert.ok(await db.getSnapshot(PURCHASES_BRIDGE_SNAPSHOT_KEY));

    const purDetail = decodePurchase(
      await (await bridgedFetch(`/api/v1/purchases/${purchases.data[0].id}`)).json(),
    );
    assert.equal(purDetail.data.number, 'PUR-000010');
    assert.equal(purDetail.data.lines.length, 1);
    assert.equal(purDetail.data.lines[0].qty, 500000);

    // 6. Purchase drafts & returns
    const draftsRes = await bridgedFetch('/api/v1/purchases/drafts');
    assert.equal(draftsRes.status, 200);
    assert.deepEqual((await draftsRes.json()).data, []);

    const returns = decodePurchaseReturnHistory(
      await (await bridgedFetch('/api/v1/purchase-returns?limit=20')).json(),
    );
    assert.deepEqual(returns.returns, []);

    // 7. Offline restore works without network calls
    online = false;
    const callsBeforeOffline = state.calls.length;
    const offPurchases = decodePurchaseList(
      await (await bridgedFetch('/api/v1/purchases?limit=50')).json(),
    );
    assert.equal(offPurchases.data.length, 1);
    const offSup = decodeTradingPartyList(
      await (await bridgedFetch('/api/v2/parties?role=SUPPLIER&limit=50')).json(),
      'SUPPLIER',
    );
    assert.equal(offSup.data.length, 2);
    assert.equal(state.calls.length, callsBeforeOffline);

    // 8. 401 fail-closed
    online = true;
    state.force401 = true;
    const unauth = await bridgedFetch('/api/v1/purchases?limit=50');
    assert.equal(unauth.status, 401);
  } finally {
    unregister();
  }
});
