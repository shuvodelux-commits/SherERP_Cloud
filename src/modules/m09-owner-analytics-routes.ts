/**
 * M09 (M13-W3a TypeScript): Owner Dashboard, DayBook & Reports HTTP installer.
 * Flag-OFF by default (OWNER_ANALYTICS_ENABLED); reuses M03 protectLogin,
 * limitBody, and verified Shop scope. Zero query strings, zero D1 writes.
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import { projectDayBookBootstrap } from './daybook-bootstrap-read.ts';
import { projectDayBookCompleteSnapshot } from './daybook-complete-snapshot.ts';
import { projectSalesReport } from './sales-report-read.ts';
import { projectPurchaseReport } from './purchase-report-read.ts';
import { projectStockReport } from './stock-report-read.ts';
import { projectCashBankReport } from './cash-bank-report-read.ts';
import { projectProfitReport } from './profit-report-read.ts';
import { projectBalanceSheetReport } from './balance-sheet-report-read.ts';
import { loadOwnerOperationalSnapshot } from '../db/m03-owner-analytics-snapshot.ts';
import { resolveEffectiveShopFeatureAccess } from '../db/m14-tenant-portal.ts';
import { hasStaffModulePermission } from '../auth/m04-staff-rbac-policy.ts';

interface OperationalSnapshotLike {
  readonly dashboardStats?: unknown;
  readonly settings?: unknown;
  readonly daybookSnapshot?: unknown;
  readonly reportsBootstrap?: unknown;
  readonly today?: string;
  readonly [key: string]: unknown;
}

type PostReportSpec = readonly [
  path: string,
  featureKey: string,
  project: (snap: OperationalSnapshotLike, filters: Record<string, unknown>, today: string | undefined) => unknown,
  errMsg: string,
];

export function registerOwnerAnalyticsRoutes(
  app: HonoRouteAppLike,
  { protectLogin, limitBody, currentOwnerContext }: OwnerRouteInstallerDeps = {},
): void {
  if (
    typeof app?.get !== 'function' ||
    typeof app?.post !== 'function' ||
    typeof protectLogin !== 'function' ||
    typeof limitBody !== 'function' ||
    typeof currentOwnerContext !== 'function'
  ) {
    throw new TypeError('Trusted M03 Owner route integration required');
  }

  const enabled = (c: HonoRouteContextLike): boolean =>
    c.env?.OWNER_ANALYTICS_ENABLED === 'true' &&
    c.env?.OWNER_CATALOG_ENABLED === 'true' &&
    c.env?.OWNER_MVP_PURCHASE_ENABLED === 'true';
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const unavailable = (c: HonoRouteContextLike, msg: string): Response =>
    c.json({ success: false, message: msg }, 503);

  async function enforceReportFeatureGate(
    c: HonoRouteContextLike,
    shopId: string | undefined,
    featureKey: string,
  ): Promise<Response | null> {
    if (c.env?.OWNER_PORTAL_ENABLED !== 'true' || !shopId || typeof c.env?.CONTROL_DB?.prepare !== 'function') {
      return null;
    }
    const access = await resolveEffectiveShopFeatureAccess(
      c.env.CONTROL_DB,
      shopId,
      featureKey,
      Date.now(),
    );
    if (!access.allowed) {
      return c.json(
        {
          success: false,
          code: 'FEATURE_LOCKED',
          featureKey,
          message: `Upgrade your plan or request access to unlock ${featureKey}.`,
        },
        403,
      );
    }
    return null;
  }

  async function readJsonFilters(c: HonoRouteContextLike): Promise<Record<string, unknown> | null> {
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return null;
    }
    try {
      const body: unknown = await c.req.json();
      return body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  app.get('/api/owner/dashboard', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return denied(c);
    try {
      const snap = (await loadOwnerOperationalSnapshot(ctx.scope.shopDb)) as OperationalSnapshotLike;
      return c.json({ success: true, data: snap.dashboardStats });
    } catch {
      return unavailable(c, 'Dashboard stats unavailable.');
    }
  });

  app.get('/api/owner/daybook/bootstrap', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return denied(c);
    const locked = await enforceReportFeatureGate(c, ctx.scope.shopId, 'reports.daybook');
    if (locked) return locked;
    try {
      const snap = (await loadOwnerOperationalSnapshot(ctx.scope.shopDb, {
        settingsOnly: true,
      })) as OperationalSnapshotLike;
      return c.json({ success: true, data: projectDayBookBootstrap(snap.settings, { Role: 'Administrator' }) });
    } catch {
      return unavailable(c, 'Day Book bootstrap unavailable.');
    }
  });

  const FINANCE_BANK_ENTRY_TYPES = new Set(['Finance', 'Finance Edit', 'Finance Reversal']);

  app.post('/api/owner/daybook/transactions', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return denied(c);
    const locked = await enforceReportFeatureGate(c, ctx.scope.shopId, 'reports.daybook');
    if (locked) return locked;
    const filters = await readJsonFilters(c);
    if (!filters) return c.json({ success: false, message: 'Invalid Day Book filters.' }, 400);
    try {
      const snap = (await loadOwnerOperationalSnapshot(ctx.scope.shopDb)) as OperationalSnapshotLike;
      const isStaff = ctx.isStaff === true;
      const canViewFinance = !isStaff || hasStaffModulePermission(ctx.staffSession, 'finance', 'view');
      const isAdminActor = !isStaff || ctx.staffSession?.role === 'Administrator';
      let daybookSnap = snap.daybookSnapshot as Record<string, unknown>;
      if (!canViewFinance && daybookSnap && typeof daybookSnap === 'object') {
        const rawBankEntries = Array.isArray(daybookSnap.bankEntries)
          ? (daybookSnap.bankEntries as readonly Record<string, unknown>[])
          : [];
        const rawCashRows = Array.isArray(daybookSnap.cashBookRows)
          ? (daybookSnap.cashBookRows as readonly Record<string, unknown>[])
          : [];
        daybookSnap = {
          ...daybookSnap,
          financeTransactions: [],
          bankEntries: rawBankEntries.filter(
            (b) => !FINANCE_BANK_ENTRY_TYPES.has(String(b?.Type ?? '')),
          ),
          cashBookRows: rawCashRows,
        };
      }
      return c.json({
        success: true,
        data: projectDayBookCompleteSnapshot(daybookSnap, filters, isAdminActor),
      });
    } catch {
      return unavailable(c, 'Day Book transactions unavailable.');
    }
  });

  app.get('/api/owner/reports/bootstrap', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return denied(c);
    try {
      const snap = (await loadOwnerOperationalSnapshot(ctx.scope.shopDb, {
        settingsOnly: true,
      })) as OperationalSnapshotLike;
      return c.json({ success: true, data: snap.reportsBootstrap });
    } catch {
      return unavailable(c, 'Reports bootstrap unavailable.');
    }
  });

  app.get('/api/owner/reports/stock', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return denied(c);
    const locked = await enforceReportFeatureGate(c, ctx.scope.shopId, 'reports.stock');
    if (locked) return locked;
    try {
      const snap = (await loadOwnerOperationalSnapshot(ctx.scope.shopDb)) as OperationalSnapshotLike;
      return c.json({ success: true, data: projectStockReport(snap) });
    } catch {
      return unavailable(c, 'Stock report unavailable.');
    }
  });

  const postReports: readonly PostReportSpec[] = [
    ['/api/owner/reports/sales', 'reports.sales', (snap, f, today) => projectSalesReport(snap, f, today), 'Sales report unavailable.'],
    ['/api/owner/reports/purchase', 'reports.purchase', (snap, f, today) => projectPurchaseReport(snap, f, today), 'Purchase report unavailable.'],
    ['/api/owner/reports/cash-bank', 'reports.cash_bank', (snap, f, today) => projectCashBankReport(snap, f, today), 'Cash & Bank report unavailable.'],
    ['/api/owner/reports/profit', 'reports.profit', (snap, f, today) => projectProfitReport(snap, f, today), 'Profit report unavailable.'],
    ['/api/owner/reports/balance-sheet', 'reports.balance_sheet', (snap, f, today) => projectBalanceSheetReport(snap, f.asOf || today), 'Balance sheet unavailable.'],
  ];

  for (const [path, featureKey, project, errMsg] of postReports) {
    app.post(path, protectLogin, limitBody, async (c) => {
      if (!enabled(c)) return c.notFound();
      const ctx = await currentOwnerContext(c);
      if (!ctx || !ctx.scope?.shopDb) return denied(c);
      const locked = await enforceReportFeatureGate(c, ctx.scope.shopId, featureKey);
      if (locked) return locked;
      const filters = await readJsonFilters(c);
      if (!filters) return c.json({ success: false, message: 'Invalid report filters.' }, 400);
      try {
        const snap = (await loadOwnerOperationalSnapshot(ctx.scope.shopDb)) as OperationalSnapshotLike;
        return c.json({ success: true, data: project(snap, filters, snap.today) });
      } catch {
        return unavailable(c, errMsg);
      }
    });
  }
}
