/**
 * M05/M07: 3-Mode Lot Selling Price Engine, Exact Sale-to-Lot Draw Ledger,
 * Exact Return-to-Lot Pinning, and V2 Stock History Reader.
 *
 * Strict erasable TypeScript (Node 22 strip-types & Cloudflare Workers safe).
 * Every write enforces SQL-time `shop_identity` + (`shop_owner_write_grant` or
 * active Staff session) authority via `resolveOwnerOrStaffAuthContext`.
 *
 * Lot Selling Price Modes (`settings.key = 'Lot Selling Price Mode'`):
 * 1. `master_price`     — Sell all lots using product's master selling price (Edit Product).
 * 2. `per_lot_price`    — Sell each lot using its own lot selling price (auto-split or manual pick).
 * 3. `latest_lot_price` — Auto-update selling price to the newest lot's selling price so older
 *                         cheaper lots (and returned old lots) sell at current market price.
 */
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1QueryResultLike,
} from '../types/worker-env.js';
import {
  resolveOwnerOrStaffAuthContext,
  type OwnerOrStaffWriteScopeLike,
  type ResolvedOwnerOrStaffAuthContext,
} from './m03-owner-sql-auth.ts';
import { dhakaTodayIso } from './m03-owner-dhaka-date.ts';

export const LOT_SELLING_PRICE_SETTING_KEY = 'Lot Selling Price Mode';
export const LOT_SELLING_PRICE_MODES = Object.freeze([
  'master_price',
  'per_lot_price',
  'latest_lot_price',
] as const);

export type LotSellingPriceMode = (typeof LOT_SELLING_PRICE_MODES)[number];
export type LotOrigin = 'v1' | 'v2';

export interface LotIdentifier {
  readonly origin: LotOrigin;
  readonly sequence: number;
}

export interface AvailableLotCandidate {
  readonly origin: LotOrigin;
  readonly sequence: number;
  readonly productId: string;
  readonly purchasedOn: string;
  readonly receivedMicro: number;
  readonly qtyMicro: number;
  readonly unitCostPaisa: number;
  readonly unitSellPaisa: number;
}

export interface PlannedSaleLotDraw {
  readonly origin: LotOrigin;
  readonly lotSequence: number;
  readonly lotId: string;
  readonly takeMicro: number;
  readonly unitCostPaisa: number;
  readonly unitSellPaisa: number;
  readonly cogsPaisa: number;
}

export interface SaleLotDrawAllocationResult {
  readonly draws: readonly PlannedSaleLotDraw[];
  readonly uncoveredMicro: number;
  readonly totalCogsPaisa: number;
}

export interface ResolvedPosPricingLine {
  readonly lotOrigin: LotOrigin | null;
  readonly lotSequence: number | null;
  readonly lotId: string | null;
  readonly qtyMicro: number;
  readonly unitSellPaisa: number;
  readonly unitCostPaisa: number;
  readonly lineRevenuePaisa: number;
  readonly lineCogsPaisa: number;
}

export interface ResolvedPosSalePricing {
  readonly mode: LotSellingPriceMode;
  readonly effectiveSellPaisa: number;
  readonly totalRevenuePaisa: number;
  readonly totalCogsPaisa: number;
  readonly grossProfitPaisa: number;
  readonly lines: readonly ResolvedPosPricingLine[];
}

export interface SaleLotDrawRecord {
  readonly sequence: number;
  readonly saleSequence: number;
  readonly invoiceId: string;
  readonly lineNumber: number;
  readonly productId: string;
  readonly lotOrigin: LotOrigin;
  readonly lotSequence: number;
  readonly qtyMicro: number;
  readonly returnedMicro: number;
  readonly unitCostPaisa: number;
  readonly unitSellPaisa: number;
}

export interface PlannedReturnLotRestoration {
  readonly saleDrawSequence: number;
  readonly lotOrigin: LotOrigin;
  readonly lotSequence: number;
  readonly lotId: string;
  readonly restoreMicro: number;
  readonly unitCostPaisa: number;
  readonly exactPinned: boolean;
}

export interface V2StockHistoryEvent {
  readonly id: string;
  readonly productId: string;
  readonly date: string;
  readonly type: 'Purchase' | 'Sale' | 'Return' | 'Purchase Return';
  readonly qtyDelta: number;
  readonly balanceAfter: null;
  readonly reference: string;
  readonly lotId: string;
  readonly unitCost: number | null;
  readonly note: string;
  readonly createdAtMs: number;
}

const MICRO = 1_000_000;
const LOT_V1_RE = /^LOT-([0-9]{6,})$/;
const LOT_V2_RE = /^LOT-V2-([0-9]{6,})$/;
const PRODUCT_ID_RE = /^PRD-[0-9]{6,}$/;
const PRICE_RE = /^\d{1,10}(?:\.\d{1,2})?$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

function cleanText(value: unknown, max = 250): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max || CONTROL_RE.test(value)) return null;
  return value.trim();
}

function toPaisa(value: unknown): number | null {
  const s = String(value ?? '').trim();
  if (!PRICE_RE.test(s)) return null;
  const n = Math.round(Number(s) * 100);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

export function formatLotId(origin: LotOrigin, sequence: number): string {
  const prefix = origin === 'v2' ? 'LOT-V2-' : 'LOT-';
  return prefix + String(Math.max(0, Math.trunc(sequence))).padStart(6, '0');
}

export function parseLotId(raw: unknown): LotIdentifier | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const m2 = trimmed.match(LOT_V2_RE);
  if (m2) {
    const seq = Number(m2[1]);
    return Number.isSafeInteger(seq) && seq >= 1 ? { origin: 'v2', sequence: seq } : null;
  }
  const m1 = trimmed.match(LOT_V1_RE);
  if (m1) {
    const seq = Number(m1[1]);
    return Number.isSafeInteger(seq) && seq >= 1 ? { origin: 'v1', sequence: seq } : null;
  }
  return null;
}

export function validateLotSellingPriceMode(raw: unknown): LotSellingPriceMode | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'master_price' || trimmed === 'per_lot_price' || trimmed === 'latest_lot_price') {
    return trimmed;
  }
  return null;
}

export function normalizeLotSellingPriceMode(raw: unknown): LotSellingPriceMode {
  return validateLotSellingPriceMode(raw) ?? 'latest_lot_price';
}

/**
 * Determines whether a new purchase's selling price should overwrite
 * `products.selling_price_text` under the active Lot Selling Price Mode.
 */
export function shouldSyncMasterSellingPriceOnPurchase(
  mode: LotSellingPriceMode,
  currentMasterSellPaisa: number,
  newLotSellPaisa: number,
  { onlyIncrease = false }: { readonly onlyIncrease?: boolean } = {},
): boolean {
  if (!Number.isSafeInteger(newLotSellPaisa) || newLotSellPaisa <= 0) return false;
  const current = Number.isSafeInteger(currentMasterSellPaisa) && currentMasterSellPaisa > 0
    ? currentMasterSellPaisa
    : 0;
  if (mode === 'latest_lot_price') {
    if (onlyIncrease) return newLotSellPaisa > current;
    return true;
  }
  // In master_price and per_lot_price modes, never overwrite an already-set master price.
  return current === 0;
}

function compareLotsFifoAsc(a: AvailableLotCandidate, b: AvailableLotCandidate): number {
  const d = String(a.purchasedOn || '').localeCompare(String(b.purchasedOn || ''));
  if (d !== 0) return d;
  if (a.origin !== b.origin) return a.origin === 'v1' ? -1 : 1;
  return Number(a.sequence || 0) - Number(b.sequence || 0);
}

function compareLotsNewestFirst(a: AvailableLotCandidate, b: AvailableLotCandidate): number {
  const d = String(b.purchasedOn || '').localeCompare(String(a.purchasedOn || ''));
  if (d !== 0) return d;
  if (a.origin !== b.origin) return a.origin === 'v2' ? -1 : 1;
  return Number(b.sequence || 0) - Number(a.sequence || 0);
}

/**
 * Allocates stock lots for a sale quantity in strict FIFO order (oldest `purchasedOn`
 * first, V1 before V2, lowest sequence first), with optional Mode 2 `preferredLot`
 * drawn first before falling back to remaining FIFO lots.
 */
export function allocateSaleLotDraws(
  lots: readonly AvailableLotCandidate[],
  qtyMicro: number,
  {
    preferredLot = null,
    fallbackUnitCostPaisa = 0,
  }: {
    readonly preferredLot?: LotIdentifier | null;
    readonly fallbackUnitCostPaisa?: number;
  } = {},
): SaleLotDrawAllocationResult {
  const targetMicro = Number.isSafeInteger(qtyMicro) && qtyMicro > 0 ? qtyMicro : 0;
  if (targetMicro === 0) {
    return { draws: [], uncoveredMicro: 0, totalCogsPaisa: 0 };
  }

  const active = lots.filter((l) => Number(l.qtyMicro || 0) > 0);
  const ordered = [...active].sort((a, b) => {
    if (preferredLot) {
      const aPref = a.origin === preferredLot.origin && a.sequence === preferredLot.sequence;
      const bPref = b.origin === preferredLot.origin && b.sequence === preferredLot.sequence;
      if (aPref !== bPref) return aPref ? -1 : 1;
    }
    return compareLotsFifoAsc(a, b);
  });

  const draws: PlannedSaleLotDraw[] = [];
  let remaining = targetMicro;
  let totalCogsPaisa = 0;

  for (const lot of ordered) {
    if (remaining <= 0) break;
    const avail = Math.max(0, Number(lot.qtyMicro || 0));
    const take = Math.min(remaining, avail);
    if (take <= 0) continue;
    const unitCostPaisa = Math.max(0, Math.trunc(Number(lot.unitCostPaisa || 0)));
    const unitSellPaisa = Math.max(0, Math.trunc(Number(lot.unitSellPaisa || 0)));
    const cogsPaisa = Math.round((take / MICRO) * unitCostPaisa);
    draws.push({
      origin: lot.origin,
      lotSequence: lot.sequence,
      lotId: formatLotId(lot.origin, lot.sequence),
      takeMicro: take,
      unitCostPaisa,
      unitSellPaisa,
      cogsPaisa,
    });
    totalCogsPaisa += cogsPaisa;
    remaining -= take;
  }

  if (remaining > 0 && fallbackUnitCostPaisa > 0) {
    totalCogsPaisa += Math.round((remaining / MICRO) * fallbackUnitCostPaisa);
  }

  return { draws, uncoveredMicro: remaining, totalCogsPaisa };
}

/**
 * Resolves exact POS selling price(s), split lines (Mode 2), FIFO COGS,
 * and expected gross profit for all 3 Lot Selling Price Modes.
 */
export function resolvePosSalePricing({
  mode,
  masterSellPaisa,
  lots,
  qtyMicro,
  preferredLot = null,
  fallbackUnitCostPaisa = 0,
}: {
  readonly mode: LotSellingPriceMode;
  readonly masterSellPaisa: number;
  readonly lots: readonly AvailableLotCandidate[];
  readonly qtyMicro: number;
  readonly preferredLot?: LotIdentifier | null;
  readonly fallbackUnitCostPaisa?: number;
}): ResolvedPosSalePricing {
  const safeMasterSell = Math.max(0, Math.trunc(Number(masterSellPaisa || 0)));
  const safeFallbackCost = Math.max(0, Math.trunc(Number(fallbackUnitCostPaisa || 0)));
  const alloc = allocateSaleLotDraws(lots, qtyMicro, {
    preferredLot: mode === 'per_lot_price' ? preferredLot : null,
    fallbackUnitCostPaisa: safeFallbackCost,
  });

  if (mode === 'per_lot_price') {
    const lines: ResolvedPosPricingLine[] = [];
    for (const d of alloc.draws) {
      const unitSell = d.unitSellPaisa > 0 ? d.unitSellPaisa : safeMasterSell;
      const lineRevenuePaisa = Math.round((d.takeMicro / MICRO) * unitSell);
      lines.push({
        lotOrigin: d.origin,
        lotSequence: d.lotSequence,
        lotId: d.lotId,
        qtyMicro: d.takeMicro,
        unitSellPaisa: unitSell,
        unitCostPaisa: d.unitCostPaisa,
        lineRevenuePaisa,
        lineCogsPaisa: d.cogsPaisa,
      });
    }
    if (alloc.uncoveredMicro > 0) {
      const lineRevenuePaisa = Math.round((alloc.uncoveredMicro / MICRO) * safeMasterSell);
      const lineCogsPaisa = Math.round((alloc.uncoveredMicro / MICRO) * safeFallbackCost);
      lines.push({
        lotOrigin: null,
        lotSequence: null,
        lotId: null,
        qtyMicro: alloc.uncoveredMicro,
        unitSellPaisa: safeMasterSell,
        unitCostPaisa: safeFallbackCost,
        lineRevenuePaisa,
        lineCogsPaisa,
      });
    }
    const totalRevenuePaisa = lines.reduce((sum, l) => sum + l.lineRevenuePaisa, 0);
    const totalCogsPaisa = lines.reduce((sum, l) => sum + l.lineCogsPaisa, 0);
    const effectiveSellPaisa = lines.length > 0 ? lines[0].unitSellPaisa : safeMasterSell;
    return {
      mode,
      effectiveSellPaisa,
      totalRevenuePaisa,
      totalCogsPaisa,
      grossProfitPaisa: totalRevenuePaisa - totalCogsPaisa,
      lines,
    };
  }

  let effectiveSellPaisa = safeMasterSell;
  if (mode === 'latest_lot_price') {
    const newestWithPrice = [...lots]
      .sort(compareLotsNewestFirst)
      .find((l) => Number(l.unitSellPaisa || 0) > 0);
    if (newestWithPrice) {
      effectiveSellPaisa = Math.trunc(Number(newestWithPrice.unitSellPaisa));
    }
  }

  const totalRevenuePaisa = Math.round((qtyMicro / MICRO) * effectiveSellPaisa);
  const blendedUnitCostPaisa = qtyMicro > 0
    ? Math.round((alloc.totalCogsPaisa / qtyMicro) * MICRO)
    : safeFallbackCost;

  return {
    mode,
    effectiveSellPaisa,
    totalRevenuePaisa,
    totalCogsPaisa: alloc.totalCogsPaisa,
    grossProfitPaisa: totalRevenuePaisa - alloc.totalCogsPaisa,
    lines: qtyMicro > 0
      ? [
          {
            lotOrigin: alloc.draws.length === 1 && alloc.uncoveredMicro === 0 ? alloc.draws[0].origin : null,
            lotSequence: alloc.draws.length === 1 && alloc.uncoveredMicro === 0 ? alloc.draws[0].lotSequence : null,
            lotId: alloc.draws.length === 1 && alloc.uncoveredMicro === 0 ? alloc.draws[0].lotId : null,
            qtyMicro,
            unitSellPaisa: effectiveSellPaisa,
            unitCostPaisa: blendedUnitCostPaisa,
            lineRevenuePaisa: totalRevenuePaisa,
            lineCogsPaisa: alloc.totalCogsPaisa,
          },
        ]
      : [],
  };
}

/**
 * Plans exact lot restoration on customer sales return.
 *
 * 1. Primary path (exact pinning): restores ONLY back into the original lot(s)
 *    recorded in `owner_v2_sale_lot_draws` for that invoice+product (e.g. LOT-101 @ 550),
 *    never drifting into newer lots (e.g. LOT-102 @ 600) even if newer lots had sales.
 * 2. Legacy fallback: if `saleDraws` is empty (invoice created before migration 0039),
 *    falls back to reverse-FIFO across consumed lots.
 */
export function planExactReturnLotRestorations(
  saleDraws: readonly SaleLotDrawRecord[],
  returnQtyMicro: number,
  fallbackConsumedLots: readonly AvailableLotCandidate[] = [],
): readonly PlannedReturnLotRestoration[] {
  let remaining = Number.isSafeInteger(returnQtyMicro) && returnQtyMicro > 0 ? returnQtyMicro : 0;
  if (remaining === 0) return [];

  const plan: PlannedReturnLotRestoration[] = [];

  if (saleDraws.length > 0) {
    // Restore in reverse draw sequence (LIFO within the SAME invoice's draws, keeping exact lot)
    const orderedDraws = [...saleDraws].sort((a, b) => b.sequence - a.sequence);
    for (const draw of orderedDraws) {
      if (remaining <= 0) break;
      const returnable = Math.max(0, Number(draw.qtyMicro || 0) - Number(draw.returnedMicro || 0));
      const restore = Math.min(remaining, returnable);
      if (restore <= 0) continue;
      remaining -= restore;
      plan.push({
        saleDrawSequence: draw.sequence,
        lotOrigin: draw.lotOrigin,
        lotSequence: draw.lotSequence,
        lotId: formatLotId(draw.lotOrigin, draw.lotSequence),
        restoreMicro: restore,
        unitCostPaisa: Math.max(0, Math.trunc(Number(draw.unitCostPaisa || 0))),
        exactPinned: true,
      });
    }
    return plan;
  }

  // Legacy pre-0039 fallback: reverse-FIFO across consumed lots
  const orderedFallback = [...fallbackConsumedLots].sort(compareLotsNewestFirst);
  for (const lot of orderedFallback) {
    if (remaining <= 0) break;
    const capacity = Math.max(0, Number(lot.receivedMicro || 0) - Number(lot.qtyMicro || 0));
    const restore = Math.min(remaining, capacity);
    if (restore <= 0) continue;
    remaining -= restore;
    plan.push({
      saleDrawSequence: 0,
      lotOrigin: lot.origin,
      lotSequence: lot.sequence,
      lotId: formatLotId(lot.origin, lot.sequence),
      restoreMicro: restore,
      unitCostPaisa: Math.max(0, Math.trunc(Number(lot.unitCostPaisa || 0))),
      exactPinned: false,
    });
  }

  return plan;
}

async function hasTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  try {
    const res = await db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=? LIMIT 1")
      .bind(name)
      .all<{ readonly name?: string }>();
    return (
      res?.success === true &&
      Array.isArray(res.results) &&
      res.results.some((r) => r?.name === name)
    );
  } catch {
    return false;
  }
}

export async function readLotSellingPriceMode(db: D1DatabaseLike): Promise<LotSellingPriceMode> {
  if (!(await hasTable(db, 'settings'))) return 'latest_lot_price';
  const row = await db
    .prepare('SELECT value FROM settings WHERE key = ? LIMIT 1')
    .bind(LOT_SELLING_PRICE_SETTING_KEY)
    .first<{ readonly value?: string }>();
  return normalizeLotSellingPriceMode(row?.value);
}

export async function readLotSellingPriceMap(
  db: D1DatabaseLike,
  productId = '',
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (!(await hasTable(db, 'owner_v2_stock_lot_pricing'))) return map;
  const cleanProd = typeof productId === 'string' && productId.trim() ? productId.trim() : '';
  const res = cleanProd
    ? await db
        .prepare(
          'SELECT lot_origin, lot_sequence, unit_sell_paisa FROM owner_v2_stock_lot_pricing WHERE product_id = ?',
        )
        .bind(cleanProd)
        .all<{ readonly lot_origin: LotOrigin; readonly lot_sequence: number; readonly unit_sell_paisa: number }>()
    : await db
        .prepare('SELECT lot_origin, lot_sequence, unit_sell_paisa FROM owner_v2_stock_lot_pricing LIMIT 5000')
        .all<{ readonly lot_origin: LotOrigin; readonly lot_sequence: number; readonly unit_sell_paisa: number }>();

  for (const r of res?.results || []) {
    map.set(`${r.lot_origin}:${r.lot_sequence}`, Number(r.unit_sell_paisa || 0));
  }
  return map;
}

export function buildUpsertLotSellingPriceStmt(
  db: D1DatabaseLike,
  auth: ResolvedOwnerOrStaffAuthContext,
  {
    lotOrigin,
    lotSequence,
    productId,
    unitSellPaisa,
    reason = '',
    actorId,
    nowMs = Date.now(),
    extraGuardSql = '',
    extraGuardBinds = [],
  }: {
    readonly lotOrigin: LotOrigin;
    readonly lotSequence: number;
    readonly productId: string;
    readonly unitSellPaisa: number;
    readonly reason?: string;
    readonly actorId: string;
    readonly nowMs?: number;
    readonly extraGuardSql?: string;
    readonly extraGuardBinds?: readonly unknown[];
  },
): D1PreparedStatementLike {
  const guard = extraGuardSql ? ` AND ${extraGuardSql}` : '';
  return db
    .prepare(`
      INSERT INTO owner_v2_stock_lot_pricing(
        lot_origin, lot_sequence, product_id, unit_sell_paisa, reason_text, actor_id, updated_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?
      WHERE ${auth.sql}${guard}
      ON CONFLICT(lot_origin, lot_sequence) DO UPDATE SET
        unit_sell_paisa = excluded.unit_sell_paisa,
        reason_text = excluded.reason_text,
        actor_id = excluded.actor_id,
        updated_at_ms = excluded.updated_at_ms
      WHERE ${auth.sql}${guard}
    `)
    .bind(
      lotOrigin,
      lotSequence,
      productId,
      unitSellPaisa,
      reason,
      actorId,
      nowMs,
      ...auth.bindings,
      ...extraGuardBinds,
      ...auth.bindings,
      ...extraGuardBinds,
    );
}

/**
 * Mode 2: Updates a specific V1 or V2 stock lot's selling price with full SQL-time auth guard.
 */
export async function upsertOwnerLotSellingPrice(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject = 'owner',
    lotId,
    newSellingPrice,
    reason = '',
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly lotId?: unknown;
    readonly newSellingPrice?: unknown;
    readonly reason?: unknown;
    readonly nowMs?: number;
  } = {},
): Promise<
  | { readonly status: 'updated'; readonly lotId: string; readonly unitSell: number }
  | { readonly status: 'invalid' | 'not-found' | 'denied'; readonly message?: string }
> {
  const parsedLot = parseLotId(lotId);
  const sellPaisa = toPaisa(newSellingPrice);
  const cleanReason = cleanText(reason, 250);
  if (!parsedLot || sellPaisa === null || sellPaisa <= 0 || cleanReason === null) {
    return { status: 'invalid', message: 'Valid lotId and positive newSellingPrice are required.' };
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token);
  if (!auth) return { status: 'denied' };

  if (!(await hasTable(auth.db, 'owner_v2_stock_lot_pricing'))) {
    return { status: 'not-found', message: 'Lot pricing table not installed.' };
  }

  const lotTable = parsedLot.origin === 'v2' ? 'owner_v2_stock_lots' : 'owner_mvp_stock_lots';
  const lotWhere = parsedLot.origin === 'v2' ? "sequence = ? AND status = 'Active'" : 'sequence = ?';
  const lotRow = await auth.db
    .prepare(`SELECT product_id FROM ${lotTable} WHERE ${lotWhere} LIMIT 1`)
    .bind(parsedLot.sequence)
    .first<{ readonly product_id?: string }>();

  if (!lotRow?.product_id) {
    const gate = await auth.db
      .prepare(`SELECT ${auth.sql} AS allowed`)
      .bind(...auth.bindings)
      .first<{ readonly allowed?: number }>();
    return gate?.allowed === 1
      ? { status: 'not-found', message: 'Stock lot not found.' }
      : { status: 'denied' };
  }

  const actorId = 'google:' + String(ownerSubject || 'owner');
  const results = await auth.db.batch<D1QueryResultLike<{ readonly allowed?: number }>>([
    buildUpsertLotSellingPriceStmt(auth.db, auth, {
      lotOrigin: parsedLot.origin,
      lotSequence: parsedLot.sequence,
      productId: lotRow.product_id,
      unitSellPaisa: sellPaisa,
      reason: cleanReason,
      actorId,
      nowMs,
    }),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);

  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  return {
    status: 'updated',
    lotId: formatLotId(parsedLot.origin, parsedLot.sequence),
    unitSell: sellPaisa / 100,
  };
}

export function buildInsertSaleLotDrawStmts(
  db: D1DatabaseLike,
  auth: ResolvedOwnerOrStaffAuthContext,
  {
    saleSequence,
    invoiceId,
    lineNumber,
    productId,
    draws,
    nowMs = Date.now(),
    extraGuardSql = '',
    extraGuardBinds = [],
  }: {
    readonly saleSequence: number;
    readonly invoiceId: string;
    readonly lineNumber: number;
    readonly productId: string;
    readonly draws: readonly PlannedSaleLotDraw[];
    readonly nowMs?: number;
    readonly extraGuardSql?: string;
    readonly extraGuardBinds?: readonly unknown[];
  },
): D1PreparedStatementLike[] {
  const guard = extraGuardSql ? ` AND ${extraGuardSql}` : '';
  return draws.map((d) =>
    db
      .prepare(`
        INSERT INTO owner_v2_sale_lot_draws(
          sale_sequence, invoice_id, line_number, product_id,
          lot_origin, lot_sequence, qty_micro, returned_micro,
          unit_cost_paisa, unit_sell_paisa, created_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?
        WHERE ${auth.sql}${guard}
      `)
      .bind(
        saleSequence,
        invoiceId,
        lineNumber,
        productId,
        d.origin,
        d.lotSequence,
        d.takeMicro,
        d.unitCostPaisa,
        d.unitSellPaisa,
        nowMs,
        ...auth.bindings,
        ...extraGuardBinds,
      ),
  );
}

export async function recordV2SaleLotDraws(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    saleSequence,
    invoiceId,
    lineNumber = 1,
    productId,
    draws,
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly saleSequence: number;
    readonly invoiceId: string;
    readonly lineNumber?: number;
    readonly productId: string;
    readonly draws: readonly PlannedSaleLotDraw[];
    readonly nowMs?: number;
  },
): Promise<{ readonly status: 'recorded' | 'denied' | 'unavailable'; readonly count?: number }> {
  const auth = await resolveOwnerOrStaffAuthContext(scope, token);
  if (!auth) return { status: 'denied' };
  if (!(await hasTable(auth.db, 'owner_v2_sale_lot_draws'))) return { status: 'unavailable' };
  if (draws.length === 0) return { status: 'recorded', count: 0 };

  const stmts = [
    ...buildInsertSaleLotDrawStmts(auth.db, auth, {
      saleSequence,
      invoiceId,
      lineNumber,
      productId,
      draws,
      nowMs,
    }),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ];
  const results = await auth.db.batch<D1QueryResultLike<{ readonly allowed?: number }>>(stmts);
  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  return { status: 'recorded', count: draws.length };
}

export async function readSaleLotDrawsForInvoiceProduct(
  db: D1DatabaseLike,
  invoiceId: string,
  productId: string,
): Promise<SaleLotDrawRecord[]> {
  if (!(await hasTable(db, 'owner_v2_sale_lot_draws'))) return [];
  const res = await db
    .prepare(`
      SELECT sequence, sale_sequence, invoice_id, line_number, product_id,
             lot_origin, lot_sequence, qty_micro, returned_micro,
             unit_cost_paisa, unit_sell_paisa
      FROM owner_v2_sale_lot_draws
      WHERE invoice_id = ? AND product_id = ?
      ORDER BY sequence ASC
    `)
    .bind(invoiceId, productId)
    .all<{
      readonly sequence: number;
      readonly sale_sequence: number;
      readonly invoice_id: string;
      readonly line_number: number;
      readonly product_id: string;
      readonly lot_origin: LotOrigin;
      readonly lot_sequence: number;
      readonly qty_micro: number;
      readonly returned_micro: number;
      readonly unit_cost_paisa: number;
      readonly unit_sell_paisa: number;
    }>();

  return (res?.results || []).map((r) => ({
    sequence: Number(r.sequence),
    saleSequence: Number(r.sale_sequence),
    invoiceId: String(r.invoice_id),
    lineNumber: Number(r.line_number),
    productId: String(r.product_id),
    lotOrigin: r.lot_origin,
    lotSequence: Number(r.lot_sequence),
    qtyMicro: Number(r.qty_micro),
    returnedMicro: Number(r.returned_micro),
    unitCostPaisa: Number(r.unit_cost_paisa),
    unitSellPaisa: Number(r.unit_sell_paisa),
  }));
}

/**
 * Atomically restores returned quantity back into the EXACT original lot(s) drawn
 * on the invoice (e.g., LOT-101 @ 550/pcs), increments `returned_micro`, and records
 * `owner_return_lot_restorations` for Stock History and reversible return deletion.
 */
export async function restoreExactReturnLots(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    batchId,
    invoiceId,
    productId,
    returnQtyMicro,
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly batchId: string;
    readonly invoiceId: string;
    readonly productId: string;
    readonly returnQtyMicro: number;
    readonly nowMs?: number;
  },
): Promise<{
  readonly status: 'restored' | 'denied' | 'invalid';
  readonly restorations?: readonly PlannedReturnLotRestoration[];
}> {
  if (!batchId || !invoiceId || !productId || !Number.isSafeInteger(returnQtyMicro) || returnQtyMicro <= 0) {
    return { status: 'invalid' };
  }
  const auth = await resolveOwnerOrStaffAuthContext(scope, token);
  if (!auth) return { status: 'denied' };

  const [hasDrawsTable, hasRestorationsTable, hasV2Lots, hasV1Lots] = await Promise.all([
    hasTable(auth.db, 'owner_v2_sale_lot_draws'),
    hasTable(auth.db, 'owner_return_lot_restorations'),
    hasTable(auth.db, 'owner_v2_stock_lots'),
    hasTable(auth.db, 'owner_mvp_stock_lots'),
  ]);

  const saleDraws = hasDrawsTable
    ? await readSaleLotDrawsForInvoiceProduct(auth.db, invoiceId, productId)
    : [];

  const fallbackLots: AvailableLotCandidate[] = [];
  if (saleDraws.length === 0) {
    if (hasV2Lots) {
      const v2Res = await auth.db
        .prepare(`
          SELECT sequence, product_id, purchased_on, received_micro, qty_micro, unit_cost_paisa
          FROM owner_v2_stock_lots
          WHERE product_id = ? AND status = 'Active' AND qty_micro < received_micro
          ORDER BY purchased_on DESC, sequence DESC LIMIT 50
        `)
        .bind(productId)
        .all<{
          readonly sequence: number;
          readonly product_id: string;
          readonly purchased_on: string;
          readonly received_micro: number;
          readonly qty_micro: number;
          readonly unit_cost_paisa: number;
        }>();
      for (const r of v2Res?.results || []) {
        fallbackLots.push({
          origin: 'v2',
          sequence: Number(r.sequence),
          productId: String(r.product_id),
          purchasedOn: String(r.purchased_on || ''),
          receivedMicro: Number(r.received_micro || 0),
          qtyMicro: Number(r.qty_micro || 0),
          unitCostPaisa: Number(r.unit_cost_paisa || 0),
          unitSellPaisa: 0,
        });
      }
    }
    if (hasV1Lots) {
      const v1Res = await auth.db
        .prepare(`
          SELECT sequence, product_id, purchased_on, received_micro, qty_micro, unit_cost_paisa
          FROM owner_mvp_stock_lots
          WHERE product_id = ? AND qty_micro < received_micro
          ORDER BY purchased_on DESC, sequence DESC LIMIT 50
        `)
        .bind(productId)
        .all<{
          readonly sequence: number;
          readonly product_id: string;
          readonly purchased_on: string;
          readonly received_micro: number;
          readonly qty_micro: number;
          readonly unit_cost_paisa: number;
        }>();
      for (const r of v1Res?.results || []) {
        fallbackLots.push({
          origin: 'v1',
          sequence: Number(r.sequence),
          productId: String(r.product_id),
          purchasedOn: String(r.purchased_on || ''),
          receivedMicro: Number(r.received_micro || 0),
          qtyMicro: Number(r.qty_micro || 0),
          unitCostPaisa: Number(r.unit_cost_paisa || 0),
          unitSellPaisa: 0,
        });
      }
    }
  }

  const plan = planExactReturnLotRestorations(saleDraws, returnQtyMicro, fallbackLots);
  const stmts: D1PreparedStatementLike[] = [];

  for (const item of plan) {
    if (item.lotOrigin === 'v2' && hasV2Lots) {
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_v2_stock_lots
            SET qty_micro = MIN(received_micro, qty_micro + ?)
            WHERE sequence = ? AND status = 'Active' AND ${auth.sql}
          `)
          .bind(item.restoreMicro, item.lotSequence, ...auth.bindings),
      );
    } else if (item.lotOrigin === 'v1' && hasV1Lots) {
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_mvp_stock_lots
            SET qty_micro = MIN(received_micro, qty_micro + ?)
            WHERE sequence = ? AND ${auth.sql}
          `)
          .bind(item.restoreMicro, item.lotSequence, ...auth.bindings),
      );
    }
    if (hasDrawsTable && item.saleDrawSequence > 0) {
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_v2_sale_lot_draws
            SET returned_micro = MIN(qty_micro, returned_micro + ?)
            WHERE sequence = ? AND ${auth.sql}
          `)
          .bind(item.restoreMicro, item.saleDrawSequence, ...auth.bindings),
      );
    }
    if (hasRestorationsTable) {
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_return_lot_restorations(
              batch_id, invoice_id, product_id, sale_draw_sequence,
              lot_origin, lot_sequence, qty_micro, unit_cost_paisa, status, created_at_ms
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?
            WHERE ${auth.sql}
          `)
          .bind(
            batchId,
            invoiceId,
            productId,
            item.saleDrawSequence,
            item.lotOrigin,
            item.lotSequence,
            item.restoreMicro,
            item.unitCostPaisa,
            nowMs,
            ...auth.bindings,
          ),
      );
    }
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const results = await auth.db.batch<D1QueryResultLike<{ readonly allowed?: number }>>(stmts);
  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  return { status: 'restored', restorations: plan };
}

/**
 * Atomically reverses exact lot restorations when a Sales Return Batch is deleted.
 */
export async function reverseExactReturnLots(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, batchId }: { readonly token?: unknown; readonly batchId: string },
): Promise<{ readonly status: 'reversed' | 'denied' | 'not-found'; readonly count?: number }> {
  if (!batchId) return { status: 'not-found' };
  const auth = await resolveOwnerOrStaffAuthContext(scope, token);
  if (!auth) return { status: 'denied' };

  if (!(await hasTable(auth.db, 'owner_return_lot_restorations'))) {
    return { status: 'not-found' };
  }

  const rowsRes = await auth.db
    .prepare(`
      SELECT sequence, sale_draw_sequence, lot_origin, lot_sequence, qty_micro
      FROM owner_return_lot_restorations
      WHERE batch_id = ? AND status = 'Active'
      ORDER BY sequence ASC
    `)
    .bind(batchId)
    .all<{
      readonly sequence: number;
      readonly sale_draw_sequence: number;
      readonly lot_origin: LotOrigin;
      readonly lot_sequence: number;
      readonly qty_micro: number;
    }>();

  const rows = rowsRes?.results || [];
  if (rows.length === 0) {
    const gate = await auth.db
      .prepare(`SELECT ${auth.sql} AS allowed`)
      .bind(...auth.bindings)
      .first<{ readonly allowed?: number }>();
    return gate?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
  }

  const [hasDrawsTable, hasV2Lots, hasV1Lots] = await Promise.all([
    hasTable(auth.db, 'owner_v2_sale_lot_draws'),
    hasTable(auth.db, 'owner_v2_stock_lots'),
    hasTable(auth.db, 'owner_mvp_stock_lots'),
  ]);

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        UPDATE owner_return_lot_restorations
        SET status = 'Deleted'
        WHERE batch_id = ? AND status = 'Active' AND ${auth.sql}
        RETURNING sequence
      `)
      .bind(batchId, ...auth.bindings),
  ];

  const batchDeletedGuard = "EXISTS(SELECT 1 FROM owner_return_lot_restorations WHERE batch_id = ? AND status = 'Deleted')";

  for (const r of rows) {
    if (r.lot_origin === 'v2' && hasV2Lots) {
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_v2_stock_lots
            SET qty_micro = MAX(0, qty_micro - ?)
            WHERE sequence = ? AND status = 'Active' AND ${auth.sql} AND ${batchDeletedGuard}
          `)
          .bind(r.qty_micro, r.lot_sequence, ...auth.bindings, batchId),
      );
    } else if (r.lot_origin === 'v1' && hasV1Lots) {
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_mvp_stock_lots
            SET qty_micro = MAX(0, qty_micro - ?)
            WHERE sequence = ? AND ${auth.sql} AND ${batchDeletedGuard}
          `)
          .bind(r.qty_micro, r.lot_sequence, ...auth.bindings, batchId),
      );
    }
    if (hasDrawsTable && Number(r.sale_draw_sequence || 0) > 0) {
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_v2_sale_lot_draws
            SET returned_micro = MAX(0, returned_micro - ?)
            WHERE sequence = ? AND ${auth.sql} AND ${batchDeletedGuard}
          `)
          .bind(r.qty_micro, r.sale_draw_sequence, ...auth.bindings, batchId),
      );
    }
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const results = await auth.db.batch<D1QueryResultLike<{ readonly allowed?: number }>>(stmts);
  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  return { status: 'reversed', count: rows.length };
}

/**
 * Reads V2 chronological stock history events (V2 Purchases, V2 Sales, V2 Batch Sales
 * Returns with exact restored Lot ID + Lot Cost, and Purchase Returns) so
 * `Products -> Stock History` reflects 100% of V2 inventory movements.
 */
export async function readV2StockHistoryEvents(
  db: D1DatabaseLike,
  { productId = '', limit }: { readonly productId?: unknown; readonly limit?: number } = {},
): Promise<V2StockHistoryEvent[]> {
  const filterProd = typeof productId === 'string' && productId.trim() ? productId.trim() : '';
  if (filterProd && !PRODUCT_ID_RE.test(filterProd)) {
    throw new TypeError('Invalid product ID filter');
  }
  const rowLimit = Math.max(1, Math.min(5000, Math.trunc(Number(limit) || (filterProd ? 2000 : 300))));

  const [
    hasV2Purchases,
    hasV2PurchaseLines,
    hasV2Lots,
    hasV2Sales,
    hasV2SaleLines,
    hasSaleLotDraws,
    hasReturnBatches,
    hasReturnRestorations,
    hasPurchaseReturns,
  ] = await Promise.all([
    hasTable(db, 'owner_v2_purchases'),
    hasTable(db, 'owner_v2_purchase_lines'),
    hasTable(db, 'owner_v2_stock_lots'),
    hasTable(db, 'owner_v2_sales'),
    hasTable(db, 'owner_v2_sale_lines'),
    hasTable(db, 'owner_v2_sale_lot_draws'),
    hasTable(db, 'owner_return_batches'),
    hasTable(db, 'owner_return_lot_restorations'),
    hasTable(db, 'owner_purchase_returns'),
  ]);

  const events: V2StockHistoryEvent[] = [];

  // 1. V2 Purchases
  if (hasV2Purchases && hasV2PurchaseLines) {
    const lotJoin = hasV2Lots
      ? "LEFT JOIN owner_v2_stock_lots l ON l.purchase_sequence = pl.purchase_sequence AND l.line_number = pl.line_number AND l.status = 'Active'"
      : '';
    const lotCol = hasV2Lots ? 'l.sequence AS lot_seq' : 'NULL AS lot_seq';
    const sql = `
      SELECT p.purchase_id, p.purchase_date, p.supplier_name, p.created_at_ms,
             pl.line_number, pl.product_id, pl.quantity_micro, pl.unit_cost_paisa, ${lotCol}
      FROM owner_v2_purchase_lines pl
      JOIN owner_v2_purchases p ON p.sequence = pl.purchase_sequence
      ${lotJoin}
      WHERE p.status = 'Posted' ${filterProd ? 'AND pl.product_id = ?' : ''}
      ORDER BY p.created_at_ms DESC, pl.line_number ASC LIMIT ${rowLimit}
    `;
    const r = filterProd
      ? await db.prepare(sql).bind(filterProd).all<{
          readonly purchase_id: string;
          readonly purchase_date: string;
          readonly supplier_name: string;
          readonly created_at_ms: number;
          readonly line_number: number;
          readonly product_id: string;
          readonly quantity_micro: number;
          readonly unit_cost_paisa: number;
          readonly lot_seq: number | null;
        }>()
      : await db.prepare(sql).all<{
          readonly purchase_id: string;
          readonly purchase_date: string;
          readonly supplier_name: string;
          readonly created_at_ms: number;
          readonly line_number: number;
          readonly product_id: string;
          readonly quantity_micro: number;
          readonly unit_cost_paisa: number;
          readonly lot_seq: number | null;
        }>();
    for (const row of r?.results || []) {
      const lotId = row.lot_seq ? formatLotId('v2', Number(row.lot_seq)) : '';
      const unitCost = Number(row.unit_cost_paisa || 0) / 100;
      events.push({
        id: `V2PUR-${row.purchase_id}-${row.line_number}`,
        productId: row.product_id,
        date: row.purchase_date || dhakaTodayIso(row.created_at_ms),
        type: 'Purchase',
        qtyDelta: Number(row.quantity_micro || 0) / MICRO,
        balanceAfter: null,
        reference: row.purchase_id,
        lotId,
        unitCost,
        note: [row.supplier_name || 'Supplier', lotId ? `${lotId} @ ৳${unitCost}` : ''].filter(Boolean).join(' · '),
        createdAtMs: Number(row.created_at_ms || 0),
      });
    }
  }

  // 2. V2 Sales (with exact drawn lotId(s) from owner_v2_sale_lot_draws when present)
  if (hasV2Sales && hasV2SaleLines) {
    const drawLotsBySaleLine = new Map<string, string[]>();
    if (hasSaleLotDraws) {
      const drawSql = `
        SELECT sale_sequence, line_number, product_id, lot_origin, lot_sequence
        FROM owner_v2_sale_lot_draws
        ${filterProd ? 'WHERE product_id = ?' : ''}
        ORDER BY sequence ASC LIMIT ${Math.min(10000, rowLimit * 3)}
      `;
      const dRes = filterProd
        ? await db.prepare(drawSql).bind(filterProd).all<{
            readonly sale_sequence: number;
            readonly line_number: number;
            readonly product_id: string;
            readonly lot_origin: LotOrigin;
            readonly lot_sequence: number;
          }>()
        : await db.prepare(drawSql).all<{
            readonly sale_sequence: number;
            readonly line_number: number;
            readonly product_id: string;
            readonly lot_origin: LotOrigin;
            readonly lot_sequence: number;
          }>();
      for (const d of dRes?.results || []) {
        const key = `${d.sale_sequence}::${d.line_number}::${d.product_id}`;
        const formatted = formatLotId(d.lot_origin, Number(d.lot_sequence));
        const list = drawLotsBySaleLine.get(key) ?? [];
        if (!list.includes(formatted)) list.push(formatted);
        drawLotsBySaleLine.set(key, list);
      }
    }

    const sql = `
      SELECT s.sequence AS sale_sequence, s.invoice_id, s.sale_date, s.customer_name, s.created_at_ms,
             sl.line_number, sl.product_id, sl.quantity_micro, sl.unit_cost_paisa
      FROM owner_v2_sale_lines sl
      JOIN owner_v2_sales s ON s.sequence = sl.sale_sequence
      WHERE s.status = 'Posted' ${filterProd ? 'AND sl.product_id = ?' : ''}
      ORDER BY s.created_at_ms DESC, sl.line_number ASC LIMIT ${rowLimit}
    `;
    const r = filterProd
      ? await db.prepare(sql).bind(filterProd).all<{
          readonly sale_sequence: number;
          readonly invoice_id: string;
          readonly sale_date: string;
          readonly customer_name: string;
          readonly created_at_ms: number;
          readonly line_number: number;
          readonly product_id: string;
          readonly quantity_micro: number;
          readonly unit_cost_paisa: number;
        }>()
      : await db.prepare(sql).all<{
          readonly sale_sequence: number;
          readonly invoice_id: string;
          readonly sale_date: string;
          readonly customer_name: string;
          readonly created_at_ms: number;
          readonly line_number: number;
          readonly product_id: string;
          readonly quantity_micro: number;
          readonly unit_cost_paisa: number;
        }>();
    for (const row of r?.results || []) {
      const unitCost = Number(row.unit_cost_paisa || 0) / 100;
      const drawnLots = drawLotsBySaleLine.get(`${row.sale_sequence}::${row.line_number}::${row.product_id}`) ?? [];
      events.push({
        id: `V2SAL-${row.invoice_id}-${row.line_number}`,
        productId: row.product_id,
        date: row.sale_date || dhakaTodayIso(row.created_at_ms),
        type: 'Sale',
        qtyDelta: -(Number(row.quantity_micro || 0) / MICRO),
        balanceAfter: null,
        reference: row.invoice_id,
        lotId: drawnLots.join(', '),
        unitCost,
        note: row.customer_name || 'Walk-in Customer',
        createdAtMs: Number(row.created_at_ms || 0),
      });
    }
  }

  // 3. V2 Batch Sales Returns (prefer exact lot restorations when available)
  const restoredBatchProductKeys = new Set<string>();
  if (hasReturnRestorations && hasReturnBatches) {
    const sql = `
      SELECT rl.sequence, rl.batch_id, rl.invoice_id, rl.product_id,
             rl.lot_origin, rl.lot_sequence, rl.qty_micro, rl.unit_cost_paisa, rl.created_at_ms,
             rb.return_date, rb.reason_text
      FROM owner_return_lot_restorations rl
      JOIN owner_return_batches rb ON rb.batch_id = rl.batch_id
      WHERE rl.status = 'Active' AND rb.status = 'Active'
        ${filterProd ? 'AND rl.product_id = ?' : ''}
      ORDER BY rl.created_at_ms DESC, rl.sequence DESC LIMIT ${rowLimit}
    `;
    const r = filterProd
      ? await db.prepare(sql).bind(filterProd).all<{
          readonly sequence: number;
          readonly batch_id: string;
          readonly invoice_id: string;
          readonly product_id: string;
          readonly lot_origin: LotOrigin;
          readonly lot_sequence: number;
          readonly qty_micro: number;
          readonly unit_cost_paisa: number;
          readonly created_at_ms: number;
          readonly return_date: string;
          readonly reason_text: string;
        }>()
      : await db.prepare(sql).all<{
          readonly sequence: number;
          readonly batch_id: string;
          readonly invoice_id: string;
          readonly product_id: string;
          readonly lot_origin: LotOrigin;
          readonly lot_sequence: number;
          readonly qty_micro: number;
          readonly unit_cost_paisa: number;
          readonly created_at_ms: number;
          readonly return_date: string;
          readonly reason_text: string;
        }>();
    for (const row of r?.results || []) {
      const lotId = formatLotId(row.lot_origin, Number(row.lot_sequence));
      const unitCost = Number(row.unit_cost_paisa || 0) / 100;
      restoredBatchProductKeys.add(`${row.batch_id}::${row.product_id}`);
      events.push({
        id: `RETLOT-${row.sequence}`,
        productId: row.product_id,
        date: row.return_date || dhakaTodayIso(row.created_at_ms),
        type: 'Return',
        qtyDelta: Number(row.qty_micro || 0) / MICRO,
        balanceAfter: null,
        reference: row.batch_id,
        lotId,
        unitCost,
        note: [
          `Restored to ${lotId} (Cost ৳${unitCost})`,
          row.invoice_id ? `Invoice ${row.invoice_id}` : '',
          row.reason_text || '',
        ]
          .filter(Boolean)
          .join(' · '),
        createdAtMs: Number(row.created_at_ms || 0),
      });
    }
  }

  const itemProdFilterSql = filterProd
    ? ` AND json_type(items_json)='array' AND EXISTS(
        SELECT 1 FROM json_each(items_json) j
        WHERE json_type(j.value)='object'
          AND json_type(j.value, '$.productId')='text'
          AND trim(json_extract(j.value, '$.productId'))=?
      )`
    : '';

  if (hasReturnBatches) {
    const rbSql = `
        SELECT batch_id, invoice_id, return_date, items_json, reason_text, created_at_ms
        FROM owner_return_batches
        WHERE status = 'Active'${itemProdFilterSql}
        ORDER BY created_at_ms DESC LIMIT ${rowLimit}
      `;
    type ReturnBatchRow = {
      readonly batch_id: string;
      readonly invoice_id: string;
      readonly return_date: string;
      readonly items_json: string;
      readonly reason_text: string;
      readonly created_at_ms: number;
    };
    const rbRes = filterProd
      ? await db.prepare(rbSql).bind(filterProd).all<ReturnBatchRow>()
      : await db.prepare(rbSql).all<ReturnBatchRow>();

    for (const rb of rbRes?.results || []) {
      let items: Array<Record<string, unknown>> = [];
      try {
        const parsed = JSON.parse(rb.items_json || '[]');
        if (Array.isArray(parsed)) items = parsed;
      } catch {
        items = [];
      }
      for (let i = 0; i < items.length; i += 1) {
        const it = items[i];
        const pid = String(it?.productId || '');
        if (!pid || (filterProd && pid !== filterProd)) continue;
        if (restoredBatchProductKeys.has(`${rb.batch_id}::${pid}`)) continue;
        const qty = Number(it?.quantity ?? it?.returnQty ?? it?.qty ?? 0);
        if (!Number.isFinite(qty) || qty <= 0) continue;
        const inv = typeof it?.invoiceId === 'string' && it.invoiceId ? it.invoiceId : rb.invoice_id;
        events.push({
          id: `SRB-${rb.batch_id}-${i}`,
          productId: pid,
          date: rb.return_date || dhakaTodayIso(rb.created_at_ms),
          type: 'Return',
          qtyDelta: qty,
          balanceAfter: null,
          reference: rb.batch_id,
          lotId: '',
          unitCost: null,
          note: [inv ? `Invoice ${inv}` : '', rb.reason_text || 'Sales return'].filter(Boolean).join(' · '),
          createdAtMs: Number(rb.created_at_ms || 0),
        });
      }
    }
  }

  // 4. Purchase Returns
  if (hasPurchaseReturns) {
    const prSql = `
        SELECT return_id, purchase_sequence, return_date, items_json, reason_text, created_at_ms
        FROM owner_purchase_returns
        WHERE status = 'Active'${itemProdFilterSql}
        ORDER BY created_at_ms DESC LIMIT ${rowLimit}
      `;
    type PurchaseReturnRow = {
      readonly return_id: string;
      readonly purchase_sequence: number;
      readonly return_date: string;
      readonly items_json: string;
      readonly reason_text: string;
      readonly created_at_ms: number;
    };
    const prRes = filterProd
      ? await db.prepare(prSql).bind(filterProd).all<PurchaseReturnRow>()
      : await db.prepare(prSql).all<PurchaseReturnRow>();

    for (const pr of prRes?.results || []) {
      let items: Array<Record<string, unknown>> = [];
      try {
        const parsed = JSON.parse(pr.items_json || '[]');
        if (Array.isArray(parsed)) items = parsed;
      } catch {
        items = [];
      }
      for (let i = 0; i < items.length; i += 1) {
        const it = items[i];
        const pid = String(it?.productId || '');
        if (!pid || (filterProd && pid !== filterProd)) continue;
        const qty = Number(it?.quantity ?? it?.qty ?? 0);
        if (!Number.isFinite(qty) || qty <= 0) continue;
        const unitCost = Number(it?.unitCost ?? it?.unitPrice ?? 0);
        events.push({
          id: `PRT-${pr.return_id}-${i}`,
          productId: pid,
          date: pr.return_date || dhakaTodayIso(pr.created_at_ms),
          type: 'Purchase Return',
          qtyDelta: -qty,
          balanceAfter: null,
          reference: pr.return_id,
          lotId: '',
          unitCost: Number.isFinite(unitCost) && unitCost > 0 ? unitCost : null,
          note: pr.reason_text || 'Purchase return to supplier',
          createdAtMs: Number(pr.created_at_ms || 0),
        });
      }
    }
  }

  events.sort((a, b) => (b.createdAtMs - a.createdAtMs) || b.date.localeCompare(a.date));
  return events;
}
