/**
 * M03: Super Admin support-edit AUTHORIZATION FOUNDATION only (M13-MOD1 TypeScript).
 *
 * Default OFF. No HTTP routes, Owner session issuance or Shop D1 business
 * mutations exist here. Later approved transaction adapters must prove
 * a distinct Support actor in the SAME Shop D1 atomic write predicate.
 */
import type { D1DatabaseLike, D1PreparedStatementLike, OwnerWorkerEnv } from '../types/worker-env.js';
import { hashOpaqueSessionToken } from '../auth/session-token.ts';
import { CURRENT_PLATFORM_ADMIN_FROM, matchingStep } from '../auth/platform-superadmin-session.ts';
import { readBrowserAdminFactorRecord } from '../auth/browser-first-admin-setup.ts';
import { pilotShopConfiguration, pilotShopIdentityMatches } from '../auth/platform-shop-binding.js';

export interface SupportWriteAuthorityEnv extends Partial<OwnerWorkerEnv> {
  readonly M03_SUPPORT_WRITE_ENABLED?: string;
}

export interface RequestSupportEditGrantOptions {
  readonly readGrantOperationId?: unknown;
  readonly writeGrantOperationId?: unknown;
  readonly scope?: unknown;
  readonly reason?: unknown;
  readonly otpCode?: unknown;
  readonly sessionToken?: unknown;
}

export interface SupportEditGrantReceipt {
  readonly grantId: string;
  readonly shopId: string;
  readonly scope: string;
  readonly expiresAtMs: number;
}

export interface AuthorizeSupportWriteIntentOptions {
  readonly grantId?: unknown;
  readonly action?: unknown;
  readonly intentId?: unknown;
  readonly intentHash?: unknown;
  readonly sessionToken?: unknown;
}

export type AuthorizeSupportWriteIntentResult =
  | { readonly status: 'denied' }
  | { readonly status: 'authorized-intent' | 'replayed'; readonly intentId: string };

interface BatchCapableD1Database extends D1DatabaseLike {
  batch<T = unknown>(statements: readonly D1PreparedStatementLike[]): Promise<readonly T[]>;
}

interface EnabledSupportWriteEnv extends SupportWriteAuthorityEnv {
  readonly M03_SUPPORT_WRITE_ENABLED: 'true';
  readonly PLATFORM_BROWSER_SETUP: 'true';
  readonly CONTROL_DB: BatchCapableD1Database;
  readonly PLATFORM_FACTOR_ENCRYPTION_KEY: string;
}

interface ReadGrantRow {
  readonly shopId: string;
  readonly databaseId: string;
  readonly databaseMarker: string;
}

interface CurrentGrantRow extends ReadGrantRow {
  readonly actorSubject: string;
}

interface IssuedWriteGrantRow {
  readonly operationId: string;
  readonly shopId: string;
  readonly scope: string;
  readonly expiresAtMs: number;
}

type SupportWriteAction = keyof typeof ACTIONS;

const NOW = "CAST(unixepoch('subsec')*1000 AS INTEGER)";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HEX = /^[0-9a-f]{64}$/;
const ACTIONS = Object.freeze({
  'products.add': 'products',
  'parties.add': 'parties',
  'purchases.post': 'purchases',
  'pos.sale': 'pos',
  'returns.post': 'returns',
  'finance.post': 'finance',
});
const ACCEPTED_SCOPES = new Set<string>(Object.values(ACTIONS));

const validReason = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.trim().length >= 12 &&
  v.trim().length <= 180 &&
  !/[\u0000-\u001f\u007f]/.test(v);

function isEnabled(
  env: SupportWriteAuthorityEnv | null | undefined,
): env is EnabledSupportWriteEnv {
  return (
    env?.M03_SUPPORT_WRITE_ENABLED === 'true' &&
    env.PLATFORM_BROWSER_SETUP === 'true' &&
    typeof env.CONTROL_DB?.prepare === 'function' &&
    typeof env.CONTROL_DB?.batch === 'function' &&
    typeof env.PLATFORM_FACTOR_ENCRYPTION_KEY === 'string'
  );
}

async function correctPhysical(
  env: EnabledSupportWriteEnv,
  shopId: string,
  dbId: string,
  marker: string,
): Promise<boolean> {
  const scope = pilotShopConfiguration(env);
  if (
    !scope ||
    scope.shopId !== shopId ||
    scope.databaseId !== dbId ||
    scope.databaseMarker !== marker ||
    !(await pilotShopIdentityMatches(scope))
  ) {
    return false;
  }
  return true;
}

const currentGrantSQL = `FROM m03_support_write_grants g
  JOIN m03_local_support_grants r ON r.operation_id=g.read_grant_operation_id
  JOIN platform_shop_bindings b ON b.shop_id=g.shop_id
    AND b.database_id=g.database_id AND b.database_marker=g.database_marker
  JOIN platform_shop_provisioning p ON p.shop_id=g.shop_id
    AND p.stage='ready' AND p.database_id=g.database_id
    AND p.database_marker=g.database_marker
  WHERE g.operation_id=? AND g.admin_session_hash=?
    AND g.issued_at_ms<=${NOW} AND g.expires_at_ms>${NOW}
    AND g.revoked_at_ms IS NULL
    AND r.revoked_at_ms IS NULL AND r.issued_at_ms<=${NOW}
    AND r.expires_at_ms>${NOW}
    AND r.admin_session_hash=g.admin_session_hash
    AND r.shop_id=g.shop_id AND r.database_id=g.database_id
    AND r.database_marker=g.database_marker
    AND EXISTS(SELECT 1 ${CURRENT_PLATFORM_ADMIN_FROM}
      AND f.subject=g.actor_subject AND a.factor_version=g.factor_version)`;

export async function requestSupportEditGrant(
  env: SupportWriteAuthorityEnv | null | undefined,
  {
    readGrantOperationId,
    writeGrantOperationId,
    scope,
    reason,
    otpCode,
    sessionToken,
  }: RequestSupportEditGrantOptions = {},
): Promise<SupportEditGrantReceipt | null> {
  if (
    !isEnabled(env) ||
    typeof readGrantOperationId !== 'string' ||
    !UUID.test(readGrantOperationId) ||
    typeof writeGrantOperationId !== 'string' ||
    !UUID.test(writeGrantOperationId) ||
    typeof scope !== 'string' ||
    !ACCEPTED_SCOPES.has(scope) ||
    !validReason(reason) ||
    typeof otpCode !== 'string' ||
    !/^[0-9]{6}$/.test(otpCode)
  ) {
    return null;
  }
  try {
    const hash = await hashOpaqueSessionToken(sessionToken);
    if (!hash) return null;
    const db = env.CONTROL_DB;
    const factor = await readBrowserAdminFactorRecord(env);
    if (!factor?.secret || !Number.isSafeInteger(factor.factorVersion)) return null;
    const readGrant = await db
      .prepare(`SELECT g.shop_id AS shopId,
      g.database_id AS databaseId,g.database_marker AS databaseMarker
      FROM m03_local_support_grants g
      JOIN platform_shop_bindings b ON b.shop_id=g.shop_id
        AND b.database_id=g.database_id AND b.database_marker=g.database_marker
      JOIN platform_shop_provisioning p ON p.shop_id=g.shop_id
        AND p.stage='ready' AND p.database_id=g.database_id
        AND p.database_marker=g.database_marker
      WHERE g.operation_id=? AND g.admin_session_hash=? AND
        g.revoked_at_ms IS NULL AND g.issued_at_ms<=${NOW}
        AND g.expires_at_ms>${NOW}
        AND EXISTS(SELECT 1 ${CURRENT_PLATFORM_ADMIN_FROM}
          AND f.subject=g.actor_subject AND a.factor_version=?)`)
      .bind(readGrantOperationId, hash, hash, factor.factorVersion)
      .first<ReadGrantRow>();
    if (
      !readGrant ||
      !(await correctPhysical(env, readGrant.shopId, readGrant.databaseId, readGrant.databaseMarker))
    ) {
      return null;
    }

    // Every TOTP attempt consumes a throttled server-side receipt, including
    // incorrect codes. The 5-per-minute ceiling is a SQL-time guard.
    const attempt = await db
      .prepare(`INSERT INTO m03_support_write_attempts
      (attempt_id,read_grant_operation_id,admin_session_hash,attempted_at_ms)
      SELECT ?,g.operation_id,?,${NOW} FROM m03_local_support_grants g
      WHERE g.operation_id=? AND g.admin_session_hash=? AND
        g.revoked_at_ms IS NULL AND g.expires_at_ms>${NOW}
        AND (SELECT count(*) FROM m03_support_write_attempts
          WHERE admin_session_hash=? AND attempted_at_ms>${NOW}-60000)<5
        AND EXISTS(SELECT 1 ${CURRENT_PLATFORM_ADMIN_FROM}
          AND f.subject=g.actor_subject)
      RETURNING attempt_id`)
      .bind(crypto.randomUUID(), hash, readGrantOperationId, hash, hash, hash)
      .first();
    if (!attempt) return null;
    const otpStep = await matchingStep(factor.secret, otpCode, Math.floor(Date.now() / 30000));
    if (otpStep === null) return null;
    const result = await db
      .prepare(`INSERT INTO m03_support_write_grants
      (operation_id,read_grant_operation_id,shop_id,database_id,
       database_marker,admin_session_hash,actor_subject,scope,reason,
       factor_version,otp_step,issued_at_ms,expires_at_ms)
      SELECT ?,g.operation_id,g.shop_id,g.database_id,g.database_marker,
        g.admin_session_hash,g.actor_subject,?,?,?,?,
        ${NOW},MIN(g.expires_at_ms,${NOW}+300000)
      FROM m03_local_support_grants g
      WHERE g.operation_id=? AND g.admin_session_hash=?
        AND g.issued_at_ms<=${NOW} AND g.expires_at_ms>${NOW}
        AND g.revoked_at_ms IS NULL
        AND EXISTS(SELECT 1 ${CURRENT_PLATFORM_ADMIN_FROM}
          AND f.subject=g.actor_subject AND a.factor_version=?
          AND s.otp_step<?)
        AND EXISTS(SELECT 1 FROM platform_shop_bindings b
          JOIN platform_shop_provisioning p ON p.shop_id=b.shop_id
          WHERE b.shop_id=g.shop_id AND b.database_id=g.database_id
            AND b.database_marker=g.database_marker
            AND p.stage='ready' AND p.database_id=b.database_id
            AND p.database_marker=b.database_marker)
      RETURNING operation_id AS operationId,shop_id AS shopId,
        scope,expires_at_ms AS expiresAtMs`)
      .bind(
        writeGrantOperationId,
        scope,
        reason.trim(),
        factor.factorVersion,
        otpStep,
        readGrantOperationId,
        hash,
        hash,
        factor.factorVersion,
        otpStep,
      )
      .first<IssuedWriteGrantRow>();
    return result
      ? {
          grantId: result.operationId,
          shopId: result.shopId,
          scope: result.scope,
          expiresAtMs: result.expiresAtMs,
        }
      : null;
  } catch {
    return null;
  }
}

/**
 * Only records permission to *attempt* one named operation. The caller must
 * still use an independently reviewed Shop D1 SQL-time support actor grant,
 * all existing accounting rules and a durable execution/result journal.
 * This function NEVER posts business money, ledger or stock mutations.
 */
export async function authorizeSupportWriteIntent(
  env: SupportWriteAuthorityEnv | null | undefined,
  {
    grantId,
    action,
    intentId,
    intentHash,
    sessionToken,
  }: AuthorizeSupportWriteIntentOptions = {},
): Promise<AuthorizeSupportWriteIntentResult> {
  if (
    !isEnabled(env) ||
    typeof grantId !== 'string' ||
    !UUID.test(grantId) ||
    typeof intentId !== 'string' ||
    !UUID.test(intentId) ||
    typeof action !== 'string' ||
    !Object.hasOwn(ACTIONS, action) ||
    typeof intentHash !== 'string' ||
    !HEX.test(intentHash)
  ) {
    return { status: 'denied' };
  }
  const scopeForAction = ACTIONS[action as SupportWriteAction];
  try {
    const hash = await hashOpaqueSessionToken(sessionToken);
    if (!hash) return { status: 'denied' };
    const db = env.CONTROL_DB;
    const current = await db
      .prepare(`SELECT g.shop_id AS shopId,
      g.database_id AS databaseId,g.database_marker AS databaseMarker,
      g.actor_subject AS actorSubject
      ${currentGrantSQL} AND g.scope=?`)
      .bind(grantId, hash, hash, scopeForAction)
      .first<CurrentGrantRow>();
    if (
      !current ||
      !(await correctPhysical(env, current.shopId, current.databaseId, current.databaseMarker))
    ) {
      return { status: 'denied' };
    }
    const receipt = await db
      .prepare(`INSERT INTO m03_support_write_intents
      (intent_id,write_grant_operation_id,shop_id,action,
       intent_hash,actor_subject,authorized_at_ms)
      SELECT ?,g.operation_id,g.shop_id,?,?,g.actor_subject,${NOW}
      ${currentGrantSQL} AND g.scope=?
      AND NOT EXISTS(SELECT 1 FROM m03_support_write_intents WHERE intent_id=?)
      RETURNING intent_id AS intentId`)
      .bind(intentId, action, intentHash, grantId, hash, hash, scopeForAction, intentId)
      .first();
    if (receipt) return { status: 'authorized-intent', intentId };
    // Same immutable intent is safe to retry only while the identical grant,
    // actor and current Admin authentication remain valid.
    const replay = await db
      .prepare(`SELECT i.intent_id AS intentId
      FROM m03_support_write_intents i
      JOIN m03_support_write_grants g ON g.operation_id=i.write_grant_operation_id
      WHERE i.intent_id=? AND i.action=? AND i.intent_hash=?
        AND i.write_grant_operation_id=? AND i.actor_subject=g.actor_subject
        AND EXISTS(SELECT 1 ${currentGrantSQL} AND g.scope=?)`)
      .bind(intentId, action, intentHash, grantId, grantId, hash, hash, scopeForAction)
      .first();
    return replay ? { status: 'replayed', intentId } : { status: 'denied' };
  } catch {
    return { status: 'denied' };
  }
}
