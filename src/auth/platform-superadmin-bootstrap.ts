/**
 * First-admin ticket nonce read and atomic Google-bound bootstrap enrollment
 * (M13-W10a TypeScript).
 */
import type { D1DatabaseLike } from '../types/worker-env.js';
import { verifyGoogleLoginIdToken } from './google-id-token.ts';
import { hashOpaqueSessionToken } from './session-token.ts';

export interface BootstrapPlatformSuperAdminOptions {
  readonly controlDb?: D1DatabaseLike | null;
  readonly clientId?: unknown;
  readonly setupToken?: unknown;
  readonly credential?: unknown;
  readonly onRejected?: ((reason: string) => void) | undefined;
}

interface SetupTicketRow {
  readonly nonce: string;
  readonly issuer: string;
  readonly subject: string;
}

const D1_NOW_MS = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
const ACTIVE_TICKET = `token_hash=? AND issued_at_ms<=${D1_NOW_MS} AND expires_at_ms>${D1_NOW_MS}
  AND revoked_at_ms IS NULL
  AND NOT EXISTS(SELECT 1 FROM platform_first_superadmin WHERE singleton=1)`;

async function activeSetupTicket(
  controlDb: D1DatabaseLike,
  ticketHash: string,
): Promise<SetupTicketRow | null> {
  return controlDb
    .prepare(`SELECT nonce,issuer,subject FROM platform_setup_tickets WHERE ${ACTIVE_TICKET}`)
    .bind(ticketHash)
    .first<SetupTicketRow>();
}

/** Read the approved ticket nonce to initialize Google verification in the browser. */
export async function readPlatformSetupNonce(
  controlDb: D1DatabaseLike | null | undefined,
  setupToken: unknown,
): Promise<string | null> {
  if (!controlDb || typeof controlDb.prepare !== 'function') return null;
  const ticketHash = await hashOpaqueSessionToken(setupToken);
  if (!ticketHash) return null;
  const ticket = await activeSetupTicket(controlDb, ticketHash);
  return ticket?.nonce ?? null;
}

/**
 * Consume a pre-approved first-admin ticket on the trusted Control D1 binding.
 * The trusted caller supplies the OAuth client ID. No platform session or shop
 * membership is issued here. No public Worker imports this bootstrap.
 */
export async function bootstrapPlatformSuperAdmin({
  controlDb,
  clientId,
  setupToken,
  credential,
  onRejected,
}: BootstrapPlatformSuperAdminOptions): Promise<boolean> {
  const reject = (reason: string): false => {
    onRejected?.(reason);
    return false;
  };
  const ticketHash = await hashOpaqueSessionToken(setupToken);
  if (!ticketHash) return reject('ticket_cookie');
  if (!controlDb || typeof controlDb.prepare !== 'function') return reject('ticket_inactive');
  const ticket = await activeSetupTicket(controlDb, ticketHash);
  if (!ticket) return reject('ticket_inactive');

  const identity = await verifyGoogleLoginIdToken({
    token: credential,
    clientId,
    expectedNonce: ticket.nonce,
    onRejected,
  });
  if (!identity) return false;
  if (identity.issuer !== ticket.issuer || identity.subject !== ticket.subject) {
    return reject('account_mismatch');
  }

  // Recheck the ticket and the permanent singleton in the same atomic write.
  const result = await controlDb
    .prepare(`INSERT INTO platform_first_superadmin
      (singleton,issuer,subject,setup_token_hash,enrolled_at_ms)
      SELECT 1,issuer,subject,token_hash,${D1_NOW_MS} FROM platform_setup_tickets
      WHERE ${ACTIVE_TICKET} AND nonce=? AND issuer=? AND subject=?`)
    .bind(ticketHash, ticket.nonce, identity.issuer, identity.subject)
    .run();
  if (result.success !== true || result.meta?.changes !== 1) return reject('ticket_changed');
  return true;
}
