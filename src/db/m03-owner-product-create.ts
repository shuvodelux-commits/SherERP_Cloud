import type { D1QueryResultLike } from '../types/worker-env.js';
import type {
  BatchCapableShopD1Database,
  OwnerOrStaffWriteScopeLike,
} from './m03-owner-sql-auth.ts';
import { hashOpaqueSessionToken } from '../auth/session-token.ts';
import { originalSourceIdPrefix } from './m03-source-id-families.js';
import { hashCanonicalOperationIntent } from './operation-intent-fingerprint.js';

export interface ValidatedOwnerProductDraft {
  name: string;
  brand: string;
  category: string;
  unit: string;
  barcode: string;
  purchasePrice: string;
  sellingPrice: string;
  minStock: string;
}

export type CreateOwnerProductOutcome =
  | { readonly status: 'invalid' | 'denied' | 'unavailable' | 'conflict' }
  | { readonly status: 'created' | 'replayed'; readonly id: string };

interface ProductCreateCheckRow {
  readonly authorized?: number;
  readonly clean?: number;
  readonly sequence?: number | null;
  readonly actor_id?: string | null;
  readonly intent_hash?: string | null;
}

const FIELD_LIMITS = { name: 120, brand: 120, category: 120, unit: 80, barcode: 120 } as const;
const FIELDS: readonly string[] = [
  ...Object.keys(FIELD_LIMITS),
  'operationId',
  'purchasePrice',
  'sellingPrice',
  'stock',
  'minStock',
  'productType',
  'components',
];
const OPERATION_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const PRICE = /^\d{1,10}(?:\.\d{1,2})?$/;
const QUANTITY = /^\d{1,10}$/;
const EXACT_AUTHORITY = `EXISTS(SELECT 1 FROM shop_identity i JOIN shop_owner_write_grant g USING(singleton)
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND g.enabled=1 AND g.token_hash=?
    AND g.expires_at_ms>CAST(unixepoch('subsec') * 1000 AS INTEGER))`;
export const CLEAN_PRODUCT_SOURCE = `NOT EXISTS(SELECT 1 FROM legacy_product_snapshots)
  AND NOT EXISTS(SELECT 1 FROM products WHERE source_profile='canonical')`;

function validateDraft(input: unknown): ValidatedOwnerProductDraft | null {
  if (!input || typeof input !== 'object') return null;
  const rec = input as Record<string, unknown>;
  if (
    Object.keys(rec).length !== FIELDS.length ||
    !FIELDS.every((key) => Object.hasOwn(rec, key))
  ) {
    return null;
  }
  if (
    typeof rec.operationId !== 'string' ||
    !OPERATION_ID.test(rec.operationId) ||
    rec.productType !== 'Standard' ||
    rec.stock !== '0' ||
    !Array.isArray(rec.components) ||
    rec.components.length
  ) {
    return null;
  }
  const payload: Record<string, string> = {};
  for (const [key, limit] of Object.entries(FIELD_LIMITS)) {
    const value = rec[key];
    if (
      typeof value !== 'string' ||
      value.length > limit ||
      !(value as string & { isWellFormed(): boolean }).isWellFormed() ||
      /[\u0000-\u001f\u007f]/.test(value)
    ) {
      return null;
    }
    payload[key] = value.trim();
  }
  if (!payload.name) return null;
  payload.category ||= 'Uncategorized';
  payload.unit ||= 'pcs';
  for (const key of ['purchasePrice', 'sellingPrice', 'minStock'] as const) {
    const pattern = key === 'minStock' ? QUANTITY : PRICE;
    const raw = rec[key];
    if (typeof raw !== 'string' || !pattern.test(raw)) return null;
    payload[key] = raw;
  }
  return payload as unknown as ValidatedOwnerProductDraft;
}

// Reuse exactly the validated Owner Product input for Support corrections.
// Exporting the pure validator does not change existing Owner posting.
export const validateOwnerProductDraft = validateDraft;

export async function createOwnerProduct(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    input,
  }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly input?: unknown } = {},
): Promise<CreateOwnerProductOutcome> {
  const payload = validateDraft(input);
  if (!payload) return { status: 'invalid' };
  const tokenHash = await hashOpaqueSessionToken(token);
  if (!tokenHash || !scope?.shopDb || typeof scope.shopDb.batch !== 'function') {
    return { status: 'denied' };
  }
  const DB = scope.shopDb as BatchCapableShopD1Database;
  const { shopId, databaseId, databaseMarker } = scope;
  const operationId = (input as Record<string, unknown>).operationId as string;
  const actorId = 'google:' + String(ownerSubject);
  const intent = await hashCanonicalOperationIntent({
    tenantId: shopId,
    actorId,
    operationType: 'products.add',
    payload,
  });
  const authority = [shopId, databaseId, databaseMarker, tokenHash];
  const [write, read] = await DB.batch<D1QueryResultLike<ProductCreateCheckRow>>([
    DB.prepare(`INSERT INTO owner_product_create_receipts
      (operation_id,actor_id,intent_hash,name_key,payload,created_at_ms)
      SELECT ?,?,?,?,?,CAST(unixepoch('subsec')*1000 AS INTEGER)
      WHERE ${EXACT_AUTHORITY} AND ${CLEAN_PRODUCT_SOURCE}
        AND NOT EXISTS(SELECT 1 FROM owner_product_create_receipts WHERE operation_id=?)
        AND NOT EXISTS(SELECT 1 FROM owner_product_create_receipts r
          JOIN products p ON p.product_id='PRD-'||printf('%06d',r.sequence)
          WHERE r.name_key=? AND p.is_deleted=0)
      RETURNING sequence`).bind(
      operationId,
      actorId,
      intent,
      payload.name.toLowerCase(),
      JSON.stringify(payload),
      ...authority,
      operationId,
      payload.name.toLowerCase(),
    ),
    DB.prepare(`SELECT ${EXACT_AUTHORITY} AS authorized, (${CLEAN_PRODUCT_SOURCE}) AS clean,
      r.sequence,r.actor_id,r.intent_hash FROM (SELECT 1) context
      LEFT JOIN owner_product_create_receipts r ON r.operation_id=?`).bind(
      ...authority,
      operationId,
    ),
  ]);
  if (!write.success || !read.success) throw new Error('Product save outcome unavailable');
  const row = read.results?.[0];
  if (!row?.authorized) return { status: 'denied' };
  if (!row.clean) return { status: 'unavailable' };
  if (row.actor_id !== actorId || row.intent_hash !== intent) return { status: 'conflict' };
  if (typeof row.sequence !== 'number' || !Number.isSafeInteger(row.sequence) || row.sequence < 1) {
    throw new Error('Invalid Product ID receipt');
  }
  return {
    status: write.results?.length === 1 ? 'created' : 'replayed',
    id: originalSourceIdPrefix('PRODUCTS') + '-' + String(row.sequence).padStart(6, '0'),
  };
}
