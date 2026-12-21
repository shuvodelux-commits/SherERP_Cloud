/**
 * Google OIDC ID token verifier against Google's live RS256 JWKS endpoint
 * (M13-W8 TypeScript).
 */
import { verifyWithJwks } from 'hono/jwt';

export interface VerifyGoogleLoginIdTokenOptions {
  readonly token?: unknown;
  readonly clientId?: unknown;
  readonly expectedNonce?: unknown;
  readonly onRejected?: ((reason: string) => void) | undefined;
  readonly requireGmail?: boolean;
}

export interface VerifiedGoogleIdentity {
  readonly issuer: 'https://accounts.google.com';
  readonly subject: string;
  readonly email?: string;
}

const ISSUER = 'https://accounts.google.com' as const;
const GOOGLE_ISSUER = /^(?:https:\/\/)?accounts\.google\.com$/;
const GOOGLE_KEYS = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_CLIENT = /^[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/;
const NONCE = /^[A-Za-z0-9_-]{43}$/;
const COMPACT_JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const GMAIL = /^[a-z0-9][a-z0-9.+_-]{0,63}@gmail\.com$/i;

export function normalizeGoogleGmail(value: unknown): string | null {
  return typeof value === 'string' && GMAIL.test(value) ? value.toLowerCase() : null;
}

const SUBJECT = /^[!-~]{1,255}$/;

const VERIFICATION_REASONS = new Map<string, string>([
  ['JwtTokenIssuer', 'issuer'],
  ['JwtTokenAudience', 'audience'],
  ['JwtPayloadRequiresAud', 'audience'],
  ['JwtTokenIssuedAt', 'time'],
  ['JwtTokenExpired', 'time'],
  ['JwtTokenNotBefore', 'time'],
  ['TimeoutError', 'keys_unavailable'],
]);

function verificationReason(error: unknown): string {
  if (
    error instanceof Error &&
    (error.message === `failed to fetch JWKS from ${GOOGLE_KEYS}` ||
      error.message === 'invalid JWKS response. "keys" field is missing' ||
      error.message === 'invalid JWKS response. "keys" field is not an array')
  ) {
    return 'keys_unavailable';
  }
  const name = error && typeof error === 'object' && 'name' in error ? String((error as { name?: unknown }).name) : '';
  return VERIFICATION_REASONS.get(name) ?? (name === 'TypeError' ? 'network_or_crypto' : 'key_or_token');
}

/**
 * Verify a Google ID token against trusted server configuration and the nonce
 * from an existing login challenge. The caller must consume the challenge
 * once and resolve an explicit external-identity link before issuing a session.
 */
export async function verifyGoogleLoginIdToken({
  token,
  clientId,
  expectedNonce,
  onRejected,
  requireGmail = false,
}: VerifyGoogleLoginIdTokenOptions = {}): Promise<VerifiedGoogleIdentity | null> {
  const reject = (reason: string): null => {
    onRejected?.(reason);
    return null;
  };
  if (
    typeof token !== 'string' ||
    token.length > 8192 ||
    !COMPACT_JWT.test(token) ||
    typeof clientId !== 'string' ||
    clientId.length > 255 ||
    !GOOGLE_CLIENT.test(clientId) ||
    typeof expectedNonce !== 'string' ||
    !NONCE.test(expectedNonce)
  ) {
    return reject('input');
  }
  let claims: Record<string, unknown>;
  try {
    claims = (await verifyWithJwks(
      token,
      {
        jwks_uri: GOOGLE_KEYS,
        allowedAlgorithms: ['RS256'],
        verification: { iss: GOOGLE_ISSUER, aud: clientId },
      },
      { redirect: 'manual', signal: AbortSignal.timeout(3000) },
    )) as Record<string, unknown>;
  } catch (error: unknown) {
    return reject(verificationReason(error));
  }
  if (claims.iss !== ISSUER && claims.iss !== 'accounts.google.com') return reject('issuer');
  if (claims.aud !== clientId || (claims.azp !== undefined && claims.azp !== clientId)) return reject('audience');
  if (
    typeof claims.iat !== 'number' ||
    typeof claims.exp !== 'number' ||
    !Number.isSafeInteger(claims.iat) ||
    !Number.isSafeInteger(claims.exp) ||
    claims.iat < 0 ||
    claims.exp <= claims.iat
  ) {
    return reject('time');
  }
  if (claims.nonce !== expectedNonce) return reject('nonce');
  if (claims.email_verified !== true) return reject('email_verification');
  if (typeof claims.sub !== 'string' || !SUBJECT.test(claims.sub)) return reject('subject');
  if (!requireGmail) return { issuer: ISSUER, subject: claims.sub };
  const email = normalizeGoogleGmail(claims.email);
  return email ? { issuer: ISSUER, subject: claims.sub, email } : reject('gmail_claim');
}
