/**
 * SB-POS-04 (RED -> GREEN): Frontend Wiring for POS Rules 1-18
 * - Rule 1: Settings -> Sales & POS 'Auto-Save Customers From All Sales' toggle + live hydration/persistence
 * - Rules 2A, 3A, 4A: Duplicate-phone 1-click link dialog + customer-required handling
 * - Rule 5bB: Overpayment -> Keep excess as Customer Advance toggle in CheckoutPanel & Pos.tsx
 * - Rules 7A, 8A, 9A, 10A, 11a: Live Edit-to-Cart authoritative hydration (GET /api/owner/sales/:id/for-update)
 *   + live re-save persistence (POST /api/owner/sales/update) + returned-item lock & closed-session banner
 * - Rule 15A: Crash-safe localStorage POS Auto-Draft helper + Discard recovery
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[a-z0-9]+$/i.test(specifier) &&
      context.parentURL?.startsWith('file:')
    ) {
      const base = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
      for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
        if (existsSync(base + ext)) {
          return nextResolve(pathToFileURL(base + ext).href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { createMemoryOfflineDb } = await import(
  '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts'
);
const {
  hydrateSherErpLiveStores,
  persistSherErpSettingsSection,
  persistSherErpPosSale,
  fetchSherErpSaleForUpdate,
  persistSherErpSaleUpdate,
  getHydratedSherErpSettings,
} = await import('../frontend/hisabiq-ui/src/integration/shererp-live-store.ts');

const readUi = (rel) =>
  readFileSync(new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url), 'utf8');

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(String(k)); },
    _map: map,
  };
}

// ---------------------------------------------------------------------------
// 1. Rule 15A — Pure Crash-Safe Auto-Draft Helper Unit Tests
// ---------------------------------------------------------------------------

test('SB-POS-04-01 (Unit): posAutoDraft scopes key per shop/user, round-trips cart state, clears on empty, and ignores corrupt/expired data', async () => {
  const mod = await import('../frontend/hisabiq-ui/src/utils/posAutoDraft.ts');
  const storage = createMemoryStorage();
  const key = mod.buildPosAutoDraftKey('shop-01', 'user-99');
  assert.equal(key, 'hisabiq_pos_autodraft_v1:shop-01:user-99');

  const draft = {
    savedAtMs: Date.now(),
    lines: [
      { productId: 'PRD-000001', qty: '3', secondaryQty: '', unit: 'Pcs', price: '500', lotId: 'LOT-V2-000001', serials: [] },
    ],
    discount: '50',
    discountMode: 'amount',
    payments: [{ id: 'p1', method: 'Cash', account: 'Cash counter', amount: '1450' }],
    customerId: 'CUS-000001',
    customerDetails: { name: 'Karim Traders', phone: '01711223344', guardianName: '', address: 'Dhaka' },
    keepExcessAsAdvance: true,
  };

  mod.writePosAutoDraft(storage, key, draft);
  const restored = mod.readPosAutoDraft(storage, key);
  assert.ok(restored);
  assert.equal(restored.lines.length, 1);
  assert.equal(restored.lines[0].productId, 'PRD-000001');
  assert.equal(restored.lines[0].lotId, 'LOT-V2-000001');
  assert.equal(restored.discount, '50');
  assert.equal(restored.keepExcessAsAdvance, true);

  mod.writePosAutoDraft(storage, key, { ...draft, lines: [] });
  assert.equal(mod.readPosAutoDraft(storage, key), null);

  storage.setItem(key, '{bad json');
  assert.equal(mod.readPosAutoDraft(storage, key), null);

  storage.setItem(key, JSON.stringify({ ...draft, savedAtMs: Date.now() - 25 * 3600 * 1000 }));
  assert.equal(mod.readPosAutoDraft(storage, key), null);

  mod.writePosAutoDraft(storage, key, draft);
  mod.clearPosAutoDraft(storage, key);
  assert.equal(mod.readPosAutoDraft(storage, key), null);
});

// ---------------------------------------------------------------------------
// 2. Live Store Contracts — Settings Auto-Save, Sale For Update, Sale Update,
//    Duplicate-Phone & Overpayment Advance Payload Forwarding
// ---------------------------------------------------------------------------

test('SB-POS-04-02 (Live Store): hydrates/persists Auto-Save Customers setting, fetches sale for edit, persists live sale edit, and forwards overpayment/linkExistingPartyId', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: u, method, body });

    if (u === '/api/owner/settings' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          settings: {
            'Shop Name': 'Test Shop',
            'Auto-Save Customers From All Sales': 'true',
          },
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }

    if (u.startsWith('/api/owner/sales/INV-V2-000010/for-update')) {
      return new Response(JSON.stringify({
        success: true,
        data: {
          invoiceId: 'INV-V2-000010',
          date: '2026-12-21',
          customerId: 'CUS-000001',
          customerName: 'Rahim Traders',
          customerPhone: '01711223344',
          customerAddress: 'Dhaka',
          subtotal: 2000,
          discount: 100,
          grandTotal: 1900,
          paid: 1000,
          due: 900,
          payments: [{ method: 'Cash', account: 'Cash counter', amount: 1000 }],
          activeReturnBatchIds: ['SRB-000001'],
          originalSessionClosed: true,
          items: [
            { lineNumber: 1, productId: 'PRD-000001', productName: 'Pipe 1"', unit: 'Pcs', quantity: 4, unitPrice: 500, lineTotal: 2000, lotId: 'LOT-V2-000001', alreadyReturnedQty: 1 },
          ],
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }

    if (u === '/api/owner/sales/update') {
      return new Response(JSON.stringify({
        success: true,
        data: { invoiceId: 'INV-V2-000010', logId: 'LOG-INV-1', customerId: 'CUS-000001', total: 2400, paid: 1500, due: 900, excessAdvance: 0, cashDelta: 500 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }

    if (u === '/api/owner/v2/sales' && method === 'POST' && body?.customerPhone === '01755667788' && !body?.linkExistingPartyId) {
      return new Response(JSON.stringify({
        success: false,
        code: 'duplicate-phone',
        match: { partyId: 'PTY-000007', customerId: '', displayName: 'Rahim Traders', phone: '01755667788', address: 'Dhaka', roles: ['Supplier'], willAddCustomerRole: true },
        message: 'Existing party found (Rahim Traders).',
      }), { status: 409, headers: { 'content-type': 'application/json' } });
    }

    if (u === '/api/owner/v2/sales' && method === 'POST') {
      return new Response(JSON.stringify({
        success: true,
        data: { invoiceId: 'INV-V2-000011', customerId: 'CUS-500001', createdCustomer: false, addedCustomerRole: true, excessAdvance: 200 },
      }), { status: 201, headers: { 'content-type': 'application/json' } });
    }

    return new Response(JSON.stringify({ success: true, data: {} }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    await hydrateSherErpLiveStores({
      db: createMemoryOfflineDb(),
      fetchImpl,
      isOnline: () => true,
    });

    assert.equal(getHydratedSherErpSettings()?.autoSaveCustomers, true);

    persistSherErpSettingsSection('sales', { autoSaveCustomers: false });
    const settingsCall = calls.find((c) => c.url === '/api/owner/settings' && c.method === 'POST' && c.body && Object.hasOwn(c.body, 'Auto-Save Customers From All Sales'));
    assert.ok(settingsCall, 'persistSherErpSettingsSection(sales) must write "Auto-Save Customers From All Sales"');
    assert.equal(settingsCall.body['Auto-Save Customers From All Sales'], false);

    const dupRes = await persistSherErpPosSale({
      invoice: 'INV-000011',
      customer: 'Rahim Traders',
      customerPhone: '01755667788',
      subtotal: 1000,
      discount: 0,
      total: 1000,
      paid: 1000,
      tendered: 1200,
      keepExcessAsAdvance: true,
      requireCustomerForDue: true,
      due: 0,
      method: 'Cash',
      payments: [{ method: 'Cash', account: 'Cash counter', amount: 1200 }],
      lines: [{ productId: 'PRD-000001', name: 'Pipe 1"', soldBaseQuantity: 2, unit: 'Pcs', price: 500, total: 1000 }],
    });
    assert.equal(dupRes.ok, false);
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.code, 'duplicate-phone');
    assert.equal(dupRes.data?.match?.partyId, 'PTY-000007');

    const okRes = await persistSherErpPosSale({
      invoice: 'INV-000011',
      linkExistingPartyId: 'PTY-000007',
      customer: 'Rahim Traders',
      customerPhone: '01755667788',
      subtotal: 1000,
      discount: 0,
      total: 1000,
      paid: 1000,
      tendered: 1200,
      keepExcessAsAdvance: true,
      due: 0,
      method: 'Cash',
      payments: [{ method: 'Cash', account: 'Cash counter', amount: 1200 }],
      lines: [{ productId: 'PRD-000001', name: 'Pipe 1"', soldBaseQuantity: 2, unit: 'Pcs', price: 500, total: 1000 }],
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.data?.invoiceId, 'INV-V2-000011');
    const postSaleCall = calls.filter((c) => c.url === '/api/owner/v2/sales' && c.method === 'POST').at(-1);
    assert.equal(postSaleCall.body.linkExistingPartyId, 'PTY-000007');
    assert.equal(postSaleCall.body.keepExcessAsAdvance, true);
    assert.equal(postSaleCall.body.paid, 1200, 'keepExcessAsAdvance must send full tendered amount so backend books 200 advance');

    const snapRes = await fetchSherErpSaleForUpdate('INV-V2-000010');
    assert.equal(snapRes.ok, true);
    assert.equal(snapRes.data?.originalSessionClosed, true);
    assert.deepEqual(snapRes.data?.activeReturnBatchIds, ['SRB-000001']);
    assert.equal(snapRes.data?.items?.[0]?.alreadyReturnedQty, 1);

    const updRes = await persistSherErpSaleUpdate('INV-V2-000010', {
      invoice: 'INV-V2-000010',
      customerId: 'CUS-000001',
      customer: 'Rahim Traders',
      customerPhone: '01711223344',
      subtotal: 2500,
      discount: 100,
      total: 2400,
      paid: 1500,
      due: 900,
      method: 'Cash',
      reason: 'Customer added 1 pipe',
      payments: [{ method: 'Cash', account: 'Cash counter', amount: 1500 }],
      lines: [{ productId: 'PRD-000001', name: 'Pipe 1"', soldBaseQuantity: 5, unit: 'Pcs', price: 500, total: 2500, lotId: 'LOT-V2-000001' }],
    });
    assert.equal(updRes.ok, true);
    assert.equal(updRes.data?.cashDelta, 500);
    const updCall = calls.find((c) => c.url === '/api/owner/sales/update');
    assert.ok(updCall);
    assert.equal(updCall.body.invoiceId, 'INV-V2-000010');
    assert.equal(updCall.body.payload.items[0].lotId, 'LOT-V2-000001');
  } finally {
    // Live store state is isolated per Node test process
  }
});

// ---------------------------------------------------------------------------
// 3. UI Component & Page Wiring Contracts (Settings, CheckoutPanel, Pos.tsx)
// ---------------------------------------------------------------------------

test('SB-POS-04-03 (UI Wiring): Settings toggle, CheckoutPanel advance checkbox, Pos.tsx live edit + duplicate-phone dialog + localStorage auto-draft', () => {
  const model = readUi('settings/model.ts');
  assert.match(model, /autoSaveCustomers\??:\s*boolean/);

  const fields = readUi('settings/fields.ts');
  assert.match(fields, /"autoSaveCustomers"/);

  const provider = readUi('settings/TenantSettingsProvider.tsx');
  assert.match(provider, /autoSaveCustomers/);

  const cp = readUi('components/pos/CheckoutPanel.tsx');
  assert.match(cp, /keepExcessAsAdvance/);
  assert.match(cp, /data-testid="pos-keep-excess-advance"/);

  const pos = readUi('pages/Pos.tsx');
  assert.match(pos, /fetchSherErpSaleForUpdate/);
  assert.match(pos, /persistSherErpSaleUpdate/);
  assert.match(pos, /data-testid="pos-duplicate-phone-dialog"/);
  assert.match(pos, /data-testid="pos-autodraft-banner"/);
  assert.match(pos, /data-testid="pos-autodraft-discard"/);
  assert.match(pos, /originalSessionClosed/);
  assert.match(pos, /activeReturnBatchIds/);
});
