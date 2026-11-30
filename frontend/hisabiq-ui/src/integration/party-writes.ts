import { ApiError } from './errors.ts';
import { requestJson, type ApiRequest } from './http.ts';
import {
  decodeHistoricalPartyOpening,
  decodeTradingPartyDetail,
  type HistoricalPartyOpening,
  type TradingParty,
  type TradingRole,
} from './party-reads.ts';

export interface CustomerGroupRecord {
  id: string;
  name: string;
  version: number;
}

export interface PartyV2ProfileEditInput {
  selectedRole: TradingRole;
  version: number;
  name: string;
  roles: TradingRole[];
  phone: string | null;
  address: string | null;
  guardianName: string | null;
  nid: string | null;
  email: string | null;
  notes: string | null;
  customerGroupId: string | null;
  creditLimitMinor: number | null;
}

export interface HistoricalPartyOpeningCreateInput {
  role: TradingRole;
  direction: 'RECEIVABLE' | 'PAYABLE';
  amountMinor: number;
  businessDate: string;
}

export interface HistoricalPartyOpeningCorrectInput extends HistoricalPartyOpeningCreateInput {
  expectedVersion: number;
  reason: string;
}

export interface PartyImportRowPayload {
  name: string;
  roles: TradingRole[];
  phone?: string | null;
  address?: string | null;
  guardianName?: string | null;
  nid?: string | null;
  email?: string | null;
  notes?: string | null;
  customerGroupName?: string | null;
  creditLimitMinor?: number | null;
  opening?: {
    role: TradingRole;
    direction: 'RECEIVABLE' | 'PAYABLE';
    amountMinor: number;
    businessDate: string;
  } | null;
}

export interface PartyImportBatchReceipt {
  importedCount: number;
  createdGroups: number;
  openingsPosted: number;
  partyIds: string[];
}

const ULID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const TRADING_ROLES: readonly TradingRole[] = ['CUSTOMER', 'SUPPLIER', 'VENDOR'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_MONEY_MINOR = 900_000_000_000;

function protocolErr(msg = 'Invalid party API payload'): never {
  throw new ApiError('protocol', msg);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isValidDateString(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function checkedUlid(value: string, label: string): string {
  if (typeof value !== 'string' || !ULID.test(value)) {
    protocolErr(`Invalid ${label} ULID`);
  }
  return value;
}

function checkedToken(token: string): string {
  if (typeof token !== 'string' || !token || /\s/.test(token)) {
    protocolErr('Invalid access token');
  }
  return token;
}

async function timedRequestJson<T>(
  input: ApiRequest,
  decode: (value: unknown) => T,
  timeoutMs = 12_000,
): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (input.signal?.aborted) abort();
  else input.signal?.addEventListener('abort', abort, { once: true });
  const deadline = globalThis.setTimeout(abort, timeoutMs);
  try {
    return await requestJson({ ...input, signal: controller.signal }, decode);
  } finally {
    globalThis.clearTimeout(deadline);
    input.signal?.removeEventListener('abort', abort);
  }
}

export function roleViewPermission(role: TradingRole): string {
  if (role === 'CUSTOMER') return 'party.customer.view';
  if (role === 'SUPPLIER') return 'party.supplier.view';
  return 'party.vendor.view';
}

export function roleManagePermission(role: TradingRole): string {
  if (role === 'CUSTOMER') return 'party.customer.manage';
  if (role === 'SUPPLIER') return 'party.supplier.manage';
  return 'party.vendor.manage';
}

export function allowedTradingRolesFromPermissions(
  permissions: readonly string[],
  vendorsEnabled = true,
): TradingRole[] {
  const out: TradingRole[] = [];
  if (permissions.includes('party.customer.view') || permissions.includes('party.customer.manage')) {
    out.push('CUSTOMER');
  }
  if (permissions.includes('party.supplier.view') || permissions.includes('party.supplier.manage')) {
    out.push('SUPPLIER');
  }
  if (
    vendorsEnabled &&
    (permissions.includes('party.vendor.view') || permissions.includes('party.vendor.manage'))
  ) {
    out.push('VENDOR');
  }
  return out;
}

export function canViewTradingRole(permissions: readonly string[], role: TradingRole): boolean {
  return permissions.includes(roleViewPermission(role));
}

export function canManageTradingRole(permissions: readonly string[], role: TradingRole): boolean {
  return permissions.includes(roleManagePermission(role));
}

export function hasAnyPartiesAccess(permissions: readonly string[]): boolean {
  return (
    permissions.includes('party.customer.view') ||
    permissions.includes('party.customer.manage') ||
    permissions.includes('party.supplier.view') ||
    permissions.includes('party.supplier.manage') ||
    permissions.includes('party.vendor.view') ||
    permissions.includes('party.vendor.manage')
  );
}

/** Converts Bangla digits to ASCII digits for user numeric entry. */
export function normalizeDigits(raw: string): string {
  return raw.replace(/[০-৯]/g, (ch) => String(ch.charCodeAt(0) - 0x09e6));
}

/**
 * Exact decimal taka string -> integer poisha (x100) without floating-point drift.
 * Returns null for empty input, or throws an Error on invalid / out-of-range input.
 */
export function takaInputToMinor(raw: string): number | null {
  const cleaned = normalizeDigits(raw).replace(/,/g, '').trim();
  if (!cleaned) return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) {
    throw new Error('Enter a valid non-negative amount with up to 2 decimals');
  }
  const whole = BigInt(match[1]);
  const fracStr = (match[2] ?? '').padEnd(2, '0');
  const minorBig = whole * 100n + BigInt(fracStr);
  if (minorBig > BigInt(MAX_MONEY_MINOR)) {
    throw new Error('Amount exceeds maximum allowed value');
  }
  return Number(minorBig);
}

export function minorToTakaInput(minor: number | null): string {
  if (minor === null || minor === undefined) return '';
  const abs = Math.abs(Math.trunc(minor));
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, '0')}`;
}

export function decodeCustomerGroupRecord(raw: unknown): CustomerGroupRecord {
  if (
    !isRecord(raw) ||
    typeof raw.id !== 'string' ||
    !ULID.test(raw.id) ||
    typeof raw.name !== 'string' ||
    !raw.name.trim() ||
    !isPositiveInt(raw.version)
  ) {
    protocolErr('Invalid customer group payload');
  }
  return { id: raw.id, name: raw.name, version: raw.version };
}

export function decodeCustomerGroupList(raw: unknown): CustomerGroupRecord[] {
  if (!isRecord(raw) || !Array.isArray(raw.data)) {
    protocolErr('Invalid customer group list response');
  }
  return raw.data.map(decodeCustomerGroupRecord);
}

export function decodeCustomerGroupEnvelope(raw: unknown): CustomerGroupRecord {
  if (!isRecord(raw)) protocolErr('Invalid customer group envelope');
  return decodeCustomerGroupRecord(raw.data);
}

export function decodeCustomerGroupDeleteReceipt(raw: unknown): { deleted: true; id: string } {
  if (
    !isRecord(raw) ||
    !isRecord(raw.data) ||
    raw.data.deleted !== true ||
    typeof raw.data.id !== 'string' ||
    !ULID.test(raw.data.id)
  ) {
    protocolErr('Invalid customer group delete response');
  }
  return { deleted: true, id: raw.data.id };
}

export function decodePartyImportBatchReceipt(raw: unknown): PartyImportBatchReceipt {
  if (!isRecord(raw) || !isRecord(raw.data)) {
    protocolErr('Invalid party import batch response');
  }
  const d = raw.data;
  if (
    !isNonNegativeInt(d.importedCount) ||
    !isNonNegativeInt(d.createdGroups) ||
    !isNonNegativeInt(d.openingsPosted) ||
    !Array.isArray(d.partyIds) ||
    !d.partyIds.every((id) => typeof id === 'string' && ULID.test(id)) ||
    d.partyIds.length !== d.importedCount
  ) {
    protocolErr('Invalid party import batch receipt fields');
  }
  return {
    importedCount: d.importedCount,
    createdGroups: d.createdGroups,
    openingsPosted: d.openingsPosted,
    partyIds: d.partyIds as string[],
  };
}

// --- Customer Groups CRUD ---

export async function listCustomerGroups(
  accessToken: string,
  signal?: AbortSignal,
): Promise<CustomerGroupRecord[]> {
  return timedRequestJson(
    {
      method: 'GET',
      path: '/api/v1/customer-groups',
      accessToken: checkedToken(accessToken),
      signal,
    },
    decodeCustomerGroupList,
  );
}

export async function createCustomerGroup(
  accessToken: string,
  name: string,
  signal?: AbortSignal,
): Promise<CustomerGroupRecord> {
  const clean = name.trim();
  if (clean.length < 1 || clean.length > 120) {
    protocolErr('Customer group name must be 1..120 characters');
  }
  return timedRequestJson(
    {
      method: 'POST',
      path: '/api/v1/customer-groups',
      accessToken: checkedToken(accessToken),
      body: { name: clean },
      signal,
    },
    decodeCustomerGroupEnvelope,
  );
}

export async function renameCustomerGroup(
  accessToken: string,
  groupId: string,
  name: string,
  expectedVersion: number,
  signal?: AbortSignal,
): Promise<CustomerGroupRecord> {
  const clean = name.trim();
  if (clean.length < 1 || clean.length > 120 || !isPositiveInt(expectedVersion)) {
    protocolErr('Invalid customer group rename arguments');
  }
  return timedRequestJson(
    {
      method: 'PATCH',
      path: `/api/v1/customer-groups/${checkedUlid(groupId, 'customerGroupId')}`,
      accessToken: checkedToken(accessToken),
      body: { name: clean, expectedVersion },
      signal,
    },
    decodeCustomerGroupEnvelope,
  );
}

export async function deleteCustomerGroup(
  accessToken: string,
  groupId: string,
  signal?: AbortSignal,
): Promise<{ deleted: true; id: string }> {
  return timedRequestJson(
    {
      method: 'DELETE',
      path: `/api/v1/customer-groups/${checkedUlid(groupId, 'customerGroupId')}`,
      accessToken: checkedToken(accessToken),
      signal,
    },
    decodeCustomerGroupDeleteReceipt,
  );
}

// --- Full Trading Party Profile Edit ---

export async function editTradingPartyProfileV2(
  accessToken: string,
  partyId: string,
  input: PartyV2ProfileEditInput,
  signal?: AbortSignal,
): Promise<TradingParty> {
  const id = checkedUlid(partyId, 'partyId');
  const envelope = await timedRequestJson(
    {
      method: 'PATCH',
      path: (`/api/v2/parties/${id}/profile`) as ApiRequest['path'],
      accessToken: checkedToken(accessToken),
      body: {
        selectedRole: input.selectedRole,
        version: input.version,
        name: input.name,
        roles: input.roles,
        phone: input.phone,
        address: input.address,
        guardianName: input.guardianName,
        nid: input.nid,
        email: input.email,
        notes: input.notes,
        customerGroupId: input.customerGroupId,
        creditLimitMinor: input.creditLimitMinor,
      },
      signal,
    },
    (raw) => decodeTradingPartyDetail(raw, input.selectedRole),
  );
  return envelope.data;
}

// --- Non-Cash Historical Party Opening Create & Source-Linked Correction ---

export async function createHistoricalPartyOpening(
  accessToken: string,
  partyId: string,
  operationId: string,
  input: HistoricalPartyOpeningCreateInput,
  signal?: AbortSignal,
): Promise<HistoricalPartyOpening> {
  const id = checkedUlid(partyId, 'partyId');
  const op = checkedUlid(operationId, 'operationId');
  if (
    !TRADING_ROLES.includes(input.role) ||
    (input.direction !== 'RECEIVABLE' && input.direction !== 'PAYABLE') ||
    !isPositiveInt(input.amountMinor) ||
    input.amountMinor > MAX_MONEY_MINOR ||
    !isValidDateString(input.businessDate)
  ) {
    protocolErr('Invalid historical opening create payload');
  }
  const envelope = await timedRequestJson(
    {
      method: 'POST',
      path: (`/api/v2/parties/${id}/opening`) as ApiRequest['path'],
      accessToken: checkedToken(accessToken),
      operationId: op,
      body: {
        role: input.role,
        direction: input.direction,
        amountMinor: input.amountMinor,
        businessDate: input.businessDate,
      },
      signal,
    },
    (raw) => decodeHistoricalPartyOpening(raw, input.role),
  );
  if (!envelope.data) {
    protocolErr('Opening creation returned null');
  }
  return envelope.data;
}

export async function correctHistoricalPartyOpening(
  accessToken: string,
  partyId: string,
  input: HistoricalPartyOpeningCorrectInput,
  signal?: AbortSignal,
): Promise<HistoricalPartyOpening> {
  const id = checkedUlid(partyId, 'partyId');
  const reason = input.reason.trim();
  if (
    !TRADING_ROLES.includes(input.role) ||
    (input.direction !== 'RECEIVABLE' && input.direction !== 'PAYABLE') ||
    !isPositiveInt(input.amountMinor) ||
    input.amountMinor > MAX_MONEY_MINOR ||
    !isPositiveInt(input.expectedVersion) ||
    input.expectedVersion >= Number.MAX_SAFE_INTEGER ||
    !isValidDateString(input.businessDate) ||
    reason.length < 1 ||
    reason.length > 500
  ) {
    protocolErr('Invalid historical opening correction payload');
  }
  const envelope = await timedRequestJson(
    {
      method: 'PATCH',
      path: (`/api/v2/parties/${id}/opening`) as ApiRequest['path'],
      accessToken: checkedToken(accessToken),
      body: {
        role: input.role,
        expectedVersion: input.expectedVersion,
        direction: input.direction,
        amountMinor: input.amountMinor,
        businessDate: input.businessDate,
        reason,
      },
      signal,
    },
    (raw) => decodeHistoricalPartyOpening(raw, input.role),
  );
  if (!envelope.data) {
    protocolErr('Opening correction returned null');
  }
  return envelope.data;
}

// --- Atomic Party Batch Import ---

export async function importTradingPartiesBatch(
  accessToken: string,
  operationId: string,
  items: PartyImportRowPayload[],
  signal?: AbortSignal,
): Promise<PartyImportBatchReceipt> {
  const op = checkedUlid(operationId, 'operationId');
  if (!Array.isArray(items) || items.length < 1 || items.length > 500) {
    protocolErr('Party import requires 1..500 rows');
  }
  return timedRequestJson(
    {
      method: 'POST',
      path: '/api/v2/parties/import',
      accessToken: checkedToken(accessToken),
      operationId: op,
      body: { items },
      signal,
    },
    decodePartyImportBatchReceipt,
    30_000,
  );
}

// --- RFC-4180 CSV parser for Connected Party Import Dialog ---

function splitCsvLines(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const text = csv.replace(/^\uFEFF/, '');

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim().length > 0));
}

function normalizeHeaderKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function parseRolesCell(raw: string, defaultRole: TradingRole): TradingRole[] | null {
  const trimmed = raw.trim();
  if (!trimmed) return [defaultRole];
  const parts = trimmed.split(/[|;/+]+/).map((p) => p.trim().toUpperCase()).filter(Boolean);
  if (parts.length === 0) return [defaultRole];
  const out: TradingRole[] = [];
  for (const part of parts) {
    if (part === 'CUSTOMER' || part === 'SUPPLIER' || part === 'VENDOR') {
      if (!out.includes(part)) out.push(part);
    } else {
      return null;
    }
  }
  return out;
}

export interface ParsedPartiesCsv {
  items: PartyImportRowPayload[];
  errors: string[];
}

export function parsePartiesCsv(
  csvText: string,
  defaultRole: TradingRole,
  defaultOpeningDate: string,
): ParsedPartiesCsv {
  const rows = splitCsvLines(csvText);
  if (rows.length < 2) {
    return { items: [], errors: ['CSV must include a header row and at least one party row.'] };
  }
  const headers = rows[0].map(normalizeHeaderKey);
  const idx = (...aliases: string[]): number => {
    for (const alias of aliases) {
      const i = headers.indexOf(alias);
      if (i >= 0) return i;
    }
    return -1;
  };

  const nameIdx = idx('name', 'partyname', 'fullname');
  if (nameIdx < 0) {
    return { items: [], errors: ['CSV header must include a "name" column.'] };
  }
  const rolesIdx = idx('roles', 'role');
  const phoneIdx = idx('phone', 'mobile', 'phonenumber');
  const groupIdx = idx('customergroup', 'group', 'groupname', 'customergroupname');
  const creditIdx = idx('creditlimit', 'creditlimittaka');
  const addressIdx = idx('address');
  const guardianIdx = idx('guardianname', 'guardian');
  const nidIdx = idx('nid', 'nationalid');
  const emailIdx = idx('email');
  const notesIdx = idx('notes', 'note');
  const openAmtIdx = idx('openingamount', 'openingbalance', 'opening');
  const openDirIdx = idx('openingdirection', 'direction');
  const openDateIdx = idx('openingdate', 'asofdate', 'businessdate');
  const openRoleIdx = idx('openingrole');

  const items: PartyImportRowPayload[] = [];
  const errors: string[] = [];

  for (let r = 1; r < rows.length; r += 1) {
    const lineNo = r + 1;
    const cols = rows[r];
    const cell = (i: number): string => (i >= 0 ? (cols[i] ?? '').trim() : '');
    const name = cell(nameIdx);
    if (!name) {
      errors.push(`Row ${lineNo}: name is required.`);
      continue;
    }
    const parsedRoles = parseRolesCell(cell(rolesIdx), defaultRole);
    if (!parsedRoles) {
      errors.push(`Row ${lineNo}: roles must be CUSTOMER, SUPPLIER, or VENDOR (separated by |).`);
      continue;
    }
    const phoneRaw = cell(phoneIdx);
    const phone = phoneRaw ? normalizeDigits(phoneRaw) : null;
    if (parsedRoles.includes('CUSTOMER') && !phone) {
      errors.push(`Row ${lineNo}: phone is required for CUSTOMER rows.`);
      continue;
    }

    const groupName = cell(groupIdx) || null;
    const creditRaw = cell(creditIdx);
    let creditLimitMinor: number | null = null;
    if (creditRaw) {
      try {
        creditLimitMinor = takaInputToMinor(creditRaw);
      } catch {
        errors.push(`Row ${lineNo}: invalid creditLimit "${creditRaw}".`);
        continue;
      }
    }
    if (!parsedRoles.includes('CUSTOMER') && (groupName || creditLimitMinor !== null)) {
      errors.push(`Row ${lineNo}: customerGroup and creditLimit are only valid when roles includes CUSTOMER.`);
      continue;
    }

    let opening: PartyImportRowPayload['opening'] = null;
    const openAmtRaw = cell(openAmtIdx);
    if (openAmtRaw) {
      let amountMinor: number | null = null;
      try {
        amountMinor = takaInputToMinor(openAmtRaw);
      } catch {
        errors.push(`Row ${lineNo}: invalid openingAmount "${openAmtRaw}".`);
        continue;
      }
      if (amountMinor !== null && amountMinor > 0) {
        const openRoleRaw = cell(openRoleIdx).toUpperCase();
        let openRole: TradingRole;
        if (!openRoleRaw) {
          openRole = parsedRoles[0];
        } else if (openRoleRaw === 'CUSTOMER' || openRoleRaw === 'SUPPLIER' || openRoleRaw === 'VENDOR') {
          openRole = openRoleRaw;
        } else {
          errors.push(`Row ${lineNo}: invalid openingRole "${openRoleRaw}"; must be CUSTOMER, SUPPLIER, or VENDOR.`);
          continue;
        }
        if (!parsedRoles.includes(openRole)) {
          errors.push(`Row ${lineNo}: openingRole "${openRole}" must be one of the party's roles.`);
          continue;
        }
        const dirRaw = cell(openDirIdx).toUpperCase();
        const defaultDir: 'RECEIVABLE' | 'PAYABLE' =
          openRole === 'CUSTOMER' ? 'RECEIVABLE' : 'PAYABLE';
        const direction =
          !dirRaw ? defaultDir : dirRaw === 'RECEIVABLE' || dirRaw === 'PAYABLE' ? dirRaw : null;
        if (!direction) {
          errors.push(`Row ${lineNo}: openingDirection must be RECEIVABLE or PAYABLE.`);
          continue;
        }
        const businessDate = cell(openDateIdx) || defaultOpeningDate;
        if (!isValidDateString(businessDate)) {
          errors.push(`Row ${lineNo}: openingDate "${businessDate}" must be YYYY-MM-DD.`);
          continue;
        }
        opening = { role: openRole, direction, amountMinor, businessDate };
      }
    }

    const item: PartyImportRowPayload = {
      name,
      roles: parsedRoles,
      phone,
      address: cell(addressIdx) || null,
      guardianName: cell(guardianIdx) || null,
      nid: cell(nidIdx) || null,
      email: cell(emailIdx) || null,
      notes: cell(notesIdx) || null,
      customerGroupName: groupName,
      creditLimitMinor,
      opening,
    };
    items.push(item);
  }

  if (items.length > 500) {
    errors.push('Maximum 500 parties per import batch.');
  }

  return { items, errors };
}
