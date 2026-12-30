/**
 * M03/SB-RECEIPT-03: Party Profile Photos Shop D1 write adapter & Receipt Multi-Role
 * setting key.
 *
 * Security invariants:
 * - Strictly raster-only (`image/jpeg`, `image/png`, `image/webp`) base64 data URLs <= 96 KB.
 * - Rejects SVG, HTML, JS/HTTP URLs, and malformed base64 fail-closed.
 * - SQL-time Shop ownership (`resolveOwnerOrStaffAuthContext`) enforced on every write/delete.
 * - Uses `.match()` (zero `.exec()`) and direct awaited D1 terminals for M03 Run 2 compliance.
 */
import type { D1DatabaseLike, D1QueryResultLike } from '../types/worker-env.js';
import {
  resolveOwnerOrStaffAuthContext,
  type OwnerOrStaffWriteScopeLike,
} from './m03-owner-sql-auth.ts';

export const SHOW_MULTI_ROLE_BALANCE_SETTING_KEY = 'Show Multi-Role Balance On Receipts' as const;
export const PARTY_PHOTO_MAX_BYTES = 98_304; // 96 KB

const PARTY_ID_RE = /^PTY-(?:CUS-)?[0-9]{6,}$/;
const PARTY_PHOTO_DATA_URL_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
const PARTY_PHOTO_CANONICAL_B64_RE =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

interface TableExistsRow {
  readonly ok?: number;
}

interface AllowedGateRow {
  readonly allowed?: number;
}

async function hasTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`)
    .bind(name)
    .first<TableExistsRow>();
  return row?.ok === 1;
}

export type PartyPhotoValidationResult =
  | {
      readonly ok: true;
      readonly photoDataUrl: string;
      readonly mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
      readonly byteSize: number;
    }
  | { readonly ok: false; readonly message: string };

/**
 * Strict raster-only Party profile photo validator (R11).
 * Rejects SVG, HTML, JS/HTTP URLs, malformed base64, and payloads > 96 KB.
 */
export function validatePartyPhotoDataUrl(raw: unknown): PartyPhotoValidationResult {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      message: 'Party photo must be a valid raster image data URL (JPEG, PNG, or WebP).',
    };
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 136_000) {
    return { ok: false, message: 'Party photo exceeds 96 KB limit.' };
  }
  const m = trimmed.match(PARTY_PHOTO_DATA_URL_RE);
  if (!m) {
    return {
      ok: false,
      message: 'Unsupported photo format. Only JPEG, PNG, and WebP base64 images are allowed.',
    };
  }
  const mimeType = m[1] as 'image/jpeg' | 'image/png' | 'image/webp';
  const base64 = m[2];
  if (!base64 || base64.length % 4 !== 0 || !PARTY_PHOTO_CANONICAL_B64_RE.test(base64)) {
    return { ok: false, message: 'Invalid base64 image encoding.' };
  }
  const pad = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  const byteSize = (base64.length / 4) * 3 - pad;
  if (!Number.isSafeInteger(byteSize) || byteSize < 1 || byteSize > PARTY_PHOTO_MAX_BYTES) {
    return { ok: false, message: 'Party photo exceeds 96 KB limit.' };
  }
  return { ok: true, photoDataUrl: `data:${mimeType};base64,${base64}`, mimeType, byteSize };
}

export interface UpsertOwnerPartyPhotoOptions {
  readonly token?: unknown;
  readonly partyId?: unknown;
  readonly photoDataUrl?: unknown;
  readonly nowMs?: number;
}

export type UpsertOwnerPartyPhotoResult =
  | {
      readonly status: 'saved';
      readonly partyId: string;
      readonly photoDataUrl: string;
      readonly mimeType: string;
      readonly byteSize: number;
    }
  | { readonly status: 'removed'; readonly partyId: string; readonly photoDataUrl: '' }
  | { readonly status: 'invalid'; readonly message: string }
  | { readonly status: 'not-found'; readonly message: string }
  | { readonly status: 'denied' }
  | { readonly status: 'unavailable'; readonly message: string };

export async function upsertOwnerPartyPhoto(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, partyId, photoDataUrl, nowMs = Date.now() }: UpsertOwnerPartyPhotoOptions = {},
): Promise<UpsertOwnerPartyPhotoResult> {
  if (typeof partyId !== 'string' || !PARTY_ID_RE.test(partyId)) {
    return { status: 'invalid', message: 'Valid partyId is required.' };
  }
  const auth = await resolveOwnerOrStaffAuthContext(scope, token);
  if (!auth) return { status: 'denied' };
  const db = auth.db;

  if (!(await hasTable(db, 'owner_party_profile_photos'))) {
    return {
      status: 'unavailable',
      message: 'Party profile photo storage requires Shop D1 migration 0043.',
    };
  }

  const partyRow = await db
    .prepare(`SELECT party_id FROM parties WHERE party_id=? AND status='ACTIVE' LIMIT 1`)
    .bind(partyId)
    .first<{ readonly party_id?: string }>();
  if (!partyRow?.party_id) {
    return { status: 'not-found', message: 'Party not found.' };
  }

  const isClear =
    photoDataUrl === null ||
    photoDataUrl === undefined ||
    (typeof photoDataUrl === 'string' && photoDataUrl.trim() === '');

  if (isClear) {
    const results = await db.batch<D1QueryResultLike>([
      db
        .prepare(`DELETE FROM owner_party_profile_photos WHERE party_id=? AND ${auth.sql}`)
        .bind(partyId, ...auth.bindings),
      db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
    ]);
    if (results.some((r) => r?.success !== true)) {
      throw new Error('Party photo removal unavailable');
    }
    if ((results[1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
      return { status: 'denied' };
    }
    return { status: 'removed', partyId, photoDataUrl: '' };
  }

  const checked = validatePartyPhotoDataUrl(photoDataUrl);
  if (!checked.ok) {
    return { status: 'invalid', message: checked.message };
  }
  const safeNow = Number.isSafeInteger(nowMs) && nowMs > 0 ? nowMs : Date.now();
  const results = await db.batch<D1QueryResultLike>([
    db
      .prepare(`
        INSERT INTO owner_party_profile_photos(party_id, photo_data_url, mime_type, byte_size, updated_at_ms)
        SELECT ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM parties WHERE party_id=? AND status='ACTIVE')
        ON CONFLICT(party_id) DO UPDATE SET
          photo_data_url = excluded.photo_data_url,
          mime_type = excluded.mime_type,
          byte_size = excluded.byte_size,
          updated_at_ms = excluded.updated_at_ms
        WHERE ${auth.sql}
      `)
      .bind(
        partyId,
        checked.photoDataUrl,
        checked.mimeType,
        checked.byteSize,
        safeNow,
        ...auth.bindings,
        partyId,
        ...auth.bindings,
      ),
    db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (results.some((r) => r?.success !== true)) {
    throw new Error('Party photo save unavailable');
  }
  if ((results[1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }
  return {
    status: 'saved',
    partyId,
    photoDataUrl: checked.photoDataUrl,
    mimeType: checked.mimeType,
    byteSize: checked.byteSize,
  };
}
