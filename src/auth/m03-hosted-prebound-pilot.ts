/** Bridge the EXISTING local Control Center state machine to ONE reviewed,
 * pre-bound hosted pilot Shop D1. No Cloudflare API, no dynamic creation,
 * no DDL execution from a public request. Everything remains fail-closed.
 */
import type { D1DatabaseLike, OwnerWorkerEnv } from '../types/worker-env.js';
import {
  pilotShopConfiguration,
  pilotShopIdentityMatches,
  type PilotShopConfiguration,
} from './platform-shop-binding.ts';
import { OWNER_READY_SHOP_MIGRATION_PLAN } from '../db/m03-owner-ready-shop-migrations.ts';
import {
  readPortP2ShopCheckpoint,
  matchesPortP2MigrationPrefix,
} from '../db/port-p2-shop-schema.ts';
import { matchesApprovedSupplierCashSchemaOverlay } from '../db/m03-approved-supplier-overlay.ts';

interface CheckpointReceiptLike {
  readonly position?: unknown;
  readonly name?: unknown;
  readonly checksum?: unknown;
  readonly schema?: unknown;
}

interface ShopScopeLike {
  readonly shopId?: unknown;
  readonly databaseId?: unknown;
  readonly databaseMarker?: unknown;
  readonly binding?: unknown;
}

const BINDING = 'SHOP_PILOT_DB';
const HOSTED_BINDING = 'PLATFORM_PILOT_DB';

export async function verifiedPreboundPilot(
  env: Partial<OwnerWorkerEnv> | null | undefined,
): Promise<PilotShopConfiguration | null> {
  if (
    env?.PLATFORM_HOSTED_PILOT_ENABLED !== 'true' ||
    env.PLATFORM_SHOP_RESERVATION_ENABLED !== 'true'
  ) {
    return null;
  }
  const pilot = pilotShopConfiguration(env);
  if (!pilot || env[HOSTED_BINDING] !== pilot.shopDb) return null;
  if (!(await pilotShopIdentityMatches(pilot))) return null;
  try {
    const { receipts, schema } = (await readPortP2ShopCheckpoint(pilot.shopDb)) as {
      readonly receipts: readonly CheckpointReceiptLike[];
      readonly schema: unknown;
    };
    if (
      receipts.length !== OWNER_READY_SHOP_MIGRATION_PLAN.length ||
      !matchesPortP2MigrationPrefix(receipts, OWNER_READY_SHOP_MIGRATION_PLAN)
    ) {
      return null;
    }
    // The original 13 receipts are unchanged. Only the exact reviewed
    // 0010+0011 additive financial schema may extend this first-Shop pilot.
    const lastReceipt = receipts[receipts.length - 1];
    if (
      lastReceipt?.schema !== schema &&
      !(await matchesApprovedSupplierCashSchemaOverlay(lastReceipt?.schema, schema))
    ) {
      return null;
    }
  } catch {
    return null;
  }
  return pilot;
}

export async function attachHostedPilot(
  env: Partial<OwnerWorkerEnv> | null | undefined,
): Promise<Partial<OwnerWorkerEnv> | null | undefined> {
  const pilot = await verifiedPreboundPilot(env);
  if (!pilot || !env) return env;
  const inventory = [{ id: pilot.databaseId, binding: BINDING }];
  const receipt = (action: Record<string, unknown>) => ({
    ...action,
    id: pilot.databaseId,
    binding: BINDING,
    evidenceRef: 'prebound-reconciled-v1',
  });
  const provider = {
    // The database was already created, migrated and bound by the approved
    // operator. These methods NEVER create a Cloudflare resource.
    async createDatabase(action: Record<string, unknown>) {
      if (!(await verifiedPreboundPilot(env))) throw Error('PREBOUND_PILOT_UNAVAILABLE');
      return receipt(action);
    },
    async findCreation(action: Record<string, unknown>) {
      if (!(await verifiedPreboundPilot(env))) throw Error('PREBOUND_PILOT_UNAVAILABLE');
      return receipt(action);
    },
    async verifyTarget(scope: ShopScopeLike, shopDb: D1DatabaseLike) {
      return (
        shopDb === pilot.shopDb &&
        scope.shopId === pilot.shopId &&
        scope.databaseId === pilot.databaseId &&
        scope.databaseMarker === pilot.databaseMarker &&
        scope.binding === BINDING &&
        Boolean(await verifiedPreboundPilot(env))
      );
    },
    async prepareShop(scope: ShopScopeLike) {
      if (scope.shopId !== pilot.shopId || !(await verifiedPreboundPilot(env))) {
        throw Error('PREBOUND_PILOT_UNAVAILABLE');
      }
    },
  };
  // Reuse existing Create/Resume/list/Owner approval, with ONE exact physical
  // D1 binding. The separate hosted Support Mode adapter additionally
  // requires an explicit opt-in and a current audited Admin session.
  // The legacy local-test gate remains unchanged and nondeployable.
  return {
    ...env,
    [BINDING]: pilot.shopDb,
    ...(env.PLATFORM_HOSTED_SUPPORT_ENABLED === 'true'
      ? { PLATFORM_HOSTED_SUPPORT_READY: 'true' }
      : {}),
    PLATFORM_LOCAL_PROVISIONING_ENABLED: 'true',
    PLATFORM_LOCAL_OWNER_READY_ENABLED: 'true',
    PLATFORM_LOCAL_SHOP_INVENTORY: inventory,
    PLATFORM_LOCAL_SHOP_MIGRATIONS: OWNER_READY_SHOP_MIGRATION_PLAN,
    PLATFORM_LOCAL_SHOP_PROVIDER: provider,
    // Only this verified, immutable first-Shop pilot may extend the exact
    // 13-step schema seal with M08's reviewed 0010+0011 SQL objects. The
    // generic local and future Option A provisioning paths stay unchanged.
    PLATFORM_LOCAL_SHOP_SCHEMA_OVERLAY_VERIFIER: async (
      scope: ShopScopeLike,
      { receipts, schema }: { readonly receipts: readonly unknown[]; readonly schema: unknown },
    ) => {
      const typedReceipts = receipts as readonly CheckpointReceiptLike[];
      const lastReceipt = typedReceipts[typedReceipts.length - 1];
      return (
        scope.shopId === pilot.shopId &&
        scope.databaseId === pilot.databaseId &&
        scope.databaseMarker === pilot.databaseMarker &&
        scope.binding === BINDING &&
        typedReceipts.length === OWNER_READY_SHOP_MIGRATION_PLAN.length &&
        matchesPortP2MigrationPrefix(typedReceipts, OWNER_READY_SHOP_MIGRATION_PLAN) &&
        Boolean(await matchesApprovedSupplierCashSchemaOverlay(lastReceipt?.schema, schema))
      );
    },
  };
}
