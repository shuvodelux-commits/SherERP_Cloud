/**
 * Crash-safe local POS Cart Auto-Draft persistence helper (Rule 15A).
 * Scoped per (shopId, userId), expires after 24h, and fails closed on corrupt JSON.
 */

export interface PosAutoDraftLine {
  readonly productId: string;
  readonly qty: string;
  readonly secondaryQty: string;
  readonly unitQuantities?: Record<string, string>;
  readonly unit: string;
  readonly price: string;
  readonly lotId?: string;
  readonly serials: string[];
  readonly tileRequest?: unknown;
  readonly tileSnapshot?: unknown;
}

export interface PosAutoDraftPayment {
  readonly id: string;
  readonly method: string;
  readonly account: string;
  readonly amount: string;
}

export interface PosAutoDraftCustomerDetails {
  readonly name: string;
  readonly phone: string;
  readonly guardianName: string;
  readonly address: string;
}

export interface PosAutoDraftSnapshot {
  readonly savedAtMs: number;
  readonly lines: PosAutoDraftLine[];
  readonly discount: string;
  readonly discountMode: 'amount' | 'percent';
  readonly payments: PosAutoDraftPayment[];
  readonly customerId?: string;
  readonly customerDetails: PosAutoDraftCustomerDetails;
  readonly keepExcessAsAdvance?: boolean;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const PREFIX = 'hisabiq_pos_autodraft_v1';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

function sanitizeSegment(raw: string | null | undefined, fallback: string): string {
  const s = String(raw ?? '').trim().replace(/[^A-Za-z0-9_.-]/g, '_');
  return s || fallback;
}

export function buildPosAutoDraftKey(
  shopId?: string | null,
  userId?: string | null,
): string {
  return `${PREFIX}:${sanitizeSegment(shopId, 'default')}:${sanitizeSegment(userId, 'owner')}`;
}

export function readPosAutoDraft(
  storage: StorageLike | null | undefined,
  key: string,
  nowMs: number = Date.now(),
): PosAutoDraftSnapshot | null {
  if (!storage || !key) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PosAutoDraftSnapshot> | null;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.lines) || parsed.lines.length === 0) {
      return null;
    }
    const savedAtMs = typeof parsed.savedAtMs === 'number' && Number.isFinite(parsed.savedAtMs)
      ? parsed.savedAtMs
      : 0;
    if (savedAtMs <= 0 || nowMs - savedAtMs > MAX_AGE_MS) {
      try { storage.removeItem(key); } catch { /* ignore */ }
      return null;
    }
    const lines = parsed.lines.filter(
      (l): l is PosAutoDraftLine =>
        Boolean(l && typeof l === 'object' && typeof l.productId === 'string' && l.productId.trim().length > 0),
    );
    if (lines.length === 0) return null;
    const cd = parsed.customerDetails && typeof parsed.customerDetails === 'object'
      ? parsed.customerDetails
      : { name: '', phone: '', guardianName: '', address: '' };
    return {
      savedAtMs,
      lines,
      discount: typeof parsed.discount === 'string' ? parsed.discount : '',
      discountMode: parsed.discountMode === 'percent' ? 'percent' : 'amount',
      payments: Array.isArray(parsed.payments) ? parsed.payments : [],
      customerId: typeof parsed.customerId === 'string' && parsed.customerId ? parsed.customerId : undefined,
      customerDetails: {
        name: typeof cd.name === 'string' ? cd.name : '',
        phone: typeof cd.phone === 'string' ? cd.phone : '',
        guardianName: typeof cd.guardianName === 'string' ? cd.guardianName : '',
        address: typeof cd.address === 'string' ? cd.address : '',
      },
      keepExcessAsAdvance: parsed.keepExcessAsAdvance === true,
    };
  } catch {
    return null;
  }
}

export function writePosAutoDraft(
  storage: StorageLike | null | undefined,
  key: string,
  snapshot: PosAutoDraftSnapshot,
): void {
  if (!storage || !key) return;
  try {
    if (!snapshot.lines || snapshot.lines.length === 0) {
      storage.removeItem(key);
      return;
    }
    storage.setItem(key, JSON.stringify(snapshot));
  } catch {
    // Ignore quota / privacy mode errors
  }
}

export function clearPosAutoDraft(
  storage: StorageLike | null | undefined,
  key: string,
): void {
  if (!storage || !key) return;
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}
