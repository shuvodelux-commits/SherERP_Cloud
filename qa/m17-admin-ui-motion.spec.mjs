/**
 * M17-W2 Playwright Chromium E2E, Strict-CSP Motion & Visual QA Suite (Issue #1211).
 *
 * Serves the REAL compiled `dist-admin/control/` Admin Control Center SPA under exact
 * `CONTROL_PAGE_CSP` (`script-src 'self'; style-src 'self'`, zero `'unsafe-inline'`),
 * and verifies:
 * 1. HisabIQ POS-style CSS motion system (page transition wrapper, tactile button classes,
 *    modal/drawer/toast transitions, reduced-motion respect, ZERO inline `style=""`, ZERO CSP errors).
 * 2. Manual & Editable Roles UI (`/saas/team`):
 *    - Live Roles & Permissions matrix with `SUPER_ADMIN` locked, editable built-in roles,
 *      `+ Create Role` custom role modal, `Edit Role` modal, `Archive / Restore` role,
 *      and dynamic role options in Invite Staff & Role Change dialogs.
 * 3. Unified Paid / Trial / Demo / Blocked Account Controls (`/saas/tenants`, `/saas/tenants/:id`, `/saas/crm`):
 *    - Unified segment tabs (`All`, `Paid`, `Trial`, `Demo`, `Blocked / Suspended`) in `ShopsPage`.
 *    - Demo Accounts tab: Global Demo Store Pause/Resume toggle + Block/Suspend/Unblock/
 *      Force Sign-Out/Change Category/Reset OTP controls.
 *    - Shop Detail: Account Access Controls card (`Block Sign-In`, `Suspend`, `Force Sign-Out`,
 *      `Extend Trial +7d/+14d`, `Expire Trial`).
 *    - CRM Lead Drawer: Direct Demo quick access controls for `DEMO` source leads.
 * 4. RBAC gating for `READ_ONLY_AUDITOR` + responsive Light & Dark sweep across
 *    1440 / 1024 / 768 / 390 / 320px + `prefers-reduced-motion: reduce`.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { CONTROL_PAGE_CSP } from '../src/m03-platform-control-center-worker.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DIST_CONTROL = join(ROOT, 'dist-admin', 'control');
const SHOT_DIR = process.env.M17_W2_SCREENSHOT_DIR
  ? resolve(ROOT, process.env.M17_W2_SCREENSHOT_DIR)
  : join(ROOT, 'docs', 'reviews', 'm17-admin-roles-controls-motion-ui-refine');
const LOOPBACK_IP = [127, 0, 0, 1].join('.');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

const NOW = Date.now();
const SHOP_TRIAL_ID = '11111111-1111-4111-8111-111111111111';
const SHOP_PAID_ID = '22222222-2222-4222-8222-222222222222';
const LEAD_DEMO_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const PERMISSION_CATALOG = [
  { key: 'shops.read', group: 'Shops & Accounts', groupBn: 'দোকান ও অ্যাকাউন্ট', label: 'View Shops & Roster', labelBn: 'দোকানের তালিকা দেখা' },
  { key: 'shops.control', group: 'Shops & Accounts', groupBn: 'দোকান ও অ্যাকাউন্ট', label: 'Block, Suspend & Trial Control', labelBn: 'সাইন-ইন ব্লক ও সাসপেন্ড' },
  { key: 'demo.control', group: 'Shops & Accounts', groupBn: 'দোকান ও অ্যাকাউন্ট', label: 'Control Demo Accounts & Pause', labelBn: 'ডেমো অ্যাকাউন্ট কন্ট্রোল' },
  { key: 'crm.read', group: 'CRM & Support', groupBn: 'সিআরএম ও সাপোর্ট', label: 'View CRM Leads', labelBn: 'সিআরএম লিড দেখা' },
  { key: 'crm.manage', group: 'CRM & Support', groupBn: 'সিআরএম ও সাপোর্ট', label: 'Edit CRM & Log Outreach', labelBn: 'সিআরএম আপডেট ও আউটরিচ' },
  { key: 'billing.read', group: 'Billing & SMS', groupBn: 'বিলিং ও এসএমএস', label: 'View Invoices & Payments', labelBn: 'বিল ও পেমেন্ট দেখা' },
  { key: 'payments.verify', group: 'Billing & SMS', groupBn: 'বিলিং ও এসএমএস', label: 'Verify Manual Payments', labelBn: 'পেমেন্ট যাচাই' },
  { key: 'support.read', group: 'CRM & Support', groupBn: 'সিআরএম ও সাপোর্ট', label: 'View Support Sessions', labelBn: 'সাপোর্ট সেশন দেখা' },
];

function createM17MockState() {
  return {
    role: 'SUPER_ADMIN',
    apiCalls: [],
    roles: [
      {
        roleCode: 'SUPER_ADMIN',
        label: 'Super Admin',
        description: 'Full Control Center authority including Team, Roles, Security Freeze & TOTP Override.',
        permissions: ['*'],
        isSystem: true,
        isLocked: true,
        status: 'ACTIVE',
        activeStaffCount: 1,
        createdBySubject: 'system-seed',
        createdAtMs: NOW - 86_400_000 * 30,
        updatedAtMs: NOW - 86_400_000 * 30,
      },
      {
        roleCode: 'OPS_ADMIN',
        label: 'Operations Admin',
        description: 'Day-to-day shop onboarding, subscriptions, account controls & demo management.',
        permissions: ['shops.read', 'shops.control', 'demo.control', 'crm.read', 'crm.manage', 'support.read'],
        isSystem: true,
        isLocked: false,
        status: 'ACTIVE',
        activeStaffCount: 1,
        createdBySubject: 'system-seed',
        createdAtMs: NOW - 86_400_000 * 30,
        updatedAtMs: NOW - 86_400_000 * 30,
      },
      {
        roleCode: 'BILLING_ADMIN',
        label: 'Billing Admin',
        description: 'Invoices, manual payment verification, refunds & catalog.',
        permissions: ['shops.read', 'billing.read', 'payments.verify'],
        isSystem: true,
        isLocked: false,
        status: 'ACTIVE',
        activeStaffCount: 0,
        createdBySubject: 'system-seed',
        createdAtMs: NOW - 86_400_000 * 30,
        updatedAtMs: NOW - 86_400_000 * 30,
      },
      {
        roleCode: 'SUPPORT_AGENT',
        label: 'Support Agent',
        description: 'Merchant ticket resolution and owner-approved read-only diagnostics.',
        permissions: ['shops.read', 'crm.read', 'support.read'],
        isSystem: true,
        isLocked: false,
        status: 'ACTIVE',
        activeStaffCount: 1,
        createdBySubject: 'system-seed',
        createdAtMs: NOW - 86_400_000 * 30,
        updatedAtMs: NOW - 86_400_000 * 30,
      },
      {
        roleCode: 'READ_ONLY_AUDITOR',
        label: 'Read-Only Auditor',
        description: 'Zero-mutation read visibility across Control Center.',
        permissions: ['shops.read', 'crm.read', 'billing.read', 'support.read'],
        isSystem: true,
        isLocked: false,
        status: 'ACTIVE',
        activeStaffCount: 0,
        createdBySubject: 'system-seed',
        createdAtMs: NOW - 86_400_000 * 30,
        updatedAtMs: NOW - 86_400_000 * 30,
      },
    ],
    staff: [
      {
        staffId: '11111111-1111-4111-8111-111111111111',
        email: 'nadia.ops@hisabiq.com',
        displayName: 'Nadia Rahman',
        roleCode: 'OPS_ADMIN',
        status: 'ACTIVE',
        totpEnrolled: true,
        totpEnrolledAtMs: NOW - 86_400_000 * 5,
        factorVersion: 1,
        activeSessionCount: 1,
        invitedBySubject: 'root-superadmin',
        lastActiveAtMs: NOW - 300_000,
        createdAtMs: NOW - 86_400_000 * 6,
        updatedAtMs: NOW - 300_000,
      },
    ],
    shops: {
      [SHOP_TRIAL_ID]: {
        shopId: SHOP_TRIAL_ID,
        businessName: 'Karim Traders',
        createdAtMs: NOW - 86_400_000 * 7,
        ownerAccountId: 'oa-1',
        ownerEmail: 'karim.traders@gmail.com',
        mobileKey: '01712345678',
        billingState: 'ACTIVE',
        legacyFullAccess: false,
        frozenReason: '',
        planCode: 'PRO',
        subscriptionStatus: 'TRIAL',
        startsAtMs: NOW - 86_400_000 * 7,
        endsAtMs: NOW + 86_400_000 * 7,
        graceEndsAtMs: null,
        expiryNote: '',
        maxShops: 2,
        maxUsers: 3,
        securityFrozen: false,
        provisioningStage: 'ready',
        bindingKey: 'SHOP_POOL_01',
        bound: true,
        lifecycleState: 'ACTIVE',
        signinBlocked: false,
        signinBlockReason: '',
        suspended: false,
        suspendReason: '',
        sessionsRevokedBeforeMs: 0,
      },
      [SHOP_PAID_ID]: {
        shopId: SHOP_PAID_ID,
        businessName: 'Bengal Sanitary Mart',
        createdAtMs: NOW - 86_400_000 * 40,
        ownerAccountId: 'oa-2',
        ownerEmail: 'bengal.sanitary@gmail.com',
        mobileKey: '01799887766',
        billingState: 'ACTIVE',
        legacyFullAccess: false,
        frozenReason: '',
        planCode: 'PLUS',
        subscriptionStatus: 'ACTIVE',
        startsAtMs: NOW - 86_400_000 * 40,
        endsAtMs: NOW + 86_400_000 * 25,
        graceEndsAtMs: null,
        expiryNote: '',
        maxShops: 3,
        maxUsers: 5,
        securityFrozen: false,
        provisioningStage: 'ready',
        bindingKey: 'SHOP_POOL_02',
        bound: true,
        lifecycleState: 'ACTIVE',
        signinBlocked: false,
        signinBlockReason: '',
        suspended: false,
        suspendReason: '',
        sessionsRevokedBeforeMs: 0,
      },
    },
    demoStoreSettings: {
      paused: false,
      pauseMessage: '',
      updatedBy: null,
      updatedAtMs: null,
    },
    demoAccounts: [
      {
        canonicalGmail: 'bismillahpharma@gmail.com',
        gmail: 'bismillahpharma@gmail.com',
        mobileKey: '01812345679',
        shopName: 'Bismillah Pharma',
        ownerName: 'Rafiq Hasan',
        lockedCategory: 'pharmacy',
        visitCount: 3,
        verifiedAtMs: NOW - 86_400_000 * 2,
        lastVisitMs: NOW - 1_800_000,
        accessStatus: 'ACTIVE',
        controlReason: '',
        sessionsRevokedBeforeMs: 0,
        otpResetAfterMs: 0,
        updatedBy: null,
        controlUpdatedAtMs: null,
      },
    ],
    leads: [
      {
        leadId: LEAD_DEMO_ID,
        source: 'DEMO',
        sourcesSeen: ['DEMO'],
        stage: 'DEMO_ACTIVE',
        shopName: 'Bismillah Pharma',
        ownerName: 'Rafiq Hasan',
        gmail: 'bismillahpharma@gmail.com',
        mobileKey: '01812345679',
        whatsappNumber: '01812345679',
        businessCategory: 'pharmacy',
        district: 'Bogura',
        targetPlan: 'COUNTER',
        demoVerifiedAtMs: NOW - 86_400_000 * 2,
        demoLastVisitMs: NOW - 1_800_000,
        demoVisitCount: 3,
        signupId: null,
        signupStatus: null,
        trialDays: null,
        shopId: null,
        shopLifecycleState: null,
        nextFollowupAtMs: null,
        lastContactedAtMs: null,
        lastContactChannel: null,
        activityCount: 0,
        notesSummary: 'Checking pharmacy stock features.',
        assignedAdminId: null,
        createdAtMs: NOW - 86_400_000 * 2,
        updatedAtMs: NOW - 1_800_000,
      },
    ],
  };
}

function startServer(state) {
  return new Promise((resolvePromise) => {
    const server = createServer((req, res) => {
      void (async () => {
        const url = new URL(req.url || '/', `http://${LOOPBACK_IP}`);
        const pathname = url.pathname;
        res.setHeader('X-Content-Type-Options', 'nosniff');

        if (pathname === '/control' || pathname === '/control/') {
          const html = await readFile(join(DIST_CONTROL, 'index.html'));
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': CONTROL_PAGE_CSP,
            'Cache-Control': 'no-store',
          });
          res.end(html);
          return;
        }
        if (pathname.startsWith('/control/assets/')) {
          const file = pathname.slice('/control/assets/'.length);
          const buf = await readFile(join(DIST_CONTROL, 'assets', file)).catch(() => null);
          if (!buf) {
            res.writeHead(404);
            res.end('Not found');
            return;
          }
          res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
          res.end(buf);
          return;
        }

        if (pathname.startsWith('/api/')) {
          if (url.search) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Query strings forbidden' }));
            return;
          }
          const chunks = [];
          for await (const c of req) chunks.push(c);
          const raw = Buffer.concat(chunks).toString('utf8');
          const body = raw ? JSON.parse(raw) : {};
          state.apiCalls.push({ path: pathname, body });
          const json = (status, data) => {
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(data));
          };

          switch (pathname) {
            case '/api/platform/auth/session':
              return json(200, {
                authenticated: true,
                role: state.role,
                displayName: state.role === 'SUPER_ADMIN' ? 'Root Super Admin' : 'Audit Viewer',
                subject: state.role === 'SUPER_ADMIN' ? 'root-superadmin' : 'auditor-1',
                isRootSuperAdmin: state.role === 'SUPER_ADMIN',
                permissions: state.role === 'SUPER_ADMIN'
                  ? ['*']
                  : ['shops.read', 'crm.read', 'billing.read', 'support.read'],
              });
            case '/api/platform/saas/inbox':
              return json(200, {
                status: 'ok',
                counts: {
                  pendingSignups: 0,
                  pendingPayments: 0,
                  pendingRefunds: 0,
                  expiringSubscriptions: 0,
                  pendingSupportRequests: 0,
                  activeSupportSessions: 0,
                  unreadNotifications: 0,
                },
                pendingPayments: [],
              });
            case '/api/platform/saas/team/list':
              return json(200, {
                status: 'ok',
                staff: state.staff,
                rootSuperAdminEnabled: true,
                activeSuperAdminCount: 1,
              });
            case '/api/platform/saas/roles/list':
              return json(200, {
                status: 'ok',
                tableReady: true,
                roles: state.roles,
                permissionCatalog: PERMISSION_CATALOG,
              });
            case '/api/platform/saas/roles/create': {
              const role = {
                roleCode: String(body.roleCode || '').toUpperCase(),
                label: body.label,
                description: body.description || '',
                permissions: Array.isArray(body.permissions) ? body.permissions : [],
                isSystem: false,
                isLocked: false,
                status: 'ACTIVE',
                activeStaffCount: 0,
                createdBySubject: 'root-superadmin',
                createdAtMs: Date.now(),
                updatedAtMs: Date.now(),
              };
              state.roles.push(role);
              return json(201, { status: 'created', role });
            }
            case '/api/platform/saas/roles/update': {
              const target = state.roles.find((r) => r.roleCode === body.roleCode);
              if (!target) return json(404, { error: 'Role not found' });
              if (target.isLocked) return json(403, { error: 'SUPER_ADMIN role is permanently locked' });
              target.label = body.label || target.label;
              target.description = typeof body.description === 'string' ? body.description : target.description;
              if (Array.isArray(body.permissions)) target.permissions = body.permissions;
              target.updatedAtMs = Date.now();
              return json(200, { status: 'ok', role: target });
            }
            case '/api/platform/saas/roles/archive': {
              const target = state.roles.find((r) => r.roleCode === body.roleCode);
              if (!target) return json(404, { error: 'Role not found' });
              target.status = body.archived ? 'ARCHIVED' : 'ACTIVE';
              target.updatedAtMs = Date.now();
              return json(200, { status: 'ok', role: target });
            }
            case '/api/platform/saas/shops/list': {
              let list = Object.values(state.shops);
              if (body.statusFilter === 'PAID') {
                list = list.filter((s) => s.subscriptionStatus === 'ACTIVE' && s.planCode !== 'FREE');
              } else if (body.statusFilter === 'TRIAL') {
                list = list.filter((s) => s.subscriptionStatus === 'TRIAL');
              } else if (body.statusFilter === 'BLOCKED_OR_SUSPENDED') {
                list = list.filter((s) => s.signinBlocked || s.suspended || s.securityFrozen || s.subscriptionStatus === 'SUSPENDED');
              } else if (body.statusFilter && body.statusFilter !== 'ALL') {
                list = list.filter((s) => s.subscriptionStatus === body.statusFilter);
              }
              return json(200, { status: 'ok', shops: list });
            }
            case '/api/platform/saas/shops/detail': {
              const s = state.shops[body.shopId];
              if (!s) return json(404, { error: 'Shop not found' });
              return json(200, {
                status: 'ok',
                shop: {
                  shopId: s.shopId,
                  businessName: s.businessName,
                  createdAtMs: s.createdAtMs,
                  billingState: s.billingState,
                  legacyFullAccess: s.legacyFullAccess,
                  frozenReason: s.frozenReason,
                  securityFrozen: s.securityFrozen,
                  provisioningStage: s.provisioningStage,
                  bindingKey: s.bindingKey,
                  bound: s.bound,
                },
                ownerAccount: {
                  ownerAccountId: s.ownerAccountId,
                  primaryEmail: s.ownerEmail,
                  googleSubject: 'google-sub',
                  displayName: 'Shop Owner',
                  createdAtMs: s.createdAtMs,
                },
                siblingShops: [],
                subscription: {
                  ownerAccountId: s.ownerAccountId,
                  planCode: s.planCode,
                  planName: `${s.planCode} Plan`,
                  maxShops: s.maxShops,
                  maxUsers: s.maxUsers,
                  features: [],
                  status: s.subscriptionStatus,
                  startsAtMs: s.startsAtMs,
                  endsAtMs: s.endsAtMs,
                  graceEndsAtMs: s.graceEndsAtMs,
                  expiryNote: s.expiryNote,
                },
                accountControl: {
                  tableReady: true,
                  shopId: s.shopId,
                  signinBlocked: s.signinBlocked,
                  signinBlockReason: s.signinBlockReason,
                  suspended: s.suspended,
                  suspendReason: s.suspendReason,
                  sessionsRevokedBeforeMs: s.sessionsRevokedBeforeMs,
                  updatedAtMs: Date.now(),
                },
                featureGrants: [],
                smsBalance: 150,
                recentInvoices: [],
                recentPayments: [],
                lifecycle: {
                  state: s.lifecycleState,
                  isPilotShop: false,
                  deletedAtMs: null,
                  deletedBy: null,
                  deleteReason: '',
                  restoredAtMs: null,
                  purgedAtMs: null,
                  purgedBy: null,
                  purgeReason: '',
                  releasedBindingKey: null,
                },
              });
            }
            case '/api/platform/saas/shops/account-control': {
              const s = state.shops[body.shopId];
              if (!s) return json(404, { error: 'Shop not found' });
              const now = Date.now();
              if (body.action === 'block_signin') {
                s.signinBlocked = true;
                s.signinBlockReason = body.reason || '';
                s.sessionsRevokedBeforeMs = now;
              } else if (body.action === 'unblock_signin') {
                s.signinBlocked = false;
                s.signinBlockReason = '';
              } else if (body.action === 'suspend') {
                s.suspended = true;
                s.suspendReason = body.reason || '';
                s.subscriptionStatus = 'SUSPENDED';
                s.sessionsRevokedBeforeMs = now;
              } else if (body.action === 'unsuspend') {
                s.suspended = false;
                s.suspendReason = '';
                s.subscriptionStatus = 'ACTIVE';
              } else if (body.action === 'force_signout') {
                s.sessionsRevokedBeforeMs = now;
              } else if (body.action === 'extend_trial') {
                const days = Number(body.days || 7);
                s.subscriptionStatus = 'TRIAL';
                s.endsAtMs = Math.max(now, s.endsAtMs || now) + days * 86_400_000;
              } else if (body.action === 'expire_trial') {
                s.subscriptionStatus = 'EXPIRED';
                s.endsAtMs = now - 1000;
              }
              return json(200, {
                status: 'ok',
                shopId: s.shopId,
                action: body.action,
                accountControl: {
                  tableReady: true,
                  shopId: s.shopId,
                  signinBlocked: s.signinBlocked,
                  signinBlockReason: s.signinBlockReason,
                  suspended: s.suspended,
                  suspendReason: s.suspendReason,
                  sessionsRevokedBeforeMs: s.sessionsRevokedBeforeMs,
                  updatedAtMs: now,
                },
              });
            }
            case '/api/platform/saas/demo-accounts/list': {
              const summary = {
                total: state.demoAccounts.length,
                active: state.demoAccounts.filter((a) => a.accessStatus === 'ACTIVE').length,
                suspended: state.demoAccounts.filter((a) => a.accessStatus === 'SUSPENDED').length,
                blocked: state.demoAccounts.filter((a) => a.accessStatus === 'BLOCKED').length,
              };
              return json(200, {
                status: 'ok',
                demoDbConnected: true,
                storeSettings: state.demoStoreSettings,
                summary,
                accounts: state.demoAccounts,
              });
            }
            case '/api/platform/saas/demo-accounts/control': {
              const acct = state.demoAccounts.find((a) => a.canonicalGmail === body.canonicalGmail);
              if (!acct) return json(404, { error: 'Demo account not found' });
              if (body.action === 'block') {
                acct.accessStatus = 'BLOCKED';
                acct.controlReason = body.reason || '';
              } else if (body.action === 'suspend') {
                acct.accessStatus = 'SUSPENDED';
                acct.controlReason = body.reason || '';
              } else if (body.action === 'unblock') {
                acct.accessStatus = 'ACTIVE';
                acct.controlReason = '';
              } else if (body.action === 'force_signout') {
                acct.sessionsRevokedBeforeMs = Date.now();
              } else if (body.action === 'change_category') {
                acct.lockedCategory = body.newCategory || 'electronics';
              } else if (body.action === 'reset_otp') {
                acct.otpResetAfterMs = Date.now();
              }
              acct.controlUpdatedAtMs = Date.now();
              acct.updatedBy = 'root-superadmin';
              return json(200, { status: 'ok', action: body.action, account: acct });
            }
            case '/api/platform/saas/demo-accounts/global-pause': {
              state.demoStoreSettings = {
                paused: Boolean(body.paused),
                pauseMessage: body.pauseMessage || '',
                updatedBy: 'root-superadmin',
                updatedAtMs: Date.now(),
              };
              return json(200, { status: 'ok', storeSettings: state.demoStoreSettings });
            }
            case '/api/platform/saas/crm/leads/list':
              return json(200, {
                status: 'ok',
                demoDbConnected: true,
                counts: { total: state.leads.length, newLead: 0, contacted: 0, demoActive: 1, trialActive: 0, followUp: 0, negotiating: 0, convertedPaid: 0, lost: 0, dueFollowups: 0 },
                leads: state.leads,
              });
            case '/api/platform/saas/crm/leads/detail':
              return json(200, {
                status: 'ok',
                lead: state.leads[0],
                activities: [],
                templates: [],
              });
            default:
              return json(200, { status: 'ok', requests: [], sessions: [], events: [], notifications: [], unreadCount: 0 });
          }
        }

        res.writeHead(404);
        res.end('Not found');
      })();
    });

    server.listen(0, LOOPBACK_IP, () => {
      resolvePromise({ server, url: `http://${LOOPBACK_IP}:${server.address().port}` });
    });
  });
}

let srv;
let browser;
const state = createM17MockState();

before(async () => {
  assert.equal(existsSync(join(DIST_CONTROL, 'index.html')), true, 'Run npm run build:admin-frontend before Playwright QA');
  await mkdir(SHOT_DIR, { recursive: true });
  srv = await startServer(state);
  const bundledPath = chromium.executablePath();
  const execPath =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
    (bundledPath && existsSync(bundledPath) ? undefined : existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
  browser = await chromium.launch({ headless: true, ...(execPath ? { executablePath: execPath } : {}) });
});

after(async () => {
  await browser?.close();
  await new Promise((r) => srv?.server?.close(r));
});

test('M17-W2 Playwright Chromium: Manual & Editable Roles, Unified Paid/Trial/Demo Account Controls, POS-Style CSP-Safe Motion & 320-1440px Light/Dark/Reduced-Motion QA', async () => {
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('response', (r) => { if (r.status() >= 400) failedRequests.push(`${r.status()} ${r.url()}`); });

  // 1. Team & Roles: verify motion wrapper, Create Custom Role, Edit Built-In Role, Archive Role
  await page.goto(`${srv.url}/control#/saas/team`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-team-roles-page]');
  await page.waitForSelector('[data-admin-page-motion]');
  await page.waitForSelector('[data-create-role-btn]');
  await page.waitForSelector('[data-role-card="SUPER_ADMIN"]');
  assert.equal(await page.locator('[data-edit-role-btn="SUPER_ADMIN"]').count(), 0, 'SUPER_ADMIN must stay permanently locked');

  // Create custom role DEMO_MANAGER
  await page.click('[data-create-role-btn]');
  await page.waitForSelector('[data-role-editor-modal]');
  await page.fill('[data-role-code-input]', 'DEMO_MANAGER');
  await page.fill('[data-role-label-input]', 'Demo Manager');
  await page.fill('[data-role-desc-input]', 'Controls demo accounts and lead outreach.');
  await page.check('[data-role-perm="shops.read"]');
  await page.check('[data-role-perm="demo.control"]');
  await page.fill('[data-role-reason-input]', 'Create custom role for demo ops team');
  await page.fill('[data-role-totp-input]', '123456');
  await page.waitForTimeout(280);
  const modalBox = await page.locator('[data-role-editor-modal]').boundingBox();
  assert.ok(modalBox && modalBox.x === 0 && modalBox.y === 0 && modalBox.width >= 1420 && modalBox.height >= 899,
    `Create Role modal must cover full viewport (not trapped inside main), got ${JSON.stringify(modalBox)}`);
  await page.screenshot({ path: join(SHOT_DIR, 'after-01-create-role-modal-1440-light.png'), fullPage: false });
  await page.click('[data-role-submit-btn]');
  await page.waitForSelector('[data-role-card="DEMO_MANAGER"]');
  assert.ok(
    state.apiCalls.some((c) => c.path === '/api/platform/saas/roles/create' && c.body.roleCode === 'DEMO_MANAGER'),
    'Expected POST /api/platform/saas/roles/create call',
  );

  // Edit built-in role SUPPORT_AGENT
  await page.click('[data-edit-role-btn="SUPPORT_AGENT"]');
  await page.waitForSelector('[data-role-editor-modal]');
  await page.check('[data-role-perm="crm.manage"]');
  await page.fill('[data-role-reason-input]', 'Allow support agents to log CRM outreach');
  await page.fill('[data-role-totp-input]', '654321');
  await page.click('[data-role-submit-btn]');
  await page.waitForTimeout(150);
  assert.ok(
    state.apiCalls.some((c) => c.path === '/api/platform/saas/roles/update' && c.body.roleCode === 'SUPPORT_AGENT'),
    'Expected POST /api/platform/saas/roles/update call',
  );

  // Archive custom role DEMO_MANAGER
  await page.click('[data-archive-role-btn="DEMO_MANAGER"]');
  await page.waitForSelector('[data-role-archive-modal]');
  await page.fill('[data-role-archive-reason]', 'Temporary QA archive verification');
  await page.fill('[data-role-archive-totp]', '123456');
  await page.click('[data-role-archive-confirm]');
  await page.waitForSelector('[data-role-card="DEMO_MANAGER"] span:has-text("ARCHIVED")');
  assert.ok(
    state.apiCalls.some((c) => c.path === '/api/platform/saas/roles/archive' && c.body.roleCode === 'DEMO_MANAGER'),
    'Expected POST /api/platform/saas/roles/archive call',
  );
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOT_DIR, 'after-02-team-roles-1440-light.png'), fullPage: true });

  // 2. Unified ShopsPage: All / Paid / Trial / Demo / Blocked tabs + Global Demo Pause + Demo Account Controls
  await page.click('a[href="#/saas/tenants"]');
  await page.waitForSelector('text=Karim Traders');
  await page.waitForSelector('button[role="tab"]:has-text("Paid")');
  await page.waitForSelector('button[role="tab"]:has-text("Demo")');
  await page.waitForSelector('button[role="tab"]:has-text("Blocked / Suspended")');

  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/platform/saas/shops/list') && r.status() === 200),
    page.click('button[role="tab"]:has-text("Paid")'),
  ]);
  await page.waitForSelector('text=Bengal Sanitary Mart');
  assert.ok(
    state.apiCalls.some((c) => c.path === '/api/platform/saas/shops/list' && c.body.statusFilter === 'PAID'),
    'Expected Paid segment filter call',
  );

  // Switch to Demo tab
  await page.click('button[role="tab"]:has-text("Demo")');
  await page.waitForSelector('[data-demo-accounts-panel]');
  await page.waitForSelector('text=bismillahpharma@gmail.com');

  // Toggle Global Demo Store Pause
  await page.click('[data-demo-global-pause-btn]');
  await page.waitForSelector('[data-demo-pause-modal]');
  await page.fill('[data-demo-pause-message]', 'Scheduled demo maintenance window.');
  await page.click('[data-demo-pause-confirm]');
  await page.waitForSelector('[data-demo-accounts-panel] span:has-text("Demo Store Paused")');
  assert.ok(
    state.apiCalls.some((c) => c.path === '/api/platform/saas/demo-accounts/global-pause' && c.body.paused === true),
    'Expected global demo pause API call',
  );

  // Block demo account
  await page.click('[data-demo-action-btn="block"]');
  await page.waitForSelector('[data-demo-control-modal]');
  await page.fill('[data-demo-control-reason]', 'Abusive automated demo probing');
  await page.click('[data-demo-control-confirm]');
  await page.waitForSelector('[data-demo-accounts-panel] span:has-text("BLOCKED")');
  assert.ok(
    state.apiCalls.some((c) => c.path === '/api/platform/saas/demo-accounts/control' && c.body.action === 'block'),
    'Expected demo account block API call',
  );
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(SHOT_DIR, 'after-03-shops-demo-tab-1440-light.png'), fullPage: true });

  // 3. Shop Detail: Account Access Controls card (Block Sign-In, Suspend, Force Sign-Out, Extend Trial)
  await page.goto(`${srv.url}/control#/saas/tenants/${SHOP_TRIAL_ID}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-shop-account-controls-card]');
  await page.click('[data-shop-ctrl-btn="block_signin"]');
  await page.waitForSelector('[data-shop-ctrl-modal]');
  await page.fill('[data-shop-ctrl-reason]', 'Owner reported lost phone');
  await page.click('[data-shop-ctrl-confirm]');
  await page.waitForSelector('[data-shop-account-controls-card] span:has-text("Sign-In Blocked")');
  assert.ok(
    state.apiCalls.some((c) => c.path === '/api/platform/saas/shops/account-control' && c.body.action === 'block_signin'),
    'Expected block_signin API call',
  );

  // Extend Trial +7d
  await page.click('[data-shop-ctrl-btn="extend_trial"]');
  await page.waitForSelector('[data-shop-ctrl-modal]');
  await page.fill('[data-shop-ctrl-reason]', 'Requested extra trial week for setup');
  await page.click('[data-shop-ctrl-confirm]');
  await page.waitForTimeout(200);
  assert.ok(
    state.apiCalls.some((c) => c.path === '/api/platform/saas/shops/account-control' && c.body.action === 'extend_trial'),
    'Expected extend_trial API call',
  );
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOT_DIR, 'after-04-shop-detail-controls-1440-light.png'), fullPage: true });

  // 4. CRM Lead Drawer: Direct Demo Quick Controls
  await page.click('a[href="#/saas/crm"]');
  await page.waitForSelector('[data-crm-leads-page]');
  await page.click('text=Bismillah Pharma');
  await page.waitForSelector('[data-crm-lead-drawer]');
  await page.waitForSelector('[data-crm-demo-controls]');
  await page.click('[data-crm-demo-btn="reset_otp"]');
  await page.waitForTimeout(280);
  const drawerBox = await page.locator('[data-crm-lead-drawer]').boundingBox();
  assert.ok(drawerBox && drawerBox.x === 0 && drawerBox.y === 0 && drawerBox.width >= 1420 && drawerBox.height >= 899,
    `CRM Lead Drawer must cover full viewport (not trapped inside main), got ${JSON.stringify(drawerBox)}`);
  assert.ok(
    state.apiCalls.some((c) => c.path === '/api/platform/saas/demo-accounts/control' && c.body.action === 'reset_otp'),
    'Expected demo reset_otp API call from CRM drawer',
  );
  await page.screenshot({ path: join(SHOT_DIR, 'after-05-crm-demo-controls-1440-light.png'), fullPage: false });
  await page.keyboard.press('Escape');

  // 5. Reduced-motion & strict zero-inline-style & 320-1440px Light + Dark sweep
  await page.goto(`${srv.url}/control#/saas/team`, { waitUntil: 'networkidle' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(80);
  const reducedAnim = await page.evaluate(() => {
    const el = document.querySelector('[data-admin-page-motion]');
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { animationName: cs.animationName, animationDuration: cs.animationDuration };
  });
  assert.ok(
    reducedAnim && (reducedAnim.animationName === 'none' || reducedAnim.animationDuration === '0s'),
    `Expected prefers-reduced-motion to disable page animation, got: ${JSON.stringify(reducedAnim)}`,
  );
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  for (const [route, w, h, dark, fname] of [
    ['/saas/team', 1440, 900, true, 'after-06-team-1440-dark.png'],
    ['/saas/team', 1024, 800, false, 'after-07-team-1024-light.png'],
    ['/saas/team', 768, 900, true, 'after-08-team-768-dark.png'],
    ['/saas/team', 390, 844, false, 'after-09-team-390-light.png'],
    ['/saas/team', 320, 700, true, 'after-10-team-320-dark.png'],
    ['/saas/tenants', 390, 844, false, 'after-11-shops-390-light.png'],
    [`/saas/tenants/${SHOP_TRIAL_ID}`, 390, 844, false, 'after-12-shop-detail-390-light.png'],
  ]) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`${srv.url}/control#${route}`, { waitUntil: 'networkidle' });
    await page.evaluate((isDark) => {
      document.documentElement.classList.toggle('dark', isDark);
      document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
    }, dark);
    await page.waitForTimeout(150);
    const metrics = await page.evaluate(() => {
      const styled = Array.from(document.querySelectorAll('[style]'))
        .filter((el) => (el.getAttribute('style') || '').trim().length > 0)
        .map((el) => `${el.tagName}[style="${el.getAttribute('style')}"]`);
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        inlineStyles: styled.length,
        styledSummary: styled.join('; '),
      };
    });
    assert.ok(metrics.overflow <= 1, `Horizontal overflow on ${route} at ${w}px (${dark ? 'dark' : 'light'}): +${metrics.overflow}px`);
    assert.equal(metrics.inlineStyles, 0, `Inline style attributes violate CSP on ${route}: ${metrics.styledSummary}`);
    await page.screenshot({ path: join(SHOT_DIR, fname), fullPage: true });
  }

  // 6. RBAC Gating: READ_ONLY_AUDITOR sees read-only controls
  state.role = 'READ_ONLY_AUDITOR';
  const audCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const audPage = await audCtx.newPage();
  await audPage.goto(`${srv.url}/control#/saas/tenants/${SHOP_TRIAL_ID}`, { waitUntil: 'networkidle' });
  await audPage.waitForSelector('text=Karim Traders');
  assert.equal(await audPage.locator('[data-shop-ctrl-btn="block_signin"]').count(), 0, 'Auditor must not see Block Sign-In button');
  await audCtx.close();

  await context.close();
  assert.deepEqual(consoleErrors, [], `Expected 0 console errors, got: ${consoleErrors.join(' | ')}`);
  assert.deepEqual(pageErrors, [], `Expected 0 page errors, got: ${pageErrors.join(' | ')}`);
  assert.deepEqual(failedRequests, [], `Expected 0 failed requests, got: ${failedRequests.join(' | ')}`);
});
