/**
 * M03 Owner Shop D1 Settings & Invoice Design adapter.
 * Reuses M09 source-faithful projections and update preflight, guarded by
 * SQL-time shop_identity + shop_owner_write_grant authority.
 */
import { resolveOwnerOrStaffAuthContext } from './m03-owner-sql-auth.js';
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
const MAX_JSON_SETTING_LEN = 32 * 1024;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const EXTENDED_JSON_KEYS = new Set([
  'Invoice Content JSON',
  'Invoice Numbering JSON',
  'Business Settings JSON',
  'Sales Settings JSON',
  'Products Settings JSON',
  'Purchases Settings JSON',
  'Money Settings JSON',
  'Notifications Settings JSON',
  'Terminology Settings JSON',
  'Interface Settings JSON',
]);
const EXTENDED_BOOLEAN_KEYS = new Set([
  'Invoice Show Logo',
  'Invoice Show Bangla',
]);
const EXTENDED_SCALAR_KEYS = new Set([
  'Invoice Design',
  'Invoice Language',
  'Invoice Accent',
  'Invoice Pad Offset',
  'Invoice Prefix',
  'Invoice Copies',
  ...EXTENDED_BOOLEAN_KEYS,
  ...EXTENDED_JSON_KEYS,
]);
const DESIGN_SLUG_RE = /^[a-z0-9_-]{1,40}$/i;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const INVOICE_LANG_SET = new Set(['en', 'mixed', 'bn']);

function planExtendedSettingsWrites(payload) {
  const writes = [];
  for (const key of EXTENDED_SCALAR_KEYS) {
    if (!Object.hasOwn(payload, key)) continue;
    const raw = payload[key];
    if (raw === undefined) continue;

    if (EXTENDED_BOOLEAN_KEYS.has(key)) {
      const normalized = raw === true || raw === 'true' ? 'true'
        : raw === false || raw === 'false' ? 'false' : null;
      if (normalized === null) {
        return { ok: false, message: `"${key}" must be a boolean.` };
      }
      writes.push({ key, value: normalized });
      continue;
    }

    if (EXTENDED_JSON_KEYS.has(key)) {
      const str = typeof raw === 'string' ? raw.trim() : '';
      if (str === '') {
        writes.push({ key, value: '' });
        continue;
      }
      if (str.length > MAX_JSON_SETTING_LEN) {
        return { ok: false, message: `"${key}" exceeds maximum allowed size.` };
      }
      try {
        const parsed = JSON.parse(str);
        if (!parsed || typeof parsed !== 'object') {
          return { ok: false, message: `"${key}" must be a JSON object or array.` };
        }
      } catch {
        return { ok: false, message: `"${key}" must be valid JSON.` };
      }
      writes.push({ key, value: str });
      continue;
    }

    if (key === 'Invoice Design') {
      const str = String(raw ?? '').trim().toLowerCase();
      if (!DESIGN_SLUG_RE.test(str)) {
        return { ok: false, message: 'Invalid Invoice Design identifier.' };
      }
      writes.push({ key, value: str });
    } else if (key === 'Invoice Language') {
      const str = String(raw ?? '').trim().toLowerCase();
      if (!INVOICE_LANG_SET.has(str)) {
        return { ok: false, message: 'Invoice Language must be en, mixed, or bn.' };
      }
      writes.push({ key, value: str });
    } else if (key === 'Invoice Accent') {
      const str = String(raw ?? '').trim();
      if (!HEX_COLOR_RE.test(str)) {
        return { ok: false, message: 'Invoice Accent must be a 6-digit hex color (e.g. #0d7c74).' };
      }
      writes.push({ key, value: str.toLowerCase() });
    } else if (key === 'Invoice Pad Offset') {
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > 100) {
        return { ok: false, message: 'Invoice Pad Offset must be between 0 and 100 mm.' };
      }
      writes.push({ key, value: String(Math.round(n)) });
    } else if (key === 'Invoice Prefix') {
      const str = String(raw ?? '').trim();
      if (str.length > 24) {
        return { ok: false, message: 'Invoice Prefix must be 24 characters or fewer.' };
      }
      writes.push({ key, value: str });
    } else if (key === 'Invoice Copies') {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > 10) {
        return { ok: false, message: 'Invoice Copies must be an integer between 1 and 10.' };
      }
      writes.push({ key, value: String(n) });
    }
  }
  return { ok: true, writes };
}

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
  const auth = await resolveOwnerOrStaffAuthContext(scope, token);
  if (!auth) return { status: 'denied' };
  const { db, sql, bindings: authBindings } = auth;

  const statements = writes.map(({ key, value }) =>
    db.prepare(
      `INSERT INTO settings(key, value)
       SELECT ?, ? WHERE ${sql}
       ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE ${sql}`
    ).bind(key, String(value), ...authBindings, ...authBindings)
  );
  statements.push(
    db.prepare(`SELECT ${sql} AS allowed`).bind(...authBindings)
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
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'No settings data received.' };
  }
  const basePayload = {};
  const extendedPayload = {};
  for (const [k, v] of Object.entries(payload)) {
    if (FORBIDDEN_KEYS.has(k)) {
      return { status: 'invalid', message: 'Unsafe settings key.' };
    }
    if (EXTENDED_SCALAR_KEYS.has(k)) {
      extendedPayload[k] = v;
    } else {
      basePayload[k] = v;
    }
  }
  const plan = planSettingsUpdate(basePayload, []);
  if (!plan.success) {
    return { status: 'invalid', message: plan.error || plan.message || 'Invalid settings payload.' };
  }
  const ext = planExtendedSettingsWrites(extendedPayload);
  if (!ext.ok) {
    return { status: 'invalid', message: ext.message || 'Invalid extended settings payload.' };
  }
  const writes = [...plan.writes, ...ext.writes];
  if (writes.length === 0) return { status: 'saved' };
  return applySettingsWrites(scope, token, writes);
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
