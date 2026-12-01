/**
 * Pluggable Bangladesh SMS OTP provider seam (disabled by default in MVP).
 *
 * Future activation (zero schema rewrite):
 *   SMS_PROVIDER=sslwireless | bulksmsbd | greenweb
 *   SMS_API_KEY=<secret>, SMS_SENDER_ID=<approved BTRC sender ID>
 */
import { canonicalStaffLoginPhone } from '../auth/m04-shop-staff-session-scope.js';

const PROVIDERS = Object.freeze(new Set(['disabled', 'sslwireless', 'bulksmsbd', 'greenweb']));

export function resolveSmsProviderMode(env) {
  const raw = String(env?.SMS_PROVIDER ?? 'disabled').trim().toLowerCase();
  return PROVIDERS.has(raw) ? raw : 'disabled';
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

  if (provider === 'sslwireless') {
    const endpoint = String(env?.SMS_API_URL || 'https://smsplus.sslwireless.com/api/v3/send-sms');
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

  // bulksmsbd / greenweb adapter hook (configured via SMS_API_URL when activated)
  const endpoint = String(env?.SMS_API_URL ?? '').trim();
  if (!endpoint.startsWith('https://')) {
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
