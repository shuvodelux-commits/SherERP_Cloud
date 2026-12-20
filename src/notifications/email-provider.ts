/**
 * Pluggable transactional email provider for Cloudflare Workers (M13-W2 TypeScript).
 *
 * MVP ($0 Free, no custom domain required):
 *   EMAIL_PROVIDER=brevo, BREVO_API_KEY=<secret>, EMAIL_FROM=<sender>
 *
 * Paid / Custom Domain upgrade (zero code changes):
 *   EMAIL_PROVIDER=resend, RESEND_API_KEY=<secret>, EMAIL_FROM=noreply@yourdomain.com
 *
 * Never hardcodes hostnames; all links derive from validated HTTPS origins.
 */
import type { NotificationWorkerEnv } from '../types/worker-env.js';

export type EmailProviderMode = 'brevo' | 'resend' | 'disabled';

export interface EmailContent {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export interface ShopApprovedEmailInput {
  readonly businessName?: unknown;
  readonly shopId?: unknown;
  readonly category?: string;
  readonly loginOrigin?: unknown;
}

export interface AccountRecoveryEmailInput {
  readonly businessName?: unknown;
  readonly newGmail?: unknown;
  readonly loginOrigin?: unknown;
}

export interface PlatformEmailMessage {
  readonly to?: unknown;
  readonly subject?: unknown;
  readonly text?: unknown;
  readonly html?: unknown;
}

export interface SendPlatformEmailResult {
  readonly sent: boolean;
  readonly skipped?: boolean;
  readonly provider: EmailProviderMode;
  readonly status?: number;
  readonly messageId?: string | null;
  readonly error?: string;
}

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,253}\.[^\s@]{2,63}$/;
const HTTPS_ORIGIN_RE = /^https:\/\/[a-z0-9.-]+(?::\d{1,5})?$/i;

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function validHttpsOrigin(origin: unknown): string | null {
  if (typeof origin !== 'string') return null;
  const trimmed = origin.trim().replace(/\/+$/, '');
  return HTTPS_ORIGIN_RE.test(trimmed) ? trimmed : null;
}

export function resolveEmailProviderMode(
  env?: NotificationWorkerEnv | null,
): EmailProviderMode {
  const raw = String(env?.EMAIL_PROVIDER ?? 'disabled').trim().toLowerCase();
  if (raw === 'brevo' || raw === 'resend' || raw === 'disabled') return raw;
  return 'disabled';
}

export function buildShopApprovedEmail({
  businessName,
  shopId,
  category = '',
  loginOrigin,
}: ShopApprovedEmailInput): EmailContent {
  const safeOrigin = validHttpsOrigin(loginOrigin);
  if (!safeOrigin) throw new TypeError('Valid HTTPS loginOrigin is required');
  const name = String(businessName || 'Your Business').trim();
  const catLine = category ? `Category: ${category}\n` : '';
  const signInUrl = `${safeOrigin}/`;
  const subject = `${name} is approved — Sign in to HisabIQ`;
  const text = [
    `Hello,`,
    ``,
    `Your business "${name}" has been approved and your isolated database is ready.`,
    catLine ? catLine.trim() : null,
    `Shop ID: ${String(shopId ?? '')}`,
    ``,
    `Next steps:`,
    `1. Open ${signInUrl} and sign in with your approved Google account.`,
    `2. Set up your mobile number and 6-digit quick login PIN.`,
    `3. Register your device as a Trusted Device for offline & quick PIN access.`,
  ].filter((v): v is string => v !== null).join('\n');

  const html = [
    `<div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;color:#172033;line-height:1.6">`,
    `<h2 style="margin:0 0 12px">${escapeHtml(name)} is approved</h2>`,
    `<p>Your business database has been created and is ready for use.</p>`,
    category ? `<p><strong>Category:</strong> ${escapeHtml(category)}</p>` : '',
    `<p><strong>Shop ID:</strong> <code>${escapeHtml(shopId)}</code></p>`,
    `<p style="margin:20px 0"><a href="${escapeHtml(signInUrl)}" style="display:inline-block;padding:12px 20px;background:#1a56db;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600">Sign in with Google</a></p>`,
    `<p style="font-size:13px;color:#667085">After signing in with Google, create your 6-digit quick login PIN and register your trusted device for offline access.</p>`,
    `</div>`,
  ].join('');

  return { subject, text, html };
}

export function buildAccountRecoveryEmail({
  businessName,
  newGmail,
  loginOrigin,
}: AccountRecoveryEmailInput): EmailContent {
  const safeOrigin = validHttpsOrigin(loginOrigin);
  if (!safeOrigin) throw new TypeError('Valid HTTPS loginOrigin is required');
  const name = String(businessName || 'Your Business').trim();
  const signInUrl = `${safeOrigin}/`;
  const subject = `Security notice: Owner account recovered for ${name}`;
  const text = [
    `Hello,`,
    ``,
    `Administrator account recovery completed for "${name}".`,
    `All previous Google sessions, staff sessions, PINs, and trusted devices were revoked.`,
    `Approved Owner Gmail: ${String(newGmail ?? '')}`,
    ``,
    `Sign in with your new Google account at ${signInUrl} to set a new PIN and trust your device.`,
  ].join('\n');
  const html = [
    `<div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;color:#172033;line-height:1.6">`,
    `<h2 style="margin:0 0 12px">Account recovery completed</h2>`,
    `<p>Administrator recovery completed for <strong>${escapeHtml(name)}</strong>.</p>`,
    `<p>All previous sessions, PINs, and trusted devices have been revoked.</p>`,
    `<p><strong>Approved Gmail:</strong> ${escapeHtml(newGmail)}</p>`,
    `<p style="margin:20px 0"><a href="${escapeHtml(signInUrl)}" style="display:inline-block;padding:12px 20px;background:#1a56db;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600">Sign in with Google</a></p>`,
    `</div>`,
  ].join('');
  return { subject, text, html };
}

export async function sendPlatformEmail(
  env: NotificationWorkerEnv | null | undefined,
  message: PlatformEmailMessage | null | undefined,
  { fetchImpl = globalThis.fetch }: { readonly fetchImpl?: typeof fetch } = {},
): Promise<SendPlatformEmailResult> {
  const provider = resolveEmailProviderMode(env);
  if (provider === 'disabled') {
    return { sent: false, skipped: true, provider: 'disabled' };
  }
  const to = String(message?.to ?? '').trim().toLowerCase();
  const subject = String(message?.subject ?? '').trim();
  const text = String(message?.text ?? '').trim();
  const html = String(message?.html ?? '').trim();
  const fromEmail = String(env?.EMAIL_FROM ?? '').trim();
  const fromName = String(env?.EMAIL_FROM_NAME ?? 'HisabIQ').trim() || 'HisabIQ';
  if (!EMAIL_RE.test(to) || !EMAIL_RE.test(fromEmail) || !subject || (!text && !html)) {
    return { sent: false, provider, error: 'INVALID_EMAIL_PAYLOAD' };
  }
  if (typeof fetchImpl !== 'function') {
    return { sent: false, provider, error: 'FETCH_UNAVAILABLE' };
  }

  if (provider === 'brevo') {
    const apiKey = String(env?.BREVO_API_KEY ?? '').trim();
    if (!apiKey) return { sent: false, provider, error: 'MISSING_BREVO_API_KEY' };
    const response = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'api-key': apiKey,
      },
      body: JSON.stringify({
        sender: { name: fromName, email: fromEmail },
        to: [{ email: to }],
        subject,
        textContent: text || undefined,
        htmlContent: html || undefined,
      }),
    });
    if (!response.ok) {
      return { sent: false, provider, status: response.status, error: 'EMAIL_SEND_FAILED' };
    }
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    const messageId = typeof body?.messageId === 'string' && body.messageId ? body.messageId : null;
    return { sent: true, provider, messageId };
  }

  // provider === 'resend'
  const apiKey = String(env?.RESEND_API_KEY ?? '').trim();
  if (!apiKey) return { sent: false, provider, error: 'MISSING_RESEND_API_KEY' };
  const response = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      from: `${fromName} <${fromEmail}>`,
      to: [to],
      subject,
      text: text || undefined,
      html: html || undefined,
    }),
  });
  if (!response.ok) {
    return { sent: false, provider, status: response.status, error: 'EMAIL_SEND_FAILED' };
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  const messageId = typeof body?.id === 'string' && body.id ? body.id : null;
  return { sent: true, provider, messageId };
}
