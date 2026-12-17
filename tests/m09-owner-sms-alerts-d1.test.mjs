import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { createRealD1Adapter, openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  clearOwnerSmsLogs,
  countOwnerSmsSegments,
  defaultOwnerSmsConfig,
  normalizeOwnerSmsConfigV1,
  readOwnerSmsLogs,
  readOwnerSmsSettings,
  recordOwnerSmsLog,
  saveOwnerSmsSettings,
  SMS_CONFIG_V1_KEY,
} from '../src/db/m09-owner-sms.js';
import {
  getSmsGatewayStatus,
  sendBangladeshSmsMessage,
  validateSafeHttpsGatewayUrl,
} from '../src/notifications/sms-provider.js';
import { registerOwnerSettingsRoutes } from '../src/modules/m09-owner-settings-routes.js';
import { registerOwnerSmsRoutes } from '../src/modules/m09-owner-sms-routes.js';
import {
  evaluateStaffRouteAccess,
  resolveStaffRouteRequirement,
} from '../src/auth/m04-staff-rbac-policy.js';
import { loadShopBootstrapSql } from '../scripts/build-admin-control-deploy.mjs';
import { bootstrapPoolShopDatabase } from '../src/provisioning/shop-pool-bootstrap.js';
import {
  clearSherErpSmsLogs,
  dispatchSherErpSmsReminder,
  fetchSherErpSmsBootstrap,
  saveSherErpSmsConfig,
} from '../frontend/hisabiq-ui/src/integration/shererp-sms-client.ts';

test('Task 3 SMS D1 Migration 0037: idempotent apply, pool bootstrap pickup, config validation, and zero-downtime pre-0037 fallback', async () => {
  // 1. Pool bootstrap SQL automatically includes 0036 & 0037 additive migrations
  const bootSql = await loadShopBootstrapSql();
  assert.ok(
    bootSql.upgradeSql.some(s => s.includes('owner_product_tile_specs')),
    'Expected loadShopBootstrapSql().upgradeSql to include 0036_owner_tile_measurements.sql',
  );
  assert.ok(
    bootSql.upgradeSql.some(s => s.includes('owner_sms_logs')),
    'Expected loadShopBootstrapSql().upgradeSql to include 0037_owner_sms_logs.sql',
  );

  // 2. Zero-downtime pre-0037 shop: reads [] cleanly and lazily creates owner_sms_logs on first write
  const h = await openRealOwnerShopDb();
  try {
    assert.deepEqual(await readOwnerSmsLogs(h.shopDb), []);
    const defaultCfg = await readOwnerSmsSettings(h.shopDb);
    assert.equal(defaultCfg.providerId, 'none');
    assert.equal(defaultCfg.defaultLanguage, 'bn');

    // Config validation rejects invalid provider, senderId, language, overdueDays
    assert.equal(normalizeOwnerSmsConfigV1(null).ok, false);
    assert.equal(normalizeOwnerSmsConfigV1({ providerId: 'unknown_gw' }).ok, false);
    assert.equal(normalizeOwnerSmsConfigV1({ senderId: 'Bad<script>' }).ok, false);
    assert.equal(normalizeOwnerSmsConfigV1({ defaultLanguage: 'fr' }).ok, false);
    assert.equal(normalizeOwnerSmsConfigV1({ overdueDays: 0 }).ok, false);

    // Save valid SMS config to Shop D1 settings table
    const nextCfg = {
      ...defaultOwnerSmsConfig(),
      providerId: 'ssl_wireless',
      senderId: 'HisabIQ',
      defaultLanguage: 'en',
      overdueDays: 21,
    };
    const saved = await saveOwnerSmsSettings(h.scope, { token: h.token, config: nextCfg });
    assert.equal(saved.status, 'saved');
    assert.equal(saved.config.providerId, 'ssl_wireless');
    assert.equal(saved.config.senderId, 'HisabIQ');

    const storedRow = h.sqlite.prepare('SELECT value FROM settings WHERE key = ?').get(SMS_CONFIG_V1_KEY);
    assert.ok(storedRow?.value);
    assert.equal((await readOwnerSmsSettings(h.shopDb)).overdueDays, 21);

    // Lazy table creation + idempotent operationId replay
    const opId = crypto.randomUUID();
    const rec1 = await recordOwnerSmsLog(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: opId,
        partyId: 'CUS-000001',
        partyName: 'Rahman Traders',
        role: 'Customer',
        phone: '01711-234567',
        alertType: 'customer_due',
        language: 'bn',
        message: 'প্রিয় রহমান ট্রেডার্স, আপনার বকেয়া ৳১৫,০০০।',
        status: 'queued_provider_pending',
        providerId: 'ssl_wireless',
      },
    });
    assert.equal(rec1.status, 'created');
    assert.equal(rec1.entry.phone, '+8801711234567');
    assert.equal(rec1.entry.encoding, 'UCS-2');
    assert.equal(rec1.entry.segments, 1);

    const replay = await recordOwnerSmsLog(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: opId,
        partyId: 'CUS-000001',
        partyName: 'Rahman Traders',
        role: 'Customer',
        phone: '01711-234567',
        alertType: 'customer_due',
        language: 'bn',
        message: 'প্রিয় রহমান ট্রেডার্স, আপনার বকেয়া ৳১৫,০০০।',
        status: 'queued_provider_pending',
        providerId: 'ssl_wireless',
      },
    });
    assert.equal(replay.status, 'replayed');
    assert.equal(replay.entry.id, rec1.entry.id);

    // Explicit 0037 migration SQL is idempotent on re-apply
    const mig0037 = readFileSync('staging-migrations/shop-owner-write/0037_owner_sms_logs.sql', 'utf8');
    h.sqlite.exec(mig0037);
    h.sqlite.exec(mig0037);

    const logs = await readOwnerSmsLogs(h.shopDb);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].partyName, 'Rahman Traders');

    // Denied token fails closed at SQL layer
    const deniedSave = await saveOwnerSmsSettings(h.scope, { token: 'b'.repeat(64), config: nextCfg });
    assert.equal(deniedSave.status, 'denied');
    const deniedClear = await clearOwnerSmsLogs(h.scope, { token: 'b'.repeat(64) });
    assert.equal(deniedClear.status, 'denied');

    // Owner soft-clear hides logs from active view while keeping DB integrity
    const cleared = await clearOwnerSmsLogs(h.scope, { token: h.token, ownerSubject: h.ownerSubject });
    assert.equal(cleared.status, 'cleared');
    assert.equal(cleared.cleared, 1);
    assert.deepEqual(await readOwnerSmsLogs(h.shopDb), []);

    // GSM-7 vs UCS-2 segment parity
    assert.equal(countOwnerSmsSegments('Hello due reminder').encoding, 'GSM-7');
    assert.equal(countOwnerSmsSegments('বকেয়া স্মরণিকা').encoding, 'UCS-2');

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('Pool Bootstrap Upgrade (#699): pre-0036 pool shop (with 0030–0035 installed) upgrades cleanly to 0036 Tiles & 0037 SMS Logs and stays idempotent', async () => {
  const bootSql = await loadShopBootstrapSql();
  const legacy = await openRealOwnerShopDb();
  try {
    // Seed an existing shop already upgraded through 0035 (all 6 prior sentinel tables present, missing 0036 & 0037)
    for (const file of [
      'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
      'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
      'staging-migrations/shop-owner-write/0032_owner_import_and_purchase_drafts.sql',
      'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
      'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
      'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
    ]) {
      legacy.sqlite.exec(readFileSync(file, 'utf8'));
    }

    const beforeCount = legacy.sqlite.prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('owner_product_tile_specs', 'owner_sms_logs')",
    ).get().n;
    assert.equal(beforeCount, 0);

    const shopDb = createRealD1Adapter(legacy.sqlite);
    const upgraded = await bootstrapPoolShopDatabase({
      shopDb,
      shopId: legacy.scope.shopId,
      databaseId: legacy.scope.databaseId,
      databaseMarker: legacy.scope.databaseMarker,
      ...bootSql,
    });
    assert.equal(upgraded.status, 'upgraded');

    const afterCount = legacy.sqlite.prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('owner_product_tile_specs', 'owner_v2_sale_line_tiles', 'owner_quotation_line_tiles', 'owner_sms_logs')",
    ).get().n;
    assert.equal(afterCount, 4);

    // Second run is strictly a zero-statement no-op
    const rerun = await bootstrapPoolShopDatabase({
      shopDb,
      shopId: legacy.scope.shopId,
      databaseId: legacy.scope.databaseId,
      databaseMarker: legacy.scope.databaseMarker,
      ...bootSql,
    });
    assert.equal(rerun.status, 'already-initialized');
    assert.equal(rerun.executedStatements, 0);

    legacy.assertIntegrity();
  } finally {
    legacy.close();
  }
});

test('Task 3 SMS Gateway Adapter: SSRF URL guard, secret-free status, and SSL Wireless / BulkSMSBD / GreenWeb / Alpha / Custom HTTP dispatch', async () => {
  // SSRF & protocol guard
  for (const badUrl of [
    'http://smsplus.sslwireless.com/api/v3/send-sms',
    'https://localhost/sms',
    'https://127.0.0.1/sms',
    'https://169.254.169.254/latest/meta-data',
    'https://10.0.0.5/sms',
    'https://192.168.1.1/sms',
    'https://172.16.0.1/sms',
    'https://user:pass@sms.example.com/send',
    'https://metadata.google.internal/computeMetadata',
  ]) {
    assert.equal(validateSafeHttpsGatewayUrl(badUrl), null, `Expected SSRF block for ${badUrl}`);
  }
  assert.equal(
    validateSafeHttpsGatewayUrl('https://api.example-sms.bd/v1/send'),
    'https://api.example-sms.bd/v1/send',
  );

  // Disabled / unconfigured status never leaks secret strings
  const offStatus = getSmsGatewayStatus({});
  assert.equal(offStatus.configured, false);
  assert.equal(offStatus.provider, 'none');

  const onStatus = getSmsGatewayStatus({
    SMS_PROVIDER: 'sslwireless',
    SMS_API_KEY: 'super-secret-token-xyz',
    SMS_SENDER_ID: 'HisabIQ',
  });
  assert.equal(onStatus.configured, true);
  assert.equal(onStatus.provider, 'ssl_wireless');
  assert.equal(JSON.stringify(onStatus).includes('super-secret-token-xyz'), false);

  // Dispatch across SSL Wireless, GreenWeb, and Custom HTTP
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ message_id: 'gw-msg-901' }), { status: 200 });
  };

  const sslRes = await sendBangladeshSmsMessage(
    { SMS_PROVIDER: 'ssl_wireless', SMS_API_KEY: 'tok-1', SMS_SENDER_ID: 'HISABIQ' },
    { mobile: '০১৭১১-২৩৪৫৬৭', message: 'Due reminder ৳4500', referenceId: 'op-123' },
    { fetchImpl: mockFetch },
  );
  assert.equal(sslRes.sent, true);
  assert.equal(sslRes.provider, 'ssl_wireless');
  assert.equal(sslRes.providerMessageId, 'gw-msg-901');
  assert.equal(calls[0].url, 'https://smsplus.sslwireless.com/api/v3/send-sms');
  assert.equal(calls[0].body.msisdn, '8801711234567');

  const gwRes = await sendBangladeshSmsMessage(
    { SMS_PROVIDER: 'greenweb', SMS_API_KEY: 'gw-tok-2' },
    { mobile: '+8801819220415', message: 'প্রিয় গ্রাহক, বকেয়া স্মরণিকা' },
    { fetchImpl: mockFetch },
  );
  assert.equal(gwRes.sent, true);
  assert.equal(calls[1].url, 'https://api.greenweb.com.bd/api.php?json');
  assert.equal(calls[1].body.to, '8801819220415');

  const customBlocked = await sendBangladeshSmsMessage(
    { SMS_PROVIDER: 'custom_http', SMS_API_KEY: 'k', SMS_SENDER_ID: 'HQ', SMS_API_URL: 'https://127.0.0.1/steal' },
    { mobile: '01711234567', message: 'Test' },
    { fetchImpl: mockFetch },
  );
  assert.equal(customBlocked.sent, false);
  assert.equal(customBlocked.error, 'SMS_PROVIDER_URL_INVALID');
});

test('Task 3 Worker HTTP Routes & Staff RBAC Policy: flags, auth, pre-dispatch fencing, OWNER_SMS_LIMITER 429, live gateway send, queue fallback, and RBAC matrix', async () => {
  const h = await openRealOwnerShopDb();
  try {
    let authed = true;
    let isStaff = false;
    let activeToken = h.token;
    const outboundCalls = [];

    const app = new Hono();
    registerOwnerSmsRoutes(app, {
      protectLogin: async (_c, next) => next(),
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () =>
        authed
          ? { scope: h.scope, token: activeToken, ownerSubject: h.ownerSubject, isStaff }
          : null,
      fetchImpl: async (url, init) => {
        outboundCalls.push({ url, body: JSON.parse(init.body) });
        return new Response(JSON.stringify({ message_id: 'live-sms-77' }), { status: 200 });
      },
    });

    const baseEnv = {
      OWNER_SETTINGS_ENABLED: 'true',
      OWNER_WRITE_GRANTS_ENABLED: 'true',
    };

    // 1. Flag OFF -> 404 fail-closed
    const offRes = await app.request('https://erp.test/api/owner/sms/settings', {}, {});
    assert.equal(offRes.status, 404);

    // 2. Unauthenticated -> 401
    authed = false;
    const unauthRes = await app.request('https://erp.test/api/owner/sms/logs', {}, baseEnv);
    assert.equal(unauthRes.status, 401);
    authed = true;

    // 3. Settings GET/POST roundtrip
    const saveRes = await app.request('https://erp.test/api/owner/sms/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        config: { ...defaultOwnerSmsConfig(), providerId: 'bulksmsbd', senderId: 'MyShop' },
      }),
    }, baseEnv);
    assert.equal(saveRes.status, 200);
    assert.equal((await saveRes.json()).data.config.providerId, 'bulksmsbd');

    // 4. Gateway send when unconfigured -> safely queues without external HTTP call
    const queuedRes = await app.request('https://erp.test/api/owner/sms/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'gateway',
        partyId: 'CUS-1',
        partyName: 'Karim Store',
        role: 'Customer',
        phone: '01711234567',
        alertType: 'customer_due',
        language: 'en',
        message: 'Your due is BDT 5,000.',
      }),
    }, baseEnv);
    assert.equal(queuedRes.status, 201);
    const queuedJson = await queuedRes.json();
    assert.equal(queuedJson.data.dispatched, false);
    assert.equal(queuedJson.data.queued, true);
    assert.equal(outboundCalls.length, 0);

    // 5. Revoked token MUST NOT trigger external gateway HTTP call (pre-dispatch SQL fencing)
    activeToken = 'f'.repeat(64);
    const gwEnv = {
      ...baseEnv,
      SMS_PROVIDER: 'bulksmsbd',
      SMS_API_KEY: 'secret-key-999',
      SMS_SENDER_ID: 'HISABIQ',
    };
    const fencedRes = await app.request('https://erp.test/api/owner/sms/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'gateway',
        partyId: 'CUS-1',
        partyName: 'Karim Store',
        role: 'Customer',
        phone: '01711234567',
        alertType: 'customer_due',
        language: 'en',
        message: 'Should be blocked before fetch',
      }),
    }, gwEnv);
    assert.equal(fencedRes.status, 403);
    assert.equal(outboundCalls.length, 0, 'External SMS gateway must never be called for denied write grants');
    activeToken = h.token;

    // 5b. OWNER_SMS_LIMITER blocks gateway flood with 429 BEFORE outbound HTTP call
    const throttledRes = await app.request('https://erp.test/api/owner/sms/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'gateway',
        partyId: 'CUS-1',
        partyName: 'Karim Store',
        role: 'Customer',
        phone: '01711234567',
        alertType: 'customer_due',
        language: 'en',
        message: 'Throttled SMS check',
      }),
    }, {
      ...gwEnv,
      OWNER_SMS_LIMITER: { limit: async () => ({ success: false }) },
    });
    assert.equal(throttledRes.status, 429);
    assert.equal(outboundCalls.length, 0, 'External SMS gateway must not be called when OWNER_SMS_LIMITER denies');

    // 6. Valid Owner + configured gateway -> dispatches & persists sent_via_gateway
    const sentRes = await app.request('https://erp.test/api/owner/sms/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'gateway',
        partyId: 'BRW-1',
        partyName: 'Rafiq Mia',
        role: 'Borrower',
        phone: '01715-660120',
        alertType: 'borrower_due',
        language: 'bn',
        message: 'প্রিয় রফিক মিয়া, ঋণ পরিশোধ স্মরণিকা।',
      }),
    }, gwEnv);
    assert.equal(sentRes.status, 201);
    const sentJson = await sentRes.json();
    assert.equal(sentJson.data.dispatched, true);
    assert.equal(sentJson.data.entry.status, 'sent_via_gateway');
    assert.equal(sentJson.data.entry.providerMessageId, 'live-sms-77');
    assert.equal(outboundCalls.length, 1);

    // 7. Staff cannot clear SMS outbox logs (403)
    isStaff = true;
    const staffClear = await app.request('https://erp.test/api/owner/sms/logs/clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }, gwEnv);
    assert.equal(staffClear.status, 403);
    isStaff = false;

    // 8. Staff RBAC policy verification
    const cashier = {
      authenticated: true,
      role: 'Cashier',
      permissions: { parties: { view: true, add: true, edit: false, delete: 'disabled' } },
    };
    const adminStaff = { authenticated: true, role: 'Administrator', permissions: { all: true } };
    assert.equal(evaluateStaffRouteAccess('GET', '/api/owner/sms/settings', cashier).allowed, true);
    assert.equal(evaluateStaffRouteAccess('GET', '/api/owner/sms/logs', cashier).allowed, true);
    assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/sms/send', cashier).allowed, true);
    assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/sms/settings', cashier).allowed, false);
    assert.equal(resolveStaffRouteRequirement('POST', '/api/owner/sms/logs/clear').ownerOnly, true);
    assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/sms/logs/clear', adminStaff).allowed, false);

    // 9. Verify registerOwnerSettingsRoutes mounts /api/owner/sms/* automatically
    const settingsApp = new Hono();
    registerOwnerSettingsRoutes(settingsApp, {
      protectLogin: async (_c, next) => next(),
      limitBody: async (_c, next) => next(),
      limitLogoBody: async (_c, next) => next(),
      currentOwnerContext: async () => ({ scope: h.scope, token: h.token, ownerSubject: h.ownerSubject }),
    });
    const mountedLogs = await settingsApp.request('https://erp.test/api/owner/sms/logs', {}, baseEnv);
    assert.equal(mountedLogs.status, 200);
    assert.equal((await mountedLogs.json()).data.logs.length, 2);
  } finally {
    h.close();
  }
});

test('Task 3 Frontend shererp-sms-client: same-origin hydration, 401 fail-closed, save, dispatch & clear', async () => {
  const seen = [];
  let force401 = false;
  const fetchImpl = async (url, init) => {
    seen.push({ url, method: init?.method || 'GET', credentials: init?.credentials });
    if (force401) return new Response(JSON.stringify({ success: false }), { status: 401 });
    if (url === '/api/owner/sms/settings' && (init?.method || 'GET') === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          config: { ...defaultOwnerSmsConfig(), providerId: 'greenweb', senderId: 'HQ' },
          gateway: { configured: true, provider: 'greenweb', hasApiKey: true, hasSenderId: false, hasCustomUrl: false },
        },
      }), { status: 200 });
    }
    if (url === '/api/owner/sms/logs' && (init?.method || 'GET') === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: { logs: [], gateway: { configured: true, provider: 'greenweb', hasApiKey: true, hasSenderId: false, hasCustomUrl: false } },
      }), { status: 200 });
    }
    if (url === '/api/owner/sms/settings' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ success: true, data: { config: body.config } }), { status: 200 });
    }
    if (url === '/api/owner/sms/send' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({
        success: true,
        data: {
          dispatched: true,
          queued: false,
          entry: {
            id: 'SMS-001',
            createdAt: '2026-12-17T08:00:00.000Z',
            partyId: body.partyId,
            partyName: body.partyName,
            role: body.role,
            phone: body.phone,
            alertType: body.alertType,
            language: body.language,
            message: body.message,
            segments: 1,
            encoding: 'GSM-7',
            status: 'sent_via_gateway',
          },
        },
      }), { status: 201 });
    }
    if (url === '/api/owner/sms/logs/clear' && init?.method === 'POST') {
      return new Response(JSON.stringify({ success: true, data: { cleared: 1 } }), { status: 200 });
    }
    return new Response('Not found', { status: 404 });
  };

  const boot = await fetchSherErpSmsBootstrap({ fetchImpl, isOnline: () => true });
  assert.equal(boot.source, 'live');
  assert.equal(boot.config?.providerId, 'greenweb');
  assert.equal(boot.gateway?.configured, true);
  assert.equal(seen[0].credentials, 'same-origin');

  const saved = await saveSherErpSmsConfig({ ...defaultOwnerSmsConfig(), providerId: 'greenweb', senderId: 'HQ' }, { fetchImpl, isOnline: () => true });
  assert.equal(saved.ok, true);

  const sent = await dispatchSherErpSmsReminder({
    mode: 'gateway',
    partyId: 'CUS-1',
    partyName: 'Rahman Traders',
    role: 'Customer',
    phone: '+8801711234567',
    alertType: 'customer_due',
    language: 'en',
    message: 'Due BDT 5,000',
  }, { fetchImpl, isOnline: () => true });
  assert.equal(sent.ok, true);
  assert.equal(sent.dispatched, true);
  assert.equal(sent.entry?.status, 'sent_via_gateway');

  const cleared = await clearSherErpSmsLogs({ fetchImpl, isOnline: () => true });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.cleared, 1);

  // 401 fails closed
  force401 = true;
  const unauth = await fetchSherErpSmsBootstrap({ fetchImpl, isOnline: () => true });
  assert.equal(unauth.source, 'unauthorized');
  assert.equal(unauth.config, null);
});
