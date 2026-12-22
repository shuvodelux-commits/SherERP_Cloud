import type { OwnerWorkerEnv } from '../types/worker-env.js';
import { verifyGoogleLoginIdToken } from './google-id-token.ts';
import { hashOpaqueSessionToken } from './session-token.ts';
import {
  pilotShopConfiguration,
  pilotShopIdentityMatches,
  type PilotShopConfiguration,
} from './platform-shop-binding.ts';

export interface AcceptedOwnerInvite {
  readonly shopId: string;
  readonly role: 'Owner';
}

interface InviteRow {
  readonly recipient_issuer: string;
  readonly recipient_subject: string;
}

interface ActiveInviteContext {
  readonly nonce: string;
  readonly invite: InviteRow;
  readonly params: readonly [string, string, string, string];
  readonly config: PilotShopConfiguration;
}

const NOW = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
const ELIGIBLE = `FROM platform_owner_invitations i
  JOIN platform_shop_bindings b ON b.shop_id=i.shop_id
  WHERE i.token_hash=? AND i.shop_id=? AND b.database_id=? AND b.database_marker=?
  AND i.issued_at_ms<=${NOW} AND i.expires_at_ms>${NOW}
  AND NOT EXISTS(SELECT 1 FROM platform_first_shop_owners o WHERE o.shop_id=i.shop_id)`;

async function activeInvite(
  env: Partial<OwnerWorkerEnv> | null | undefined,
  inviteCode: unknown,
): Promise<ActiveInviteContext | null> {
  const config = pilotShopConfiguration(env);
  const hash = await hashOpaqueSessionToken(inviteCode);
  const controlDb = env?.CONTROL_DB;
  if (!config || !hash || !controlDb || typeof inviteCode !== 'string') return null;
  const params = [hash, config.shopId, config.databaseId, config.databaseMarker] as const;
  const invite = await controlDb
    .prepare(`SELECT i.recipient_issuer,i.recipient_subject ${ELIGIBLE}`)
    .bind(...params)
    .first<InviteRow>();
  if (!invite || !(await pilotShopIdentityMatches(config))) return null;
  // Domain separation keeps the Google challenge distinct from the D1 lookup digest.
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode('shererp-first-owner:' + inviteCode),
  );
  const nonce = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
  return { nonce, invite, params, config };
}

export async function readOwnerInviteChallenge(
  env: Partial<OwnerWorkerEnv> | null | undefined,
  inviteCode: unknown,
): Promise<string | null> {
  return (await activeInvite(env, inviteCode))?.nonce ?? null;
}

export async function acceptOwnerInvite(
  env: Partial<OwnerWorkerEnv> | null | undefined,
  { inviteCode, credential }: { readonly inviteCode?: unknown; readonly credential?: unknown } = {},
): Promise<AcceptedOwnerInvite | null> {
  const active = await activeInvite(env, inviteCode);
  const controlDb = env?.CONTROL_DB;
  if (!active || !controlDb) return null;
  const identity = await verifyGoogleLoginIdToken({
    token: credential,
    clientId: env?.PLATFORM_OWNER_CLIENT_ID,
    expectedNonce: active.nonce,
  });
  if (
    !identity ||
    identity.issuer !== active.invite.recipient_issuer ||
    identity.subject !== active.invite.recipient_subject
  ) {
    return null;
  }
  if (!(await pilotShopIdentityMatches(active.config))) return null;
  const receipt = await controlDb
    .prepare(`INSERT INTO platform_first_shop_owners
    (shop_id,invite_hash,issuer,subject,accepted_at_ms)
    SELECT i.shop_id,i.token_hash,i.recipient_issuer,i.recipient_subject,${NOW} ${ELIGIBLE}
    AND i.recipient_issuer=? AND i.recipient_subject=?
    RETURNING shop_id AS shopId`)
    .bind(...active.params, identity.issuer, identity.subject)
    .first<{ readonly shopId: string }>();
  return receipt ? { shopId: receipt.shopId, role: 'Owner' } : null;
}
