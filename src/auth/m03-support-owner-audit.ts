/**
 * Owner-scoped, read-only Support Access audit view.
 *
 * The trusted private Owner Worker supplies its physical Shop D1 binding.
 * All Owner authority and event selection are ONE current Control D1 SELECT.
 * This does not create or permit a support grant; no financial data is read.
 * Its HTTP route remains default-off until a separately reviewed migration.
 */
import type { OwnerWorkerEnv } from '../types/worker-env.js';
import { hashOpaqueSessionToken } from './session-token.ts';
import { OWNER_SESSION_FRESH_SQL } from './platform-owner-session-deadline.ts';
import { pilotShopConfiguration, pilotShopIdentityMatches } from './platform-shop-binding.ts';

export interface OwnerSupportAuditEvent {
  readonly eventType: string;
  readonly eventAtMs: number;
  readonly operationId: string;
  readonly reason: string;
  readonly actor: 'Platform Super Admin';
}

export type ReadOwnerSupportAuditResult =
  | { readonly status: 'denied' | 'unavailable' }
  | { readonly status: 'ok'; readonly events: OwnerSupportAuditEvent[] };

interface OwnerSupportAuditRow {
  readonly shopId: unknown;
  readonly eventType: unknown;
  readonly eventAtMs: unknown;
  readonly operationId: unknown;
  readonly reason: unknown;
}

const OWNER_AUDIT_SQL = `WITH current_owner AS (
  SELECT o.shop_id AS shopId
  FROM platform_first_shop_owners o
  JOIN platform_shop_owner_access a ON a.shop_id=o.shop_id AND a.enabled=1
  JOIN platform_shop_bindings b ON b.shop_id=o.shop_id
  JOIN platform_shop_owner_sessions s ON s.shop_id=o.shop_id
  WHERE s.token_hash=? AND ${OWNER_SESSION_FRESH_SQL}
    AND o.shop_id=? AND b.database_id=? AND b.database_marker=?
),
recent AS (
  SELECT e.event_type AS eventType,e.event_at_ms AS eventAtMs,
    g.operation_id AS operationId,g.reason AS reason,e.event_id AS eventId
  FROM m03_local_support_events e
  JOIN m03_local_support_grants g
    ON g.operation_id=e.grant_operation_id AND g.shop_id=e.shop_id
  JOIN current_owner owner ON owner.shopId=e.shop_id
  ORDER BY e.event_at_ms DESC,e.event_id DESC LIMIT 50
)
SELECT owner.shopId,recent.eventType,recent.eventAtMs,
  recent.operationId,recent.reason
FROM current_owner owner LEFT JOIN recent ON TRUE
ORDER BY recent.eventAtMs DESC,recent.eventId DESC`;

const SAAS_OWNER_AUDIT_SQL = `WITH current_owner AS (
  SELECT o.shop_id AS shopId
  FROM platform_first_shop_owners o
  JOIN platform_shop_owner_access a ON a.shop_id=o.shop_id AND a.enabled=1
  JOIN platform_shop_bindings b ON b.shop_id=o.shop_id
  JOIN platform_shop_owner_sessions s ON s.shop_id=o.shop_id
  WHERE s.token_hash=? AND ${OWNER_SESSION_FRESH_SQL}
    AND o.shop_id=? AND b.database_id=? AND b.database_marker=?
)
SELECT owner.shopId, e.event_type AS eventType, e.created_at_ms AS eventAtMs,
  s.session_id AS operationId, s.reason AS reason
FROM current_owner owner
JOIN saas_support_session_events e ON e.shop_id = owner.shopId AND e.owner_visible = 1
JOIN saas_support_sessions s
  ON s.session_id = e.session_id
  AND s.shop_id = owner.shopId
  AND s.access_mode = 'OWNER_APPROVED'
  AND s.owner_visible = 1
ORDER BY e.created_at_ms DESC, e.event_id DESC LIMIT 50`;

const ACTIONS = new Set(['START', 'READ', 'END']);
const SAAS_ACTIONS = new Set(['START', 'EXTEND', 'END', 'REVOKE']);

/**
 * Result: {status:'ok',events:[...]} / {status:'denied'|'unavailable'}.
 * No Owner or Admin bearer, Google identity, database ID or account row content.
 * Strictly excludes `SUPER_ADMIN_TOTP_OVERRIDE` (`owner_visible = 0`) sessions.
 */
export async function readOwnerSupportAudit(
  env: Partial<OwnerWorkerEnv> | null | undefined,
  ownerToken: unknown,
): Promise<ReadOwnerSupportAuditResult> {
  const scope = pilotShopConfiguration(env ?? {});
  const hash = await hashOpaqueSessionToken(ownerToken);
  if (!scope || !hash || typeof env?.CONTROL_DB?.prepare !== 'function') {
    return { status: 'denied' };
  }
  if (!(await pilotShopIdentityMatches(scope))) return { status: 'denied' };
  try {
    const response = await env.CONTROL_DB.prepare(OWNER_AUDIT_SQL)
      .bind(hash, scope.shopId, scope.databaseId, scope.databaseMarker)
      .all<OwnerSupportAuditRow>();
    const rows = response?.results;
    if (!Array.isArray(rows)) return { status: 'unavailable' };
    if (rows.length === 0) return { status: 'denied' };
    if (rows.length > 50) return { status: 'unavailable' };
    const events: OwnerSupportAuditEvent[] = [];
    for (const row of rows) {
      if (row.shopId !== scope.shopId) return { status: 'unavailable' };
      if (row.eventType === null) continue;
      if (
        typeof row.eventType !== 'string' ||
        !ACTIONS.has(row.eventType) ||
        typeof row.eventAtMs !== 'number' ||
        !Number.isSafeInteger(row.eventAtMs) ||
        row.eventAtMs <= 0 ||
        typeof row.operationId !== 'string' ||
        typeof row.reason !== 'string' ||
        row.reason.length > 180
      ) {
        return { status: 'unavailable' };
      }
      events.push({
        eventType: row.eventType,
        eventAtMs: row.eventAtMs,
        operationId: row.operationId,
        reason: row.reason,
        actor: 'Platform Super Admin',
      });
    }

    // M14-W2: Merge sanitized OWNER_APPROVED (owner_visible = 1) SaaS support session events when 0019 exists
    const saasTableCheck = await env.CONTROL_DB.prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('saas_support_sessions', 'saas_support_session_events')",
    )
      .first<{ readonly n?: number | string }>()
      .catch(() => null);
    if (Number(saasTableCheck?.n ?? 0) === 2) {
      const saasRes = await env.CONTROL_DB.prepare(SAAS_OWNER_AUDIT_SQL)
        .bind(hash, scope.shopId, scope.databaseId, scope.databaseMarker)
        .all<OwnerSupportAuditRow>();
      const saasRows = saasRes?.results;
      if (Array.isArray(saasRows)) {
        for (const row of saasRows) {
          if (row.shopId !== scope.shopId) return { status: 'unavailable' };
          if (
            typeof row.eventType !== 'string' ||
            !SAAS_ACTIONS.has(row.eventType) ||
            typeof row.eventAtMs !== 'number' ||
            !Number.isSafeInteger(row.eventAtMs) ||
            row.eventAtMs <= 0 ||
            typeof row.operationId !== 'string' ||
            typeof row.reason !== 'string'
          ) {
            continue;
          }
          events.push({
            eventType: row.eventType,
            eventAtMs: row.eventAtMs,
            operationId: row.operationId,
            reason: row.reason.slice(0, 180),
            actor: 'Platform Super Admin',
          });
        }
      }
      events.sort((a, b) => b.eventAtMs - a.eventAtMs);
      if (events.length > 50) {
        events.length = 50;
      }
    }

    return { status: 'ok', events };
  } catch {
    // A missing support-audit schema is NOT equivalent to an empty history.
    // No database errors or Shop details are returned.
    return { status: 'unavailable' };
  }
}
