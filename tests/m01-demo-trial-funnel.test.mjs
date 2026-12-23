import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import ownerWorker from '../src/m03-owner-redemption-worker.js';
import { issueEmailOtp } from '../src/auth/platform-email-otp.ts';
import { hashOpaqueSessionToken } from '../src/auth/session-token.ts';
import {
  submitBusinessSignup,
  listBusinessSignups,
} from '../src/auth/platform-signup-requests.ts';
import { renderPublicSignupHtml } from '../src/ui/public-signup-page.ts';
import { CONTROL_D1_MIGRATIONS } from '../scripts/portable-account-config.mjs';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';

const OWNER_ORIGIN = 'https://owner.example.test';

async function openFunnelControlDb(include0018 = true) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  const files = [
    'staging-migrations/platform-auth/0001_platform_bootstrap.sql',
    'staging-migrations/platform-auth/0002_platform_sessions.sql',
    'staging-migrations/platform-onboarding/0001_shop_reservations.sql',
    'staging-migrations/platform-onboarding/0002_shop_bindings.sql',
    'staging-migrations/platform-onboarding/0007_owner_gmail_approvals.sql',
    'staging-migrations/platform-onboarding/0011_control_center_provisioning.sql',
    'staging-migrations/platform-onboarding/0013_platform_signup_requests.sql',
    ...(include0018 ? ['staging-migrations/platform-onboarding/0018_platform_signup_funnel_metadata.sql'] : []),
  ];
  for (const file of files) {
    sqlite.exec(readFileSync(file, 'utf8'));
  }

  const now = Date.now();
  const adminToken = 'f'.repeat(64);
  const setupHash = '1'.repeat(64);
  const bindingHash = '2'.repeat(64);
  sqlite.prepare('INSERT INTO platform_setup_tickets VALUES (?,?,?,?,?,?,NULL)')
    .run(setupHash, 'n'.repeat(43), 'https://accounts.google.com', 'super-admin-funnel', now - 10_000, now + 60_000);
  sqlite.prepare('INSERT INTO platform_first_superadmin VALUES (1,?,?,?,?)')
    .run('https://accounts.google.com', 'super-admin-funnel', setupHash, now - 5_000);
  sqlite.prepare('INSERT INTO platform_admin_auth VALUES (1,1,1)').run();
  sqlite.prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
    .run(bindingHash, 'c'.repeat(43), now + 60_000);
  sqlite.prepare('INSERT INTO platform_login_attempts VALUES (?,?)').run(bindingHash, now - 500);
  sqlite.prepare(`
    INSERT INTO platform_admin_sessions(token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms)
    VALUES (?, ?, 1, 1, 1, ?, ?)
  `).run(await hashOpaqueSessionToken(adminToken), bindingHash, now - 200, now + 3_600_000);

  return { sqlite, db: createRealD1Adapter(sqlite), adminToken };
}

test('Task 2 Demo-to-Trial Funnel: 0018_platform_signup_funnel_metadata.sql is registered in CONTROL_D1_MIGRATIONS', () => {
  assert.ok(
    CONTROL_D1_MIGRATIONS.some(
      m =>
        m.path === 'staging-migrations/platform-onboarding/0018_platform_signup_funnel_metadata.sql' &&
        m.table === 'platform_signup_funnel_metadata',
    ),
    'CONTROL_D1_MIGRATIONS must include 0018_platform_signup_funnel_metadata.sql',
  );
});

test('Task 2 Demo-to-Trial Funnel: migration 0018 is idempotent, stores trialDays & source, enforces strict allowlisting, and works zero-downtime', async () => {
  // 1. Apply 0018 twice to confirm idempotency
  const { sqlite, db, adminToken } = await openFunnelControlDb(true);
  try {
    sqlite.exec(readFileSync('staging-migrations/platform-onboarding/0018_platform_signup_funnel_metadata.sql', 'utf8'));

    // Valid demo-to-trial signup persists trialDays + source and surfaces them in listBusinessSignups
    const created = await submitBusinessSignup(db, {
      gmail: 'Demo.Trial.Owner@gmail.com',
      mobile: '01712-345678',
      businessName: 'Padma Sanitary Mart',
      businessCategory: 'Hardware & Sanitary',
      trialDays: 15,
      source: 'interactive-demo',
    });
    assert.equal(created.status, 'created');
    assert.equal(created.trialDays, 15);
    assert.equal(created.source, 'interactive-demo');

    // Standard signup without funnel metadata still succeeds with null / '' defaults
    const plain = await submitBusinessSignup(db, {
      gmail: 'plain.shop@gmail.com',
      mobile: '01812345678',
      businessName: 'Plain Tiles',
      businessCategory: 'Tiles & Ceramics',
    });
    assert.equal(plain.status, 'created');
    assert.equal(plain.trialDays, undefined);

    const listed = await listBusinessSignups(db, adminToken, { statusFilter: 'PENDING' });
    assert.equal(listed.status, 'ok');
    assert.equal(listed.signups.length, 2);

    const demoRow = listed.signups.find(s => s.businessName === 'Padma Sanitary Mart');
    assert.ok(demoRow);
    assert.equal(demoRow.trialDays, 15);
    assert.equal(demoRow.source, 'interactive-demo');

    const plainRow = listed.signups.find(s => s.businessName === 'Plain Tiles');
    assert.ok(plainRow);
    assert.equal(plainRow.trialDays, null);
    assert.equal(plainRow.source, '');

    // Strict allowlist & bounds checks reject unknown keys, invalid trialDays, and malformed source
    const extraKey = await submitBusinessSignup(db, {
      gmail: 'attacker@gmail.com',
      mobile: '01911223344',
      businessName: 'Rogue Shop',
      businessCategory: 'Hardware & Sanitary',
      status: 'APPROVED',
    });
    assert.equal(extraKey.status, 'invalid');

    const badTrial = await submitBusinessSignup(db, {
      gmail: 'badtrial@gmail.com',
      mobile: '01911223345',
      businessName: 'Bad Trial Shop',
      businessCategory: 'Hardware & Sanitary',
      trialDays: 999,
    });
    assert.equal(badTrial.status, 'invalid');

    const badSource = await submitBusinessSignup(db, {
      gmail: 'badsource@gmail.com',
      mobile: '01911223346',
      businessName: 'Bad Source Shop',
      businessCategory: 'Hardware & Sanitary',
      source: '../inject',
    });
    assert.equal(badSource.status, 'invalid');
  } finally {
    sqlite.close();
  }

  // 2. Zero-downtime check: Control DB without pre-applied 0018 handles list & lazy funnel metadata creation
  const legacy = await openFunnelControlDb(false);
  try {
    const emptyList = await listBusinessSignups(legacy.db, legacy.adminToken, { statusFilter: 'PENDING' });
    assert.equal(emptyList.status, 'ok');
    assert.equal(emptyList.signups.length, 0);

    const created = await submitBusinessSignup(legacy.db, {
      gmail: 'zerodowntime@gmail.com',
      mobile: '01611223344',
      businessName: 'Zero Downtime Hardware',
      businessCategory: 'Tiles & Ceramics',
      trialDays: 15,
      source: 'interactive-demo',
    });
    assert.equal(created.status, 'created');

    const afterList = await listBusinessSignups(legacy.db, legacy.adminToken, { statusFilter: 'PENDING' });
    assert.equal(afterList.signups.length, 1);
    assert.equal(afterList.signups[0].trialDays, 15);
    assert.equal(afterList.signups[0].source, 'interactive-demo');
  } finally {
    legacy.sqlite.close();
  }
});

test('Task 2 Demo-to-Trial Funnel: /signup forwards trialDays & source, owner-auth & /signup link to live demo, and Admin UI renders trial/demo badges', async () => {
  // 1. /signup HTML wires prefill data attributes, payload forwarding, and Try Live Demo link
  const signupHtml = renderPublicSignupHtml({
    prefill: new URLSearchParams('category=tiles&trial=15d&source=interactive-demo'),
  });
  assert.match(signupHtml, /data-trial-days="15"/);
  assert.match(signupHtml, /data-signup-source="interactive-demo"/);
  assert.match(signupHtml, /payload\.trialDays = trialAttr/);
  assert.match(signupHtml, /payload\.source = srcAttr/);
  assert.match(signupHtml, /id="try-live-demo"[^>]*href="https:\/\/demo\.myhisabiq\.com"/);
  assert.doesNotMatch(signupHtml, /workers\.dev/);

  // 2. Owner sign-in page exposes Try Live Demo link without breaking security invariants
  const ownerAuthHtml = readFileSync(new URL('../frontend/owner-auth/index.html', import.meta.url), 'utf8');
  const ownerAuthCss = readFileSync(new URL('../frontend/owner-auth/owner-auth.css', import.meta.url), 'utf8');
  assert.match(ownerAuthHtml, /id="try-live-demo"[^>]*href="https:\/\/demo\.myhisabiq\.com"/);
  assert.match(ownerAuthCss, /\.demo-link\s*\{/);

  // 3. Admin Control Center SPA InboxPage & magic-saas LiveApprovalQueueCard render trial & demo badges
  const adminInboxTsx = readFileSync(
    new URL('../frontend/hisabiq-ui/src/admin-control/pages/InboxPage.tsx', import.meta.url),
    'utf8',
  );
  assert.match(adminInboxTsx, /-Day Free Trial/);
  assert.match(adminInboxTsx, /From Demo/);

  const queueCardTsx = readFileSync(
    new URL('../frontend/hisabiq-ui/src/magic-saas/pages/saas/home/LiveApprovalQueueCard.tsx', import.meta.url),
    'utf8',
  );
  assert.match(queueCardTsx, /-Day Free Trial/);
  assert.match(queueCardTsx, /From Demo/);

  // 4. Live Owner Worker HTTP E2E: POST /api/owner/signup with OTP + trialDays + source persists metadata
  const { sqlite, db: controlDb, adminToken } = await openFunnelControlDb(true);
  try {
    const issued = await issueEmailOtp(controlDb, {
      gmail: 'funnel.worker@gmail.com',
      purpose: 'signup',
    });
    assert.equal(issued.ok, true);

    const env = {
      CONTROL_DB: controlDb,
      OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
      PLATFORM_AUTH_ORIGIN: 'https://admin.example.test',
      PLATFORM_OWNER_CLIENT_ID: '123456-owner.apps.googleusercontent.com',
      OWNER_INGRESS: { limit: async () => ({ success: true }) },
      OWNER_LOGIN_ENABLED: 'true',
      OWNER_PUBLIC_SIGNUP_ENABLED: 'true',
      EMAIL_PROVIDER: 'disabled',
    };

    const res = await ownerWorker.fetch(
      new Request(`${OWNER_ORIGIN}/api/owner/signup`, {
        method: 'POST',
        headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          businessName: 'Funnel Tiles House',
          businessCategory: 'Tiles & Ceramics',
          mobile: '01755667788',
          gmail: 'funnel.worker@gmail.com',
          trialDays: 15,
          source: 'interactive-demo',
          otpChallengeToken: issued.challengeToken,
          otpCode: issued.otpCode,
        }),
      }),
      env,
    );
    assert.equal(res.status, 201);

    const listed = await listBusinessSignups(controlDb, adminToken, { statusFilter: 'PENDING' });
    assert.equal(listed.signups.length, 1);
    assert.equal(listed.signups[0].businessName, 'Funnel Tiles House');
    assert.equal(listed.signups[0].trialDays, 15);
    assert.equal(listed.signups[0].source, 'interactive-demo');
  } finally {
    sqlite.close();
  }
});
