/**
 * M08 (M13-W3b TypeScript): Owner Bank Accounts, Transfers, Bank Ledger & Cash Reconciliation HTTP installer.
 * Flag-OFF by default (OWNER_BANK_ENABLED + OWNER_WRITE_GRANTS_ENABLED).
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import {
  readOwnerBankAccountsBootstrap,
  readOwnerBankLedgerBootstrap,
  addOwnerBankAccount,
  updateOwnerBankAccount,
  setOwnerBankAccountStatus,
  readOwnerBankTransfers,
  transferOwnerBankAccounts,
  readOwnerBankLedger,
  addOwnerBankManualEntry,
  reverseOwnerBankEntry,
  readOwnerCashReconciliationRows,
  readOwnerCashReconciliationCandidates,
  saveOwnerCashReconciliationExplanation,
} from '../db/m03-owner-bank-cash.ts';

interface BankCashResult {
  readonly status?: string;
  readonly code?: string;
  readonly message?: string;
  readonly data?: unknown;
  readonly id?: string;
  readonly accountStatus?: string;
  readonly transferId?: string;
  readonly entryId?: string;
  readonly reversalEntryId?: string;
  readonly sessionId?: string;
  readonly phase?: string;
}

export function registerOwnerBankCashRoutes(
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
    c.env?.OWNER_BANK_ENABLED === 'true' &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';
  const unauth = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner Bank/Cash write access denied.' }, 403);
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
    res: BankCashResult,
    okData: Record<string, unknown>,
    errMsg: string,
  ): Response {
    if (res.status && ['created', 'updated', 'reversed', 'saved', 'replayed'].includes(res.status)) {
      return c.json(
        { success: true, ...(res.status === 'replayed' ? { replayed: true } : {}), data: okData },
        res.status === 'created' ? 201 : 200,
      );
    }
    if (res.status === 'invalid') {
      return c.json(
        { success: false, ...(res.code ? { code: res.code } : {}), message: res.message },
        400,
      );
    }
    if (res.status === 'denied') {
      return res.code || res.message
        ? c.json(
            {
              success: false,
              ...(res.code ? { code: res.code } : {}),
              message: res.message || 'Owner Bank/Cash write access denied.',
            },
            403,
          )
        : denied(c);
    }
    if (res.status === 'not-found') return c.json({ success: false, message: 'Record not found.' }, 404);
    if (res.status === 'conflict' || res.status === 'insufficient-drawer' || res.status === 'session-required') {
      const fallbackMsg =
        res.status === 'insufficient-drawer'
          ? 'Insufficient cash drawer funds.'
          : res.status === 'session-required'
            ? 'An open Cash Session is required.'
            : 'Conflict.';
      return c.json(
        {
          success: false,
          ...(res.code ? { code: res.code } : {}),
          message: res.message || fallbackMsg,
        },
        409,
      );
    }
    return unavailable(c, errMsg);
  }

  app.get('/api/owner/bank/accounts', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      return c.json({ success: true, data: await readOwnerBankAccountsBootstrap(ctx.scope.shopDb) });
    } catch {
      return unavailable(c, 'Bank accounts unavailable.');
    }
  });

  app.post('/api/owner/bank/accounts', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await addOwnerBankAccount(ctx.scope, { token: ctx.token, payload: body })) as BankCashResult;
      return mapRes(c, res, { id: res.id }, 'Bank account create unavailable.');
    } catch {
      return unavailable(c, 'Bank account create unavailable.');
    }
  });

  app.post('/api/owner/bank/accounts/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerBankAccount(ctx.scope, {
        token: ctx.token,
        bankAccountId: body.bankAccountId,
        payload: body.payload,
      })) as BankCashResult;
      return mapRes(c, res, { id: res.id }, 'Bank account update unavailable.');
    } catch {
      return unavailable(c, 'Bank account update unavailable.');
    }
  });

  app.post('/api/owner/bank/accounts/status', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await setOwnerBankAccountStatus(ctx.scope, {
        token: ctx.token,
        bankAccountId: body.bankAccountId,
        status: body.status,
      })) as BankCashResult;
      return mapRes(c, res, { id: res.id, status: res.accountStatus }, 'Bank status update unavailable.');
    } catch {
      return unavailable(c, 'Bank status update unavailable.');
    }
  });

  app.get('/api/owner/bank/transfers', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      return c.json({ success: true, data: await readOwnerBankTransfers(ctx.scope.shopDb) });
    } catch {
      return unavailable(c, 'Bank transfers unavailable.');
    }
  });

  app.post('/api/owner/bank/transfers', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await transferOwnerBankAccounts(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      })) as BankCashResult;
      return mapRes(c, res, { transferId: res.transferId }, 'Bank transfer unavailable.');
    } catch {
      return unavailable(c, 'Bank transfer unavailable.');
    }
  });

  app.get('/api/owner/bank/ledger/bootstrap', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      return c.json({ success: true, data: await readOwnerBankLedgerBootstrap(ctx.scope.shopDb) });
    } catch {
      return unavailable(c, 'Bank ledger bootstrap unavailable.');
    }
  });

  app.post('/api/owner/bank/ledger', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await readOwnerBankLedger(ctx.scope.shopDb, body)) as BankCashResult;
      if (res.status === 'ok') return c.json({ success: true, data: res.data });
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'not-found') return c.json({ success: false, message: 'Bank account not found.' }, 404);
      return unavailable(c, 'Bank ledger unavailable.');
    } catch {
      return unavailable(c, 'Bank ledger unavailable.');
    }
  });

  app.post('/api/owner/bank/ledger/manual', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await addOwnerBankManualEntry(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      })) as BankCashResult;
      return mapRes(c, res, { entryId: res.entryId }, 'Bank manual entry unavailable.');
    } catch {
      return unavailable(c, 'Bank manual entry unavailable.');
    }
  });

  app.post('/api/owner/bank/ledger/reverse', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await reverseOwnerBankEntry(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        entryId: body.entryId,
        reason: body.reason as string | undefined,
        allowCashOverdraft: body.allowCashOverdraft,
        overrideLockDate: body.overrideLockDate,
        overrideReason: body.overrideReason,
      })) as BankCashResult;
      return mapRes(c, res, { reversalEntryId: res.reversalEntryId }, 'Bank reversal unavailable.');
    } catch {
      return unavailable(c, 'Bank reversal unavailable.');
    }
  });

  app.post('/api/owner/cash-reconciliation/rows', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      return c.json({ success: true, data: await readOwnerCashReconciliationRows(ctx.scope.shopDb) });
    } catch {
      return unavailable(c, 'Cash reconciliation rows unavailable.');
    }
  });

  app.post('/api/owner/cash-reconciliation/candidates', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await readOwnerCashReconciliationCandidates(ctx.scope.shopDb, body as never)) as BankCashResult;
      if (res.status === 'ok') return c.json({ success: true, data: res.data });
      return c.json({ success: false, message: res.message }, 400);
    } catch {
      return unavailable(c, 'Cash reconciliation candidates unavailable.');
    }
  });

  app.post('/api/owner/cash-reconciliation/explain', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await saveOwnerCashReconciliationExplanation(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        sessionId: body.sessionId,
        phase: body.phase,
        entryIds: body.entryIds,
      })) as BankCashResult;
      return mapRes(c, res, { sessionId: res.sessionId, phase: res.phase }, 'Cash reconciliation save unavailable.');
    } catch {
      return unavailable(c, 'Cash reconciliation save unavailable.');
    }
  });
}
