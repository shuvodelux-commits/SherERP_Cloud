/**
 * Hosted, authenticated READ-ONLY Shop Support Mode.
 * Reuses the reviewed 5-minute grants, audit events and catalog diagnostics,
 * supporting both prebound pilot (`PLATFORM_PILOT_DB`) and verified pooled
 * shops (`SHOP_POOL_01..09`) without ever trusting browser DB selection.
 */
import {
  hostedSupportEnabled,
  resolveVerifiedSupportShopScope,
} from './m03-hosted-support-scope.js';
import {
  issueLocalSupportReadGrant,
  revokeLocalSupportReadGrant,
} from '../modules/m03-local-support-read-grants.js';
import { inspectLocalSupportShop } from '../modules/m03-local-support-shop-diagnostics.js';

export { hostedSupportEnabled };

const FIELDS = Object.freeze({
  start: ['shopId', 'operationId', 'reason'],
  diagnostics: ['shopId', 'eventId', 'supportToken'],
  end: ['shopId', 'operationId'],
});
const RESP = {
  invalid: { status: 400, body: { error: 'Invalid support request' } },
  denied: { status: 403, body: { error: 'Support access denied' } },
  unavailable: { status: 503, body: { error: 'Support unavailable' } },
};

const validBody = (body, fields) =>
  body !== null &&
  typeof body === 'object' &&
  !Array.isArray(body) &&
  Object.keys(body).length === fields.length &&
  fields.every(key => Object.hasOwn(body, key) && typeof body[key] === 'string');

export async function hostedSupportRequest(env, action, body, sessionToken) {
  const fields = FIELDS[action];
  if (!fields) return { status: 404, body: { error: 'Not found' } };
  if (!validBody(body, fields)) return RESP.invalid;
  if (!sessionToken) return { status: 401, body: { error: 'Sign in to use Support Mode' } };
  try {
    // SQL verifies the *current* platform MFA-backed session and immutable
    // binding for each action; no operation is authorized by a stale UI flag.
    const scope = await resolveVerifiedSupportShopScope(env, body.shopId);
    if (!scope) return RESP.denied;
    let result;
    if (action === 'start') {
      result = await issueLocalSupportReadGrant(env.CONTROL_DB, scope, {
        operationId: body.operationId,
        reason: body.reason,
        sessionToken,
      });
      if (result.status === 'created') return { status: 201, body: result };
      if (result.status === 'replayed') return { status: 200, body: { status: 'replayed' } };
    } else if (action === 'diagnostics') {
      result = await inspectLocalSupportShop(env.CONTROL_DB, scope, {
        eventId: body.eventId,
        supportToken: body.supportToken,
        sessionToken,
      });
      if (['ok', 'schema-incomplete'].includes(result?.status)) {
        return { status: 200, body: result };
      }
    } else {
      result = await revokeLocalSupportReadGrant(env.CONTROL_DB, scope, {
        operationId: body.operationId,
        sessionToken,
      });
      if (result.status === 'revoked') return { status: 200, body: { status: 'revoked' } };
    }
    return result?.status === 'invalid' ? RESP.invalid : RESP.denied;
  } catch {
    // No SQLite details, Owner token, Shop ID or provider secrets leak.
    return RESP.unavailable;
  }
}
