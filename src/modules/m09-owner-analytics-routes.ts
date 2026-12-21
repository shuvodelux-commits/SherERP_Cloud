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
import { projectDayBookBootstrap } from './daybook-bootstrap-read.js';
import { projectDayBookCompleteSnapshot } from './daybook-complete-snapshot.js';
import { projectSalesReport } from './sales-report-read.js';
import { projectPurchaseReport } from './purchase-report-read.js';
import { projectStockReport } from './stock-report-read.js';
import { projectCashBankReport } from './cash-bank-report-read.js';
import { projectProfitReport } from './profit-report-read.js';
import { projectBalanceSheetReport } from './balance-sheet-report-read.js';
import { loadOwnerOperationalSnapshot } from '../db/m03-owner-analytics-snapshot.js';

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
    try {
      const snap = (await loadOwnerOperationalSnapshot(ctx.scope.shopDb, {
        settingsOnly: true,
      })) as OperationalSnapshotLike;
      return c.json({ success: true, data: projectDayBookBootstrap(snap.settings, { Role: 'Administrator' }) });
    } catch {
      return unavailable(c, 'Day Book bootstrap unavailable.');
    }
  });

  app.post('/api/owner/daybook/transactions', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return denied(c);
    const filters = await readJsonFilters(c);
    if (!filters) return c.json({ success: false, message: 'Invalid Day Book filters.' }, 400);
    try {
      const snap = (await loadOwnerOperationalSnapshot(ctx.scope.shopDb)) as OperationalSnapshotLike;
      return c.json({ success: true, data: projectDayBookCompleteSnapshot(snap.daybookSnapshot as object, filters, true) });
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
    try {
      const snap = (await loadOwnerOperationalSnapshot(ctx.scope.shopDb)) as OperationalSnapshotLike;
      return c.json({ success: true, data: projectStockReport(snap) });
    } catch {
      return unavailable(c, 'Stock report unavailable.');
    }
  });

  const postReports: readonly PostReportSpec[] = [
    ['/api/owner/reports/sales', (snap, f, today) => projectSalesReport(snap, f, today), 'Sales report unavailable.'],
    ['/api/owner/reports/purchase', (snap, f, today) => projectPurchaseReport(snap, f, today), 'Purchase report unavailable.'],
    ['/api/owner/reports/cash-bank', (snap, f, today) => projectCashBankReport(snap, f, today), 'Cash & Bank report unavailable.'],
    ['/api/owner/reports/profit', (snap, f, today) => projectProfitReport(snap, f, today), 'Profit report unavailable.'],
    ['/api/owner/reports/balance-sheet', (snap, f, today) => projectBalanceSheetReport(snap, f.asOf || today), 'Balance sheet unavailable.'],
  ];

  for (const [path, project, errMsg] of postReports) {
    app.post(path, protectLogin, limitBody, async (c) => {
      if (!enabled(c)) return c.notFound();
      const ctx = await currentOwnerContext(c);
      if (!ctx || !ctx.scope?.shopDb) return denied(c);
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
