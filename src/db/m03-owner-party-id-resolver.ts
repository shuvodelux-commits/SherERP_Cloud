/**
 * M03/M08 Wave 1 · Lane 3: Shared Unified Party (`PTY-`) <-> Role Source ID Resolver,
 * Bangladesh Phone Normalization, 7-Role Gross Balance Preservation (ADR-007),
 * Action Route Mapping, and Duplicate-Phone Confirm-Role-Link UI State Helper.
 *
 * Strictly erasable TypeScript, fail-closed, zero cross-role auto-netting,
 * direct awaited D1 terminals (Run 2 AST safe).
 */
import type { D1DatabaseLike } from '../types/worker-env.js';

export type CanonicalPartyRole =
  | 'Customer'
  | 'Supplier'
  | 'Vendor'
  | 'Owner'
  | 'Lender'
  | 'Borrower'
  | 'Payee';

export type ResolverPartyRole = CanonicalPartyRole | 'Finance';

export type PartyRoleActionKind =
  | 'payment'
  | 'refund'
  | 'vendor_entry'
  | 'finance'
  | 'expense';

export interface PartyRoleBalanceSnapshot {
  readonly role: CanonicalPartyRole;
  readonly receivablePaisa: number;
  readonly payablePaisa: number;
}

export interface PreservedPartyIdentity {
  readonly partyId: string;
  readonly displayName: string;
  readonly phone: string;
  readonly normalizedPhone: string;
  readonly roles: CanonicalPartyRole[];
  readonly sourceIds: Partial<Record<CanonicalPartyRole, string>>;
  readonly roleBalances: PartyRoleBalanceSnapshot[];
}

export interface PartyRoleActionRoute {
  readonly role: CanonicalPartyRole;
  readonly action: PartyRoleActionKind;
  readonly endpoint: string;
  readonly idField: 'customerId' | 'supplierId' | 'vendorId' | 'personId' | 'payeeId';
  readonly targetId: string;
  readonly isResolvedSourceId: boolean;
}

export interface DuplicatePhoneConflictInfo {
  readonly status?: string;
  readonly code?: string;
  readonly existingPartyId: string;
  readonly displayName: string;
  readonly roles: readonly string[];
  readonly message?: string;
}

export interface DuplicatePhoneConfirmState {
  readonly requiresConfirmation: true;
  readonly existingPartyId: string;
  readonly displayName: string;
  readonly existingRoles: CanonicalPartyRole[];
  readonly rolesToAttach: CanonicalPartyRole[];
  readonly canAttachNewRoles: boolean;
  readonly buildConfirmPayload: (
    baseInput: Record<string, unknown>,
  ) => Record<string, unknown> & {
    readonly confirmAttachToPartyId: string;
    readonly roles: CanonicalPartyRole[];
  };
}

export type ResolvePartyRoleSourceIdResult =
  | {
      readonly status: 'ok';
      readonly sourceId: string;
      readonly partyId?: string;
      readonly viaParty: boolean;
    }
  | {
      readonly status: 'invalid' | 'not-found' | 'conflict';
      readonly code?: 'PARTY_ROLE_NOT_FOUND' | 'PARTY_ROLE_INACTIVE' | 'PARTY_ROLE_LINK_AMBIGUOUS';
      readonly message: string;
    };

export const CANONICAL_PARTY_ROLES: readonly CanonicalPartyRole[] = Object.freeze([
  'Customer',
  'Supplier',
  'Vendor',
  'Owner',
  'Lender',
  'Borrower',
  'Payee',
]);

const ROLE_SET: ReadonlySet<string> = new Set(CANONICAL_PARTY_ROLES);
const PARTY_ID_RE = /^PTY-(?:CUS-)?[0-9]{6,}$/;
const CUS_ID_RE = /^CUS-[0-9]{6,}$/;
const SUP_ID_RE = /^SUP-[0-9]{6,}$/;
const VND_ID_RE = /^[A-Za-z0-9_-]{6,32}$/;
const FINP_ID_RE = /^[A-Za-z0-9_-]{6,32}$/;
const PAYEE_ID_RE = /^[A-Za-z0-9_-]{6,40}$/;

interface TableExistsRow {
  readonly ok?: number;
}

interface PartyStatusRow {
  readonly party_id: string;
  readonly status: string;
}

interface RoleStatusRow {
  readonly status: string;
}

interface SourceStatusRow {
  readonly source_id: string;
  readonly status: string;
  readonly roles_json?: string | null;
}

/**
 * Normalizes Bangladesh / international phone strings for strict duplicate-phone detection:
 * - Strips non-digits (spaces, dashes, parentheses, plus signs)
 * - Normalizes `008801...` or `8801...` -> `01...`
 * - Blank / whitespace returns `''` (multiple blank-phone parties remain allowed)
 */
export function normalizePartyPhone(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('008801') && digits.length === 15) return digits.slice(4);
  if (digits.startsWith('8801') && digits.length === 13) return digits.slice(2);
  return digits;
}

export function isUnifiedPartyId(raw: unknown): raw is string {
  return typeof raw === 'string' && PARTY_ID_RE.test(raw.trim());
}

/**
 * Preserves all 7 role `sourceIds` and per-role gross `{ receivablePaisa, payablePaisa }`
 * strictly without cross-role auto-netting (ADR-007).
 */
export function preservePartySourceIdsAndGrossBalances(
  rawParty: Record<string, unknown>,
): PreservedPartyIdentity {
  const partyId = String(rawParty.partyId ?? rawParty.id ?? '').trim();
  const displayName = String(rawParty.displayName ?? rawParty.name ?? '').trim();
  const phone = typeof rawParty.phone === 'string' ? rawParty.phone.trim() : '';
  const rawSourceIds =
    rawParty.sourceIds && typeof rawParty.sourceIds === 'object' && !Array.isArray(rawParty.sourceIds)
      ? (rawParty.sourceIds as Record<string, unknown>)
      : {};
  const sourceIds: Partial<Record<CanonicalPartyRole, string>> = {};
  for (const role of CANONICAL_PARTY_ROLES) {
    const val = rawSourceIds[role];
    if (typeof val === 'string' && val.trim()) {
      sourceIds[role] = val.trim();
    }
  }

  const rawRoles = Array.isArray(rawParty.roles) ? rawParty.roles : [];
  const roleSet = new Set<CanonicalPartyRole>();
  for (const r of rawRoles) {
    if (typeof r === 'string' && ROLE_SET.has(r)) roleSet.add(r as CanonicalPartyRole);
  }
  for (const r of Object.keys(sourceIds) as CanonicalPartyRole[]) {
    roleSet.add(r);
  }
  const roles = CANONICAL_PARTY_ROLES.filter((r) => roleSet.has(r));

  const rawBalances = Array.isArray(rawParty.roleBalances) ? rawParty.roleBalances : [];
  const balByRole = new Map<CanonicalPartyRole, PartyRoleBalanceSnapshot>();
  for (const item of rawBalances) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.role !== 'string' || !ROLE_SET.has(rec.role)) continue;
    const role = rec.role as CanonicalPartyRole;
    const receivablePaisa = Math.max(0, Math.round(Number(rec.receivablePaisa || 0)));
    const payablePaisa = Math.max(0, Math.round(Number(rec.payablePaisa || 0)));
    balByRole.set(role, { role, receivablePaisa, payablePaisa });
  }
  const roleBalances: PartyRoleBalanceSnapshot[] = roles.map(
    (role) => balByRole.get(role) ?? { role, receivablePaisa: 0, payablePaisa: 0 },
  );

  return {
    partyId,
    displayName,
    phone,
    normalizedPhone: normalizePartyPhone(phone),
    roles,
    sourceIds,
    roleBalances,
  };
}

/**
 * Canonical role -> endpoint + payload ID field + target ID router for Parties & Counter UI.
 * Ensures Supplier payments ALWAYS route to Supplier endpoints with `supplierId`, never Customer API.
 */
export function resolvePartyRoleActionRoute(
  party: {
    readonly partyId?: string;
    readonly id?: string;
    readonly sourceIds?: Partial<Record<CanonicalPartyRole, string>>;
  },
  role: CanonicalPartyRole,
  action: PartyRoleActionKind,
): PartyRoleActionRoute {
  const sourceId = typeof party.sourceIds?.[role] === 'string' ? party.sourceIds[role]!.trim() : '';
  const fallbackPartyId = String(party.partyId ?? party.id ?? '').trim();
  const targetId = sourceId || fallbackPartyId;
  const isResolvedSourceId = Boolean(sourceId);

  if (role === 'Supplier') {
    return {
      role,
      action,
      endpoint:
        action === 'refund'
          ? '/api/owner/party-rules/supplier-advance-refund'
          : '/api/owner/party-rules/supplier-payments',
      idField: 'supplierId',
      targetId,
      isResolvedSourceId,
    };
  }
  if (role === 'Customer') {
    return {
      role,
      action,
      endpoint:
        action === 'refund'
          ? '/api/owner/counter/customers/refund'
          : '/api/owner/party-rules/customer-payments',
      idField: 'customerId',
      targetId,
      isResolvedSourceId,
    };
  }
  if (role === 'Vendor') {
    return {
      role,
      action,
      endpoint: '/api/owner/vendors/entry',
      idField: 'vendorId',
      targetId,
      isResolvedSourceId,
    };
  }
  if (role === 'Payee') {
    return {
      role,
      action,
      endpoint: '/api/owner/expenses',
      idField: 'payeeId',
      targetId,
      isResolvedSourceId,
    };
  }
  return {
    role,
    action,
    endpoint: '/api/owner/finance/transactions',
    idField: 'personId',
    targetId,
    isResolvedSourceId,
  };
}

/**
 * Builds the explicit human-confirmation UI flow state from a `409 PARTY_DUPLICATE_PHONE_EXISTS` response.
 * Zero silent auto-merge: computes ONLY the new roles not yet attached to `existingPartyId`.
 */
export function buildDuplicatePhoneConfirmState(
  conflict: DuplicatePhoneConflictInfo,
  requestedRoles: readonly string[],
): DuplicatePhoneConfirmState {
  const existingRoles = CANONICAL_PARTY_ROLES.filter((r) => conflict.roles.includes(r));
  const existingSet = new Set<string>(existingRoles);
  const rolesToAttach = CANONICAL_PARTY_ROLES.filter(
    (r) => requestedRoles.includes(r) && !existingSet.has(r),
  );
  return {
    requiresConfirmation: true,
    existingPartyId: conflict.existingPartyId,
    displayName: conflict.displayName,
    existingRoles,
    rolesToAttach,
    canAttachNewRoles: rolesToAttach.length > 0,
    buildConfirmPayload(baseInput: Record<string, unknown>) {
      return {
        ...baseInput,
        confirmAttachToPartyId: conflict.existingPartyId,
        roles: [...rolesToAttach],
      };
    },
  };
}

async function hasTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`)
    .bind(name)
    .first<TableExistsRow>();
  return row?.ok === 1;
}

function isDirectSourceIdForRole(id: string, role: ResolverPartyRole): boolean {
  if (PARTY_ID_RE.test(id)) return false;
  if (role === 'Customer') return CUS_ID_RE.test(id);
  if (role === 'Supplier') return SUP_ID_RE.test(id);
  if (role === 'Vendor') return VND_ID_RE.test(id);
  if (role === 'Payee') return PAYEE_ID_RE.test(id);
  return FINP_ID_RE.test(id);
}

/**
 * Resolves either a direct role source ID (`CUS-`/`SUP-`/`VND-`/`FINP-`/`PAYEE-`)
 * or an unambiguous unified `PTY-` ID to its active role source ID.
 *
 * Fail-closed rules:
 * - Missing party or missing role -> `{ status: 'not-found', code: 'PARTY_ROLE_NOT_FOUND' }` (404)
 * - Inactive party, inactive role, or inactive role master -> `{ status: 'conflict', code: 'PARTY_ROLE_INACTIVE' }` (409)
 * - 2+ active role links on the same `PTY-` -> `{ status: 'conflict', code: 'PARTY_ROLE_LINK_AMBIGUOUS' }` (409)
 */
export async function resolvePartyRoleSourceId(
  db: D1DatabaseLike | null | undefined,
  {
    id,
    role,
  }: {
    readonly id: unknown;
    readonly role: ResolverPartyRole;
  },
): Promise<ResolvePartyRoleSourceIdResult> {
  if (typeof id !== 'string') {
    return { status: 'invalid', message: `Valid ${role} ID is required.` };
  }
  const cleanId = id.trim();
  if (!cleanId) {
    return { status: 'invalid', message: `Valid ${role} ID is required.` };
  }

  // Direct canonical role ID passthrough
  if (isDirectSourceIdForRole(cleanId, role)) {
    return { status: 'ok', sourceId: cleanId, viaParty: false };
  }

  if (!PARTY_ID_RE.test(cleanId)) {
    return { status: 'invalid', message: `Invalid ${role} or Party ID.` };
  }
  if (!db || typeof db.prepare !== 'function') {
    return { status: 'invalid', message: 'Database unavailable for Party ID resolution.' };
  }

  const partyRow = await db
    .prepare(`SELECT party_id, status FROM parties WHERE party_id=? LIMIT 1`)
    .bind(cleanId)
    .first<PartyStatusRow>();
  if (!partyRow) {
    return { status: 'not-found', code: 'PARTY_ROLE_NOT_FOUND', message: 'Party not found.' };
  }
  if (partyRow.status !== 'ACTIVE') {
    return { status: 'conflict', code: 'PARTY_ROLE_INACTIVE', message: 'Party is inactive.' };
  }

  if (role === 'Customer') {
    const roleRow = await db
      .prepare(`SELECT status FROM party_roles WHERE party_id=? AND role=? LIMIT 1`)
      .bind(cleanId, 'Customer')
      .first<RoleStatusRow>();
    if (roleRow && roleRow.status !== 'ACTIVE') {
      return { status: 'conflict', code: 'PARTY_ROLE_INACTIVE', message: 'Customer role is inactive on this Party.' };
    }
    const res = await db
      .prepare(`SELECT customer_id AS source_id, status FROM owner_customer_master WHERE party_id=? LIMIT 2`)
      .bind(cleanId)
      .all<SourceStatusRow>();
    const rows = Array.isArray(res?.results) ? res.results : [];
    const active = rows.filter((r) => r.status === 'Active');
    if (active.length > 1) {
      return { status: 'conflict', code: 'PARTY_ROLE_LINK_AMBIGUOUS', message: 'Multiple active Customer records are linked to this Party.' };
    }
    if (active.length === 1) {
      return { status: 'ok', sourceId: active[0].source_id, partyId: cleanId, viaParty: true };
    }
    if (rows.length > 0) {
      return { status: 'conflict', code: 'PARTY_ROLE_INACTIVE', message: 'Customer account for this Party is inactive.' };
    }
    return { status: 'not-found', code: 'PARTY_ROLE_NOT_FOUND', message: 'Party does not have an active Customer role.' };
  }

  if (role === 'Supplier') {
    const roleRow = await db
      .prepare(`SELECT status FROM party_roles WHERE party_id=? AND role=? LIMIT 1`)
      .bind(cleanId, 'Supplier')
      .first<RoleStatusRow>();
    if (roleRow && roleRow.status !== 'ACTIVE') {
      return { status: 'conflict', code: 'PARTY_ROLE_INACTIVE', message: 'Supplier role is inactive on this Party.' };
    }
    const res = await db
      .prepare(`SELECT supplier_id AS source_id, status FROM owner_supplier_master WHERE party_id=? LIMIT 2`)
      .bind(cleanId)
      .all<SourceStatusRow>();
    const rows = Array.isArray(res?.results) ? res.results : [];
    const active = rows.filter((r) => r.status === 'Active');
    if (active.length > 1) {
      return { status: 'conflict', code: 'PARTY_ROLE_LINK_AMBIGUOUS', message: 'Multiple active Supplier records are linked to this Party.' };
    }
    if (active.length === 1) {
      return { status: 'ok', sourceId: active[0].source_id, partyId: cleanId, viaParty: true };
    }
    if (rows.length > 0) {
      return { status: 'conflict', code: 'PARTY_ROLE_INACTIVE', message: 'Supplier account for this Party is inactive.' };
    }
    return { status: 'not-found', code: 'PARTY_ROLE_NOT_FOUND', message: 'Party does not have an active Supplier role.' };
  }

  if (!(await hasTable(db, 'owner_party_role_links'))) {
    return { status: 'not-found', code: 'PARTY_ROLE_NOT_FOUND', message: `Party role ${role} link table unavailable.` };
  }

  if (role === 'Vendor') {
    const roleRow = await db
      .prepare(`SELECT status FROM party_roles WHERE party_id=? AND role=? LIMIT 1`)
      .bind(cleanId, 'Vendor')
      .first<RoleStatusRow>();
    if (roleRow && roleRow.status !== 'ACTIVE') {
      return { status: 'conflict', code: 'PARTY_ROLE_INACTIVE', message: 'Vendor role is inactive on this Party.' };
    }
    const res = await db
      .prepare(`
        SELECT l.source_id, v.status
        FROM owner_party_role_links l
        LEFT JOIN owner_vendors v ON v.vendor_id = l.source_id
        WHERE l.party_id=? AND l.role=?
        LIMIT 2
      `)
      .bind(cleanId, 'Vendor')
      .all<SourceStatusRow>();
    const rows = Array.isArray(res?.results) ? res.results : [];
    const active = rows.filter((r) => r.status === 'Active');
    if (active.length > 1) {
      return { status: 'conflict', code: 'PARTY_ROLE_LINK_AMBIGUOUS', message: 'Multiple active Vendor links exist on this Party.' };
    }
    if (active.length === 1) {
      return { status: 'ok', sourceId: active[0].source_id, partyId: cleanId, viaParty: true };
    }
    if (rows.length > 0) {
      return { status: 'conflict', code: 'PARTY_ROLE_INACTIVE', message: 'Vendor account for this Party is inactive.' };
    }
    return { status: 'not-found', code: 'PARTY_ROLE_NOT_FOUND', message: 'Party does not have an active Vendor role.' };
  }

  if (role === 'Payee') {
    const roleRow = await db
      .prepare(`SELECT status FROM party_roles WHERE party_id=? AND role=? LIMIT 1`)
      .bind(cleanId, 'Payee')
      .first<RoleStatusRow>();
    if (roleRow && roleRow.status !== 'ACTIVE') {
      return { status: 'conflict', code: 'PARTY_ROLE_INACTIVE', message: 'Payee role is inactive on this Party.' };
    }
    const res = await db
      .prepare(`
        SELECT l.source_id, p.status
        FROM owner_party_role_links l
        LEFT JOIN owner_expense_payees p ON p.payee_id = l.source_id
        WHERE l.party_id=? AND l.role=?
        LIMIT 2
      `)
      .bind(cleanId, 'Payee')
      .all<SourceStatusRow>();
    const rows = Array.isArray(res?.results) ? res.results : [];
    const active = rows.filter((r) => r.status === 'Active');
    if (active.length > 1) {
      return { status: 'conflict', code: 'PARTY_ROLE_LINK_AMBIGUOUS', message: 'Multiple active Payee links exist on this Party.' };
    }
    if (active.length === 1) {
      return { status: 'ok', sourceId: active[0].source_id, partyId: cleanId, viaParty: true };
    }
    if (rows.length > 0) {
      return { status: 'conflict', code: 'PARTY_ROLE_INACTIVE', message: 'Payee record for this Party is inactive.' };
    }
    return { status: 'not-found', code: 'PARTY_ROLE_NOT_FOUND', message: 'Party does not have an active Payee role.' };
  }

  // Finance roles: specific ('Owner' | 'Lender' | 'Borrower') or generic ('Finance')
  if (role === 'Finance') {
    const res = await db
      .prepare(`
        SELECT DISTINCT l.source_id, f.status
        FROM owner_party_role_links l
        LEFT JOIN owner_finance_persons f ON f.person_id = l.source_id
        WHERE l.party_id=? AND l.role IN ('Owner','Lender','Borrower')
        LIMIT 3
      `)
      .bind(cleanId)
      .all<SourceStatusRow>();
    const rows = Array.isArray(res?.results) ? res.results : [];
    const activeIds = Array.from(new Set(rows.filter((r) => r.status === 'Active').map((r) => r.source_id)));
    if (activeIds.length > 1) {
      return {
        status: 'conflict',
        code: 'PARTY_ROLE_LINK_AMBIGUOUS',
        message: 'Multiple active Finance accounts are linked to this Party; specify an exact role or personId.',
      };
    }
    if (activeIds.length === 1) {
      return { status: 'ok', sourceId: activeIds[0], partyId: cleanId, viaParty: true };
    }
    if (rows.length > 0) {
      return { status: 'conflict', code: 'PARTY_ROLE_INACTIVE', message: 'Finance account for this Party is inactive.' };
    }
    return { status: 'not-found', code: 'PARTY_ROLE_NOT_FOUND', message: 'Party does not have an active Finance role.' };
  }

  // Specific Finance role ('Owner' | 'Lender' | 'Borrower')
  const roleRow = await db
    .prepare(`SELECT status FROM party_roles WHERE party_id=? AND role=? LIMIT 1`)
    .bind(cleanId, role)
    .first<RoleStatusRow>();
  if (roleRow && roleRow.status !== 'ACTIVE') {
    return { status: 'conflict', code: 'PARTY_ROLE_INACTIVE', message: `${role} role is inactive on this Party.` };
  }
  const finRes = await db
    .prepare(`
      SELECT l.source_id, f.status, f.roles_json
      FROM owner_party_role_links l
      LEFT JOIN owner_finance_persons f ON f.person_id = l.source_id
      WHERE l.party_id=? AND l.role=?
      LIMIT 2
    `)
    .bind(cleanId, role)
    .all<SourceStatusRow>();
  const finRows = Array.isArray(finRes?.results) ? finRes.results : [];
  const activeFin = finRows.filter((r) => r.status === 'Active');
  if (activeFin.length > 1) {
    return { status: 'conflict', code: 'PARTY_ROLE_LINK_AMBIGUOUS', message: `Multiple active ${role} records are linked to this Party.` };
  }
  if (activeFin.length === 1) {
    return { status: 'ok', sourceId: activeFin[0].source_id, partyId: cleanId, viaParty: true };
  }
  if (finRows.length > 0) {
    return { status: 'conflict', code: 'PARTY_ROLE_INACTIVE', message: `${role} account for this Party is inactive.` };
  }
  return { status: 'not-found', code: 'PARTY_ROLE_NOT_FOUND', message: `Party does not have an active ${role} role.` };
}
