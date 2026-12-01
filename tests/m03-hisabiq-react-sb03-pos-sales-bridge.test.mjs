import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryOfflineDb } from '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts';
import { SherErpOfflineSyncEngine } from '../frontend/hisabiq-ui/src/integration/shererp-offline-sync.ts';
import {
  CASH_DAY_SNAPSHOT_KEY,
  createSherErpFetchBridge,
} from '../frontend/hisabiq-ui/src/integration/shererp-api-bridge.ts';
import { toStableUlid } from '../frontend/hisabiq-ui/src/integration/shererp-products-bridge.ts';
import {
  LOCAL_SALES_LEDGER_KEY,
  registerSherErpPosSalesBridge,
} from '../frontend/hisabiq-ui/src/integration/shererp-pos-sales-bridge.ts';
import {
  decodeCustomerDirectory,
  decodeCustomerStanding,
  decodePosProducts,
  decodeSaleDrafts,
} from '../frontend/hisabiq-ui/src/integration/saleMapping.ts';
import { decodeSalesInvoices } from '../frontend/hisabiq-ui/src/integration/sales-invoices.ts';
import { decodeSalesInvoiceDetail } from '../frontend/hisabiq-ui/src/integration/sales-invoice-detail.ts';
import { decodeSalesReturnHistory } from '../frontend/hisabiq-ui/src/integration/sales-return-history.ts';
import { decodeMoneyAccountList } from '../frontend/hisabiq-ui/src/integration/accounts.ts';
import { decodeInvoiceSettings } from '../frontend/hisabiq-ui/src/integration/invoice-settings.ts';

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
    if (url === '/api/owner/catalog') {
      return new Response(JSON.stringify({
        data: [
          {
            productId: 'PRD-000001',
            name: 'BSRM MS Rod 12mm',
            sku: 'ROD-12',
            barcode: '8901234567890',
            category: 'Steel',
            brand: 'BSRM',
            unit: 'Kg',
            listedPrice: '96.50',
            savedPurchasePrice: '88.00',
            stock: 420,
            minStock: '100',
            status: 'Active',
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/parties') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          parties: [
            {
              partyId: 'PTY-000014',
              displayName: 'Rahim Traders',
              phone: '01711000000',
              status: 'Active',
              roles: ['Customer', 'Supplier'],
              roleBalances: [
                { role: 'Customer', receivablePaisa: 500000, payablePaisa: 0 },
              ],
            },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/bank/accounts') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          {
            bankAccountId: 'BNK-000001',
            accountName: 'bKash Merchant',
            bankName: 'bKash',
            accountType: 'MFS',
            accountNumber: '01711009988',
            balance: 28500,
            status: 'Active',
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/dashboard') {
      return new Response(JSON.stringify({
        success: true,
        data: { cashBalance: 48600 },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/sales') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          {
            invoiceId: 'INV-000101',
            date: '2026-11-30',
            customerName: 'Rahim Traders',
            customerPhone: '01711000000',
            total: 10800,
            paid: 8000,
            due: 2800,
            discount: 0,
            paymentMethod: 'Cash',
            items: [
              { productId: 'PRD-000001', name: 'BSRM MS Rod 12mm', qty: 100, unit: 'Kg', rate: 108, lineTotal: 10800 },
            ],
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/pos/drafts' && method === 'GET') {
      return new Response(JSON.stringify({ success: true, data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === '/api/owner/returns/history') {
      return new Response(JSON.stringify({ success: true, data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === '/api/owner/settings') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          settings: {
            'Shop Name': 'Kathmahal Hardware',
            'Shop Phone': '01711000000',
            'Shop Address': 'Gurudaspur, Natore',
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/settings/invoice-design') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          settings: {
            'Invoice Template': 'modern',
            'Invoice Paper Size': 'a4',
            'Invoice Language': 'en',
            'Invoice Footer': 'Thank you!',
          },
          logoDataUri: null,
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/pos/cash-sale' && method === 'POST') {
      state.postedSales.push(JSON.parse(String(init?.body || '{}')));
      return new Response(JSON.stringify({ success: true, invoiceId: 'INV-000102' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('Not found', { status: 404 });
  };
}

test('SB-03 RED/GREEN: POS products, customer directory/standing, money accounts, drafts, sales invoices/detail, returns & invoice settings pass strict HisabIQ_ui decoders', async () => {
  const unregister = registerSherErpPosSalesBridge();
  const db = createMemoryOfflineDb();
  const state = { calls: [], postedSales: [], force401: false };
  const baseFetch = makeFixtureFetch(state);
  const syncEngine = new SherErpOfflineSyncEngine({ db, fetchImpl: baseFetch, isOnline: () => true });

  try {
    const bridgedFetch = createSherErpFetchBridge(baseFetch, { db, syncEngine, isOnline: () => true });

    // 1. POS products
    const posProd = decodePosProducts(await (await bridgedFetch('/api/v1/sales/pos-products?limit=50')).json());
    assert.equal(posProd.items.length, 1);
    assert.equal(posProd.items[0].name, 'BSRM MS Rod 12mm');
    assert.equal(posProd.items[0].sellingPriceMinor, 9650);
    assert.equal(posProd.items[0].qtyOnHand, 420000);

    // 2. Customer directory (V2) & standing
    const custDir = decodeCustomerDirectory(
      await (await bridgedFetch('/api/v2/parties?role=CUSTOMER&status=ACTIVE&limit=100')).json(),
    );
    assert.equal(custDir.data.length, 1);
    assert.equal(custDir.data[0].name, 'Rahim Traders');
    assert.equal(custDir.data[0].balance.outstandingMinor, 500000);

    const custId = custDir.data[0].id;
    const standing = decodeCustomerStanding(
      await (await bridgedFetch(`/api/v1/customers/${custId}/standing`)).json(),
    );
    assert.equal(standing.data.partyId, custId);
    assert.equal(standing.data.dueMinor, 500000);

    // 3. Money accounts (includes Cash Drawer + bKash MFS)
    const accounts = decodeMoneyAccountList(await (await bridgedFetch('/api/v1/money/accounts')).json());
    assert.equal(accounts.accounts.length, 2);
    assert.equal(accounts.totalCashMinor, 4860000);
    assert.equal(accounts.totalMfsMinor, 2850000);

    // 4. Drafts
    const drafts = decodeSaleDrafts(await (await bridgedFetch('/api/v1/sales/drafts')).json());
    assert.deepEqual(drafts.data, []);

    // 5. Sales list + detail
    const sales = decodeSalesInvoices(await (await bridgedFetch('/api/v1/sales?limit=20')).json());
    assert.equal(sales.items.length, 1);
    assert.equal(sales.items[0].number, 'INV-000101');
    assert.equal(sales.totals.salesMinor, 1080000);

    const detail = decodeSalesInvoiceDetail(
      await (await bridgedFetch(`/api/v1/sales/${sales.items[0].id}`)).json(),
    );
    assert.equal(detail.data.number, 'INV-000101');
    assert.equal(detail.data.lines.length, 1);
    assert.equal(detail.data.lines[0].qty, 100000);

    // 6. Sales returns history & invoice settings
    const returns = decodeSalesReturnHistory(await (await bridgedFetch('/api/v1/sales-returns?limit=20')).json());
    assert.deepEqual(returns.returns, []);

    const invSettings = decodeInvoiceSettings(
      await (await bridgedFetch('/api/v1/sales/invoice-settings')).json(),
    );
    assert.equal(invSettings.data.businessName, 'Kathmahal Hardware');
    assert.equal(invSettings.data.defaultTemplate, 'A4');

    // 7. 401 fail-closed
    state.force401 = true;
    const unauth = await bridgedFetch('/api/v1/sales?limit=20');
    assert.equal(unauth.status, 401);
  } finally {
    unregister();
  }
});

test('SB-03 RED/GREEN (1A 2A 3A 4A 5A): offline POS enforces open Cash Session, allocates permanent INV-C1-0001, stores in local-first ledger, blocks Close Day while pending, and syncs FIFO on reconnect', async () => {
  const unregister = registerSherErpPosSalesBridge();
  const db = createMemoryOfflineDb();
  let online = false;
  const state = { calls: [], postedSales: [], force401: false };
  const baseFetch = makeFixtureFetch(state);
  const syncEngine = new SherErpOfflineSyncEngine({ db, fetchImpl: baseFetch, isOnline: () => online });

  try {
    const bridgedFetch = createSherErpFetchBridge(baseFetch, { db, syncEngine, isOnline: () => online });
    const prodUlid = toStableUlid('product', 'PRD-000001');
    const cashAccUlid = toStableUlid('money-account', 'CASH_DRAWER');

    const salePayload = {
      partyId: null,
      businessDate: '2026-12-01',
      lines: [{ productId: prodUlid, qtyMilli: 2000, unitPriceMinor: 9650 }],
      payments: [{ accountCode: `CASH:${cashAccUlid}`, amountMinor: 19300 }],
    };

    // 5A: Without cached Open Cash Session, offline final sale is refused (409)
    const noSessionRes = await bridgedFetch('/api/v1/sales', {
      method: 'POST',
      body: JSON.stringify(salePayload),
    });
    assert.equal(noSessionRes.status, 409);

    // Cache an active Open Cash Session
    await db.putSnapshot(CASH_DAY_SNAPSHOT_KEY, {
      sessionId: 'CS-2026-12-01',
      status: 'OPEN',
      businessDate: '2026-12-01',
      openingBalanceMinor: 150000,
    });

    // 1A/2A/3A/4A: Offline final sale succeeds with permanent device-prefixed INV-C1-0001
    const offSaleRes = await bridgedFetch('/api/v1/sales', {
      method: 'POST',
      body: JSON.stringify(salePayload),
    });
    assert.equal(offSaleRes.status, 201);
    const created = decodeSalesInvoiceDetail(await offSaleRes.json());
    assert.equal(created.data.originMode, 'OFFLINE');
    assert.equal(created.data.originDeviceCode, 'C1');
    assert.equal(created.data.number, 'INV-C1-0001');
    assert.equal(created.data.grandTotalMinor, 19300);

    // Stored in local-first client ledger & visible immediately in GET /api/v1/sales
    assert.ok(await db.getSnapshot(LOCAL_SALES_LEDGER_KEY));
    const offList = decodeSalesInvoices(await (await bridgedFetch('/api/v1/sales?limit=20')).json());
    assert.ok(offList.items.some(i => i.number === 'INV-C1-0001'));

    // 5A: Close Day is blocked (409) while offline outbox has pending sales
    online = true;
    const closeBlocked = await bridgedFetch('/api/v1/money/day/CS-2026-12-01/close', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    assert.equal(closeBlocked.status, 409);

    // Reconnect & drain FIFO outbox -> posts to /api/owner/pos/cash-sale with allowNegativeStockReconcile
    await syncEngine.syncNow();
    assert.equal(syncEngine.getSnapshot().pendingCount, 0);
    assert.equal(state.postedSales.length, 1);
    assert.equal(state.postedSales[0].offlineInvoiceNumber, 'INV-C1-0001');
    assert.equal(state.postedSales[0].allowNegativeStockReconcile, true);
  } finally {
    unregister();
  }
});
