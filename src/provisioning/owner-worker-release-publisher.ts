/**
 * Option A Worker Versions publisher choreography — provider-injected
 * (M13-W7 TypeScript).
 * No HTTP endpoint and no direct Cloudflare mutation in this module.
 * A future private service is responsible for a DURABLE, exclusive D1 lease,
 * Cloudflare API version upload/activation and exact independent readback.
 */
import {
  composeCandidateBindingRoster,
  verifyCompleteBindingRoster,
  type ShopBindingPlacement,
  type WorkerReleaseRoster,
} from './verified-binding-roster.ts';

export interface ReleasePublisherLease {
  readonly holder?: unknown;
  readonly token?: unknown;
  readonly expiresAtMs?: unknown;
}

export interface ReleasePublisherProvider {
  readActiveRelease(): Promise<WorkerReleaseRoster | null | undefined>;
  uploadCandidate(args: {
    readonly candidate: WorkerReleaseRoster;
    readonly expectedActiveVersionId: string;
    readonly leaseToken: string;
  }): Promise<{ readonly versionId?: unknown } | null | undefined>;
  readVersion(versionId: string): Promise<WorkerReleaseRoster | null | undefined>;
  promoteVersion(args: {
    readonly versionId: string;
    readonly expectedActiveVersionId: string;
    readonly leaseToken: string;
  }): Promise<unknown>;
}

export interface PublishShopBindingOptions {
  readonly provider?: Partial<ReleasePublisherProvider> | null;
  readonly expectedActive?: WorkerReleaseRoster | null;
  readonly placement?: ShopBindingPlacement | Record<string, unknown> | null;
  readonly approvedCodeSha?: string;
  readonly lease?: ReleasePublisherLease | null;
}

export interface PublishShopBindingResult {
  readonly status: 'published';
  readonly versionId: string;
  readonly binding: string;
  readonly shopId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function deny(): never {
  throw Error('PUBLISH_DENIED');
}
const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export async function publishShopBinding({
  provider,
  expectedActive,
  placement,
  approvedCodeSha,
  lease,
}: PublishShopBindingOptions = {}): Promise<PublishShopBindingResult> {
  if (
    !lease ||
    lease.holder !== 'private-provisioner' ||
    typeof lease.token !== 'string' ||
    !UUID.test(lease.token) ||
    typeof lease.expiresAtMs !== 'number' ||
    !Number.isSafeInteger(lease.expiresAtMs) ||
    lease.expiresAtMs <= Date.now() ||
    !provider ||
    typeof provider.readActiveRelease !== 'function' ||
    typeof provider.uploadCandidate !== 'function' ||
    typeof provider.readVersion !== 'function' ||
    typeof provider.promoteVersion !== 'function'
  ) {
    deny();
  }
  const activeProvider = provider as ReleasePublisherProvider;
  const leaseToken = (lease as ReleasePublisherLease).token as string;

  let candidate: WorkerReleaseRoster;
  try {
    candidate = composeCandidateBindingRoster({
      activeRelease: expectedActive,
      placement,
      approvedCodeSha,
    });
  } catch {
    deny();
  }
  const verifiedExpected = expectedActive as WorkerReleaseRoster;

  const matchesActive = async (): Promise<void> => {
    const actual = await activeProvider.readActiveRelease();
    verifyCompleteBindingRoster(verifiedExpected, actual);
    if (
      !actual ||
      actual.versionId !== verifiedExpected.versionId ||
      !equal(actual.bindings, verifiedExpected.bindings) ||
      !equal(actual.shops, verifiedExpected.shops)
    ) {
      deny();
    }
  };
  try {
    await matchesActive();
  } catch {
    deny();
  }

  let uploaded: { readonly versionId?: unknown } | null | undefined;
  try {
    uploaded = await activeProvider.uploadCandidate({
      candidate,
      expectedActiveVersionId: verifiedExpected.versionId,
      leaseToken,
    });
  } catch {
    throw Error('UPLOAD_OUTCOME_UNKNOWN');
  }
  const newVersion = uploaded?.versionId;
  if (
    typeof newVersion !== 'string' ||
    !UUID.test(newVersion) ||
    newVersion === verifiedExpected.versionId
  ) {
    deny();
  }
  const verifiedNewVersion = newVersion as string;

  const verifyPublished = async (): Promise<WorkerReleaseRoster> => {
    const version = await activeProvider.readVersion(verifiedNewVersion);
    if (
      !version ||
      version.versionId !== verifiedNewVersion ||
      !equal(version.bindings, candidate.bindings) ||
      !equal(version.shops, candidate.shops) ||
      version.accountId !== candidate.accountId ||
      version.workerName !== candidate.workerName ||
      version.codeSha !== approvedCodeSha
    ) {
      deny();
    }
    return version as WorkerReleaseRoster;
  };
  try {
    await verifyPublished();
    await matchesActive();
  } catch {
    deny();
  }

  try {
    await activeProvider.promoteVersion({
      versionId: verifiedNewVersion,
      expectedActiveVersionId: verifiedExpected.versionId,
      leaseToken,
    });
  } catch {
    // An API timeout may occur AFTER promotion. Read back before deciding.
    // Never blindly send the same promotion again.
  }
  try {
    const live = await activeProvider.readActiveRelease();
    if (live?.versionId !== verifiedNewVersion) throw Error('missing active version');
    await verifyPublished();
    if (
      !equal(live.bindings, candidate.bindings) ||
      !equal(live.shops, candidate.shops) ||
      live.codeSha !== approvedCodeSha
    ) {
      throw Error('roster drift');
    }
  } catch {
    throw Error('PUBLISH_OUTCOME_UNKNOWN');
  }

  const addedShop = candidate.shops.at(-1);
  if (!addedShop) deny();
  return {
    status: 'published',
    versionId: verifiedNewVersion,
    binding: addedShop!.binding,
    shopId: String((placement as Record<string, unknown>).shopId),
  };
}
