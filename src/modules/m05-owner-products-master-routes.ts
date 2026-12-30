/**
 * M05 (M13-W4 TypeScript): Owner Products, Bilingual Metadata, Multi-Unit Configs, Stock Adjustments,
 * Categories/Units, Stock Lots & Chronological Stock History HTTP installer.
 * Flag-OFF by default (OWNER_PRODUCTS_MASTER_ENABLED + cleanProductsEnabled).
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import {
  createOwnerProductWithMetadata,
  updateOwnerProduct,
  setOwnerProductStatus,
  adjustOwnerProductStock,
  addOwnerProductCategory,
  updateOwnerProductCategory,
  setOwnerProductCategoryStatus,
  deleteOwnerProductCategory,
  addOwnerProductUnit,
  updateOwnerProductUnit,
  setOwnerProductUnitStatus,
  deleteOwnerProductUnit,
  readOwnerProductLots,
  readOwnerAllStockLots,
  readOwnerStockHistory,
  readOwnerUnpricedStockLots,
  correctOwnerStockLotCosts,
} from '../db/m03-owner-products-master.ts';
import { upsertOwnerLotSellingPrice } from '../db/m05-lot-pricing-and-draws.ts';
import {
  canStaffViewPurchaseCost,
  checkPurchasePostingLockDate,
  recordLockDateOverrideAudit,
  stripPurchaseCostsForStaff,
} from '../db/m05-purchase-guardrails.ts';

interface ProductsMasterWriteResult {
  readonly status?: string;
  readonly message?: string;
  readonly id?: string;
  readonly productId?: string;
  readonly name?: string;
  readonly nameBn?: string;
  readonly shortName?: string;
  readonly unitConfig?: unknown;
  readonly tileSpec?: unknown;
  readonly stock?: number;
  readonly productStatus?: string;
  readonly referenceId?: string;
  readonly categoryStatus?: string;
  readonly unitStatus?: string;
  readonly correctedCount?: number;
  readonly historicalCogsDelta?: number;
}

export function registerOwnerProductsMasterRoutes(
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
    c.env?.OWNER_PRODUCTS_MASTER_ENABLED === 'true' &&
    c.env?.OWNER_CLEAN_PRODUCTS_ENABLED === 'true' &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';
  const unauth = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner product write access denied.' }, 403);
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

  function mapWriteResult(
    c: HonoRouteContextLike,
    res: ProductsMasterWriteResult,
    okData: Record<string, unknown>,
    errMsg: string,
  ): Response {
    if (
      res.status === 'updated' ||
      res.status === 'created' ||
      res.status === 'replayed' ||
      res.status === 'adjusted' ||
      res.status === 'corrected'
    ) {
      return c.json({ success: true, data: okData }, res.status === 'created' ? 201 : 200);
    }
    if (res.status === 'invalid') return c.json({ success: false, message: res.message || 'Invalid input.' }, 400);
    if (res.status === 'denied') return denied(c);
    if (res.status === 'not-found') return c.json({ success: false, message: 'Record not found in this Shop.' }, 404);
    if (res.status === 'conflict') return c.json({ success: false, message: res.message || 'Conflict.' }, 409);
    return unavailable(c, errMsg);
  }

  app.post('/api/owner/products/create', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await createOwnerProductWithMetadata(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        input: body,
      })) as ProductsMasterWriteResult;
      return mapWriteResult(
        c,
        res,
        {
          id: res.id,
          nameBn: res.nameBn || '',
          unitConfig: res.unitConfig || null,
          tileSpec: res.tileSpec || null,
          stock: res.stock ?? 0,
        },
        'Product create unavailable.',
      );
    } catch {
      return unavailable(c, 'Product create unavailable.');
    }
  });

  app.post('/api/owner/products/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerProduct(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        productId: body.productId,
        payload: body.payload,
      })) as ProductsMasterWriteResult;
      return mapWriteResult(
        c,
        res,
        { productId: res.productId, ...(res.stock !== undefined ? { stock: res.stock } : {}) },
        'Product update unavailable.',
      );
    } catch {
      return unavailable(c, 'Product update unavailable.');
    }
  });

  app.post('/api/owner/products/status', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await setOwnerProductStatus(ctx.scope, {
        token: ctx.token,
        productId: body.productId,
        status: body.status,
      })) as ProductsMasterWriteResult;
      return mapWriteResult(
        c,
        res,
        { productId: res.productId, status: res.productStatus },
        'Product status update unavailable.',
      );
    } catch {
      return unavailable(c, 'Product status update unavailable.');
    }
  });

  app.post('/api/owner/products/adjust-stock', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await adjustOwnerProductStock(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        productId: body.productId,
        delta: body.delta,
        parts: (body.parts || null) as never,
        reason: body.reason as string | undefined,
        movementType: body.movementType as string | undefined,
        note: body.note as string | undefined,
      })) as ProductsMasterWriteResult;
      return mapWriteResult(
        c,
        res,
        { productId: res.productId, stock: res.stock, referenceId: res.referenceId },
        'Stock adjustment unavailable.',
      );
    } catch {
      return unavailable(c, 'Stock adjustment unavailable.');
    }
  });

  app.post('/api/owner/products/categories', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await addOwnerProductCategory(ctx.scope, {
        token: ctx.token,
        name: body.name,
        nameBn: (body.nameBn ?? '') as string,
      })) as ProductsMasterWriteResult;
      return mapWriteResult(
        c,
        res,
        { id: res.id, name: res.name, nameBn: res.nameBn || '' },
        'Category create unavailable.',
      );
    } catch {
      return unavailable(c, 'Category create unavailable.');
    }
  });

  app.post('/api/owner/products/categories/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerProductCategory(ctx.scope, {
        token: ctx.token,
        categoryId: body.categoryId,
        name: body.name,
        nameBn: (body.nameBn ?? '') as string,
      })) as ProductsMasterWriteResult;
      return mapWriteResult(
        c,
        res,
        { id: res.id, name: res.name, nameBn: res.nameBn || '' },
        'Category update unavailable.',
      );
    } catch {
      return unavailable(c, 'Category update unavailable.');
    }
  });

  app.post('/api/owner/products/categories/status', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await setOwnerProductCategoryStatus(ctx.scope, {
        token: ctx.token,
        categoryId: body.categoryId,
        status: body.status,
      })) as ProductsMasterWriteResult;
      return mapWriteResult(
        c,
        res,
        { id: res.id, status: res.categoryStatus },
        'Category status update unavailable.',
      );
    } catch {
      return unavailable(c, 'Category status update unavailable.');
    }
  });

  app.post('/api/owner/products/categories/delete', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await deleteOwnerProductCategory(ctx.scope, {
        token: ctx.token,
        categoryId: body.categoryId,
      })) as ProductsMasterWriteResult;
      return mapWriteResult(c, res, { id: res.id, deleted: true }, 'Category delete unavailable.');
    } catch {
      return unavailable(c, 'Category delete unavailable.');
    }
  });

  app.post('/api/owner/products/units', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await addOwnerProductUnit(ctx.scope, {
        token: ctx.token,
        name: body.name,
        nameBn: (body.nameBn ?? '') as string,
        shortName: (body.shortName ?? body.symbol ?? '') as string,
      })) as ProductsMasterWriteResult;
      return mapWriteResult(
        c,
        res,
        {
          id: res.id,
          name: res.name,
          nameBn: res.nameBn || '',
          shortName: res.shortName || '',
        },
        'Unit create unavailable.',
      );
    } catch {
      return unavailable(c, 'Unit create unavailable.');
    }
  });

  app.post('/api/owner/products/units/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerProductUnit(ctx.scope, {
        token: ctx.token,
        unitId: body.unitId,
        name: body.name,
        nameBn: (body.nameBn ?? '') as string,
        shortName: (body.shortName ?? body.symbol ?? '') as string,
      })) as ProductsMasterWriteResult;
      return mapWriteResult(
        c,
        res,
        {
          id: res.id,
          name: res.name,
          nameBn: res.nameBn || '',
          shortName: res.shortName || '',
        },
        'Unit update unavailable.',
      );
    } catch {
      return unavailable(c, 'Unit update unavailable.');
    }
  });

  app.post('/api/owner/products/units/status', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await setOwnerProductUnitStatus(ctx.scope, {
        token: ctx.token,
        unitId: body.unitId,
        status: body.status,
      })) as ProductsMasterWriteResult;
      return mapWriteResult(
        c,
        res,
        { id: res.id, status: res.unitStatus },
        'Unit status update unavailable.',
      );
    } catch {
      return unavailable(c, 'Unit status update unavailable.');
    }
  });

  app.post('/api/owner/products/units/delete', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await deleteOwnerProductUnit(ctx.scope, {
        token: ctx.token,
        unitId: body.unitId,
      })) as ProductsMasterWriteResult;
      return mapWriteResult(c, res, { id: res.id, deleted: true }, 'Unit delete unavailable.');
    } catch {
      return unavailable(c, 'Unit delete unavailable.');
    }
  });

  app.get('/api/owner/products/lots', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerAllStockLots(ctx.scope.shopDb, {});
      return c.json({ success: true, data: canStaffViewPurchaseCost(ctx) ? data : stripPurchaseCostsForStaff(data) });
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Stock lots unavailable.');
    }
  });

  app.post('/api/owner/products/lots/query', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    const productId = typeof body.productId === 'string' ? body.productId : '';
    try {
      const data = await readOwnerAllStockLots(ctx.scope.shopDb, { productId });
      return c.json({ success: true, data: canStaffViewPurchaseCost(ctx) ? data : stripPurchaseCostsForStaff(data) });
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Stock lots unavailable.');
    }
  });

  app.get('/api/owner/products/history', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerStockHistory(ctx.scope.shopDb, {});
      return c.json({ success: true, data: canStaffViewPurchaseCost(ctx) ? data : stripPurchaseCostsForStaff(data) });
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Stock history unavailable.');
    }
  });

  app.post('/api/owner/products/history/query', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    const productId = typeof body.productId === 'string' ? body.productId : '';
    const type = typeof body.type === 'string' ? body.type : '';
    try {
      const data = await readOwnerStockHistory(ctx.scope.shopDb, { productId, type });
      return c.json({ success: true, data: canStaffViewPurchaseCost(ctx) ? data : stripPurchaseCostsForStaff(data) });
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Stock history unavailable.');
    }
  });

  app.get('/api/owner/products/lots/unpriced', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerUnpricedStockLots(ctx.scope.shopDb);
      return c.json({ success: true, data: canStaffViewPurchaseCost(ctx) ? data : stripPurchaseCostsForStaff(data) });
    } catch {
      return unavailable(c, 'Unpriced stock lots unavailable.');
    }
  });

  app.get('/api/owner/products/:productId/lots', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerProductLots(ctx.scope.shopDb, c.req.param('productId'));
      return c.json({ success: true, data: canStaffViewPurchaseCost(ctx) ? data : stripPurchaseCostsForStaff(data) });
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Product stock lots unavailable.');
    }
  });

  app.post('/api/owner/products/lots/update-price', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await upsertOwnerLotSellingPrice(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        lotId: body.lotId,
        newSellingPrice: body.newSellingPrice ?? body.unitSell ?? body.sellingPrice,
        reason: body.reason ?? '',
      });
      if (res.status === 'updated') {
        return c.json({ success: true, data: { lotId: res.lotId, unitSell: res.unitSell } }, 200);
      }
      return mapWriteResult(c, res as ProductsMasterWriteResult, {}, 'Lot selling price update unavailable.');
    } catch {
      return unavailable(c, 'Lot selling price update unavailable.');
    }
  });

  async function lookupLotPurchasedOn(
    db: { readonly prepare: (sql: string) => { readonly bind: (...args: unknown[]) => { readonly all: () => Promise<{ readonly results?: readonly Record<string, unknown>[] }> } } },
    lotId: unknown,
  ): Promise<string> {
    if (typeof lotId !== 'string') return '';
    const mV2 = lotId.match(/^LOT-V2-0*(\d{1,12})$/);
    const mV1 = !mV2 ? lotId.match(/^LOT-0*(\d{1,12})$/) : null;
    if (!mV2 && !mV1) return '';
    try {
      const sql = mV2
        ? 'SELECT purchased_on FROM owner_v2_stock_lots WHERE sequence = ? LIMIT 1'
        : 'SELECT purchased_on FROM owner_mvp_stock_lots WHERE sequence = ? LIMIT 1';
      const r = await db.prepare(sql).bind(Number((mV2 || mV1)![1])).all();
      const row = r?.results?.[0];
      return typeof row?.purchased_on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.purchased_on)
        ? row.purchased_on
        : '';
    } catch {
      return '';
    }
  }

  app.post('/api/owner/products/lots/correct-cost', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    if (ctx.isStaff === true) {
      return c.json({
        success: false,
        code: 'OWNER_ONLY',
        message: 'Retroactive lot cost correction is restricted to the Shop Owner.',
      }, 403);
    }
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      let lockCheck: Awaited<ReturnType<typeof checkPurchasePostingLockDate>> = { allowed: true };
      const lotDate = await lookupLotPurchasedOn(ctx.scope.shopDb, body.lotId);
      if (lotDate) {
        lockCheck = await checkPurchasePostingLockDate(ctx.scope.shopDb, ctx, lotDate, body);
        if (!lockCheck.allowed) {
          return c.json(
            { success: false, code: lockCheck.code, message: lockCheck.message },
            lockCheck.status,
          );
        }
      }
      const res = (await correctOwnerStockLotCosts(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        entries: [body],
      })) as ProductsMasterWriteResult;
      if (res.status === 'corrected' && lockCheck.overrideAudit) {
        await recordLockDateOverrideAudit(ctx.scope, ctx, {
          sourceModule: 'stock_lots',
          referenceId: String(body.lotId || 'lot-cost-correction'),
          override: lockCheck.overrideAudit,
        });
      }
      return mapWriteResult(
        c,
        res,
        { correctedCount: res.correctedCount, historicalCogsDelta: res.historicalCogsDelta },
        'Lot cost correction unavailable.',
      );
    } catch {
      return unavailable(c, 'Lot cost correction unavailable.');
    }
  });

  app.post('/api/owner/products/lots/correct-costs', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    if (ctx.isStaff === true) {
      return c.json({
        success: false,
        code: 'OWNER_ONLY',
        message: 'Retroactive lot cost correction is restricted to the Shop Owner.',
      }, 403);
    }
    const body = await readJson(c);
    const entries = Array.isArray(body?.entries)
      ? body.entries
      : Array.isArray(body?.corrections)
        ? body.corrections
        : null;
    if (!entries) return c.json({ success: false, message: 'Invalid bulk lot correction payload.' }, 400);
    try {
      let lockCheck: Awaited<ReturnType<typeof checkPurchasePostingLockDate>> = { allowed: true };
      for (const entry of entries) {
        const rec = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
        const lotDate = await lookupLotPurchasedOn(ctx.scope.shopDb, rec?.lotId);
        if (lotDate) {
          const chk = await checkPurchasePostingLockDate(ctx.scope.shopDb, ctx, lotDate, body);
          if (!chk.allowed) {
            return c.json({ success: false, code: chk.code, message: chk.message }, chk.status);
          }
          if (chk.overrideAudit) lockCheck = chk;
        }
      }
      const res = (await correctOwnerStockLotCosts(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        entries,
      })) as ProductsMasterWriteResult;
      if (res.status === 'corrected' && lockCheck.overrideAudit) {
        await recordLockDateOverrideAudit(ctx.scope, ctx, {
          sourceModule: 'stock_lots',
          referenceId: `bulk:${entries.length}-lots`,
          override: lockCheck.overrideAudit,
        });
      }
      return mapWriteResult(
        c,
        res,
        { correctedCount: res.correctedCount, historicalCogsDelta: res.historicalCogsDelta },
        'Bulk lot cost correction unavailable.',
      );
    } catch {
      return unavailable(c, 'Bulk lot cost correction unavailable.');
    }
  });
}
