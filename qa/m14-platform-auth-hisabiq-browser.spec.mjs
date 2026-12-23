import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';
import privateWorker from '../src/m03-private-platform-auth-worker.js';
import { createOpaqueSessionToken, hashOpaqueSessionToken } from '../src/auth/session-token.ts';
import { createRealD1Adapter } from '../tests/fixtures/m03-owner-real-sqlite-harness.mjs';

const ORIGIN = 'https://sadmin.myhisabiq.com';
const PAGE_ROOT = new URL('../frontend/platform-auth/', import.meta.url);
const FAKE_GOOGLE = `
  window.google = { accounts: { id: {
    initialize(options) { window.fixtureGoogle = options; },
    renderButton(target) {
      const button = document.createElement('button');
      button.textContent = 'Sign in with Google';
      button.onclick = () => window.fixtureGoogle.callback({ credential: 'fixture-google-jwt' });
      target.replaceChildren(button);
    }
  }}};
`;

async function createSessionControlDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const rel of [
    '../staging-migrations/platform-auth/0001_platform_bootstrap.sql',
    '../staging-migrations/platform-auth/0002_platform_sessions.sql',
  ]) {
    sqlite.exec(await readFile(new URL(rel, import.meta.url), 'utf8'));
  }
  const token = createOpaqueSessionToken();
  const tokenHash = await hashOpaqueSessionToken(token);
  const setupHash = 'b'.repeat(64);
  const bindingHash = 'c'.repeat(64);
  const now = Date.now();
  sqlite
    .prepare(
      `INSERT INTO platform_setup_tickets(token_hash, nonce, issuer, subject, issued_at_ms, expires_at_ms, revoked_at_ms)
       VALUES (?, ?, 'https://accounts.google.com', 'sub-admin-1', ?, ?, NULL)`,
    )
    .run(setupHash, 'n'.repeat(43), now, now + 600_000);
  sqlite
    .prepare(
      `INSERT INTO platform_first_superadmin(singleton, issuer, subject, setup_token_hash, enrolled_at_ms)
       VALUES (1, 'https://accounts.google.com', 'sub-admin-1', ?, ?)`,
    )
    .run(setupHash, now);
  sqlite
    .prepare(`INSERT INTO platform_admin_auth(singleton, enabled, factor_version) VALUES (1, 1, 1)`)
    .run();
  sqlite
    .prepare(`INSERT INTO platform_login_challenges(binding_hash, nonce, expires_at_ms) VALUES (?, ?, ?)`)
    .run(bindingHash, 'm'.repeat(43), now + 600_000);
  sqlite
    .prepare(`INSERT INTO platform_login_attempts(binding_hash, attempted_at_ms) VALUES (?, ?)`)
    .run(bindingHash, now);
  sqlite
    .prepare(
      `INSERT INTO platform_admin_sessions(
         token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms, revoked_at_ms
       ) VALUES (?, ?, 1, 1, 1000, ?, ?, NULL)`,
    )
    .run(tokenHash, bindingHash, now, now + 3_600_000);
  return { sqlite, db: createRealD1Adapter(sqlite), token };
}

test('RED/GREEN #1: /api/platform/auth/session returns saasControlEnabled ONLY when PLATFORM_SAAS_CONTROL_ENABLED === true', async () => {
  const { sqlite, db, token } = await createSessionControlDb();
  try {
    const baseEnv = {
      PLATFORM_AUTH_SCOPE: 'private-platform-auth',
      PLATFORM_AUTH_ORIGIN: ORIGIN,
      PLATFORM_CLIENT_ID: '123-example.apps.googleusercontent.com',
      PLATFORM_INGRESS: { async limit() { return { success: true }; } },
      CONTROL_DB: db,
    };
    const makeReq = () =>
      new Request(`${ORIGIN}/api/platform/auth/session`, {
        method: 'GET',
        headers: { Cookie: `__Host-shererp-platform-session=${token}` },
      });

    const offRes = await privateWorker.fetch(makeReq(), baseEnv);
    assert.equal(offRes.status, 200);
    const offBody = await offRes.json();
    assert.deepEqual(offBody, { role: 'PlatformSuperAdmin' });
    assert.equal(offBody.saasControlEnabled, undefined);

    const onRes = await privateWorker.fetch(makeReq(), {
      ...baseEnv,
      PLATFORM_SAAS_CONTROL_ENABLED: 'true',
    });
    assert.equal(onRes.status, 200);
    const onBody = await onRes.json();
    assert.equal(onBody.role, 'PlatformSuperAdmin');
    assert.equal(onBody.saasControlEnabled, true);
  } finally {
    sqlite.close();
  }
});

test('RED/GREEN #2: HisabIQ Control Center sign-in UI renders cleanly under strict CSP, auto-redirects to /control on login, and preserves /#security + recovery codes', async () => {
  const html = await readFile(new URL('index.html', PAGE_ROOT), 'utf8');
  assert.match(html, /HisabIQ/, 'platform-auth/index.html must carry HisabIQ Control Center branding');
  assert.match(html, /open-control-center/, 'platform-auth/index.html must include #open-control-center CTA');
  assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false, 'must contain zero inline scripts');
  assert.equal(/<style\b/i.test(html), false, 'must contain zero inline styles');

  const browser = await chromium.launch();
  try {
    // A. Responsive + Light/Dark visual & zero-overflow + zero-CSP-violation + zero-storage check
    for (const [width, height, colorScheme] of [
      [1440, 900, 'light'],
      [1024, 768, 'dark'],
      [768, 1024, 'light'],
      [390, 844, 'light'],
      [320, 640, 'dark'],
    ]) {
      const ctx = await browser.newContext({ viewport: { width, height }, colorScheme });
      const page = await ctx.newPage();
      const pageErrors = [];
      const consoleErrors = [];
      page.on('pageerror', err => pageErrors.push(String(err)));
      page.on('console', msg => {
        if (msg.type() === 'error' && !msg.text().includes('status of 401')) {
          consoleErrors.push(msg.text());
        }
      });
      await page.route(ORIGIN + '/**', async route => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        if (!path.startsWith('/api/')) {
          const reply = await privateWorker.fetch(new Request(req.url()), {
            PLATFORM_AUTH_SCOPE: 'private-platform-auth',
            PLATFORM_AUTH_ORIGIN: ORIGIN,
            PLATFORM_CLIENT_ID: '123-example.apps.googleusercontent.com',
            PLATFORM_INGRESS: { limit() { return { success: true }; } },
            CONTROL_DB: { prepare() {}, batch() {} },
            ASSETS: {
              async fetch(assetReq) {
                const file = new URL(assetReq.url).pathname.slice(1);
                return new Response(await readFile(new URL(file, PAGE_ROOT)));
              },
            },
          });
          return route.fulfill({
            status: reply.status,
            headers: Object.fromEntries(reply.headers),
            body: Buffer.from(await reply.arrayBuffer()),
          });
        }
        if (path === '/api/platform/auth/session') return route.fulfill({ status: 401, json: { error: 'denied' } });
        if (path === '/api/platform/wizard') return route.fulfill({ status: 200, json: { setup: false, recoveryEnabled: true } });
        return route.fulfill({ status: 404, json: {} });
      });

      await page.goto(ORIGIN + '/');
      await page.getByRole('heading', { name: 'Platform sign-in' }).waitFor();
      assert.equal(await page.locator('.auth-brand').isVisible(), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `overflow at ${width}px`);
      assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(consoleErrors, []);
      await ctx.close();
    }

    // B. Auto-redirect to /control after Google + TOTP sign-in when saasControlEnabled: true
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await ctx.newPage();
      let signedIn = false;
      await page.route('https://accounts.google.com/gsi/client', route =>
        route.fulfill({ body: FAKE_GOOGLE, contentType: 'text/javascript' }),
      );
      await page.route(ORIGIN + '/**', async route => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        if (path === '/control') {
          return route.fulfill({
            status: 200,
            contentType: 'text/html; charset=utf-8',
            body: '<!doctype html><html><body><main><h1>HisabIQ SaaS Control Center</h1></main></body></html>',
          });
        }
        if (!path.startsWith('/api/')) {
          const reply = await privateWorker.fetch(new Request(req.url()), {
            PLATFORM_AUTH_SCOPE: 'private-platform-auth',
            PLATFORM_AUTH_ORIGIN: ORIGIN,
            PLATFORM_CLIENT_ID: '123-example.apps.googleusercontent.com',
            PLATFORM_INGRESS: { limit() { return { success: true }; } },
            CONTROL_DB: { prepare() {}, batch() {} },
            ASSETS: {
              async fetch(assetReq) {
                const file = new URL(assetReq.url).pathname.slice(1);
                return new Response(await readFile(new URL(file, PAGE_ROOT)));
              },
            },
          });
          return route.fulfill({
            status: reply.status,
            headers: Object.fromEntries(reply.headers),
            body: Buffer.from(await reply.arrayBuffer()),
          });
        }
        if (path === '/api/platform/auth/session') {
          return route.fulfill({
            status: signedIn ? 200 : 401,
            json: signedIn ? { role: 'PlatformSuperAdmin', saasControlEnabled: true, adminRecoveryEnabled: true } : {},
          });
        }
        if (path === '/api/platform/wizard') {
          return route.fulfill({ status: 200, json: { setup: false, recoveryEnabled: true } });
        }
        if (path === '/api/platform/auth/challenge') {
          return route.fulfill({ status: 200, json: { clientId: '123-example.apps.googleusercontent.com', nonce: 'a'.repeat(43) } });
        }
        if (path === '/api/platform/auth/login') {
          signedIn = true;
          return route.fulfill({ status: 200, json: { role: 'PlatformSuperAdmin', saasControlEnabled: true, adminRecoveryEnabled: true } });
        }
        return route.fulfill({ status: 404, json: {} });
      });

      await page.goto(ORIGIN + '/');
      await page.getByRole('button', { name: 'Start sign-in' }).click();
      await page.getByRole('button', { name: 'Sign in with Google' }).click();
      await page.getByLabel('Authenticator code').fill('123456');
      await page.getByRole('button', { name: 'Verify and sign in' }).click();
      await page.getByRole('heading', { name: 'HisabIQ SaaS Control Center' }).waitFor();
      assert.equal(new URL(page.url()).pathname, '/control');

      // Visiting /#security stays on signed-in security panel with Open Control Center CTA
      await page.goto(ORIGIN + '/#security');
      await page.getByRole('heading', { name: 'Signed in as Platform Super Admin' }).waitFor();
      const cta = page.locator('#open-control-center');
      assert.equal(await cta.isVisible(), true);
      assert.equal(await cta.getAttribute('href'), '/control');
      assert.equal(await page.locator('#admin-recovery-settings').isVisible(), true);
      await ctx.close();
    }

    // C. Recovery finish with saasControlEnabled: true stays on page so 8 one-time recovery codes are NEVER skipped
    {
      const ctx = await browser.newContext({ viewport: { width: 1024, height: 768 } });
      const page = await ctx.newPage();
      const codes = Array.from({ length: 8 }, (_, i) => `1111111${i}-22222222-33333333-44444444`);
      await page.route('https://accounts.google.com/gsi/client', route =>
        route.fulfill({ body: FAKE_GOOGLE, contentType: 'text/javascript' }),
      );
      await page.route(ORIGIN + '/**', async route => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        if (!path.startsWith('/api/')) {
          const reply = await privateWorker.fetch(new Request(req.url()), {
            PLATFORM_AUTH_SCOPE: 'private-platform-auth',
            PLATFORM_AUTH_ORIGIN: ORIGIN,
            PLATFORM_CLIENT_ID: '123-example.apps.googleusercontent.com',
            PLATFORM_INGRESS: { limit() { return { success: true }; } },
            CONTROL_DB: { prepare() {}, batch() {} },
            ASSETS: {
              async fetch(assetReq) {
                const file = new URL(assetReq.url).pathname.slice(1);
                return new Response(await readFile(new URL(file, PAGE_ROOT)));
              },
            },
          });
          return route.fulfill({
            status: reply.status,
            headers: Object.fromEntries(reply.headers),
            body: Buffer.from(await reply.arrayBuffer()),
          });
        }
        if (path === '/api/platform/auth/session') {
          return route.fulfill({ status: 401, json: {} });
        }
        if (path === '/api/platform/wizard') {
          return route.fulfill({ status: 200, json: { setup: false, recoveryEnabled: true } });
        }
        if (path === '/api/platform/auth/challenge') {
          return route.fulfill({ status: 200, json: { clientId: '123-example.apps.googleusercontent.com', nonce: 'a'.repeat(43) } });
        }
        if (path === '/api/platform/auth/recovery/start') {
          return route.fulfill({
            status: 200,
            json: {
              manualKey: 'A'.repeat(32),
              qr: 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64'),
            },
          });
        }
        if (path === '/api/platform/auth/recovery/finish') {
          await page.unroute(ORIGIN + '/api/platform/auth/session');
          await page.route(ORIGIN + '/api/platform/auth/session', r =>
            r.fulfill({ status: 200, json: { role: 'PlatformSuperAdmin', saasControlEnabled: true, adminRecoveryEnabled: true } }),
          );
          return route.fulfill({ status: 200, json: { recoveryCompleted: true, codes } });
        }
        return route.fulfill({ status: 404, json: {} });
      });

      await page.goto(ORIGIN + '/');
      await page.getByRole('button', { name: 'Lost authenticator? Use a recovery code' }).click();
      await page.getByRole('button', { name: 'Sign in with Google' }).click();
      await page.getByLabel('Saved recovery code').fill('aaaaaaaa-bbbbbbbb-cccccccc-dddddddd');
      await page.getByRole('button', { name: 'Set up replacement authenticator' }).click();
      await page.getByLabel('Six-digit code from your new authenticator').fill('654321');
      await page.getByRole('button', { name: 'Replace authenticator and sign in' }).click();
      await page.locator('#admin-recovery-codes').waitFor({ state: 'visible' });
      assert.equal(new URL(page.url()).pathname, '/');
      assert.equal(await page.locator('#admin-recovery-codes-text').inputValue(), codes.join('\n'));
      assert.equal(await page.locator('#open-control-center').isVisible(), true);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});
