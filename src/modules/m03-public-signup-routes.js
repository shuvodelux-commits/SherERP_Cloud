/**
 * M03 Phase 2: Flag-gated Public Business Signup, 6-Digit Gmail OTP & Staff Shop Resolver routes.
 *
 * Mounted on the Owner Worker via registerOwnerStaffAuthRoutes so `/signup` and
 * `/api/owner/signup*` share the exact HTTPS/Origin/no-query-string middleware
 * boundary (`protectLogin`) without modifying any existing Owner login flow.
 *
 * Signup routes remain 404 unless `OWNER_PUBLIC_SIGNUP_ENABLED === 'true'`.
 */
import {
  BD_BUSINESS_CATEGORIES,
  submitBusinessSignup,
} from '../auth/platform-signup-requests.js';
import { issueEmailOtp, normalizeGmail, verifyEmailOtp } from '../auth/platform-email-otp.js';
import { sendOtpEmail } from '../notifications/otp-email-sender.js';
import { renderPublicSignupHtml } from '../ui/public-signup-page.js';

const SIGNUP_PAGE_CSP = [
  "default-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "connect-src 'self'",
].join('; ');

function normalizeBdMobile(raw) {
  if (typeof raw !== 'string') return null;
  const latin = raw.replace(/[০-৯]/g, d => String('০১২৩৪৫৬৭৮৯'.indexOf(d))).trim().replace(/[\s-]/g, '');
  if (/^\+?8801[3-9]\d{8}$/.test(latin)) return latin.replace(/^\+?880/, '0');
  if (/^1[3-9]\d{8}$/.test(latin)) return `0${latin}`;
  return /^01[3-9]\d{8}$/.test(latin) ? latin : null;
}

async function findSignupConflict(controlDb, { gmail, mobileKey }) {
  if (!controlDb?.prepare) return null;
  if (gmail) {
    const byGmail = await controlDb.prepare(
      `SELECT status FROM platform_signup_requests WHERE gmail = ? AND status IN ('PENDING', 'APPROVED') LIMIT 1`,
    ).bind(gmail).first().catch(() => null);
    if (byGmail) {
      return byGmail.status === 'PENDING'
        ? `Gmail ${gmail} already has an application awaiting administrator approval.`
        : `Gmail ${gmail} is already registered for an approved business. Sign in with Google instead.`;
    }
  }
  if (mobileKey) {
    const byMobile = await controlDb.prepare(
      `SELECT status FROM platform_signup_requests WHERE mobile_key = ? AND status IN ('PENDING', 'APPROVED') LIMIT 1`,
    ).bind(mobileKey).first().catch(() => null);
    if (byMobile) {
      return byMobile.status === 'PENDING'
        ? `Mobile number ${mobileKey} already has an application awaiting administrator approval.`
        : `Mobile number ${mobileKey} is already registered for an approved business. Use a different mobile number or sign in with Google.`;
    }
  }
  return null;
}

export function registerPublicSignupRoutes(
  app,
  { protectLogin, limitBody } = {},
) {
  if (typeof app?.get !== 'function' || typeof app?.post !== 'function' ||
      typeof protectLogin !== 'function' || typeof limitBody !== 'function') {
    throw new TypeError('Trusted M03 public signup route integration required');
  }

  const signupEnabled = c => c.env?.OWNER_PUBLIC_SIGNUP_ENABLED === 'true';

  async function readJson(c) {
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return null;
    }
    try {
      const body = await c.req.json();
      return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
    } catch {
      return null;
    }
  }

  // Public Business Signup HTML page (origin-agnostic, English + Bangla toggle + 6-digit Gmail OTP)
  app.get('/signup', protectLogin, async c => {
    if (!signupEnabled(c)) return c.notFound();
    c.header('Cache-Control', 'no-store');
    c.header('Content-Security-Policy', SIGNUP_PAGE_CSP);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    return c.body(renderPublicSignupHtml(), 200, {
      'Content-Type': 'text/html; charset=utf-8',
    });
  });

  // Public allowlisted Bangladeshi business categories
  app.get('/api/owner/signup/categories', protectLogin, async c => {
    if (!signupEnabled(c)) return c.notFound();
    c.header('Cache-Control', 'no-store');
    return c.json({ success: true, categories: BD_BUSINESS_CATEGORIES }, 200);
  });

  // Public signup submission -> CONTROL_DB platform_signup_requests (PENDING)
  app.post('/api/owner/signup', protectLogin, limitBody, async c => {
    if (!signupEnabled(c)) return c.notFound();

    const limiter = c.env?.OWNER_SIGNUP_INGRESS;
    if (typeof limiter?.limit === 'function') {
      const key = String(c.req.header('CF-Connecting-IP') || 'signup-ingress').slice(0, 64);
      const verdict = await limiter.limit({ key }).catch(() => ({ success: false }));
      if (verdict?.success !== true) {
        return c.json({ success: false, message: 'Too many signup requests. Please try again later.' }, 429);
      }
    }

    const body = await readJson(c);
    if (!body) {
      return c.json({ success: false, message: 'Valid JSON payload is required.' }, 400);
    }

    const { otpChallengeToken, otpCode, ...signupPayload } = body;
    if (otpChallengeToken !== undefined || otpCode !== undefined) {
      const otpCheck = await verifyEmailOtp(c.env?.CONTROL_DB, {
        challengeToken: otpChallengeToken,
        gmail: signupPayload.gmail,
        purpose: 'signup',
        otpCode,
      });
      if (!otpCheck.verified) {
        return c.json({ success: false, message: otpCheck.message }, otpCheck.status || 401);
      }
    }

    try {
      const result = await submitBusinessSignup(c.env?.CONTROL_DB, signupPayload);
      if (result.status === 'created') {
        return c.json({
          success: true,
          message: result.message,
          data: {
            signupId: result.signupId,
            gmail: result.gmail,
            mobileKey: result.mobileKey,
            businessName: result.businessName,
            businessCategory: result.businessCategory,
            status: 'PENDING',
          },
        }, 201);
      }
      if (result.status === 'invalid') {
        return c.json({ success: false, message: result.message }, 400);
      }
      if (result.status === 'conflict') {
        const specific = await findSignupConflict(c.env?.CONTROL_DB, {
          gmail: normalizeGmail(signupPayload.gmail),
          mobileKey: normalizeBdMobile(signupPayload.mobile),
        });
        return c.json({ success: false, message: specific || result.message }, 409);
      }
      return c.json({ success: false, message: 'Signup intake temporarily unavailable.' }, 503);
    } catch {
      return c.json({ success: false, message: 'Signup intake temporarily unavailable.' }, 503);
    }
  });

  // 6-digit Gmail OTP for Registration (sent via Resend / configured EMAIL_PROVIDER)
  app.post('/api/owner/signup/otp/send', protectLogin, limitBody, async c => {
    if (!signupEnabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Valid JSON payload is required.' }, 400);
    try {
      const conflictMsg = await findSignupConflict(c.env?.CONTROL_DB, {
        gmail: normalizeGmail(body.gmail),
        mobileKey: normalizeBdMobile(body.mobile),
      });
      if (conflictMsg) {
        return c.json({ success: false, message: conflictMsg }, 409);
      }
      const issued = await issueEmailOtp(c.env?.CONTROL_DB, {
        gmail: body.gmail,
        purpose: 'signup',
      });
      if (!issued.ok) {
        return c.json({ success: false, message: issued.message }, issued.status || 400);
      }
      const delivery = await sendOtpEmail(c.env, {
        to: issued.gmail,
        otpCode: issued.otpCode,
        purpose: 'signup',
        businessName: body.businessName,
      });
      if (!delivery.sent) {
        return c.json({
          success: false,
          otpProviderDisabled: delivery.skipped === true,
          message: delivery.skipped
            ? 'Email verification is not enabled yet. Set EMAIL_PROVIDER=resend and RESEND_API_KEY.'
            : 'Could not send verification email. Please try again.',
        }, 503);
      }
      return c.json({
        success: true,
        data: {
          challengeToken: issued.challengeToken,
          gmail: issued.gmail,
          expiresInSeconds: issued.expiresInSeconds,
        },
      }, 200);
    } catch {
      return c.json({ success: false, message: 'Could not send verification code.' }, 503);
    }
  });

  // 6-digit Gmail OTP for Owner Password / PIN Recovery
  app.post('/api/owner/recovery/otp/send', protectLogin, limitBody, async c => {
    if (c.env?.OWNER_LOGIN_ENABLED !== 'true') return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Valid JSON payload is required.' }, 400);
    try {
      const issued = await issueEmailOtp(c.env?.CONTROL_DB, {
        gmail: body.gmail,
        purpose: 'recovery',
      });
      if (!issued.ok) {
        return c.json({ success: false, message: issued.message }, issued.status || 400);
      }
      const delivery = await sendOtpEmail(c.env, {
        to: issued.gmail,
        otpCode: issued.otpCode,
        purpose: 'recovery',
      });
      if (!delivery.sent) {
        return c.json({
          success: false,
          otpProviderDisabled: delivery.skipped === true,
          message: delivery.skipped
            ? 'Email recovery is not enabled yet. Set EMAIL_PROVIDER=resend and RESEND_API_KEY.'
            : 'Could not send recovery code. Please try again.',
        }, 503);
      }
      return c.json({
        success: true,
        data: {
          challengeToken: issued.challengeToken,
          gmail: issued.gmail,
          expiresInSeconds: issued.expiresInSeconds,
        },
      }, 200);
    } catch {
      return c.json({ success: false, message: 'Could not send recovery code.' }, 503);
    }
  });

  app.post('/api/owner/recovery/otp/verify', protectLogin, limitBody, async c => {
    if (c.env?.OWNER_LOGIN_ENABLED !== 'true') return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Valid JSON payload is required.' }, 400);
    try {
      const verified = await verifyEmailOtp(c.env?.CONTROL_DB, {
        challengeToken: body.challengeToken,
        gmail: body.gmail,
        purpose: 'recovery',
        otpCode: body.otpCode,
      });
      if (!verified.verified) {
        return c.json({ success: false, message: verified.message }, verified.status || 401);
      }
      return c.json({
        success: true,
        data: { verified: true, gmail: verified.gmail },
      }, 200);
    } catch {
      return c.json({ success: false, message: 'Could not verify recovery code.' }, 503);
    }
  });

  // Mobile-only Staff Shop Resolver (avoids forcing staff to memorize 36-char Shop UUIDs)
  app.post('/api/owner/staff/resolve-shop', protectLogin, limitBody, async c => {
    if (c.env?.OWNER_STAFF_LOGIN_ENABLED !== 'true') return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Valid JSON payload is required.' }, 400);
    const phoneKey = normalizeBdMobile(body.mobile);
    if (!phoneKey) {
      return c.json({ success: false, message: 'Enter a valid Bangladesh mobile number.' }, 400);
    }
    const matches = [];
    const seen = new Set();
    try {
      if (c.env?.CONTROL_DB?.prepare) {
        const listed = await c.env.CONTROL_DB.prepare(`
          SELECT b.shop_id, r.display_name, p.binding_key
          FROM platform_shop_bindings b
          JOIN platform_shop_reservations r ON r.shop_id = b.shop_id
          LEFT JOIN platform_shop_provisioning p ON p.shop_id = b.shop_id
          LEFT JOIN platform_shop_owner_access a ON a.shop_id = b.shop_id
          WHERE (a.enabled IS NULL OR a.enabled = 1)
          LIMIT 100
        `).all().catch(() => null);
        for (const row of listed?.results ?? []) {
          const shopDb = row.binding_key
            ? c.env?.[row.binding_key]
            : (c.env?.PLATFORM_PILOT_DB || c.env?.PILOT_SHOP_DB);
          if (!shopDb?.prepare || seen.has(row.shop_id)) continue;
          const found = await shopDb.prepare(
            `SELECT 1 FROM owner_staff_users WHERE mobile = ? AND status = 'Active' LIMIT 1`,
          ).bind(phoneKey).first().catch(() => null);
          if (found) {
            seen.add(row.shop_id);
            matches.push({ shopId: row.shop_id, shopName: String(row.display_name || row.shop_id) });
          }
        }
      }
      const pilotDb = c.env?.PLATFORM_PILOT_DB || c.env?.PILOT_SHOP_DB;
      const pilotId = c.env?.PLATFORM_PILOT_SHOP_ID || c.env?.PILOT_SHOP_ID;
      if (matches.length === 0 && pilotDb?.prepare && typeof pilotId === 'string' && pilotId.trim()) {
        const found = await pilotDb.prepare(
          `SELECT 1 FROM owner_staff_users WHERE mobile = ? AND status = 'Active' LIMIT 1`,
        ).bind(phoneKey).first().catch(() => null);
        if (found) {
          matches.push({
            shopId: pilotId.trim(),
            shopName: String(c.env?.PILOT_SHOP_NAME || 'Shop'),
          });
        }
      }
      return c.json({ success: true, shops: matches }, 200);
    } catch {
      return c.json({ success: false, message: 'Shop lookup unavailable.' }, 503);
    }
  });
}
