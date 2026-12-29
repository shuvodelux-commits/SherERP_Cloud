/**
 * M08 (M13-W3b TypeScript): Owner Customers, Suppliers, Counter & Party Ledgers HTTP installer.
 * Flag-OFF by default (OWNER_PARTY_COUNTER_ENABLED + OWNER_WRITE_GRANTS_ENABLED).
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import {
  readOwnerCustomerDetail,
  updateOwnerCustomer,
  deleteOwnerCustomer,
  receiveOwnerCustomerPayment,
  refundOwnerCustomerAdvance,
  readOwnerCustomerPaymentContext,
  readOwnerInvoicePaymentContext,
  updateOwnerSupplier,
  setOwnerSupplierStatus,
  readOwnerCounterBootstrap,
  readOwnerCounterCustomers,
  readOwnerCounterSuppliers,
  readOwnerCustomerLedgerPage,
  readOwnerCustomerLedgerStatement,
  readOwnerSupplierLedgerPage,
  readOwnerSupplierLedgerStatement,
} from '../db/m03-owner-party-counter.ts';
import {
  readOwnerCustomerStoreCredits,
  applyOwnerStoreCreditToInvoice,
  voidOwnerCustomerAdvanceRefund,
} from '../db/m06-sales-returns-delivery-engine.ts';

interface PartyCounterWriteResult {
  readonly status?: string;
  readonly message?: string;
  readonly customerId?: string;
  readonly supplierId?: string;
  readonly itemStatus?: string;
  readonly entryId?: string;
  readonly amount?: number;
}

export function registerOwnerPartyCounterRoutes(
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
    c.env?.OWNER_PARTY_COUNTER_ENABLED === 'true' &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';
  const unauth = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner Party/Counter write access denied.' }, 403);
  const unavailable = (c: HonoRouteContextLike, msg: string): Response =>
    c.json({ success: false, message: msg }, 503);

  async function readJson(c: HonoRouteContextLike): Promise<Record<string, unknown> | null> {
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

  function mapRes(
    c: HonoRouteContextLike,
    res: PartyCounterWriteResult,
    okData: Record<string, unknown>,
    errMsg: string,
  ): Response {
    if (res.status && ['created', 'updated', 'deleted'].includes(res.status)) {
      return c.json({ success: true, data: okData }, res.status === 'created' ? 201 : 200);
    }
    if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
    if (res.status === 'denied') return denied(c);
    if (res.status === 'not-found') return c.json({ success: false, message: 'Record not found.' }, 404);
    if (res.status === 'session-required' || res.status === 'insufficient-drawer' || res.status === 'conflict') {
      return c.json({ success: false, code: res.status, message: res.message || 'Conflict.' }, 409);
    }
    return unavailable(c, errMsg);
  }

  // Customers (5) + Settlements (2)
  app.get('/api/owner/customers/:customerId', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerCustomerDetail(ctx.scope.shopDb, c.req.param('customerId'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Customer detail unavailable.');
    }
  });

  app.post('/api/owner/customers/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerCustomer(ctx.scope, {
        token: ctx.token,
        customerId: body.customerId,
        payload: body.payload,
      })) as PartyCounterWriteResult;
      return mapRes(c, res, { customerId: res.customerId }, 'Customer update unavailable.');
    } catch {
      return unavailable(c, 'Customer update unavailable.');
    }
  });

  app.post('/api/owner/customers/delete', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await deleteOwnerCustomer(ctx.scope, {
        token: ctx.token,
        customerId: body.customerId,
      })) as PartyCounterWriteResult;
      return mapRes(c, res, { customerId: res.customerId, deleted: true }, 'Customer delete unavailable.');
    } catch {
      return unavailable(c, 'Customer delete unavailable.');
    }
  });

  app.post('/api/owner/customers/receive-payment', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await receiveOwnerCustomerPayment(ctx.scope, {
        ...body,
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
      } as never)) as PartyCounterWriteResult;
      return mapRes(c, res, { entryId: res.entryId, amount: res.amount }, 'Customer payment unavailable.');
    } catch {
      return unavailable(c, 'Customer payment unavailable.');
    }
  });

  app.post('/api/owner/customers/refund-advance', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await refundOwnerCustomerAdvance(ctx.scope, {
        ...body,
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
      } as never)) as PartyCounterWriteResult;
      return mapRes(c, res, { entryId: res.entryId, amount: res.amount }, 'Customer refund unavailable.');
    } catch {
      return unavailable(c, 'Customer refund unavailable.');
    }
  });

  // Store Credit lifecycle routes (S17)
  app.get('/api/owner/customers/:customerId/store-credits', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerCustomerStoreCredits(ctx.scope.shopDb, c.req.param('customerId'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Customer store credits unavailable.');
    }
  });

  app.post('/api/owner/customers/store-credits/apply', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await applyOwnerStoreCreditToInvoice(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        operationId: body.operationId,
        customerId: body.customerId,
        invoiceId: body.invoiceId,
        amount: body.amount,
        payDate: body.payDate,
        note: body.note,
      })) as PartyCounterWriteResult;
      if (res.status === 'applied' || res.status === 'replayed') {
        return c.json({ success: true, data: res }, 200);
      }
      return mapRes(c, res, res as Record<string, unknown>, 'Store credit apply unavailable.');
    } catch {
      return unavailable(c, 'Store credit apply unavailable.');
    }
  });

  app.post('/api/owner/customers/refund-advance/void', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await voidOwnerCustomerAdvanceRefund(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        operationId: body.operationId,
        entryId: body.entryId,
        reason: body.reason,
      })) as PartyCounterWriteResult;
      if (res.status === 'voided' || res.status === 'replayed') {
        return c.json({ success: true, data: res }, 200);
      }
      return mapRes(c, res, res as Record<string, unknown>, 'Advance refund void unavailable.');
    } catch {
      return unavailable(c, 'Advance refund void unavailable.');
    }
  });

  app.get('/api/owner/customers/:customerId/payment-context', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerCustomerPaymentContext(ctx.scope.shopDb, c.req.param('customerId'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Customer payment context unavailable.');
    }
  });

  app.get('/api/owner/sales/:invoiceId/payment-context', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerInvoicePaymentContext(ctx.scope.shopDb, c.req.param('invoiceId'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Invoice payment context unavailable.');
    }
  });

  // Suppliers (2)
  app.post('/api/owner/suppliers/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerSupplier(ctx.scope, {
        token: ctx.token,
        supplierId: body.supplierId,
        payload: body.payload,
      })) as PartyCounterWriteResult;
      return mapRes(c, res, { supplierId: res.supplierId }, 'Supplier update unavailable.');
    } catch {
      return unavailable(c, 'Supplier update unavailable.');
    }
  });

  app.post('/api/owner/suppliers/status', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await setOwnerSupplierStatus(ctx.scope, {
        token: ctx.token,
        supplierId: body.supplierId,
        status: body.status,
      })) as PartyCounterWriteResult;
      return mapRes(c, res, { supplierId: res.supplierId, status: res.itemStatus }, 'Supplier status unavailable.');
    } catch {
      return unavailable(c, 'Supplier status unavailable.');
    }
  });

  // Counter (3)
  app.get('/api/owner/counter/bootstrap', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      return c.json({ success: true, data: await readOwnerCounterBootstrap(ctx.scope.shopDb) });
    } catch {
      return unavailable(c, 'Counter bootstrap unavailable.');
    }
  });

  app.get('/api/owner/counter/customers', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      return c.json({ success: true, data: await readOwnerCounterCustomers(ctx.scope.shopDb) });
    } catch {
      return unavailable(c, 'Counter customers unavailable.');
    }
  });

  app.get('/api/owner/counter/suppliers', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      return c.json({ success: true, data: await readOwnerCounterSuppliers(ctx.scope.shopDb) });
    } catch {
      return unavailable(c, 'Counter suppliers unavailable.');
    }
  });

  // Party Ledgers (6)
  for (const path of ['/api/owner/ledger/customer/workspace', '/api/owner/ledger/customer/page']) {
    app.post(path, protectLogin, limitBody, async (c) => {
      if (!enabled(c)) return c.notFound();
      const ctx = await currentOwnerContext(c);
      if (!ctx || !ctx.scope?.shopDb) return unauth(c);
      const body = await readJson(c);
      if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
      try {
        const data = await readOwnerCustomerLedgerPage(ctx.scope.shopDb, body as never);
        return data ? c.json({ success: true, data }) : c.notFound();
      } catch (e: unknown) {
        if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
        return unavailable(c, 'Customer ledger unavailable.');
      }
    });
  }

  app.post('/api/owner/ledger/customer/statement', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const data = await readOwnerCustomerLedgerStatement(ctx.scope.shopDb, body as never);
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Customer statement unavailable.');
    }
  });

  for (const path of ['/api/owner/ledger/supplier/workspace', '/api/owner/ledger/supplier/page']) {
    app.post(path, protectLogin, limitBody, async (c) => {
      if (!enabled(c)) return c.notFound();
      const ctx = await currentOwnerContext(c);
      if (!ctx || !ctx.scope?.shopDb) return unauth(c);
      const body = await readJson(c);
      if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
      try {
        const data = await readOwnerSupplierLedgerPage(ctx.scope.shopDb, body as never);
        return data ? c.json({ success: true, data }) : c.notFound();
      } catch (e: unknown) {
        if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
        return unavailable(c, 'Supplier ledger unavailable.');
      }
    });
  }

  app.post('/api/owner/ledger/supplier/statement', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const data = await readOwnerSupplierLedgerStatement(ctx.scope.shopDb, body as never);
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Supplier statement unavailable.');
    }
  });
}
