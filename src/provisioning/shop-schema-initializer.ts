/**
 * Option A: reuse the existing PORT-P2 / PORT-P4 Owner-ready schema proof
 * (M13-W7 TypeScript).
 *
 * This verifier NEVER executes arbitrary SQL or selects a Cloudflare D1 ID.
 * The separately reviewed private migration provider must attest the target
 * and apply pinned migrations; success requires immutable Shop D1 identity,
 * the exact 13 migration receipts and unchanged schema snapshot.
 */
import type { D1DatabaseLike } from '../types/worker-env.js';
import {
  OWNER_READY_SHOP_MIGRATION_PLAN,
  isOwnerReadyShopMigrationPlan,
} from '../db/m03-owner-ready-shop-migrations.ts';
import {
  readPortP2ShopCheckpoint,
  matchesPortP2MigrationPrefix,
} from '../db/port-p2-shop-schema.ts';
import { pilotShopIdentityMatches } from '../auth/platform-shop-binding.ts';

export interface ShopSchemaScopeLike {
  readonly shopId?: unknown;
  readonly databaseId?: unknown;
  readonly databaseMarker?: unknown;
}

export interface ShopSchemaProviderLike {
  verifyTarget(scope: ShopSchemaScopeLike, shopDb: D1DatabaseLike): Promise<boolean>;
  prepareShop(scope: ShopSchemaScopeLike): Promise<unknown>;
}

export interface PrepareVerifiedShopOptions {
  readonly shopDb?: D1DatabaseLike | null;
  readonly scope?: ShopSchemaScopeLike | null;
  readonly provider?: Partial<ShopSchemaProviderLike> | null;
  readonly plan?: readonly unknown[];
}

export interface VerifiedShopSchemaResult {
  readonly shopId: string;
  readonly databaseId: string;
  readonly marker: string;
  readonly schemaRevision: 'owner-ready-v1';
  readonly receiptDigest: string;
}

interface PortP2ReceiptLike {
  readonly position: unknown;
  readonly name: unknown;
  readonly checksum: unknown;
  readonly schema?: unknown;
}

interface PortP2CheckpointLike {
  readonly receipts: readonly PortP2ReceiptLike[];
  readonly schema: unknown;
}

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function denied(): never {
  throw Error('SHOP_SCHEMA_NOT_READY');
}
const hex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join('');

export async function prepareVerifiedShop({
  shopDb,
  scope,
  provider,
  plan = OWNER_READY_SHOP_MIGRATION_PLAN,
}: PrepareVerifiedShopOptions = {}): Promise<Readonly<VerifiedShopSchemaResult>> {
  if (
    !shopDb ||
    typeof shopDb.prepare !== 'function' ||
    !scope ||
    typeof scope.shopId !== 'string' ||
    !UUID.test(scope.shopId) ||
    typeof scope.databaseId !== 'string' ||
    !UUID.test(scope.databaseId) ||
    typeof scope.databaseMarker !== 'string' ||
    !UUID.test(scope.databaseMarker) ||
    !isOwnerReadyShopMigrationPlan(plan) ||
    typeof provider?.verifyTarget !== 'function' ||
    typeof provider?.prepareShop !== 'function'
  ) {
    denied();
  }
  const db = shopDb as D1DatabaseLike;
  const verifiedProvider = provider as ShopSchemaProviderLike;
  const shopId = scope!.shopId as string;
  const databaseId = scope!.databaseId as string;
  const databaseMarker = scope!.databaseMarker as string;

  try {
    if ((await verifiedProvider.verifyTarget(scope!, db)) !== true) denied();
    await verifiedProvider.prepareShop(scope!);
    if ((await verifiedProvider.verifyTarget(scope!, db)) !== true) denied();
    if (
      !(await pilotShopIdentityMatches({
        shopId,
        databaseId,
        databaseMarker,
        shopDb: db,
      }))
    ) {
      denied();
    }
    const { receipts, schema } = (await readPortP2ShopCheckpoint(db)) as PortP2CheckpointLike;
    if (
      receipts.length !== plan.length ||
      !matchesPortP2MigrationPrefix(receipts, plan) ||
      receipts.at(-1)?.schema !== schema
    ) {
      denied();
    }
    const payload = JSON.stringify(receipts.map((r) => [r.position, r.name, r.checksum]));
    const digest = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload)));
    return Object.freeze({
      shopId,
      databaseId,
      marker: databaseMarker,
      schemaRevision: 'owner-ready-v1' as const,
      receiptDigest: digest,
    });
  } catch {
    denied();
  }
}
