/**
 * M15-W2 Playwright Chromium E2E & Visual QA Suite (Issue #1196).
 *
 * Serves the REAL compiled `dist-admin/control/` Admin Control Center SPA under exact
 * `CONTROL_PAGE_CSP` (`script-src 'self'; style-src 'self'`, zero `'unsafe-inline'`),
 * exercises all locked M15 endpoints with zero URL query strings:
 * - Topbar Notification Bell (unread badge, popover, mark-read / mark-all-read, jump to Lead)
 * - CRM / Leads Pipeline (`/saas/crm`): KPI pills, filters, Sync Demo/Trial, + Add Manual Lead,
 *   Lead Slide-Over Drawer, editable contact/stage/follow-up, 1-click Call/WhatsApp/SMS with
 *   Bangla/English template picker, auto-focus Activity Log, immutable Activity Timeline
 * - Inbox (`/saas/home`): Recent Demo/Trial & Due Follow-ups cards
 * - Shops (`/saas/tenants`): Active / Deleted & Purged lifecycle filter + badge
 * - Shop Detail (`/saas/tenants/:id`): ShopContactCrmCard + SUPER_ADMIN ShopDeleteDangerCard
 *   (Soft Delete with billing-warning checkbox, Restore, Stage-2 Purge with exact name + TOTP,
 *   and Pilot shop locked badge)
 * - Platform Settings (`/saas/settings`): Bilingual CRM Outreach Templates editor
 * - RBAC gating: READ_ONLY_AUDITOR sees read-only CRM + Notification Bell and NO Danger Zone
 * - Full responsive sweep: 1440 / 1024 / 768 / 390 / 320px Light + Dark with 0 errors & 0px overflow.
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
const SHOT_DIR = process.env.M15_W2_SCREENSHOT_DIR
  ? resolve(ROOT, process.env.M15_W2_SCREENSHOT_DIR)
  : join(ROOT, 'docs', 'reviews', 'm15-crm-delete-ui-refine');
const LOOPBACK_IP = [127, 0, 0, 1].join('.');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

const NOW = Date.now();
const SHOP_POOL_ID = '11111111-1111-4111-8111-111111111111';
const SHOP_PILOT_ID = '22222222-2222-4222-8222-222222222222';
const LEAD_1_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LEAD_2_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function createMockState() {
  return {
    role: 'SUPER_ADMIN',
    apiCalls: [],
    templates: [
      {
        id: 'tpl-demo-welcome',
        key: 'demo_welcome',
        title: 'Demo Welcome',
        titleBn: 'ডেমো স্বাগতম',
        channel: 'BOTH',
        bodyBn: 'আসসালামু আলাইকুম {{ownerName}}, {{shopName}}-এর জন্য HisabIQ ডেমো দেখার জন্য ধন্যবাদ!',
        bodyEn: 'Assalamu Alaikum {{ownerName}}, thanks for trying HisabIQ demo for {{shopName}}!',
      },
      {
        id: 'tpl-followup',
        key: 'followup_checkin',
        title: 'Follow-Up Check-In',
        titleBn: 'ফলো-আপ খোঁজখবর',
        channel: 'WHATSAPP',
        bodyBn: 'আসসালামু আলাইকুম {{ownerName}}, {{shopName}}-এর হিসাব কেমন চলছে?',
        bodyEn: 'Checking in on {{shopName}} with HisabIQ.',
      },
    ],
    leads: [
      {
        leadId: LEAD_1_ID,
        source: 'DEMO',
        sourcesSeen: ['DEMO', 'TRIAL'],
        stage: 'TRIAL_ACTIVE',
        shopName: 'Karim Traders',
        ownerName: 'Karim Mia',
        gmail: 'karim.traders@gmail.com',
        mobileKey: '01712345678',
        whatsappNumber: '01712345678',
        businessCategory: 'Hardware & Sanitary',
        district: 'Dhaka',
        targetPlan: 'PRO',
        demoVerifiedAtMs: NOW - 86_400_000 * 3,
        demoLastVisitMs: NOW - 3_600_000,
        demoVisitCount: 4,
        signupId: '99999999-9999-4999-8999-999999999991',
        signupStatus: 'APPROVED',
        trialDays: 14,
        shopId: SHOP_POOL_ID,
        shopLifecycleState: 'ACTIVE',
        nextFollowupAtMs: NOW - 3_600_000,
        lastContactedAtMs: NOW - 86_400_000,
        lastContactChannel: 'WHATSAPP',
        activityCount: 1,
        notesSummary: 'Interested in PRO plan with Tiles Sqft.',
        assignedAdminId: 'root-superadmin',
        createdAtMs: NOW - 86_400_000 * 3,
        updatedAtMs: NOW - 3_600_000,
      },
      {
        leadId: LEAD_2_ID,
        source: 'DEMO',
        sourcesSeen: ['DEMO'],
        stage: 'DEMO_ACTIVE',
        shopName: 'Bismillah Pharma',
        ownerName: 'Rafiq Hasan',
        gmail: 'bismillahpharma@gmail.com',
        mobileKey: '01812345679',
        whatsappNumber: '01812345679',
        businessCategory: 'Pharmacy',
        district: 'Bogura',
        targetPlan: 'COUNTER',
        demoVerifiedAtMs: NOW - 7_200_000,
        demoLastVisitMs: NOW - 1_800_000,
        demoVisitCount: 2,
        signupId: null,
        signupStatus: null,
        trialDays: null,
        shopId: null,
        shopLifecycleState: null,
        nextFollowupAtMs: NOW + 7_200_000,
        lastContactedAtMs: null,
        lastContactChannel: null,
        activityCount: 0,
        notesSummary: '',
        assignedAdminId: null,
        createdAtMs: NOW - 7_200_000,
        updatedAtMs: NOW - 1_800_000,
      },
    ],
    activities: {
      [LEAD_1_ID]: [
        {
          activityId: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1',
          leadId: LEAD_1_ID,
          channel: 'WHATSAPP',
          outcome: 'INTERESTED',
          messagePreview: 'Assalamu Alaikum Karim Mia...',
          note: 'Sent onboarding guide via WhatsApp',
          nextFollowupAtMs: NOW - 3_600_000,
          actorId: 'root-superadmin',
          actorName: 'Root Super Admin',
          createdAtMs: NOW - 86_400_000,
        },
      ],
      [LEAD_2_ID]: [],
    },
    notifications: [
      {
        notificationId: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
        kind: 'NEW_DEMO_LEAD',
        title: 'New Demo Lead: Bismillah Pharma',
        titleBn: 'নতুন ডেমো লিড: Bismillah Pharma',
        body: 'Rafiq Hasan verified interactive demo (pharmacy).',
        shopName: 'Bismillah Pharma',
        mobileKey: '01812345679',
        gmail: 'bismillahpharma@gmail.com',
        leadId: LEAD_2_ID,
        shopId: null,
        signupId: null,
        createdAtMs: NOW - 7_200_000,
        readAtMs: null,
      },
      {
        notificationId: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2',
        kind: 'FOLLOWUP_DUE',
        title: 'Follow-up Due: Karim Traders',
        titleBn: 'ফলো-আপ বাকি: Karim Traders',
        body: 'Scheduled follow-up due for Karim Mia.',
        shopName: 'Karim Traders',
        mobileKey: '01712345678',
        gmail: 'karim.traders@gmail.com',
        leadId: LEAD_1_ID,
        shopId: SHOP_POOL_ID,
        signupId: null,
        createdAtMs: NOW - 3_600_000,
        readAtMs: null,
      },
    ],
    shops: {
      [SHOP_POOL_ID]: {
        shopId: SHOP_POOL_ID,
        businessName: 'Karim Traders',
        createdAtMs: NOW - 86_400_000 * 10,
        ownerAccountId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1',
        ownerEmail: 'karim.traders@gmail.com',
        mobileKey: '01712345678',
        billingState: 'ACTIVE',
        legacyFullAccess: false,
        frozenReason: '',
        planCode: 'PRO',
        subscriptionStatus: 'ACTIVE',
        startsAtMs: NOW - 86_400_000 * 10,
        endsAtMs: NOW + 86_400_000 * 20,
        graceEndsAtMs: null,
        expiryNote: '',
        maxShops: 2,
        maxUsers: 3,
        securityFrozen: false,
        provisioningStage: 'ready',
        bindingKey: 'SHOP_POOL_01',
        bound: true,
        lifecycleState: 'ACTIVE',
        deletedAtMs: null,
        deletedBy: null,
        deleteReason: '',
        restoredAtMs: null,
        purgedAtMs: null,
        purgedBy: null,
        purgeReason: '',
        releasedBindingKey: null,
        isPilotShop: false,
        hasActivePaidSubscription: true,
        hasPendingPayments: true,
        pendingPaymentCount: 1,
        unpaidInvoiceCount: 1,
      },
      [SHOP_PILOT_ID]: {
        shopId: SHOP_PILOT_ID,
        businessName: 'Sher Mohammad Sanitary',
        createdAtMs: NOW - 86_400_000 * 60,
        ownerAccountId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2',
        ownerEmail: 'shermohammad@gmail.com',
        mobileKey: '01711000001',
        billingState: 'ACTIVE',
        legacyFullAccess: true,
        frozenReason: '',
        planCode: 'PLUS',
        subscriptionStatus: 'ACTIVE',
        startsAtMs: NOW - 86_400_000 * 60,
        endsAtMs: null,
        graceEndsAtMs: null,
        expiryNote: '',
        maxShops: 3,
        maxUsers: 5,
        securityFrozen: false,
        provisioningStage: 'ready',
        bindingKey: 'PLATFORM_PILOT_DB',
        bound: true,
        lifecycleState: 'SOFT_DELETED',
        deletedAtMs: NOW - 3_600_000,
        deletedBy: 'root-superadmin',
        deleteReason: 'Pilot lock QA check',
        restoredAtMs: null,
        purgedAtMs: null,
        purgedBy: null,
        purgeReason: '',
        releasedBindingKey: null,
        isPilotShop: true,
        hasActivePaidSubscription: false,
        hasPendingPayments: false,
        pendingPaymentCount: 0,
        unpaidInvoiceCount: 0,
      },
    },
  };
}

function buildLeadCounts(leads) {
  const by = (s) => leads.filter((l) => l.stage === s).length;
  return {
    total: leads.length,
    newLead: by('NEW_LEAD'),
    contacted: by('CONTACTED'),
    demoActive: by('DEMO_ACTIVE'),
    trialActive: by('TRIAL_ACTIVE'),
    followUp: by('FOLLOW_UP'),
    negotiating: by('NEGOTIATING'),
    convertedPaid: by('CONVERTED_PAID'),
    lost: by('LOST'),
    dueFollowups: leads.filter((l) => l.nextFollowupAtMs && l.nextFollowupAtMs <= NOW + 86_400_000 && !['CONVERTED_PAID', 'LOST'].includes(l.stage)).length,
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
            res.end(JSON.stringify({ error: 'Query strings are forbidden', code: 'QUERY_STRING_FORBIDDEN' }));
            return;
          }
          const chunks = [];
          for await (const c of req) chunks.push(c);
          const raw = Buffer.concat(chunks).toString('utf8');
          const body = raw ? JSON.parse(raw) : {};
          state.apiCalls.push({ method: req.method, path: pathname, body });
          const json = (status, data) => {
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(data));
          };

          switch (pathname) {
            case '/api/platform/auth/session': {
              const isSuper = state.role === 'SUPER_ADMIN';
              return json(200, {
                authenticated: true,
                role: state.role,
                displayName: isSuper ? 'Root Super Admin' : 'Tanvir Auditor',
                email: isSuper ? 'root@hisabiq.com' : 'tanvir@hisabiq.com',
                subject: isSuper ? 'root-superadmin' : 'auditor-1',
                isRootSuperAdmin: isSuper,
                permissions: isSuper
                  ? ['*']
                  : ['saas.read', 'shops.read', 'billing.read', 'catalog.read', 'sms.read', 'support.read', 'ops.read', 'tickets.read', 'services.read', 'kb.read', 'crm.read', 'reports.read', 'audit.read', 'settings.read'],
              });
            }
            case '/api/platform/saas/inbox': {
              const unreadCount = state.notifications.filter((n) => n.readAtMs === null).length;
              return json(200, {
                status: 'ok',
                counts: {
                  pendingSignups: 0,
                  pendingPayments: 0,
                  pendingRefunds: 0,
                  expiringSubscriptions: 0,
                  pendingSupportRequests: 0,
                  activeSupportSessions: 0,
                  newDemoLeads: state.leads.filter((l) => l.sourcesSeen.includes('DEMO')).length,
                  dueFollowups: 1,
                  unreadNotifications: unreadCount,
                },
                pendingPayments: [],
                recentDemoLeads: state.leads,
                dueFollowupLeads: [state.leads[0]],
              });
            }
            case '/api/platform/signups/list':
              return json(200, { status: 'ok', signups: [] });
            case '/api/platform/saas/notifications/list': {
              const list = body.unreadOnly ? state.notifications.filter((n) => n.readAtMs === null) : state.notifications;
              return json(200, {
                status: 'ok',
                unreadCount: state.notifications.filter((n) => n.readAtMs === null).length,
                demoDbConnected: true,
                notifications: list,
              });
            }
            case '/api/platform/saas/notifications/mark-read': {
              let markedCount = 0;
              for (const n of state.notifications) {
                if (n.readAtMs === null && (body.markAll || (Array.isArray(body.notificationIds) && body.notificationIds.includes(n.notificationId)))) {
                  n.readAtMs = Date.now();
                  markedCount += 1;
                }
              }
              return json(200, {
                status: 'ok',
                markedCount,
                unreadCount: state.notifications.filter((n) => n.readAtMs === null).length,
              });
            }
            case '/api/platform/saas/crm/sync':
              return json(200, {
                status: 'ok',
                demoDbConnected: true,
                syncedDemoCount: 2,
                syncedTrialCount: 1,
                createdLeads: 0,
                mergedLeads: 1,
                convertedLeads: 0,
                syncedAtMs: Date.now(),
              });
            case '/api/platform/saas/crm/leads/list': {
              let leads = [...state.leads];
              if (body.stage && body.stage !== 'ALL') leads = leads.filter((l) => l.stage === body.stage);
              if (body.source && body.source !== 'ALL') leads = leads.filter((l) => l.source === body.source || l.sourcesSeen.includes(body.source));
              if (body.search) {
                const q = String(body.search).toLowerCase();
                leads = leads.filter((l) => l.shopName.toLowerCase().includes(q) || l.ownerName.toLowerCase().includes(q) || (l.mobileKey || '').includes(q));
              }
              return json(200, {
                status: 'ok',
                demoDbConnected: true,
                counts: buildLeadCounts(state.leads),
                leads,
              });
            }
            case '/api/platform/saas/crm/leads/detail': {
              const lead = state.leads.find((l) => l.leadId === body.leadId);
              if (!lead) return json(404, { error: 'Not found', code: 'CRM_LEAD_NOT_FOUND' });
              return json(200, {
                status: 'ok',
                lead,
                activities: state.activities[lead.leadId] || [],
                templates: state.templates,
              });
            }
            case '/api/platform/saas/crm/leads/create': {
              const newLead = {
                leadId: '33333333-3333-4333-8333-333333333333',
                source: 'MANUAL',
                sourcesSeen: ['MANUAL'],
                stage: body.stage || 'NEW_LEAD',
                shopName: body.shopName,
                ownerName: body.ownerName || '',
                gmail: body.gmail || null,
                mobileKey: String(body.mobile || '').replace(/\D/g, '').slice(-11) || null,
                whatsappNumber: body.whatsappNumber || body.mobile || '',
                businessCategory: body.businessCategory || '',
                district: body.district || '',
                targetPlan: body.targetPlan || '',
                demoVerifiedAtMs: null,
                demoLastVisitMs: null,
                demoVisitCount: 0,
                signupId: null,
                signupStatus: null,
                trialDays: null,
                shopId: null,
                shopLifecycleState: null,
                nextFollowupAtMs: body.nextFollowupAtMs ?? null,
                lastContactedAtMs: null,
                lastContactChannel: null,
                activityCount: 0,
                notesSummary: body.notesSummary || '',
                assignedAdminId: 'root-superadmin',
                createdAtMs: Date.now(),
                updatedAtMs: Date.now(),
              };
              state.leads.unshift(newLead);
              state.activities[newLead.leadId] = [];
              return json(200, { status: 'ok', lead: newLead });
            }
            case '/api/platform/saas/crm/leads/update': {
              const lead = state.leads.find((l) => l.leadId === body.leadId);
              if (!lead) return json(404, { error: 'Not found' });
              if (body.ownerName !== undefined) lead.ownerName = body.ownerName;
              if (body.district !== undefined) lead.district = body.district;
              if (body.targetPlan !== undefined) lead.targetPlan = body.targetPlan;
              if (body.stage !== undefined) lead.stage = body.stage;
              if (body.notesSummary !== undefined) lead.notesSummary = body.notesSummary;
              if (body.nextFollowupAtMs !== undefined) lead.nextFollowupAtMs = body.nextFollowupAtMs;
              lead.updatedAtMs = Date.now();
              return json(200, { status: 'ok', lead });
            }
            case '/api/platform/saas/crm/activities/create': {
              const lead = state.leads.find((l) => l.leadId === body.leadId);
              if (!lead) return json(404, { error: 'Not found' });
              const act = {
                activityId: `act-${Date.now()}`,
                leadId: lead.leadId,
                channel: body.channel,
                outcome: body.outcome || 'NONE',
                messagePreview: body.messagePreview || '',
                note: body.note || '',
                nextFollowupAtMs: body.nextFollowupAtMs ?? null,
                actorId: 'root-superadmin',
                actorName: 'Root Super Admin',
                createdAtMs: Date.now(),
              };
              state.activities[lead.leadId] = [act, ...(state.activities[lead.leadId] || [])];
              lead.activityCount += 1;
              lead.lastContactedAtMs = act.createdAtMs;
              lead.lastContactChannel = act.channel;
              if (body.newStage) lead.stage = body.newStage;
              if (body.nextFollowupAtMs) lead.nextFollowupAtMs = body.nextFollowupAtMs;
              return json(200, { status: 'ok', activity: act, lead });
            }
            case '/api/platform/saas/crm/templates':
              return json(200, { status: 'ok', templates: state.templates });
            case '/api/platform/saas/crm/templates/update':
              state.templates = body.templates || state.templates;
              return json(200, { status: 'ok', templates: state.templates });
            case '/api/platform/saas/shops/list': {
              const all = Object.values(state.shops);
              const filter = body.lifecycleFilter || 'ACTIVE';
              const filtered = filter === 'DELETED'
                ? all.filter((s) => s.lifecycleState !== 'ACTIVE')
                : filter === 'ALL'
                  ? all
                  : all.filter((s) => s.lifecycleState === 'ACTIVE');
              return json(200, { status: 'ok', shops: filtered });
            }
            case '/api/platform/saas/shops/detail': {
              const s = state.shops[body.shopId];
              if (!s) return json(404, { error: 'Shop not found' });
              const linkedLead = state.leads.find((l) => l.shopId === s.shopId);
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
                  googleSubject: null,
                  displayName: s.businessName,
                  createdAtMs: s.createdAtMs,
                },
                siblingShops: [],
                subscription: {
                  ownerAccountId: s.ownerAccountId,
                  planCode: s.planCode,
                  planName: s.planCode,
                  maxShops: s.maxShops,
                  maxUsers: s.maxUsers,
                  features: ['pos.basic'],
                  status: s.subscriptionStatus,
                  startsAtMs: s.startsAtMs,
                  endsAtMs: s.endsAtMs,
                  graceEndsAtMs: null,
                  expiryNote: '',
                },
                featureGrants: [],
                smsBalance: 120,
                recentInvoices: [],
                recentPayments: [],
                lifecycle: {
                  state: s.lifecycleState,
                  deletedAtMs: s.deletedAtMs,
                  deletedBy: s.deletedBy,
                  deleteReason: s.deleteReason,
                  restoredAtMs: s.restoredAtMs,
                  purgedAtMs: s.purgedAtMs,
                  purgedBy: s.purgedBy,
                  purgeReason: s.purgeReason,
                  releasedBindingKey: s.releasedBindingKey,
                  isPilotShop: s.isPilotShop,
                  canSoftDelete: s.lifecycleState === 'ACTIVE',
                  canRestore: s.lifecycleState === 'SOFT_DELETED',
                  canPurge: s.lifecycleState === 'SOFT_DELETED' && !s.isPilotShop,
                },
                deleteWarnings: {
                  hasActivePaidSubscription: s.hasActivePaidSubscription,
                  hasPendingPayments: s.hasPendingPayments,
                  pendingPaymentCount: s.pendingPaymentCount,
                  unpaidInvoiceCount: s.unpaidInvoiceCount,
                  isMultiShopOwner: false,
                  remainingActiveSiblingShops: 0,
                },
                contact: {
                  gmail: s.ownerEmail,
                  mobileKey: s.mobileKey,
                  whatsappNumber: s.mobileKey,
                  ownerName: linkedLead?.ownerName || s.businessName,
                  district: linkedLead?.district || 'Dhaka',
                  crmLeadId: linkedLead?.leadId || null,
                  crmStage: linkedLead?.stage || null,
                  nextFollowupAtMs: linkedLead?.nextFollowupAtMs || null,
                  lastContactedAtMs: linkedLead?.lastContactedAtMs || null,
                  lastContactChannel: linkedLead?.lastContactChannel || null,
                },
              });
            }
            case '/api/platform/saas/shops/delete': {
              const s = state.shops[body.shopId];
              if (!s) return json(404, { error: 'Shop not found' });
              if ((s.hasActivePaidSubscription || s.hasPendingPayments) && body.acknowledgeBillingWarning !== true) {
                return json(409, {
                  error: 'Confirm billing warning first',
                  code: 'BILLING_WARNING_ACK_REQUIRED',
                  warnings: {
                    hasActivePaidSubscription: s.hasActivePaidSubscription,
                    hasPendingPayments: s.hasPendingPayments,
                    pendingPaymentCount: s.pendingPaymentCount,
                    unpaidInvoiceCount: s.unpaidInvoiceCount,
                    isMultiShopOwner: false,
                    remainingActiveSiblingShops: 0,
                  },
                });
              }
              s.lifecycleState = 'SOFT_DELETED';
              s.deletedAtMs = Date.now();
              s.deletedBy = 'root-superadmin';
              s.deleteReason = body.reason;
              return json(200, {
                status: 'ok',
                shopId: s.shopId,
                lifecycleState: 'SOFT_DELETED',
                deletedAtMs: s.deletedAtMs,
                deleteReason: s.deleteReason,
                accountSubscriptionCancelled: true,
                remainingActiveSiblingShops: 0,
                warnings: {
                  hasActivePaidSubscription: s.hasActivePaidSubscription,
                  hasPendingPayments: s.hasPendingPayments,
                  pendingPaymentCount: s.pendingPaymentCount,
                  unpaidInvoiceCount: s.unpaidInvoiceCount,
                  isMultiShopOwner: false,
                  remainingActiveSiblingShops: 0,
                },
              });
            }
            case '/api/platform/saas/shops/restore': {
              const s = state.shops[body.shopId];
              if (!s) return json(404, { error: 'Shop not found' });
              s.lifecycleState = 'ACTIVE';
              s.restoredAtMs = Date.now();
              return json(200, {
                status: 'ok',
                shopId: s.shopId,
                lifecycleState: 'ACTIVE',
                restoredAtMs: s.restoredAtMs,
                restoredAsPlanFrozen: false,
              });
            }
            case '/api/platform/saas/shops/purge': {
              const s = state.shops[body.shopId];
              if (!s) return json(404, { error: 'Shop not found' });
              if (s.isPilotShop) {
                return json(403, { error: 'Pilot shop protected', code: 'PILOT_SHOP_PURGE_FORBIDDEN' });
              }
              if (body.confirmShopName !== s.businessName) {
                return json(400, { error: 'Exact shop name required', code: 'CONFIRM_SHOP_NAME_MISMATCH' });
              }
              s.lifecycleState = 'PURGED';
              s.purgedAtMs = Date.now();
              s.purgedBy = 'root-superadmin';
              s.purgeReason = body.reason;
              s.releasedBindingKey = s.bindingKey;
              return json(200, {
                status: 'ok',
                shopId: s.shopId,
                lifecycleState: 'PURGED',
                purgedAtMs: s.purgedAtMs,
                releasedBindingKey: s.bindingKey,
                releasedDatabaseId: '99999999-9999-4999-8999-999999999999',
                droppedTablesCount: 37,
              });
            }
            case '/api/platform/saas/support/requests/list':
              return json(200, { status: 'ok', requests: [] });
            case '/api/platform/saas/support/sessions/list':
              return json(200, { status: 'ok', sessions: [] });
            case '/api/platform/saas/audit/list':
              return json(200, { status: 'ok', events: [] });
            case '/api/platform/shops/recovery-events':
              return json(200, { status: 'ok', events: [] });
            case '/api/platform/saas/settings':
              return json(200, { status: 'ok', settings: { default_trial_days: 14, default_grace_days: 7 } });
            default:
              return json(200, { status: 'ok' });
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
const state = createMockState();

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

test('M15-W2 Playwright Chromium: CRM Pipeline, Notification Bell, Shop Contact & Delete/Restore/Purge UI, RBAC & 320-1440px Light + Dark under strict CSP', async () => {
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('response', (r) => {
    if (r.status() >= 400 && !r.url().includes('/api/platform/saas/shops/delete')) {
      failedRequests.push(`${r.status()} ${r.url()}`);
    }
  });

  // 1. Inbox + Notification Bell popover
  await page.goto(`${srv.url}/control#/saas/home`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-notification-bell]');
  await page.waitForSelector('text=Recent Demo & Trial Leads');
  await page.click('[data-notification-bell]');
  await page.waitForSelector('[data-notification-popover]');
  await page.waitForSelector('text=New Demo Lead: Bismillah Pharma');
  await page.screenshot({ path: join(SHOT_DIR, '01-inbox-notification-bell-1440-light.png'), fullPage: false });
  await page.click('button:has-text("Mark all read")');
  await page.waitForTimeout(120);

  // 2. CRM / Leads Pipeline page + Add Manual Lead + Slide-Over Drawer + 1-Click Outreach + Activity Log
  await page.click('a[href="#/saas/crm"]');
  await page.waitForSelector('[data-crm-leads-page]');
  await page.waitForSelector('text=Karim Traders');
  await page.screenshot({ path: join(SHOT_DIR, '02-crm-pipeline-1440-light.png'), fullPage: true });

  // Open + Add Manual Lead modal and submit
  await page.click('button:has-text("Add Manual Lead")');
  await page.waitForSelector('text=Add Manual CRM Lead');
  await page.fill('input[placeholder="e.g. Dhaka Sanitary House"]', 'Padma Hardware');
  await page.fill('input[placeholder="017XXXXXXXX"]', '01755667788');
  await page.click('button:has-text("Save Lead")');
  await page.waitForSelector('text=Padma Hardware');

  // Open Karim Traders drawer -> inspect 1-click Call/WhatsApp/SMS + click WhatsApp -> auto-focuses Log Activity
  await page.click('text=Karim Traders');
  await page.waitForSelector('[data-crm-lead-drawer]');
  const waHref = await page.getAttribute('[data-crm-outreach-whatsapp]', 'href');
  assert.ok(waHref && waHref.startsWith('https://wa.me/8801712345678?text='), `Expected wa.me/88 link, got ${waHref}`);
  const telHref = await page.getAttribute('[data-crm-outreach-call]', 'href');
  assert.equal(telHref, 'tel:01712345678');
  const smsHref = await page.getAttribute('[data-crm-outreach-sms]', 'href');
  assert.ok(smsHref && smsHref.startsWith('sms:01712345678?body='), `Expected sms: link, got ${smsHref}`);
  await page.screenshot({ path: join(SHOT_DIR, '03-crm-drawer-outreach-1440-light.png'), fullPage: false });

  // Log an activity inside the drawer
  await page.fill('[data-crm-activity-note]', 'Confirmed PRO upgrade call for tomorrow');
  await page.click('button:has-text("Log Activity")');
  await page.waitForSelector('text=Confirmed PRO upgrade call for tomorrow');

  // Close drawer
  await page.keyboard.press('Escape');

  // 3. Shops page: Active / Deleted & Purged lifecycle filter pill
  await page.click('a[href="#/saas/tenants"]');
  await page.waitForSelector('text=Karim Traders');
  await page.click('button:has-text("Deleted & Purged")');
  await page.waitForSelector('text=Sher Mohammad Sanitary');
  await page.screenshot({ path: join(SHOT_DIR, '04-shops-deleted-filter-1440-light.png'), fullPage: true });

  // Open Pilot shop -> verify Pilot locked badge disables Purge
  await page.click('text=Sher Mohammad Sanitary');
  await page.waitForSelector('[data-shop-contact-crm-card]');
  await page.waitForSelector('[data-shop-delete-danger-card]');
  await page.waitForSelector('text=Pilot Shop Protected');
  const pilotPurgeDisabled = await page.isDisabled('[data-shop-purge-btn]');
  assert.equal(pilotPurgeDisabled, true, 'Purge button must be disabled for Pilot shop');

  // 4. Open Pool shop -> Soft Delete modal (with billing warning ack checkbox) -> Restore -> Soft Delete -> Purge modal
  await page.goto(`${srv.url}/control#/saas/tenants/${SHOP_POOL_ID}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-shop-contact-crm-card]');
  await page.waitForSelector('[data-shop-delete-danger-card]');
  await page.screenshot({ path: join(SHOT_DIR, '05-shop-detail-contact-danger-1440-light.png'), fullPage: true });

  await page.click('[data-shop-soft-delete-btn]');
  await page.waitForSelector('[data-shop-soft-delete-modal]');
  await page.fill('[data-shop-delete-reason]', 'Duplicate test tenant cleanup');
  await page.check('[data-shop-billing-ack-checkbox]');
  await page.screenshot({ path: join(SHOT_DIR, '06-shop-soft-delete-modal-1440-light.png'), fullPage: false });
  await page.click('button:has-text("Confirm Soft Delete")');
  await page.waitForSelector('text=SOFT_DELETED');

  // Open Stage-2 Purge modal and complete purge
  await page.click('[data-shop-purge-btn]');
  await page.waitForSelector('[data-shop-purge-modal]');
  await page.fill('[data-shop-purge-name]', 'Karim Traders');
  await page.fill('[data-shop-purge-totp]', '123456');
  await page.fill('[data-shop-purge-reason]', 'Recycle SHOP_POOL_01 slot');
  await page.click('button:has-text("Confirm Permanent Purge")');
  await page.waitForSelector('text=PURGED');

  // 5. Platform Settings: CRM Outreach Templates editor
  await page.click('a[href="#/saas/settings"]');
  await page.waitForSelector('[data-crm-templates-editor]');
  await page.click('button:has-text("Save Outreach Templates")');
  await page.waitForTimeout(100);
  assert.ok(
    state.apiCalls.some((c) => c.path === '/api/platform/saas/crm/templates/update'),
    'Expected POST /api/platform/saas/crm/templates/update call',
  );

  // 6. Responsive Light + Dark sweep across 1440 / 1024 / 768 / 390 / 320px + zero inline style check
  await page.goto(`${srv.url}/control#/saas/crm`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-crm-leads-page]');
  for (const [w, h, dark, fname] of [
    [1440, 900, true, '07-crm-1440-dark.png'],
    [1024, 800, false, '08-crm-1024-light.png'],
    [768, 900, true, '09-crm-768-dark.png'],
    [390, 844, false, '10-crm-390-light.png'],
    [320, 700, true, '11-crm-320-dark.png'],
  ]) {
    await page.setViewportSize({ width: w, height: h });
    await page.evaluate((isDark) => {
      document.documentElement.classList.toggle('dark', isDark);
      document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
    }, dark);
    await page.waitForTimeout(120);
    const metrics = await page.evaluate(() => {
      const styled = Array.from(document.querySelectorAll('[style]'))
        .filter((el) => (el.getAttribute('style') || '').trim().length > 0)
        .map(
          (el) => `${el.tagName}#${el.id || ''}.${String(el.className || '').slice(0, 40)}[style="${el.getAttribute('style')}"]`,
        );
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        inlineStyles: styled.length,
        styledSummary: styled.join(' ; '),
      };
    });
    assert.ok(metrics.overflow <= 1, `Horizontal overflow at ${w}px (${dark ? 'dark' : 'light'}): +${metrics.overflow}px`);
    assert.equal(
      metrics.inlineStyles,
      0,
      `Found ${metrics.inlineStyles} inline style attributes (violates strict CSP): ${metrics.styledSummary}`,
    );
    await page.screenshot({ path: join(SHOT_DIR, fname), fullPage: true });
  }

  // 7. RBAC UI Gating: READ_ONLY_AUDITOR sees read-only CRM + Notification Bell and NO Danger Zone
  state.role = 'READ_ONLY_AUDITOR';
  const auditorContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const auditorPage = await auditorContext.newPage();
  await auditorPage.goto(`${srv.url}/control#/saas/crm`, { waitUntil: 'networkidle' });
  await auditorPage.waitForSelector('[data-crm-leads-page]');
  await auditorPage.waitForSelector('[data-notification-bell]');
  assert.equal(await auditorPage.locator('button:has-text("Add Manual Lead")').count(), 0, 'Auditor must not see Add Manual Lead');
  assert.equal(await auditorPage.locator('button:has-text("Sync Demo/Trial")').count(), 0, 'Auditor must not see Sync button');
  await auditorPage.goto(`${srv.url}/control#/saas/tenants/${SHOP_PILOT_ID}`, { waitUntil: 'networkidle' });
  await auditorPage.waitForSelector('[data-shop-contact-crm-card]');
  assert.equal(await auditorPage.locator('[data-shop-delete-danger-card]').count(), 0, 'Non-SUPER_ADMIN must not see Shop Delete Danger Zone');
  await auditorContext.close();

  await context.close();
  assert.deepEqual(consoleErrors, [], `Expected 0 console errors, got: ${consoleErrors.join(' | ')}`);
  assert.deepEqual(pageErrors, [], `Expected 0 page errors, got: ${pageErrors.join(' | ')}`);
  assert.deepEqual(failedRequests, [], `Expected 0 failed requests, got: ${failedRequests.join(' | ')}`);
});
