import { ApiError } from './errors.ts';

export interface ApiRequest {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: `/api/v1/${string}` | '/api/v2/parties' | `/api/v2/parties?${string}` | `/api/v2/parties/${string}`;
  body?: unknown;
  accessToken?: string;
  operationId?: string;
  signal?: AbortSignal;
}

const methods = new Set<ApiRequest['method']>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
function invalidControls(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
const operationIdPattern = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

function protocolError(): ApiError {
  return new ApiError('protocol', 'Invalid API response or request');
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Read-only V2 allowlist: an exact create POST is handled separately below. */
function isPartyV2Path(path: string): boolean {
  if (path.startsWith('/api/v2/parties?')) return true;
  if (/^\/api\/v2\/parties\/[0-7][0-9A-HJKMNP-TV-Z]{25}\?role=(CUSTOMER|SUPPLIER|VENDOR)$/.test(path)) {
    return true;
  }
  // The historical opening is a separate exact-role V2 GET, with no filters,
  // alternate relationship or caller-supplied cash/session information.
  if (/^\/api\/v2\/parties\/[0-7][0-9A-HJKMNP-TV-Z]{25}\/opening\?role=(CUSTOMER|SUPPLIER|VENDOR)$/.test(path)) {
    return true;
  }
  // Only the canonical role-first ledger query built by party-reads.ts is
  // permitted. Reject duplicate/unknown/reordered params and encoded escapes
  // instead of widening access to an arbitrary nested V2 resource.
  return /^\/api\/v2\/parties\/[0-7][0-9A-HJKMNP-TV-Z]{25}\/ledger\?role=(CUSTOMER|SUPPLIER|VENDOR)(?:&fromDate=\d{4}-\d{2}-\d{2})?(?:&toDate=\d{4}-\d{2}-\d{2})?(?:&cursor=[0-7][0-9A-HJKMNP-TV-Z]{25})?(?:&limit=(?:[1-9]\d?|1\d\d|200))?$/.test(path);
}
/** One exact create endpoint; a separate single-party name/phone PATCH only. */
function isPartyV2CreatePath(path: string): boolean {
  return path === '/api/v2/parties';
}
function isPartyV2EditPath(path: string): boolean {
  return /^\/api\/v2\/parties\/[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(path);
}
/** Fail closed even if requestJson is invoked without the dedicated edit adapter. */
function isPartyV2EditBody(value: unknown): boolean {
  if (!record(value)) return false;
  const keys = ['selectedRole', 'version', 'name', 'phone'];
  return Object.keys(value).length === keys.length &&
    keys.every(key => Object.prototype.hasOwnProperty.call(value, key)) &&
    (value.selectedRole === 'CUSTOMER' || value.selectedRole === 'SUPPLIER' ||
      value.selectedRole === 'VENDOR') &&
    typeof value.version === 'number' && Number.isSafeInteger(value.version) &&
    value.version > 0 && value.version < Number.MAX_SAFE_INTEGER &&
    typeof value.name === 'string' &&
    value.name.trim().length >= 1 && value.name.trim().length <= 200 &&
    (value.phone === null ||
      (typeof value.phone === 'string' && value.phone.trim().length <= 30));
}
/** An exact POST-only nested V2 status endpoint; no path/query widening. */
function isPartyV2StatusPath(path: string): boolean {
  return new RegExp('^/api/v2/parties/[0-7][0-9A-HJKMNP-TV-Z]{25}/status$').test(path);
}
function isPartyV2StatusBody(value: unknown): boolean {
  if (!record(value)) return false;
  const keys = ['selectedRole', 'version', 'status'];
  return Object.keys(value).length === keys.length &&
    keys.every(key => Object.prototype.hasOwnProperty.call(value, key)) &&
    (value.selectedRole === 'CUSTOMER' || value.selectedRole === 'SUPPLIER' ||
      value.selectedRole === 'VENDOR') &&
    typeof value.version === 'number' && Number.isSafeInteger(value.version) &&
    value.version > 0 && value.version < Number.MAX_SAFE_INTEGER &&
    (value.status === 'ACTIVE' || value.status === 'INACTIVE');
}
/** Strict PATCH-only full trading profile edit (Phase 4A / MOD-004). */
function isPartyV2ProfilePath(path: string): boolean {
  return /^\/api\/v2\/parties\/[0-7][0-9A-HJKMNP-TV-Z]{25}\/profile$/.test(path);
}
function isPartyV2ProfileBody(value: unknown): boolean {
  if (!record(value)) return false;
  const keys = [
    'selectedRole', 'version', 'name', 'roles', 'phone', 'address',
    'guardianName', 'nid', 'email', 'notes', 'customerGroupId', 'creditLimitMinor',
  ];
  const validRole = (r: unknown): r is 'CUSTOMER' | 'SUPPLIER' | 'VENDOR' =>
    r === 'CUSTOMER' || r === 'SUPPLIER' || r === 'VENDOR';
  const nullableStr = (v: unknown, max: number) =>
    v === null || (typeof v === 'string' && v.length <= max);
  if (Object.keys(value).length !== keys.length ||
      !keys.every(key => Object.prototype.hasOwnProperty.call(value, key)) ||
      !validRole(value.selectedRole) ||
      typeof value.version !== 'number' || !Number.isSafeInteger(value.version) ||
      value.version <= 0 || value.version >= Number.MAX_SAFE_INTEGER ||
      typeof value.name !== 'string' || value.name.trim().length < 1 || value.name.trim().length > 200 ||
      !Array.isArray(value.roles) || value.roles.length < 1 || value.roles.length > 3 ||
      !value.roles.every(validRole) || new Set(value.roles).size !== value.roles.length ||
      !value.roles.includes(value.selectedRole)) return false;
  const hasCustomer = value.roles.includes('CUSTOMER');
  if (!nullableStr(value.phone, 30) ||
      (hasCustomer && (typeof value.phone !== 'string' || value.phone.trim().length === 0))) return false;
  if (!nullableStr(value.address, 500) || !nullableStr(value.guardianName, 200) ||
      !nullableStr(value.nid, 60) || !nullableStr(value.email, 200) ||
      !nullableStr(value.notes, 2000)) return false;
  const ulidRe = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
  if (!(value.customerGroupId === null || (typeof value.customerGroupId === 'string' && ulidRe.test(value.customerGroupId)))) return false;
  if (!(value.creditLimitMinor === null ||
      (typeof value.creditLimitMinor === 'number' && Number.isSafeInteger(value.creditLimitMinor) &&
        value.creditLimitMinor >= 0 && value.creditLimitMinor <= 900_000_000_000))) return false;
  if (!hasCustomer && (value.customerGroupId !== null || value.creditLimitMinor !== null)) return false;
  return true;
}
/** Strict POST (create) and PATCH (correct) non-cash historical opening balance endpoints. */
function isPartyV2OpeningWritePath(path: string): boolean {
  return /^\/api\/v2\/parties\/[0-7][0-9A-HJKMNP-TV-Z]{25}\/opening$/.test(path);
}
function isPartyV2OpeningCreateBody(value: unknown): boolean {
  if (!record(value)) return false;
  const keys = ['role', 'direction', 'amountMinor', 'businessDate'];
  return Object.keys(value).length === keys.length &&
    keys.every(key => Object.prototype.hasOwnProperty.call(value, key)) &&
    (value.role === 'CUSTOMER' || value.role === 'SUPPLIER' || value.role === 'VENDOR') &&
    (value.direction === 'RECEIVABLE' || value.direction === 'PAYABLE') &&
    typeof value.amountMinor === 'number' && Number.isSafeInteger(value.amountMinor) &&
    value.amountMinor > 0 && value.amountMinor <= 900_000_000_000 &&
    typeof value.businessDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.businessDate);
}
function isPartyV2OpeningCorrectBody(value: unknown): boolean {
  if (!record(value)) return false;
  const keys = ['role', 'expectedVersion', 'direction', 'amountMinor', 'businessDate', 'reason'];
  return Object.keys(value).length === keys.length &&
    keys.every(key => Object.prototype.hasOwnProperty.call(value, key)) &&
    (value.role === 'CUSTOMER' || value.role === 'SUPPLIER' || value.role === 'VENDOR') &&
    typeof value.expectedVersion === 'number' && Number.isSafeInteger(value.expectedVersion) &&
    value.expectedVersion > 0 && value.expectedVersion < Number.MAX_SAFE_INTEGER &&
    (value.direction === 'RECEIVABLE' || value.direction === 'PAYABLE') &&
    typeof value.amountMinor === 'number' && Number.isSafeInteger(value.amountMinor) &&
    value.amountMinor > 0 && value.amountMinor <= 900_000_000_000 &&
    typeof value.businessDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.businessDate) &&
    typeof value.reason === 'string' && value.reason.trim().length >= 1 && value.reason.trim().length <= 500;
}
/** Strict POST-only atomic party batch import endpoint. */
function isPartyV2ImportPath(path: string): boolean {
  return path === '/api/v2/parties/import';
}
function isPartyV2ImportBody(value: unknown): boolean {
  if (!record(value)) return false;
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === 'items' && Array.isArray(value.items) &&
    value.items.length >= 1 && value.items.length <= 500;
}
function requestUrl(path: string): URL {
  const v1 = typeof path === 'string' && path.startsWith('/api/v1/') &&
    path.length > '/api/v1/'.length;
  const v2 = typeof path === 'string' &&
    (isPartyV2Path(path) || isPartyV2CreatePath(path) || isPartyV2EditPath(path) ||
      isPartyV2StatusPath(path) || isPartyV2ProfilePath(path) ||
      isPartyV2OpeningWritePath(path) || isPartyV2ImportPath(path));
  if ((!v1 && !v2) ||
      path.includes('#') || path.includes('\\') || invalidControls(path)) throw protocolError();

  // Inspect the supplied pathname before URL normalizes literal or encoded dot segments.
  const suppliedPathname = path.split('?', 1)[0];
  try {
    for (const segment of suppliedPathname.split('/')) {
      const decoded = decodeURIComponent(segment);
      // A second decoding pass by a proxy must not turn a segment into a separator.
      if (decoded === '.' || decoded === '..' || /[\\/%]/.test(decoded) || invalidControls(decoded)) {
        throw protocolError();
      }
    }
  } catch {
    throw protocolError();
  }

  let url: URL;
  try {
    const origin = globalThis.window?.location.origin ?? globalThis.location?.origin;
    if (!origin) throw protocolError();
    url = new URL(path, origin);
    if (url.origin !== origin || url.username || url.password ||
        !(v1 ? url.pathname.startsWith('/api/v1/') &&
          url.pathname.length > '/api/v1/'.length
          : url.pathname === '/api/v2/parties' ||
            url.pathname === '/api/v2/parties/import' ||
            /^\/api\/v2\/parties\/[0-7][0-9A-HJKMNP-TV-Z]{25}(?:\/(?:ledger|opening|status|profile))?$/.test(url.pathname)))
      throw protocolError();
  } catch {
    throw protocolError();
  }
  return url;
}

function safeHttpError(status: number): ApiError {
  return new ApiError('http', `API request failed (HTTP ${status})`, { status });
}

function parseHttpError(raw: unknown, status: number): ApiError {
  if (!record(raw) || !record(raw.error)) return safeHttpError(status);
  const { code, message, details, traceId } = raw.error;
  if (typeof code !== 'string' || !code.trim() || typeof message !== 'string' || !message.trim() ||
      !record(details) || typeof traceId !== 'string' || !traceId.trim() ||
      Object.values(details).some(value => typeof value !== 'string')) return safeHttpError(status);
  return new ApiError('http', message, {
    status,
    code,
    details: details as Record<string, string>,
    traceId,
  });
}

export async function requestJson<T>(input: ApiRequest, decode: (raw: unknown) => T): Promise<T> {
  const url = requestUrl(input.path);
  if (!methods.has(input.method) || !record(input) || 'headers' in input) throw protocolError();
  if (isPartyV2Path(input.path) &&
      (input.method !== 'GET' || input.body !== undefined || input.operationId !== undefined))
    throw protocolError();
  // The V2 create path cannot be converted to an unsafe GET/PATCH/DELETE,
  // anonymously called, or posted without an explicit caller-owned intent.
  if (isPartyV2CreatePath(input.path) &&
      (input.method !== 'POST' || !record(input.body) ||
        input.accessToken === undefined || input.operationId === undefined))
    throw protocolError();
  // Unlike CREATE, PATCH has no idempotency key; only a versioned directory DTO
  // is allowed, and no other method can reinterpret the same bare Party URL.
  if (isPartyV2EditPath(input.path) &&
      (input.method !== 'PATCH' || !isPartyV2EditBody(input.body) ||
        input.accessToken === undefined || input.operationId !== undefined))
    throw protocolError();
  // Strict identity-wide V2 status: POST only, bearer required, exact DTO and
  // no Idempotency-Key, V1 fallback or alternate nested URL allowed.
  if (isPartyV2StatusPath(input.path) &&
      (input.method !== 'POST' || !isPartyV2StatusBody(input.body) ||
        input.accessToken === undefined || input.operationId !== undefined))
    throw protocolError();
  if (isPartyV2ProfilePath(input.path) &&
      (input.method !== 'PATCH' || !isPartyV2ProfileBody(input.body) ||
        input.accessToken === undefined || input.operationId !== undefined))
    throw protocolError();
  if (isPartyV2OpeningWritePath(input.path)) {
    const validCreate =
      input.method === 'POST' && input.accessToken !== undefined && input.operationId !== undefined &&
      isPartyV2OpeningCreateBody(input.body);
    const validCorrect =
      input.method === 'PATCH' && input.accessToken !== undefined && input.operationId === undefined &&
      isPartyV2OpeningCorrectBody(input.body);
    if (!validCreate && !validCorrect) throw protocolError();
  }
  if (isPartyV2ImportPath(input.path) &&
      (input.method !== 'POST' || !isPartyV2ImportBody(input.body) ||
        input.accessToken === undefined || input.operationId === undefined))
    throw protocolError();
  if (input.accessToken !== undefined &&
      (typeof input.accessToken !== 'string' || !input.accessToken || /\s/.test(input.accessToken))) throw protocolError();
  if (input.operationId !== undefined &&
      (typeof input.operationId !== 'string' || !operationIdPattern.test(input.operationId))) throw protocolError();
  if (input.method === 'GET' && input.body !== undefined) throw protocolError();

  const headers = new Headers();
  headers.set('Accept', 'application/json');
  if (input.accessToken !== undefined) headers.set('Authorization', `Bearer ${input.accessToken}`);
  if (input.operationId !== undefined) headers.set('Idempotency-Key', input.operationId);
  let body: string | undefined;
  if (input.body !== undefined) {
    try {
      body = JSON.stringify(input.body);
    } catch {
      throw protocolError();
    }
    if (body === undefined) throw protocolError();
    headers.set('Content-Type', 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(url.toString(), {
      method: input.method,
      headers,
      body,
      signal: input.signal,
      redirect: 'error',
      credentials: 'omit',
    });
  } catch {
    throw new ApiError('network', 'Network request failed');
  }

  if (response.status === 204 && response.ok) {
    // Party V2 routes promise a selected-role, versioned receipt or JSON body,
    // never void. An HTTP 204 cannot prove whether the write succeeded; don't
    // let the caller treat undefined as a committed create/edit/status/opening/import.
    // Keep legacy V1 204 void endpoints (e.g., DELETE and logout) unchanged.
    if (isPartyV2Path(input.path) ||
        isPartyV2CreatePath(input.path) ||
        isPartyV2EditPath(input.path) ||
        isPartyV2StatusPath(input.path) ||
        isPartyV2ProfilePath(input.path) ||
        isPartyV2OpeningWritePath(input.path) ||
        isPartyV2ImportPath(input.path)) throw protocolError();
    return undefined as T;
  }
  const contentType = response.headers.get('content-type') ?? '';
  const isJson = /^application\/(?:[\w.-]+\+)?json(?:\s*;|\s*$)/i.test(contentType);
  if (!isJson) {
    if (!response.ok) throw safeHttpError(response.status);
    throw protocolError();
  }

  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    if (!response.ok) throw safeHttpError(response.status);
    throw protocolError();
  }
  if (!response.ok) throw parseHttpError(raw, response.status);
  try {
    return decode(raw);
  } catch {
    throw protocolError();
  }
}
