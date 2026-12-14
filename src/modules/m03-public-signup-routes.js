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
import { verifyGoogleLoginIdToken } from '../auth/google-id-token.js';
import { issueEmailOtp, normalizeGmail, verifyEmailOtp } from '../auth/platform-email-otp.js';
import {
  consumeStaffActivationCode,
  issueStaffActivationCode,
} from '../auth/platform-staff-simple-code.js';
import { hashOwnerStaffPassword } from '../auth/m04-owner-staff-browser-auth.js';
import { hashOpaqueSessionToken } from '../auth/session-token.js';
import { sendOtpEmail } from '../notifications/otp-email-sender.js';
import { renderPublicSignupHtml } from '../ui/public-signup-page.js';

const OWNER_SESSION_COOKIE = '__Host-shererp-owner-session';

const SIGNUP_PAGE_CSP = [
  "default-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "connect-src 'self'",
].join('; ');

function readCookieValue(cookieHeader, name) {
  if (typeof cookieHeader !== 'string' || !cookieHeader) return '';
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return '';
}

function normalizeBdMobile(raw) {
  if (typeof raw !== 'string') return null;
  const latin = raw.replace(/[০-৯]/g, d => String('০১২৩৪৫৬৭৮৯'.indexOf(d))).trim().replace(/[\s-]/g, '');
  if (/^\+?8801[3-9]\d{8}$/.test(latin)) return latin.replace(/^\+?880/, '0');
  if (/^1[3-9]\d{8}$/.test(latin)) return `0${latin}`;
  return /^01[3-9]\d{8}$/.test(latin) ? latin : null;
}

async function hasActiveStaffMobile(shopDb, phoneKey) {
  if (!shopDb?.prepare || !phoneKey) return false;
  const intlPlus = `+88${phoneKey}`;
  const intlNoPlus = `88${phoneKey}`;
  const found = await shopDb.prepare(
    `SELECT 1 FROM owner_staff_users
     WHERE status = 'Active'
       AND (
         mobile IN (?, ?, ?)
         OR replace(replace(trim(mobile), ' ', ''), '-', '') IN (?, ?, ?)
       )
     LIMIT 1`,
  ).bind(phoneKey, intlPlus, intlNoPlus, phoneKey, intlPlus, intlNoPlus).first().catch(() => null);
  return Boolean(found);
}

async function resolveStaffShopsByMobile(env, phoneKey) {
  const matches = [];
  const seen = new Set();
  if (env?.CONTROL_DB?.prepare) {
    const listed = await env.CONTROL_DB.prepare(`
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
        ? env?.[row.binding_key]
        : (env?.PLATFORM_PILOT_DB || env?.PILOT_SHOP_DB);
      if (!shopDb?.prepare || seen.has(row.shop_id)) continue;
      if (await hasActiveStaffMobile(shopDb, phoneKey)) {
        seen.add(row.shop_id);
        matches.push({
          shopId: row.shop_id,
          shopName: String(row.display_name || row.shop_id),
          shopDb,
        });
      }
    }
  }
  const pilotDb = env?.PLATFORM_PILOT_DB || env?.PILOT_SHOP_DB;
  const pilotId = env?.PLATFORM_PILOT_SHOP_ID || env?.PILOT_SHOP_ID;
  if (matches.length === 0 && pilotDb?.prepare && typeof pilotId === 'string' && pilotId.trim()) {
    if (await hasActiveStaffMobile(pilotDb, phoneKey)) {
      matches.push({
        shopId: pilotId.trim(),
        shopName: String(env?.PILOT_SHOP_NAME || 'Shop'),
        shopDb: pilotDb,
      });
    }
  }
  return matches;
}

export async function lookupOwnerApprovalStatus(controlDb, rawGmail) {
  const gmail = normalizeGmail(rawGmail);
  if (!gmail || !controlDb?.prepare) {
    return {
      status: 'NOT_REGISTERED',
      businessName: '',
      message: 'This Gmail is not approved for any shop yet. Please register first or contact your Super Admin.',
    };
  }
  const latest = await controlDb.prepare(
    `SELECT status, business_name FROM platform_signup_requests
     WHERE gmail = ?
     ORDER BY created_at_ms DESC
     LIMIT 1`,
  ).bind(gmail).first().catch(() => null);

  if (latest?.status === 'PENDING') {
    const biz = String(latest.business_name || '').trim();
    return {
      status: 'PENDING',
      businessName: biz,
      message: biz
        ? `Your registration for "${biz}" is waiting for Super Admin approval. You cannot sign in until approved.`
        : 'Your registration is waiting for Super Admin approval. You cannot sign in until approved.',
    };
  }
  if (latest?.status === 'REJECTED') {
    return {
      status: 'REJECTED',
      businessName: String(latest.business_name || '').trim(),
      message: 'Your registration was not approved by the administrator. Please contact support.',
    };
  }

  const approved = await controlDb.prepare(
    `SELECT shop_id FROM platform_owner_gmail_approvals WHERE email = ? LIMIT 1`,
  ).bind(gmail).first().catch(() => null);
  if (approved || latest?.status === 'APPROVED') {
    return {
      status: 'APPROVED',
      businessName: String(latest?.business_name || '').trim(),
      message: 'Your account is approved, but Google sign-in could not be completed. Please try again.',
    };
  }

  return {
    status: 'NOT_REGISTERED',
    businessName: '',
    message: 'This Gmail is not approved for any shop yet. Please register first or contact your Super Admin.',
  };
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

  // Cryptographically verified Gmail approval status check (used when Google sign-in is rejected before admin approval)
  app.post('/api/owner/signup/status', protectLogin, limitBody, async c => {
    if (c.env?.OWNER_LOGIN_ENABLED !== 'true') return c.notFound();
    const body = await readJson(c);
    if (!body || typeof body.credential !== 'string' || typeof body.nonce !== 'string' || body.nonce.length < 16) {
      return c.json({ success: false, message: 'Valid Google credential and nonce are required.' }, 400);
    }
    const verified = await verifyGoogleLoginIdToken({
      token: body.credential,
      clientId: c.env?.PLATFORM_OWNER_CLIENT_ID,
      expectedNonce: body.nonce,
      requireGmail: true,
    });
    if (!verified?.email) {
      return c.json({ success: false, message: 'Google verification failed.' }, 401);
    }
    const info = await lookupOwnerApprovalStatus(c.env?.CONTROL_DB, verified.email);
    return c.json({ success: true, data: info }, 200);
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

  // Mobile-only Staff Shop Resolver (avoids forcing staff to memorize 36-char Shop UUIDs for login or activation)
  app.post('/api/owner/staff/resolve-shop', protectLogin, limitBody, async c => {
    if (c.env?.OWNER_STAFF_LOGIN_ENABLED !== 'true') return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Valid JSON payload is required.' }, 400);
    const phoneKey = normalizeBdMobile(body.mobile);
    if (!phoneKey) {
      return c.json({ success: false, message: 'Enter a valid Bangladesh mobile number.' }, 400);
    }
    try {
      const matches = await resolveStaffShopsByMobile(c.env, phoneKey);
      return c.json({
        success: true,
        shops: matches.map(({ shopId, shopName }) => ({ shopId, shopName })),
      }, 200);
    } catch {
      return c.json({ success: false, message: 'Shop lookup unavailable.' }, 503);
    }
  });

  // Owner-authenticated 6-Digit Staff Code Issuer (zero Shop UUID / zero 64-char hex token)
  app.post('/api/owner/staff/code', protectLogin, limitBody, async c => {
    if (c.env?.OWNER_STAFF_LOGIN_ENABLED !== 'true') return c.notFound();
    const rawSession = readCookieValue(c.req.header('Cookie'), OWNER_SESSION_COOKIE);
    if (!rawSession || !c.env?.CONTROL_DB?.prepare) {
      return c.json({ success: false, message: 'Owner sign-in is required.' }, 401);
    }
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Valid JSON payload is required.' }, 400);

    try {
      const sessionHash = await hashOpaqueSessionToken(rawSession);
      const ownerSession = await c.env.CONTROL_DB.prepare(`
        SELECT s.shop_id, r.display_name, p.binding_key
        FROM platform_shop_owner_sessions s
        JOIN platform_shop_owner_access a ON a.shop_id = s.shop_id AND a.enabled = 1
        JOIN platform_shop_reservations r ON r.shop_id = s.shop_id
        LEFT JOIN platform_shop_provisioning p ON p.shop_id = s.shop_id
        WHERE s.token_hash = ?
        LIMIT 1
      `).bind(sessionHash).first().catch(() => null);

      if (!ownerSession?.shop_id) {
        return c.json({ success: false, message: 'Owner session is invalid or expired.' }, 401);
      }
      const scopedShopId = typeof c.env?.PLATFORM_PILOT_SHOP_ID === 'string'
        ? c.env.PLATFORM_PILOT_SHOP_ID.trim()
        : '';
      if (scopedShopId && scopedShopId !== ownerSession.shop_id) {
        return c.json({ success: false, message: 'Owner session does not match this shop.' }, 403);
      }

      const shopDb = ownerSession.binding_key
        ? c.env?.[ownerSession.binding_key]
        : (c.env?.PLATFORM_PILOT_DB || c.env?.PILOT_SHOP_DB);
      if (!shopDb?.prepare) {
        return c.json({ success: false, message: 'Shop database unavailable.' }, 503);
      }

      const requestedUserId = typeof body.userId === 'string' ? body.userId.trim() : '';
      const requestedMobile = normalizeBdMobile(body.mobile);
      if (!requestedUserId && !requestedMobile) {
        return c.json({ success: false, message: 'Provide staff userId or a valid Bangladesh mobile number.' }, 400);
      }

      let staffRow = null;
      if (requestedUserId) {
        staffRow = await shopDb.prepare(
          `SELECT user_id, full_name, mobile, role_name FROM owner_staff_users
           WHERE user_id = ? AND status = 'Active' LIMIT 1`,
        ).bind(requestedUserId).first().catch(() => null);
      } else if (requestedMobile) {
        const intlPlus = `+88${requestedMobile}`;
        const intlNoPlus = `88${requestedMobile}`;
        staffRow = await shopDb.prepare(
          `SELECT user_id, full_name, mobile, role_name FROM owner_staff_users
           WHERE status = 'Active'
             AND (
               mobile IN (?, ?, ?)
               OR replace(replace(trim(mobile), ' ', ''), '-', '') IN (?, ?, ?)
             )
           LIMIT 1`,
        ).bind(requestedMobile, intlPlus, intlNoPlus, requestedMobile, intlPlus, intlNoPlus).first().catch(() => null);
      }

      if (!staffRow) {
        return c.json({ success: false, message: 'Active staff member not found in this shop.' }, 404);
      }

      const staffMobile = normalizeBdMobile(staffRow.mobile);
      if (!staffMobile) {
        return c.json({ success: false, message: 'Staff member does not have a valid Bangladesh mobile number.' }, 400);
      }

      const issued = await issueStaffActivationCode(c.env.CONTROL_DB, {
        shopId: ownerSession.shop_id,
        mobile: staffMobile,
      });
      if (!issued.ok) {
        return c.json({ success: false, message: issued.message }, issued.status || 400);
      }

      const shopName = String(ownerSession.display_name || 'HisabIQ Shop');
      const loginUrl = String(c.env?.OWNER_AUTH_ORIGIN || 'https://app.myhisabiq.com');
      const whatsappText = [
        `HisabIQ Staff Setup (${shopName})`,
        `Mobile: ${staffMobile}`,
        `6-digit code: ${issued.code} (valid 10 min)`,
        `Sign in: ${loginUrl}`,
      ].join('\n');

      c.header('Cache-Control', 'no-store');
      return c.json({
        success: true,
        data: {
          userId: staffRow.user_id,
          fullName: staffRow.full_name,
          roleName: staffRow.role_name,
          mobile: staffMobile,
          shopName,
          code: issued.code,
          expiresInSeconds: issued.expiresInSeconds,
          whatsappText,
        },
      }, 200);
    } catch {
      return c.json({ success: false, message: 'Could not generate staff code.' }, 503);
    }
  });

  // Simplified Staff Password Setup / Activation (Mobile + 6-Digit Code + New Password — zero Shop UUID)
  app.post('/api/owner/staff/simple-activate', protectLogin, limitBody, async c => {
    if (c.env?.OWNER_STAFF_LOGIN_ENABLED !== 'true') return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Valid JSON payload is required.' }, 400);
    const phoneKey = normalizeBdMobile(body.mobile);
    if (!phoneKey) {
      return c.json({ success: false, message: 'Enter a valid Bangladesh mobile number.' }, 400);
    }
    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < 8 || password.length > 1024) {
      return c.json({ success: false, message: 'Password must be at least 8 characters.' }, 400);
    }
    try {
      const matches = await resolveStaffShopsByMobile(c.env, phoneKey);
      if (matches.length === 0) {
        return c.json({ success: false, message: 'No active staff account found for this mobile number.' }, 404);
      }
      const requestedShopId = typeof body.selectedShopId === 'string' ? body.selectedShopId.trim() : '';
      let target = requestedShopId ? matches.find(m => m.shopId === requestedShopId) : null;
      if (!target) {
        if (matches.length > 1) {
          return c.json({
            success: false,
            message: 'Select your shop first.',
            shops: matches.map(({ shopId, shopName }) => ({ shopId, shopName })),
          }, 409);
        }
        target = matches[0];
      }

      const verified = await consumeStaffActivationCode(c.env?.CONTROL_DB, {
        shopId: target.shopId,
        mobile: phoneKey,
        code: body.code,
      });
      if (!verified.verified) {
        return c.json({ success: false, message: verified.message }, verified.status || 401);
      }

      const passwordHash = await hashOwnerStaffPassword(password);
      const intlPlus = `+88${phoneKey}`;
      const intlNoPlus = `88${phoneKey}`;
      const updated = await target.shopDb.prepare(
        `UPDATE owner_staff_users
         SET password_hash = ?, auth_version = auth_version + 1, updated_at_ms = ?
         WHERE status = 'Active'
           AND (
             mobile IN (?, ?, ?)
             OR replace(replace(trim(mobile), ' ', ''), '-', '') IN (?, ?, ?)
           )`,
      ).bind(passwordHash, Date.now(), phoneKey, intlPlus, intlNoPlus, phoneKey, intlPlus, intlNoPlus).run();

      if ((updated?.meta?.changes ?? 0) < 1) {
        return c.json({ success: false, message: 'Could not update staff password.' }, 500);
      }
      return c.json({
        success: true,
        data: { activated: true, shopId: target.shopId, mobile: phoneKey },
      }, 200);
    } catch {
      return c.json({ success: false, message: 'Staff activation temporarily unavailable.' }, 503);
    }
  });
}
