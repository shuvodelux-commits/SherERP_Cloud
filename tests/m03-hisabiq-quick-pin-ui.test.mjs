import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  disableSherErpQuickPin,
  EMPTY_QUICK_PIN_STATUS,
  fetchSherErpQuickPinSnapshot,
  parseSherErpQuickPinSnapshot,
} from '../frontend/hisabiq-ui/src/integration/shererp-quick-pin.ts';

test('parseSherErpQuickPinSnapshot normalizes active, disabled, and malformed payloads safely', () => {
  const active = parseSherErpQuickPinSnapshot({
    success: true,
    hasTrustedDevice: true,
    quickPin: {
      configured: true,
      mobileKey: '01712345678',
      updatedAtMs: 1765000000000,
      lockedUntilMs: 0,
    },
    devices: [
      {
        deviceId: 'dev-1',
        deviceLabel: 'Counter Chrome',
        status: 'Active',
        expiresAtMs: 1767592000000,
      },
      {
        deviceId: 'dev-2',
        deviceLabel: 'Old Phone',
        status: 'Revoked',
        revokedAtMs: 1764999999000,
      },
      { invalid: true },
    ],
  });

  assert.equal(active.hasTrustedDevice, true);
  assert.deepEqual(active.quickPin, {
    configured: true,
    mobileKey: '01712345678',
    updatedAtMs: 1765000000000,
    lockedUntilMs: 0,
  });
  assert.equal(active.devices.length, 2);
  assert.equal(active.devices[0].deviceId, 'dev-1');
  assert.equal(active.devices[0].mobileKey, '01712345678');
  assert.equal(active.devices[1].status, 'Revoked');

  const disabled = parseSherErpQuickPinSnapshot({
    success: true,
    hasTrustedDevice: false,
    quickPin: {
      configured: false,
      mobileKey: '01712345678',
      updatedAtMs: 1765000000000,
      lockedUntilMs: 9999999999999,
    },
    devices: [],
  });
  assert.deepEqual(disabled.quickPin, EMPTY_QUICK_PIN_STATUS);
  assert.equal(disabled.hasTrustedDevice, false);

  const malformed = parseSherErpQuickPinSnapshot(null);
  assert.deepEqual(malformed, {
    devices: [],
    hasTrustedDevice: false,
    quickPin: { ...EMPTY_QUICK_PIN_STATUS },
  });
});

test('fetchSherErpQuickPinSnapshot calls GET /api/owner/trusted-devices with same-origin credentials and fails closed on errors', async () => {
  const calls = [];
  const okFetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(
      JSON.stringify({
        success: true,
        hasTrustedDevice: true,
        quickPin: {
          configured: true,
          mobileKey: '01811223344',
          updatedAtMs: 1765000001000,
          lockedUntilMs: 0,
        },
        devices: [
          { deviceId: 'd-1', deviceLabel: 'Desk PC', status: 'Active' },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const okRes = await fetchSherErpQuickPinSnapshot(okFetch);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 200);
  assert.equal(okRes.data.quickPin.configured, true);
  assert.equal(okRes.data.quickPin.mobileKey, '01811223344');
  assert.equal(okRes.data.hasTrustedDevice, true);
  assert.equal(okRes.data.devices.length, 1);
  assert.equal(calls[0].url, '/api/owner/trusted-devices');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.credentials, 'same-origin');

  const unauthRes = await fetchSherErpQuickPinSnapshot(async () =>
    new Response(JSON.stringify({ success: false, message: 'Owner session required.' }), { status: 401 }),
  );
  assert.equal(unauthRes.ok, false);
  assert.equal(unauthRes.status, 401);
  assert.equal(unauthRes.message, 'Owner session required.');

  const netErr = await fetchSherErpQuickPinSnapshot(async () => {
    throw new Error('offline');
  });
  assert.equal(netErr.ok, false);
  assert.equal(netErr.status, 0);
});

test('disableSherErpQuickPin posts to /api/owner/trusted-device/disable and handles 200, 503, and network errors', async () => {
  const calls = [];
  const okRes = await disableSherErpQuickPin(async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ success: true, disabled: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 200);
  assert.deepEqual(okRes.data, { disabled: true });
  assert.equal(calls[0].url, '/api/owner/trusted-device/disable');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.credentials, 'same-origin');

  const failRes = await disableSherErpQuickPin(async () =>
    new Response(JSON.stringify({ success: false, message: 'Could not disable Quick-PIN.' }), { status: 503 }),
  );
  assert.equal(failRes.ok, false);
  assert.equal(failRes.status, 503);
  assert.equal(failRes.message, 'Could not disable Quick-PIN.');

  const netErr = await disableSherErpQuickPin(async () => {
    throw new Error('timeout');
  });
  assert.equal(netErr.ok, false);
  assert.equal(netErr.status, 0);
});

test('AccountSecuritySettings wires Quick-PIN status, Disable Quick-PIN dialog, and fixes JSX auto-lock status expression', () => {
  const src = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/AccountSecuritySettings.tsx', import.meta.url),
    'utf8',
  );
  assert.match(src, /fetchSherErpQuickPinSnapshot/);
  assert.match(src, /disableSherErpQuickPin/);
  assert.match(src, /data-testid="quick-pin-live-status"/);
  assert.match(src, /Disable Quick-PIN/);
  assert.match(src, /\{liveMode\s*\n\s*\?\s*\(lockPreview/);
});
