/**
 * SherERP Live Parties & Ledgers Read Adapter (`/api/owner/parties`)
 * with Offline IndexedDB Snapshot Caching.
 *
 * - Uses HttpOnly cookie auth (`credentials: 'same-origin'`) with zero URL query parameters.
 * - Preserves ADR-007/ADR-008 strictly gross, independent role balances across all 7 roles
 *   (Customer, Supplier, Vendor, Lender, Borrower, Payee, Owner) — NEVER netting across roles.
 * - Persists verified online snapshots into IndexedDB (`snapshots['parties_directory']`).
 * - Fails closed on `401`/`403` without serving stale cached data.
 */
import {
  getBrowserOfflineDb,
  type SherErpOfflineDb,
} from './shererp-offline-db.ts';

export const PARTIES_SNAPSHOT_KEY = 'parties_directory';

export const CANONICAL_PARTY_ROLES = [
  'Customer',
  'Supplier',
  'Vendor',
  'Lender',
  'Borrower',
  'Payee',
  'Owner',
] as const;

export type SherErpPartyRole = (typeof CANONICAL_PARTY_ROLES)[number];

export interface SherErpPartyRoleBalance {
  readonly role: SherErpPartyRole;
  readonly receivablePaisa: number;
  readonly payablePaisa: number;
  readonly receivable: number;
  readonly payable: number;
}

export interface SherErpPartyRecord {
  readonly partyId: string;
  readonly displayName: string;
  readonly nameBn: string;
  readonly phone: string;
  readonly address: string;
  readonly status: string;
  readonly roles: readonly SherErpPartyRole[];
  readonly sourceIds: Readonly<Partial<Record<SherErpPartyRole, string>>>;
  readonly roleBalances: readonly SherErpPartyRoleBalance[];
}

export interface SherErpRoleGrossTotals {
  readonly receivablePaisa: number;
  readonly payablePaisa: number;
  readonly receivable: number;
  readonly payable: number;
}

export interface SherErpPartiesSummary {
  readonly totalParties: number;
  readonly activeParties: number;
  readonly multiRoleParties: number;
  readonly roleCounts: Readonly<Record<SherErpPartyRole, number>>;
  readonly grossByRole: Readonly<Record<SherErpPartyRole, SherErpRoleGrossTotals>>;
}

export interface SherErpPartiesPayload {
  readonly parties: readonly SherErpPartyRecord[];
  readonly summary: SherErpPartiesSummary;
}

export type PartiesDataSource =
  | 'live'
  | 'offline-cache'
  | 'empty-offline'
  | 'unauthorized'
  | 'error';

export interface SherErpPartiesResult {
  readonly source: PartiesDataSource;
  readonly data: SherErpPartiesPayload | null;
  readonly updatedAtMs: number | null;
  readonly error?: string;
}

export interface FetchSherErpPartiesOptions {
  readonly db?: SherErpOfflineDb;
  readonly fetchImpl?: typeof fetch;
  readonly isOnline?: () => boolean;
}

const ROLE_LOOKUP = new Map<string, SherErpPartyRole>(
  CANONICAL_PARTY_ROLES.map(role => [role.toLowerCase(), role]),
);

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function nonNegativePaisa(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num);
}

function normalizeRole(value: unknown): SherErpPartyRole | null {
  const key = asString(value).toLowerCase();
  return ROLE_LOOKUP.get(key) ?? null;
}

export function computePartiesSummary(
  parties: readonly SherErpPartyRecord[],
): SherErpPartiesSummary {
  const roleCounts = Object.fromEntries(
    CANONICAL_PARTY_ROLES.map(role => [role, 0]),
  ) as Record<SherErpPartyRole, number>;

  const grossAcc = Object.fromEntries(
    CANONICAL_PARTY_ROLES.map(role => [role, { receivablePaisa: 0, payablePaisa: 0 }]),
  ) as Record<SherErpPartyRole, { receivablePaisa: number; payablePaisa: number }>;

  let activeParties = 0;
  let multiRoleParties = 0;

  for (const party of parties) {
    if (party.status.toLowerCase() !== 'inactive') {
      activeParties += 1;
    }
    if (party.roles.length > 1) {
      multiRoleParties += 1;
    }
    for (const role of party.roles) {
      roleCounts[role] += 1;
    }
    for (const bal of party.roleBalances) {
      grossAcc[bal.role].receivablePaisa += bal.receivablePaisa;
      grossAcc[bal.role].payablePaisa += bal.payablePaisa;
    }
  }

  const grossByRole = Object.fromEntries(
    CANONICAL_PARTY_ROLES.map(role => [
      role,
      {
        receivablePaisa: grossAcc[role].receivablePaisa,
        payablePaisa: grossAcc[role].payablePaisa,
        receivable: grossAcc[role].receivablePaisa / 100,
        payable: grossAcc[role].payablePaisa / 100,
      },
    ]),
  ) as Record<SherErpPartyRole, SherErpRoleGrossTotals>;

  return {
    totalParties: parties.length,
    activeParties,
    multiRoleParties,
    roleCounts,
    grossByRole,
  };
}

export function normalizeSherErpParties(raw: unknown): SherErpPartiesPayload {
  const outer = asRecord(raw);
  const dataRec = asRecord(outer?.data);
  const rawList = Array.isArray(raw)
    ? raw
    : Array.isArray(dataRec?.parties)
      ? (dataRec!.parties as unknown[])
      : Array.isArray(outer?.parties)
        ? (outer!.parties as unknown[])
        : Array.isArray(outer?.data)
          ? (outer!.data as unknown[])
          : [];

  const parties: SherErpPartyRecord[] = [];
  const seenPartyIds = new Set<string>();

  for (const entry of rawList) {
    const rec = asRecord(entry);
    if (!rec) continue;

    const partyId = asString(rec.partyId ?? rec.party_id ?? rec.id);
    const displayName = asString(rec.displayName ?? rec.display_name ?? rec.name);
    if (!partyId && !displayName) continue;

    const resolvedId = partyId || displayName;
    if (seenPartyIds.has(resolvedId)) continue;
    seenPartyIds.add(resolvedId);

    const roleSet = new Set<SherErpPartyRole>();
    if (Array.isArray(rec.roles)) {
      for (const r of rec.roles) {
        const canonical = normalizeRole(r);
        if (canonical) roleSet.add(canonical);
      }
    }

    const sourceIds: Partial<Record<SherErpPartyRole, string>> = {};
    const rawSourceIds = asRecord(rec.sourceIds ?? rec.source_ids);
    if (rawSourceIds) {
      for (const [k, v] of Object.entries(rawSourceIds)) {
        const canonical = normalizeRole(k);
        const idVal = asString(v);
        if (canonical && idVal) {
          sourceIds[canonical] = idVal;
          roleSet.add(canonical);
        }
      }
    }

    const balanceMap = new Map<SherErpPartyRole, SherErpPartyRoleBalance>();
    const rawBalances = Array.isArray(rec.roleBalances)
      ? rec.roleBalances
      : Array.isArray(rec.role_balances)
        ? rec.role_balances
        : [];
    for (const item of rawBalances) {
      const bRec = asRecord(item);
      if (!bRec) continue;
      const canonical = normalizeRole(bRec.role);
      if (!canonical) continue;
      roleSet.add(canonical);
      const receivablePaisa =
        bRec.receivablePaisa !== undefined
          ? nonNegativePaisa(bRec.receivablePaisa)
          : bRec.receivable_paisa !== undefined
            ? nonNegativePaisa(bRec.receivable_paisa)
            : Math.round(nonNegativePaisa(Number(bRec.receivable ?? 0) * 100));
      const payablePaisa =
        bRec.payablePaisa !== undefined
          ? nonNegativePaisa(bRec.payablePaisa)
          : bRec.payable_paisa !== undefined
            ? nonNegativePaisa(bRec.payable_paisa)
            : Math.round(nonNegativePaisa(Number(bRec.payable ?? 0) * 100));
      balanceMap.set(canonical, {
        role: canonical,
        receivablePaisa,
        payablePaisa,
        receivable: receivablePaisa / 100,
        payable: payablePaisa / 100,
      });
    }

    const roles = CANONICAL_PARTY_ROLES.filter(r => roleSet.has(r));
    const roleBalances = roles.map(
      role =>
        balanceMap.get(role) ?? {
          role,
          receivablePaisa: 0,
          payablePaisa: 0,
          receivable: 0,
          payable: 0,
        },
    );

    parties.push({
      partyId: resolvedId,
      displayName: displayName || resolvedId,
      nameBn: asString(rec.nameBn ?? rec.name_bn),
      phone: asString(rec.phone ?? rec.mobile),
      address: asString(rec.address),
      status: asString(rec.status) || 'Active',
      roles,
      sourceIds,
      roleBalances,
    });
  }

  return {
    parties,
    summary: computePartiesSummary(parties),
  };
}

export async function fetchSherErpParties(
  options: FetchSherErpPartiesOptions = {},
): Promise<SherErpPartiesResult> {
  const db = options.db ?? getBrowserOfflineDb();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const checkOnline =
    options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));

  const readCached = async (): Promise<SherErpPartiesResult> => {
    const cached = await db.getSnapshot<SherErpPartiesPayload>(PARTIES_SNAPSHOT_KEY);
    if (cached && cached.data && Array.isArray(cached.data.parties)) {
      const normalized = normalizeSherErpParties({ parties: cached.data.parties });
      return {
        source: 'offline-cache',
        data: normalized,
        updatedAtMs: cached.updatedAtMs,
      };
    }
    return {
      source: 'empty-offline',
      data: null,
      updatedAtMs: null,
    };
  };

  if (!checkOnline()) {
    return readCached();
  }

  let res: Response;
  try {
    res = await fetchImpl('/api/owner/parties', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
  } catch (err) {
    const cached = await readCached();
    if (cached.source === 'offline-cache') return cached;
    return {
      source: 'error',
      data: null,
      updatedAtMs: null,
      error: err instanceof Error ? err.message : 'Network error loading parties directory',
    };
  }

  if (res.status === 401 || res.status === 403) {
    return {
      source: 'unauthorized',
      data: null,
      updatedAtMs: null,
      error: 'Session expired. Sign in again to load live parties & ledgers.',
    };
  }

  if (!res.ok) {
    const cached = await readCached();
    if (cached.source === 'offline-cache') return cached;
    return {
      source: 'error',
      data: null,
      updatedAtMs: null,
      error: `Parties directory unavailable (HTTP ${res.status})`,
    };
  }

  try {
    const body = await res.json();
    const payload = normalizeSherErpParties(body);
    const saved = await db.putSnapshot<SherErpPartiesPayload>(PARTIES_SNAPSHOT_KEY, payload);
    return {
      source: 'live',
      data: payload,
      updatedAtMs: saved.updatedAtMs,
    };
  } catch (err) {
    const cached = await readCached();
    if (cached.source === 'offline-cache') return cached;
    return {
      source: 'error',
      data: null,
      updatedAtMs: null,
      error: err instanceof Error ? err.message : 'Invalid parties directory response',
    };
  }
}
