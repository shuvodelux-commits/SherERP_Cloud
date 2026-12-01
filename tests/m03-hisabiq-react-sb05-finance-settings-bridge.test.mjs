import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryOfflineDb } from '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts';
import { createSherErpFetchBridge } from '../frontend/hisabiq-ui/src/integration/shererp-api-bridge.ts';
import { toStableUlid } from '../frontend/hisabiq-ui/src/integration/shererp-products-bridge.ts';
import {
  registerSherErpFinanceSettingsBridge,
  SETTINGS_BRIDGE_SNAPSHOT_KEY,
  USERS_BRIDGE_SNAPSHOT_KEY,
} from '../frontend/hisabiq-ui/src/integration/shererp-finance-settings-bridge.ts';
import { decodeMoneyAccountStatement } from '../frontend/hisabiq-ui/src/integration/accounts.ts';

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
    if (url === '/api/owner/settings' && method === 'GET') {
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
    if (url === '/api/owner/users' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          {
            userId: 'USR-000001',
            username: 'owner',
            displayName: 'Mohammad Shoaib',
            email: 'owner@example.com',
            phone: '01711000000',
            roleId: 'ROL-OWNER',
            roleName: 'Owner',
            disabled: false,
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/roles' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          {
            roleId: 'ROL-OWNER',
            code: 'OWNER',
            name: 'Owner',
            isSystem: true,
            locked: true,
            permissions: ['settings.setting.view', 'settings.setting.edit'],
            userCount: 1,
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('Not found', { status: 404 });
  };
}

test('SB-05 RED/GREEN: Finance statements/movements/payments/daily-cash and Settings/Users/Roles decode strictly, cache offline, and fail closed on 401', async () => {
  const unregister = registerSherErpFinanceSettingsBridge();
  const db = createMemoryOfflineDb();
  let online = true;
  const state = { calls: [], force401: false };
  const baseFetch = makeFixtureFetch(state);

  try {
    const bridgedFetch = createSherErpFetchBridge(baseFetch, { db, isOnline: () => online });

    // 1. Settings
    const settingsRes = await bridgedFetch('/api/v1/settings');
    assert.equal(settingsRes.status, 200);
    const settings = await settingsRes.json();
    assert.equal(settings.data.businessName, 'Kathmahal Hardware');
    assert.equal(settings.data.timezone, 'Asia/Dhaka');
    assert.ok(settings.data.supportedTimezones.includes('Asia/Dhaka'));
    assert.ok(await db.getSnapshot(SETTINGS_BRIDGE_SNAPSHOT_KEY));

    // 2. Users & Roles
    const usersRes = await bridgedFetch('/api/v1/users');
    assert.equal(usersRes.status, 200);
    const users = await usersRes.json();
    assert.equal(users.data.users.length, 1);
    assert.equal(users.data.users[0].displayName, 'Mohammad Shoaib');
    assert.ok(await db.getSnapshot(USERS_BRIDGE_SNAPSHOT_KEY));

    const rolesRes = await bridgedFetch('/api/v1/roles');
    assert.equal(rolesRes.status, 200);
    const roles = await rolesRes.json();
    assert.equal(roles.data.roles.length, 1);
    assert.equal(roles.data.roles[0].code, 'OWNER');

    // 3. Finance endpoints: movements, customer-payments, suppliers/payments, daily-cash, statement
    const mov = await (await bridgedFetch('/api/v1/money/movements?limit=50')).json();
    assert.deepEqual(mov.data, []);
    assert.equal(mov.page.hasMore, false);

    const cp = await (await bridgedFetch('/api/v1/customer-payments?limit=50')).json();
    assert.deepEqual(cp.data, []);

    const sp = await (await bridgedFetch('/api/v1/suppliers/payments?limit=50')).json();
    assert.deepEqual(sp.data, []);

    const dc = await (await bridgedFetch('/api/v1/money/daily-cash?limit=50')).json();
    assert.deepEqual(dc.rows, []);

    const accUlid = toStableUlid('money-account', 'CASH_DRAWER');
    const stmt = decodeMoneyAccountStatement(
      await (await bridgedFetch(`/api/v1/money/accounts/${accUlid}/statement?limit=50`)).json(),
    );
    assert.equal(stmt.accountId, accUlid);
    assert.deepEqual(stmt.rows, []);

    // 4. Offline restore serves cached settings & users without network calls
    online = false;
    const callsBeforeOffline = state.calls.length;
    const offSettings = await (await bridgedFetch('/api/v1/settings')).json();
    assert.equal(offSettings.data.businessName, 'Kathmahal Hardware');
    const offUsers = await (await bridgedFetch('/api/v1/users')).json();
    assert.equal(offUsers.data.users.length, 1);
    assert.equal(state.calls.length, callsBeforeOffline);

    // 5. 401 fail-closed
    online = true;
    state.force401 = true;
    const unauth = await bridgedFetch('/api/v1/settings');
    assert.equal(unauth.status, 401);
  } finally {
    unregister();
  }
});
