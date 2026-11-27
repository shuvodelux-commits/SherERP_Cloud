/**
 * M03 Owner Shop D1 Settings & Invoice Design adapter.
 * Reuses M09 source-faithful projections and update preflight, guarded by
 * SQL-time shop_identity + shop_owner_write_grant authority.
 */
import { hashOpaqueSessionToken } from '../auth/session-token.js';
import {
  projectSettingsBootstrap,
  projectInvoiceDesignBootstrap,
} from '../modules/settings-invoice-bootstrap-read.js';
import { planSettingsUpdate } from '../modules/settings-update-preflight.js';

const MAX_SETTINGS_ROWS = 256;
const LOGO_KEY = 'Invoice Logo Data URI';
const ALLOWED_LOGO_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const CANONICAL_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const MAX_LOGO_BYTES = 1.5 * 1024 * 1024;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const AUTH = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN shop_owner_write_grant g ON g.singleton=i.singleton
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND g.enabled=1 AND g.token_hash=?
    AND g.expires_at_ms>CAST(unixepoch('subsec')*1000 AS INTEGER))`;

async function readSettingsMap(db) {
  const res = await db.prepare('SELECT key, value FROM settings ORDER BY row_id ASC LIMIT ?')
    .bind(MAX_SETTINGS_ROWS + 1).all();
  if (res?.success !== true || !Array.isArray(res.results) || res.results.length > MAX_SETTINGS_ROWS) {
    throw new Error('Settings read unavailable');
  }
  const map = Object.create(null);
  for (const row of res.results) {
    if (!row || typeof row.key !== 'string' || typeof row.value !== 'string') {
      throw new Error('Invalid Settings row');
    }
    if (!row.key.trim() || FORBIDDEN_KEYS.has(row.key)) {
      throw new Error('Unsafe Settings key');
    }
    map[row.key] = row.value;
  }
  return map;
}

export async function readOwnerSettingsBootstrap(db) {
  const map = await readSettingsMap(db);
  const publicSettings = Object.create(null);
  for (const [k, v] of Object.entries(map)) {
    if (k !== LOGO_KEY) publicSettings[k] = v;
  }
  return projectSettingsBootstrap(publicSettings, []);
}

export async function readOwnerInvoiceDesignBootstrap(db) {
  const map = await readSettingsMap(db);
  const logoDataUri = typeof map[LOGO_KEY] === 'string' ? map[LOGO_KEY] : '';
  const publicSettings = Object.create(null);
  for (const [k, v] of Object.entries(map)) {
    if (k !== LOGO_KEY) publicSettings[k] = v;
  }
  return projectInvoiceDesignBootstrap(publicSettings, logoDataUri);
}

async function applySettingsWrites(scope, token, writes) {
  if (typeof scope?.shopDb?.batch !== 'function') return { status: 'denied' };
  const digest = await hashOpaqueSessionToken(token);
  if (!digest) return { status: 'denied' };
  const { shopDb: db, shopId, databaseId, databaseMarker } = scope;
  const authBindings = [shopId, databaseId, databaseMarker, digest];

  const statements = writes.map(({ key, value }) =>
    db.prepare(
      `INSERT INTO settings(key, value)
       SELECT ?, ? WHERE ${AUTH}
       ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE ${AUTH}`
    ).bind(key, String(value), ...authBindings, ...authBindings)
  );
  statements.push(
    db.prepare(`SELECT ${AUTH} AS allowed`).bind(...authBindings)
  );

  const results = await db.batch(statements);
  if (results.some(r => r?.success !== true)) {
    throw new Error('Settings write unavailable');
  }
  const gate = results[results.length - 1]?.results?.[0];
  if (gate?.allowed !== 1) return { status: 'denied' };
  return { status: 'saved' };
}

export async function updateOwnerSettings(scope, { token, payload } = {}) {
  const plan = planSettingsUpdate(payload, []);
  if (!plan.success) return { status: 'invalid', message: plan.message || 'Invalid settings payload.' };
  if (plan.writes.length === 0) return { status: 'saved' };
  return applySettingsWrites(scope, token, plan.writes);
}

export async function uploadOwnerInvoiceLogo(scope, { token, base64, mimeType } = {}) {
  if (typeof mimeType !== 'string' || !ALLOWED_LOGO_MIME.has(mimeType)) {
    return { status: 'invalid', message: 'Unsupported logo image type. Use PNG, JPEG, WebP, or GIF.' };
  }
  if (typeof base64 !== 'string' || !base64 || !CANONICAL_BASE64.test(base64)) {
    return { status: 'invalid', message: 'Invalid base64 logo payload.' };
  }
  const pad = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  const bytes = (base64.length / 4) * 3 - pad;
  if (bytes <= 0 || bytes > MAX_LOGO_BYTES) {
    return { status: 'invalid', message: 'Logo image exceeds 1.5 MB limit.' };
  }
  const dataUri = `data:${mimeType};base64,${base64}`;
  const res = await applySettingsWrites(scope, token, [{ key: LOGO_KEY, value: dataUri }]);
  if (res.status !== 'saved') return res;
  return { status: 'saved', dataUri };
}

export async function removeOwnerInvoiceLogo(scope, { token } = {}) {
  const res = await applySettingsWrites(scope, token, [{ key: LOGO_KEY, value: '' }]);
  if (res.status !== 'saved') return res;
  return { status: 'removed' };
}
