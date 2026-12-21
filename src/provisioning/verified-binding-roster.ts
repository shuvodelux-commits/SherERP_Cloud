/**
 * Option A shared Worker D1 roster contract (M13-W7 TypeScript).
 * A Shop binding MUST be derived from the immutable, verified Shop UUID.
 * This is metadata construction only; it does not call Cloudflare APIs.
 */

export interface WorkerD1BindingEntry {
  readonly binding: string;
  readonly databaseId: string;
}

export interface WorkerShopRosterEntry {
  readonly shopId: string;
  readonly binding: string;
  readonly databaseId: string;
  readonly databaseMarker: string;
  readonly schemaRevision?: string;
  readonly receiptDigest?: string;
}

export interface WorkerReleaseRoster {
  readonly accountId: string;
  readonly workerName: 'shererp';
  readonly versionId: string;
  readonly codeSha: string;
  readonly bindings: readonly WorkerD1BindingEntry[];
  readonly shops: readonly WorkerShopRosterEntry[];
  readonly [key: string]: unknown;
}

export interface ShopBindingPlacement {
  readonly accountId: string;
  readonly shopId: string;
  readonly databaseId: string;
  readonly databaseMarker: string;
  readonly schemaRevision: 'owner-ready-v1';
  readonly receiptDigest: string;
  readonly verifiedIdentity: true;
  readonly verifiedMigrations: 13;
}

export interface ComposeCandidateRosterOptions {
  readonly activeRelease?: unknown;
  readonly placement?: unknown;
  readonly approvedCodeSha?: unknown;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ACCOUNT = /^[0-9a-f]{32}$/;
const SHA = /^[0-9a-f]{40}$/;
const RECEIPT = /^[0-9a-f]{64}$/;
const BINDING = /^(CONTROL_DB|PLATFORM_PILOT_DB|SHOP_[0-9A-F]{32})$/;
function denied(): never {
  throw Error('ROSTER_DENIED');
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function assertReleaseRoster(release: unknown): asserts release is WorkerReleaseRoster {
  if (!release || typeof release !== 'object') denied();
  const r = release as Record<string, unknown>;
  if (
    typeof r.accountId !== 'string' ||
    !ACCOUNT.test(r.accountId) ||
    r.workerName !== 'shererp' ||
    typeof r.versionId !== 'string' ||
    !UUID.test(r.versionId) ||
    typeof r.codeSha !== 'string' ||
    !SHA.test(r.codeSha) ||
    !Array.isArray(r.bindings) ||
    !Array.isArray(r.shops) ||
    r.bindings.length < 2 ||
    r.shops.length !== r.bindings.length - 1
  ) {
    denied();
  }
  const bindings = r.bindings as unknown[];
  const shops = r.shops as unknown[];
  const bindingIds = new Set<string>();
  const ids = new Set<string>();
  const byName = new Map<string, string>();
  for (const item of bindings) {
    const b = item as Record<string, unknown> | null | undefined;
    if (
      !b ||
      typeof b.binding !== 'string' ||
      !BINDING.test(b.binding) ||
      typeof b.databaseId !== 'string' ||
      !UUID.test(b.databaseId) ||
      bindingIds.has(b.binding) ||
      ids.has(b.databaseId)
    ) {
      denied();
    }
    const bindingName = b.binding as string;
    const dbId = b.databaseId as string;
    bindingIds.add(bindingName);
    ids.add(dbId);
    byName.set(bindingName, dbId);
  }
  if (!byName.has('CONTROL_DB') || !byName.has('PLATFORM_PILOT_DB')) denied();
  const shopIds = new Set<string>();
  const markers = new Set<string>();
  const assignedBindings = new Set<string>();
  for (const item of shops) {
    const shop = item as Record<string, unknown> | null | undefined;
    if (
      !shop ||
      typeof shop.shopId !== 'string' ||
      !UUID.test(shop.shopId) ||
      typeof shop.databaseMarker !== 'string' ||
      !UUID.test(shop.databaseMarker) ||
      typeof shop.binding !== 'string' ||
      shop.binding === 'CONTROL_DB' ||
      !BINDING.test(shop.binding) ||
      (shop.binding !== 'PLATFORM_PILOT_DB' &&
        shop.binding !== 'SHOP_' + shop.shopId.replaceAll('-', '').toUpperCase()) ||
      byName.get(shop.binding) !== shop.databaseId ||
      shopIds.has(shop.shopId) ||
      markers.has(shop.databaseMarker) ||
      assignedBindings.has(shop.binding) ||
      (shop.binding !== 'PLATFORM_PILOT_DB' &&
        (shop.schemaRevision !== 'owner-ready-v1' ||
          typeof shop.receiptDigest !== 'string' ||
          !RECEIPT.test(shop.receiptDigest)))
    ) {
      denied();
    }
    shopIds.add(shop.shopId as string);
    markers.add(shop.databaseMarker as string);
    assignedBindings.add(shop.binding as string);
  }
  if (shopIds.size !== byName.size - 1) denied();
}

export function verifyReleaseRoster(release: unknown): true {
  assertReleaseRoster(release);
  return true;
}

export function composeCandidateBindingRoster({
  activeRelease,
  placement,
  approvedCodeSha,
}: ComposeCandidateRosterOptions = {}): WorkerReleaseRoster {
  assertReleaseRoster(activeRelease);
  const p = placement as Record<string, unknown> | null | undefined;
  if (
    approvedCodeSha !== activeRelease.codeSha ||
    !p ||
    p.accountId !== activeRelease.accountId ||
    typeof p.shopId !== 'string' ||
    !UUID.test(p.shopId) ||
    typeof p.databaseId !== 'string' ||
    !UUID.test(p.databaseId) ||
    typeof p.databaseMarker !== 'string' ||
    !UUID.test(p.databaseMarker) ||
    typeof p.receiptDigest !== 'string' ||
    !RECEIPT.test(p.receiptDigest) ||
    p.schemaRevision !== 'owner-ready-v1' ||
    p.verifiedIdentity !== true ||
    p.verifiedMigrations !== 13
  ) {
    denied();
  }
  const verifiedPlacement = p as unknown as ShopBindingPlacement;
  const name = 'SHOP_' + verifiedPlacement.shopId.replaceAll('-', '').toUpperCase();
  const candidate: WorkerReleaseRoster = {
    ...activeRelease,
    bindings: [
      ...activeRelease.bindings.map((x) => ({ binding: x.binding, databaseId: x.databaseId })),
      { binding: name, databaseId: verifiedPlacement.databaseId },
    ],
    shops: [
      ...activeRelease.shops.map((x) => ({ ...x })),
      {
        shopId: verifiedPlacement.shopId,
        binding: name,
        databaseId: verifiedPlacement.databaseId,
        databaseMarker: verifiedPlacement.databaseMarker,
        schemaRevision: verifiedPlacement.schemaRevision,
        receiptDigest: verifiedPlacement.receiptDigest,
      },
    ],
  };
  verifyCompleteBindingRoster(activeRelease, candidate);
  return candidate;
}

export function verifyCompleteBindingRoster(
  activeRelease: unknown,
  candidateRelease: unknown,
): true {
  assertReleaseRoster(activeRelease);
  assertReleaseRoster(candidateRelease);
  if (
    activeRelease.accountId !== candidateRelease.accountId ||
    activeRelease.workerName !== candidateRelease.workerName ||
    activeRelease.codeSha !== candidateRelease.codeSha ||
    candidateRelease.bindings.length < activeRelease.bindings.length ||
    candidateRelease.shops.length < activeRelease.shops.length
  ) {
    denied();
  }
  for (let i = 0; i < activeRelease.bindings.length; i++) {
    if (!same(activeRelease.bindings[i], candidateRelease.bindings[i])) denied();
  }
  for (let i = 0; i < activeRelease.shops.length; i++) {
    if (!same(activeRelease.shops[i], candidateRelease.shops[i])) denied();
  }
  return true;
}
