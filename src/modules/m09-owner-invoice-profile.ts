/**
 * M09 (M13-W3b TypeScript): private, Shop-scoped Invoice Studio preview preferences.
 * Integrator: M03. Not imported by public RPC or hosted Owner Worker.
 * One strictly validated inert preview record in existing settings table.
 * Printer behavior, financial data, logo, roles and staff are not changed.
 * Owner token lease is checked in the SAME Shop D1 statement as the write.
 */
import type { VerifiedOwnerScope } from '../types/worker-env.js';
import { hashOpaqueSessionToken } from '../auth/session-token.ts';

export const INVOICE_PROFILE_KEY = 'HisabIQ Invoice Studio v1' as const;

export type InvoiceProfileTemplate = 'Standard' | 'Classic' | 'Compact';
export type InvoiceProfilePaper = 'A4' | '80 mm' | '58 mm' | 'Business Pad';
export type InvoiceProfileLanguage = 'English' | 'English + বাংলা' | 'Bangla';
export type InvoiceProfileFlag =
  | 'business'
  | 'customer'
  | 'sku'
  | 'discount'
  | 'payments'
  | 'due'
  | 'words'
  | 'signature'
  | 'warranty';

export interface InvoiceProfile {
  readonly template: InvoiceProfileTemplate;
  readonly paper: InvoiceProfilePaper;
  readonly language: InvoiceProfileLanguage;
  readonly checks: Record<InvoiceProfileFlag, boolean>;
}

export type ReadOwnerInvoiceProfileResult =
  | { readonly status: 'denied' }
  | { readonly status: 'unavailable' }
  | { readonly status: 'ok'; readonly profile: InvoiceProfile; readonly revision: string | null };

export type SaveOwnerInvoiceProfileResult =
  | { readonly status: 'invalid' }
  | { readonly status: 'denied' }
  | { readonly status: 'unavailable' }
  | { readonly status: 'denied-or-stale' }
  | { readonly status: 'saved'; readonly profile: InvoiceProfile; readonly revision: string };

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const PRESETS: readonly string[] = ['Standard', 'Classic', 'Compact'];
const PAPERS: readonly string[] = ['A4', '80 mm', '58 mm', 'Business Pad'];
const LANGUAGES: readonly string[] = ['English', 'English + বাংলা', 'Bangla'];
const FLAGS: readonly InvoiceProfileFlag[] = [
  'business',
  'customer',
  'sku',
  'discount',
  'payments',
  'due',
  'words',
  'signature',
  'warranty',
];

const AUTH = [
  'EXISTS(SELECT 1 FROM shop_identity i',
  'JOIN shop_owner_write_grant g ON g.singleton=i.singleton',
  'WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?',
  'AND g.enabled=1 AND g.token_hash=?',
  "AND g.expires_at_ms>CAST(unixepoch('subsec')*1000 AS INTEGER))",
].join(' ');
const READ =
  'WITH authorized AS (SELECT 1 AS ok WHERE ' + AUTH + ') ' +
  'SELECT EXISTS(SELECT 1 FROM authorized) AS allowed, ' +
  '(SELECT s.value FROM authorized JOIN settings s ON s.key=?) AS value';
const CREATE =
  'INSERT INTO settings(key,value) SELECT ?,? WHERE ' + AUTH +
  ' AND NOT EXISTS(SELECT 1 FROM settings WHERE key=?) RETURNING key,value';
const REPLACE =
  'UPDATE settings SET value=? WHERE key=? AND value=? AND ' + AUTH +
  ' RETURNING key,value';

function validatedPlain(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  ) {
    throw new TypeError('Invalid invoice profile object');
  }
  const desc = Object.getOwnPropertyDescriptors(value) as Record<string, PropertyDescriptor>;
  const names = Reflect.ownKeys(desc);
  if (
    names.length !== keys.length ||
    names.some(
      (key) =>
        typeof key !== 'string' ||
        !keys.includes(key) ||
        !desc[key].enumerable ||
        !Object.hasOwn(desc[key], 'value'),
    )
  ) {
    throw new TypeError('Invalid invoice profile fields');
  }
  return Object.fromEntries(keys.map((key) => [key, desc[key].value]));
}

export function defaultInvoiceProfile(): InvoiceProfile {
  return {
    template: 'Standard',
    paper: 'A4',
    language: 'English + বাংলা',
    checks: Object.fromEntries(FLAGS.map((flag) => [flag, true])) as Record<InvoiceProfileFlag, boolean>,
  };
}

/** Fresh canonical object, never executes input accessors or trusts role keys. */
export function normalizeInvoiceProfile(input: unknown): InvoiceProfile {
  const row = validatedPlain(input, ['template', 'paper', 'language', 'checks']);
  if (
    typeof row.template !== 'string' ||
    !PRESETS.includes(row.template) ||
    typeof row.paper !== 'string' ||
    !PAPERS.includes(row.paper) ||
    typeof row.language !== 'string' ||
    !LANGUAGES.includes(row.language)
  ) {
    throw new TypeError('Invalid or unsupported invoice preview design');
  }
  const checks = validatedPlain(row.checks, FLAGS);
  if (FLAGS.some((flag) => typeof checks[flag] !== 'boolean')) {
    throw new TypeError('Invalid invoice preview visibility toggle');
  }
  return {
    template: row.template as InvoiceProfileTemplate,
    paper: row.paper as InvoiceProfilePaper,
    language: row.language as InvoiceProfileLanguage,
    checks: Object.fromEntries(
      FLAGS.map((flag) => [flag, checks[flag] as boolean]),
    ) as Record<InvoiceProfileFlag, boolean>,
  };
}

function scopeTuple(scope: VerifiedOwnerScope | null | undefined): readonly [string, string, string] {
  if (
    !scope ||
    typeof scope.shopDb?.prepare !== 'function' ||
    ![scope.shopId, scope.databaseId, scope.databaseMarker].every(
      (x): x is string => typeof x === 'string' && UUID.test(x),
    )
  ) {
    throw new TypeError('Trusted verified Shop D1 scope required');
  }
  return [scope.shopId, scope.databaseId as string, scope.databaseMarker as string];
}

async function authority(
  scope: VerifiedOwnerScope | null | undefined,
  token: unknown,
): Promise<readonly [string, string, string, string] | null> {
  const tuple = scopeTuple(scope);
  const hash = await hashOpaqueSessionToken(token);
  return hash ? [tuple[0], tuple[1], tuple[2], hash] : null;
}

function decode(raw: unknown): InvoiceProfile {
  if (typeof raw !== 'string' || raw.length > 4096) {
    throw new Error('Invoice profile storage unavailable');
  }
  try {
    const parsed = normalizeInvoiceProfile(JSON.parse(raw));
    if (JSON.stringify(parsed) !== raw) throw new Error('Noncanonical profile');
    return parsed;
  } catch {
    throw new Error('Invoice profile storage unavailable');
  }
}

/** A read-time SQL permission guard, not a JS check followed by unguarded read. */
export async function readOwnerInvoiceProfile(
  scope: VerifiedOwnerScope,
  { token }: { readonly token?: unknown } = {},
): Promise<ReadOwnerInvoiceProfileResult> {
  const auth = await authority(scope, token);
  if (!auth) return { status: 'denied' };
  let row: Record<string, unknown> | null;
  try {
    row = await scope.shopDb.prepare(READ).bind(...auth, INVOICE_PROFILE_KEY).first();
  } catch {
    return { status: 'unavailable' };
  }
  if (!row || row.allowed !== 1) return { status: 'denied' };
  if (row.value === null) return { status: 'ok', profile: defaultInvoiceProfile(), revision: null };
  try {
    return { status: 'ok', profile: decode(row.value), revision: row.value as string };
  } catch {
    return { status: 'unavailable' };
  }
}

/**
 * Single D1 statement checks Shop, token and live lease with compare-and-set.
 * expectedRevision=null means no row existed. Transport uncertainty must
 * trigger a fresh read, never claim save or silently replace the new value.
 */
export async function saveOwnerInvoiceProfile(
  scope: VerifiedOwnerScope,
  {
    token,
    expectedRevision,
    profile,
  }: {
    readonly token?: unknown;
    readonly expectedRevision?: unknown;
    readonly profile?: unknown;
  } = {},
): Promise<SaveOwnerInvoiceProfileResult> {
  let canonical: string;
  try {
    canonical = JSON.stringify(normalizeInvoiceProfile(profile));
  } catch {
    return { status: 'invalid' };
  }
  if (expectedRevision !== null && typeof expectedRevision !== 'string') {
    return { status: 'invalid' };
  }
  if (typeof expectedRevision === 'string') {
    try {
      decode(expectedRevision);
    } catch {
      return { status: 'invalid' };
    }
  }
  const auth = await authority(scope, token);
  if (!auth) return { status: 'denied' };
  const sql = expectedRevision === null ? CREATE : REPLACE;
  const params =
    expectedRevision === null
      ? [INVOICE_PROFILE_KEY, canonical, ...auth, INVOICE_PROFILE_KEY]
      : [canonical, INVOICE_PROFILE_KEY, expectedRevision, ...auth];
  let row: Record<string, unknown> | null;
  try {
    row = await scope.shopDb.prepare(sql).bind(...params).first();
  } catch {
    return { status: 'unavailable' };
  }
  if (!row) return { status: 'denied-or-stale' };
  if (row.key !== INVOICE_PROFILE_KEY || row.value !== canonical) {
    return { status: 'unavailable' };
  }
  return { status: 'saved', profile: normalizeInvoiceProfile(profile), revision: canonical };
}
