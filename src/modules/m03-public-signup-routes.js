/**
 * M03 Phase 2: Flag-gated Public Business Signup HTTP routes.
 *
 * Mounted on the Owner Worker via registerOwnerStaffAuthRoutes so `/signup` and
 * `/api/owner/signup` share the exact HTTPS/Origin/no-query-string middleware
 * boundary (`protectLogin`) without modifying any existing Owner login flow.
 *
 * Remains 404 unless `OWNER_PUBLIC_SIGNUP_ENABLED === 'true'`.
 */
import {
  BD_BUSINESS_CATEGORIES,
  submitBusinessSignup,
} from '../auth/platform-signup-requests.js';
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

  // Public Business Signup HTML page (origin-agnostic, English + Bangla helper text)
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

    try {
      const result = await submitBusinessSignup(c.env?.CONTROL_DB, body);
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
        return c.json({ success: false, message: result.message }, 409);
      }
      return c.json({ success: false, message: 'Signup intake temporarily unavailable.' }, 503);
    } catch {
      return c.json({ success: false, message: 'Signup intake temporarily unavailable.' }, 503);
    }
  });
}
