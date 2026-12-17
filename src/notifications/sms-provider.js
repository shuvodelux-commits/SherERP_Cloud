/**
 * Pluggable Bangladesh SMS provider adapter for Cloudflare Workers
 * (disabled by default in MVP; zero secrets ever stored in Shop D1 or browser).
 *
 * Activation (zero schema rewrite):
 *   SMS_PROVIDER=sslwireless | ssl_wireless | bulksmsbd | greenweb | alpha_sms | custom_http
 *   SMS_API_KEY=<secret>, SMS_SENDER_ID=<approved BTRC sender ID>
 *   SMS_API_URL=<optional HTTPS gateway override; required for custom_http>
 */
import { canonicalStaffLoginPhone } from '../auth/m04-shop-staff-session-scope.js';

const PROVIDERS = Object.freeze(new Set([
  'disabled',
  'sslwireless',
  'ssl_wireless',
  'bulksmsbd',
  'greenweb',
  'alpha_sms',
  'custom_http',
]));

const DEFAULT_ENDPOINTS = Object.freeze({
  sslwireless: 'https://smsplus.sslwireless.com/api/v3/send-sms',
  ssl_wireless: 'https://smsplus.sslwireless.com/api/v3/send-sms',
  bulksmsbd: 'https://bulksmsbd.net/api/smsapi',
  greenweb: 'https://api.greenweb.com.bd/api.php?json',
  alpha_sms: 'https://api.sms.net.bd/sendsms',
});

const SENDER_ID_RE = /^[A-Za-z0-9 ._-]{2,20}$/;

function isPrivateOrBlockedHostname(rawHost) {
  const host = String(rawHost || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === '::1' ||
    host === '::' ||
    host.startsWith('fe80:') ||
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    host.startsWith('::ffff:')
  ) {
    return true;
  }
  // Reject integer/hex/octal IPv4 literals and dotted private IPv4 ranges
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) return true;
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

/** Validates an HTTPS SMS gateway URL and blocks SSRF private/loopback targets. */
export function validateSafeHttpsGatewayUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 512) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (isPrivateOrBlockedHostname(parsed.hostname)) return null;
  return parsed.toString();
}

export function resolveSmsProviderMode(env) {
  const raw = String(env?.SMS_PROVIDER ?? 'disabled').trim().toLowerCase();
  return PROVIDERS.has(raw) ? raw : 'disabled';
}

function canonicalGatewayProviderId(mode) {
  if (mode === 'sslwireless') return 'ssl_wireless';
  return mode;
}

/** Secret-free gateway capability snapshot safe to return to authenticated Owners. */
export function getSmsGatewayStatus(env) {
  const mode = resolveSmsProviderMode(env);
  const provider = canonicalGatewayProviderId(mode);
  const hasApiKey = Boolean(String(env?.SMS_API_KEY ?? '').trim());
  const hasSenderId = Boolean(String(env?.SMS_SENDER_ID ?? '').trim());
  const customUrl = validateSafeHttpsGatewayUrl(env?.SMS_API_URL);
  const needsSenderId = mode !== 'greenweb';
  const needsCustomUrl = mode === 'custom_http';
  const configured =
    mode !== 'disabled' &&
    hasApiKey &&
    (!needsSenderId || hasSenderId) &&
    (!needsCustomUrl || Boolean(customUrl));

  return {
    configured,
    provider: mode === 'disabled' ? 'none' : provider,
    hasApiKey,
    hasSenderId,
    hasCustomUrl: Boolean(customUrl),
  };
}

function extractProviderMessageId(body) {
  if (!body || typeof body !== 'object') return '';
  const candidates = [
    body.smsinfo?.[0]?.sms_id,
    body.smsinfo?.[0]?.csms_id,
    body.message_id,
    body.messageId,
    body.request_id,
    body.data?.request_id,
    body.id,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim().slice(0, 128);
    if (typeof c === 'number' && Number.isFinite(c)) return String(c);
  }
  return '';
}

/**
 * Dispatches a transactional Bangladesh SMS reminder through the configured Worker
 * SMS gateway. Never reads API keys from client payloads or Shop D1.
 */
export async function sendBangladeshSmsMessage(
  env,
  { mobile, message, senderId = '', referenceId = '' } = {},
  { fetchImpl = globalThis.fetch } = {},
) {
  const mode = resolveSmsProviderMode(env);
  const provider = canonicalGatewayProviderId(mode);
  if (mode === 'disabled') {
    return { sent: false, skipped: true, provider: 'disabled', error: 'SMS_GATEWAY_DISABLED' };
  }

  const phoneKey = canonicalStaffLoginPhone(mobile);
  const cleanMessage = typeof message === 'string'
    ? message.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim()
    : '';
  if (!phoneKey || !cleanMessage || cleanMessage.length > 800) {
    return { sent: false, provider, error: 'INVALID_SMS_PAYLOAD' };
  }

  const apiKey = String(env?.SMS_API_KEY ?? '').trim();
  const envSender = String(env?.SMS_SENDER_ID ?? '').trim();
  const requestedSender = typeof senderId === 'string' ? senderId.trim() : '';
  const effectiveSenderId = (requestedSender && SENDER_ID_RE.test(requestedSender))
    ? requestedSender
    : envSender;

  if (!apiKey || (mode !== 'greenweb' && !effectiveSenderId)) {
    return { sent: false, skipped: true, provider, error: 'SMS_PROVIDER_UNCONFIGURED' };
  }
  if (typeof fetchImpl !== 'function') {
    return { sent: false, provider, error: 'FETCH_UNAVAILABLE' };
  }

  const rawOverrideUrl = String(env?.SMS_API_URL ?? '').trim();
  const endpoint = rawOverrideUrl
    ? validateSafeHttpsGatewayUrl(rawOverrideUrl)
    : (DEFAULT_ENDPOINTS[mode] || null);
  if (!endpoint) {
    return { sent: false, provider, error: 'SMS_PROVIDER_URL_INVALID' };
  }

  const msisdn = '88' + phoneKey;
  let payload;
  if (mode === 'sslwireless' || mode === 'ssl_wireless') {
    const csmsId = (typeof referenceId === 'string' && referenceId.trim()
      ? referenceId.replace(/[^A-Za-z0-9]/g, '')
      : crypto.randomUUID().replaceAll('-', '')).slice(0, 20);
    payload = {
      api_token: apiKey,
      sid: effectiveSenderId,
      msisdn,
      sms: cleanMessage,
      csms_id: csmsId || 'hisabiqsms',
    };
  } else if (mode === 'greenweb') {
    payload = {
      token: apiKey,
      to: msisdn,
      message: cleanMessage,
    };
  } else if (mode === 'alpha_sms') {
    payload = {
      api_key: apiKey,
      sender_id: effectiveSenderId,
      to: msisdn,
      msg: cleanMessage,
    };
  } else if (mode === 'custom_http') {
    payload = {
      api_key: apiKey,
      sender_id: effectiveSenderId,
      to: '+' + msisdn,
      number: msisdn,
      message: cleanMessage,
      ...(referenceId ? { reference_id: String(referenceId).slice(0, 48) } : {}),
    };
  } else {
    // bulksmsbd
    payload = {
      api_key: apiKey,
      senderid: effectiveSenderId,
      number: msisdn,
      message: cleanMessage,
    };
  }

  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    return { sent: false, provider, error: 'SMS_NETWORK_ERROR' };
  }

  const body = typeof response?.json === 'function'
    ? await response.json().catch(() => null)
    : null;
  if (!response?.ok) {
    return {
      sent: false,
      provider,
      status: Number(response?.status) || 502,
      error: 'SMS_SEND_FAILED',
    };
  }
  return {
    sent: true,
    provider,
    status: Number(response.status) || 200,
    providerMessageId: extractProviderMessageId(body),
  };
}

export async function sendBangladeshSmsOtp(
  env,
  { mobile, otpCode, purpose = 'signup' } = {},
  { fetchImpl = globalThis.fetch } = {},
) {
  const provider = resolveSmsProviderMode(env);
  if (provider === 'disabled') {
    return { sent: false, skipped: true, provider: 'disabled' };
  }
  const phoneKey = canonicalStaffLoginPhone(mobile);
  if (!phoneKey || typeof otpCode !== 'string' || !/^[0-9]{6}$/.test(otpCode)) {
    return { sent: false, provider, error: 'INVALID_SMS_OTP_INPUT' };
  }
  const apiKey = String(env?.SMS_API_KEY ?? '').trim();
  const senderId = String(env?.SMS_SENDER_ID ?? '').trim();
  if (!apiKey || !senderId) {
    return { sent: false, provider, error: 'SMS_PROVIDER_UNCONFIGURED' };
  }
  if (typeof fetchImpl !== 'function') {
    return { sent: false, provider, error: 'FETCH_UNAVAILABLE' };
  }

  const text = `Your HisabIQ ${purpose} verification code is ${otpCode}. Do not share this code.`;

  if (provider === 'sslwireless' || provider === 'ssl_wireless') {
    const endpoint = validateSafeHttpsGatewayUrl(
      String(env?.SMS_API_URL || 'https://smsplus.sslwireless.com/api/v3/send-sms'),
    );
    if (!endpoint) {
      return { sent: false, provider, error: 'SMS_PROVIDER_URL_REQUIRED' };
    }
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        api_token: apiKey,
        sid: senderId,
        msisdn: '88' + phoneKey,
        sms: text,
        csms_id: crypto.randomUUID().replaceAll('-', '').slice(0, 20),
      }),
    });
    return response.ok
      ? { sent: true, provider }
      : { sent: false, provider, status: response.status, error: 'SMS_SEND_FAILED' };
  }

  // bulksmsbd / greenweb / alpha_sms / custom_http adapter hook (configured via SMS_API_URL when activated)
  const endpoint = validateSafeHttpsGatewayUrl(String(env?.SMS_API_URL ?? '').trim());
  if (!endpoint) {
    return { sent: false, provider, error: 'SMS_PROVIDER_URL_REQUIRED' };
  }
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      senderid: senderId,
      number: '88' + phoneKey,
      message: text,
    }),
  });
  return response.ok
    ? { sent: true, provider }
    : { sent: false, provider, status: response.status, error: 'SMS_SEND_FAILED' };
}
