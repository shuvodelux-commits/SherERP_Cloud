/**
 * 6-Digit Gmail OTP Email Builder & Sender (M13-W2 TypeScript; uses configured Resend / Brevo provider).
 */
import type { NotificationWorkerEnv } from '../types/worker-env.js';
import {
  sendPlatformEmail,
  type EmailContent,
  type SendPlatformEmailResult,
} from './email-provider.ts';

export type OtpEmailPurpose = 'signup' | 'recovery' | 'demo' | string;

export interface BuildOtpEmailInput {
  readonly otpCode?: unknown;
  readonly purpose?: OtpEmailPurpose;
  readonly businessName?: unknown;
}

export interface SendOtpEmailInput extends BuildOtpEmailInput {
  readonly to?: unknown;
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function buildOtpEmail({
  otpCode,
  purpose = 'signup',
  businessName = '',
}: BuildOtpEmailInput = {}): EmailContent {
  const code = String(otpCode ?? '').trim();
  if (!/^[0-9]{6}$/.test(code)) throw new TypeError('6-digit otpCode is required');
  const isRecovery = purpose === 'recovery';
  const isDemo = purpose === 'demo';
  const biz = String(businessName ?? '').trim();
  const title = isRecovery
    ? 'HisabIQ Password & PIN Recovery'
    : isDemo
      ? 'Verify your HisabIQ Demo access'
      : 'Verify your HisabIQ registration';
  const subject = isRecovery
    ? `${code} is your HisabIQ recovery code`
    : isDemo
      ? `${code} is your HisabIQ Demo verification code`
      : `${code} is your HisabIQ verification code`;
  const intro = isRecovery
    ? 'Use this 6-digit code to verify your identity and recover your HisabIQ account.'
    : isDemo
      ? `Use this 6-digit code to unlock your interactive HisabIQ demo shop${biz ? ` for "${biz}"` : ''}.`
      : `Use this 6-digit code to finish registering${biz ? ` "${biz}"` : ' your business'} on HisabIQ.`;
  const text = [
    title,
    '',
    intro,
    '',
    `Verification code: ${code}`,
    '',
    'This code expires in 10 minutes. Never share it with anyone.',
  ].join('\n');
  const html = [
    `<div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:480px;margin:0 auto;color:#0b1a2c;line-height:1.55">`,
    `<div style="background:#0b1a2c;color:#ffffff;padding:18px 22px;border-radius:10px 10px 0 0;font-weight:700;font-size:18px">Hisab<span style="color:#3dd6b5">IQ</span></div>`,
    `<div style="border:1px solid #e2e8f0;border-top:0;border-radius:0 0 10px 10px;padding:22px">`,
    `<h2 style="margin:0 0 8px;font-size:18px">${escapeHtml(title)}</h2>`,
    `<p style="margin:0 0 18px;color:#5a6a7e;font-size:14px">${escapeHtml(intro)}</p>`,
    `<div style="background:#f1f5f9;border:1px solid #cbd5e1;border-radius:8px;padding:14px;text-align:center;font-size:28px;font-weight:700;letter-spacing:0.28em;color:#0d7c74">${escapeHtml(code)}</div>`,
    `<p style="margin:16px 0 0;font-size:12.5px;color:#5a6a7e">Expires in 10 minutes. If you did not request this code, you can safely ignore this email.</p>`,
    `</div>`,
    `</div>`,
  ].join('');
  return { subject, text, html };
}

export async function sendOtpEmail(
  env: NotificationWorkerEnv | null | undefined,
  { to, otpCode, purpose = 'signup', businessName = '' }: SendOtpEmailInput = {},
  opts: { readonly fetchImpl?: typeof fetch } = {},
): Promise<SendPlatformEmailResult> {
  const email = buildOtpEmail({ otpCode, purpose, businessName });
  const explicitProvider = String(env?.EMAIL_PROVIDER ?? '').trim().toLowerCase();
  const effectiveEnv: NotificationWorkerEnv | null | undefined =
    !explicitProvider && String(env?.RESEND_API_KEY ?? '').trim()
      ? { ...env, EMAIL_PROVIDER: 'resend' }
      : env;
  return sendPlatformEmail(effectiveEnv, { to, ...email }, opts);
}
