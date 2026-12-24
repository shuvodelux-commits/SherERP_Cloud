/**
 * Gated Interactive Demo Preview Worker (Isolated from production Shop/Control D1s).
 *
 * Security & Competitor-Protection Contract:
 * 1. Fails closed with 403 on EVERY `/api` and `/api/*` request (zero ERP backend writes).
 * 2. Requires verified Gmail OTP + valid Bangladesh mobile (01[3-9]XXXXXXXX) via `/demo-auth/*`
 *    BEFORE serving ANY HisabIQ React ERP HTML or `/assets/*` JS bundles.
 * 3. Locks each verified HttpOnly session cookie (`__Host-hisabiq-demo-session`) to ONE
 *    chosen business category and injects a signed server meta lock into the SPA HTML.
 */
import {
  buildDemoSessionClearCookie,
  buildDemoSessionSetCookie,
  hasDemoEmailProviderConfigured,
  issueDemoChallenge,
  normalizeDemoCategory,
  readVerifiedDemoSession,
  verifyDemoChallenge,
} from './auth/demo-access-gate.ts';
import {
  resolveTurnstileSiteKey,
  verifyTurnstileToken,
} from './auth/turnstile-verify.ts';
import { sendOtpEmail } from './notifications/otp-email-sender.ts';
import {
  applyUxAnalyticsCsp,
  injectUxAnalyticsMeta,
  resolveDemoUxAnalyticsConfig,
} from './runtime/ux-analytics-config.ts';
import { renderDemoAccessGateHtml } from './ui/demo-access-gate-page.ts';

const CLIENT_IP_RE = /^[0-9a-fA-F:.]{3,45}$/;
const MAX_JSON_BYTES = 16 * 1024;

const DEMO_APP_HTML_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
].join('; ');

function buildGateCsp(env) {
  const hasTs = Boolean(resolveTurnstileSiteKey(env));
  return [
    "default-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'none'",
    hasTs ? "script-src 'unsafe-inline' https://challenges.cloudflare.com" : "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    ...(hasTs ? ['frame-src https://challenges.cloudflare.com'] : []),
    "connect-src 'self'",
  ].join('; ');
}

const BASE_SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
});

function jsonReply(body, status, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...BASE_SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function encodeMetaBase64(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function injectDemoSessionMeta(html, session) {
  const encoded = encodeMetaBase64({
    locked: true,
    category: session.category,
    shopName: session.shopName,
    ownerName: session.ownerName,
    gmailMasked: session.gmailMasked,
    mobileMasked: session.mobileMasked,
    expiresAtMs: session.expiresAtMs,
  });
  const tag = `<meta name="hisabiq-demo-session" content="${encoded}">`;
  if (html.includes('</head>')) {
    return html.replace('</head>', `  ${tag}\n</head>`);
  }
  return `${tag}\n${html}`;
}

function clientIp(request) {
  const raw = request.headers.get('CF-Connecting-IP') ?? '';
  return CLIENT_IP_RE.test(raw) ? raw.toLowerCase() : 'unidentified';
}

async function enforceDemoRateLimit(request, env, bucket, targetKey = '') {
  const limiter = env?.DEMO_OTP_LIMITER;
  if (typeof limiter?.limit !== 'function') return null;

  const ipRes = await limiter
    .limit({ key: `demo:ip:${clientIp(request)}:${bucket}`.slice(0, 128) })
    .catch(() => ({ success: false }));
  if (ipRes?.success !== true) {
    return jsonReply(
      { ok: false, error: 'RATE_LIMITED', message: 'Too many verification requests. Please wait a minute and try again.' },
      429,
      { 'Retry-After': '60' },
    );
  }

  if (targetKey) {
    const tgtRes = await limiter
      .limit({ key: `demo:target:${bucket}:${targetKey}`.slice(0, 128) })
      .catch(() => ({ success: false }));
    if (tgtRes?.success !== true) {
      return jsonReply(
        { ok: false, error: 'RATE_LIMITED', message: 'Too many verification requests for this account. Try again later.' },
        429,
        { 'Retry-After': '60' },
      );
    }
  }
  return null;
}

async function readSafeJson(request) {
  const ct = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (ct !== 'application/json') return null;
  try {
    const text = await request.text();
    if (!text || text.length > MAX_JSON_BYTES) return null;
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isSameOriginPost(request, url) {
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  return origin === url.origin;
}

async function handleDemoAuthRoutes(request, env, url) {
  if (url.pathname === '/demo-auth/session') {
    if (request.method !== 'GET') {
      return jsonReply({ ok: false, error: 'METHOD_NOT_ALLOWED' }, 405, { Allow: 'GET' });
    }
    const session = await readVerifiedDemoSession(env, request.headers.get('Cookie') || '');
    return jsonReply(
      session
        ? { ok: true, authenticated: true, session }
        : { ok: true, authenticated: false },
      200,
    );
  }

  if (request.method !== 'POST') {
    return jsonReply({ ok: false, error: 'METHOD_NOT_ALLOWED' }, 405, { Allow: 'POST' });
  }
  if (!isSameOriginPost(request, url)) {
    return jsonReply({ ok: false, error: 'ORIGIN_MISMATCH', message: 'Invalid request origin.' }, 403);
  }

  if (url.pathname === '/demo-auth/logout') {
    return jsonReply(
      { ok: true, signedOut: true },
      200,
      { 'Set-Cookie': buildDemoSessionClearCookie() },
    );
  }

  if (url.pathname === '/demo-auth/otp/send') {
    const body = await readSafeJson(request);
    if (!body) {
      return jsonReply({ ok: false, error: 'INVALID_JSON', message: 'Valid JSON payload is required.' }, 400);
    }
    if (typeof body.website === 'string' && body.website.trim().length > 0) {
      return jsonReply({ ok: false, error: 'BOT_BLOCKED', message: 'Invalid verification request.' }, 400);
    }

    const rateBlocked = await enforceDemoRateLimit(
      request,
      env,
      'otp-send',
      typeof body.gmail === 'string' ? body.gmail.trim().toLowerCase().slice(0, 80) : '',
    );
    if (rateBlocked) return rateBlocked;

    const tsCheck = await verifyTurnstileToken(
      request,
      env,
      body.turnstileToken ?? body['cf-turnstile-response'],
      { expectedAction: 'demo-otp', fetchImpl: env?.__TURNSTILE_FETCH_IMPL },
    );
    if (!tsCheck.ok) {
      return jsonReply({ ok: false, error: 'TURNSTILE_FAILED', message: tsCheck.message }, tsCheck.status);
    }

    if (!hasDemoEmailProviderConfigured(env)) {
      return jsonReply(
        {
          ok: false,
          error: 'DEMO_OTP_UNCONFIGURED',
          message: 'Demo Gmail verification is not enabled yet. Contact administrator.',
        },
        503,
      );
    }

    const issued = await issueDemoChallenge(env, {
      gmail: body.gmail,
      mobile: body.mobile,
      category: body.category,
      shopName: body.shopName,
      ownerName: body.ownerName,
    });
    if (!issued.ok) {
      const headers = issued.retryAfterSeconds ? { 'Retry-After': String(issued.retryAfterSeconds) } : {};
      return jsonReply(
        {
          ok: false,
          error: issued.code || 'OTP_SEND_REJECTED',
          ...(issued.lockedCategory ? { lockedCategory: issued.lockedCategory } : {}),
          message: issued.message,
        },
        issued.status || 400,
        headers,
      );
    }

    const delivery = await sendOtpEmail(
      env,
      {
        to: issued.gmail,
        otpCode: issued.otpCode,
        purpose: 'demo',
        businessName: issued.shopName,
      },
      env?.__EMAIL_FETCH_IMPL ? { fetchImpl: env.__EMAIL_FETCH_IMPL } : {},
    );
    if (!delivery.sent) {
      return jsonReply(
        {
          ok: false,
          error: 'EMAIL_DELIVERY_FAILED',
          message: 'Could not send Gmail verification code right now. Please try again in a moment.',
        },
        502,
      );
    }

    return jsonReply(
      {
        ok: true,
        challengeToken: issued.challengeToken,
        category: issued.category,
        expiresInSeconds: issued.expiresInSeconds,
      },
      200,
    );
  }

  if (url.pathname === '/demo-auth/otp/verify') {
    const rateBlocked = await enforceDemoRateLimit(request, env, 'otp-verify');
    if (rateBlocked) return rateBlocked;

    const body = await readSafeJson(request);
    if (!body) {
      return jsonReply({ ok: false, error: 'INVALID_JSON', message: 'Valid JSON payload is required.' }, 400);
    }

    const verified = await verifyDemoChallenge(env, {
      challengeToken: body.challengeToken,
      otpCode: body.otpCode,
      gmail: body.gmail,
      mobile: body.mobile,
    });
    if (!verified.ok) {
      return jsonReply(
        {
          ok: false,
          error: verified.code || 'OTP_VERIFY_FAILED',
          ...(verified.lockedCategory ? { lockedCategory: verified.lockedCategory } : {}),
          message: verified.message,
        },
        verified.status || 401,
      );
    }

    return jsonReply(
      { ok: true, session: verified.session },
      200,
      { 'Set-Cookie': buildDemoSessionSetCookie(verified.cookieValue) },
    );
  }

  return jsonReply({ ok: false, error: 'NOT_FOUND' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 1. Fail closed on every /api or /api/* path: zero backend ERP data access in demo mode.
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      return jsonReply(
        {
          ok: false,
          error: 'DEMO_MODE_READ_ONLY_API',
          message: 'Interactive demo runs in your browser only. No server data is accessed.',
        },
        403,
      );
    }

    // 2. Demo OTP access gate auth endpoints (`/demo-auth/*`)
    if (url.pathname.startsWith('/demo-auth/')) {
      return handleDemoAuthRoutes(request, env, url);
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', {
        status: 405,
        headers: {
          Allow: 'GET, HEAD',
          'Cache-Control': 'no-store',
          ...BASE_SECURITY_HEADERS,
        },
      });
    }

    // 3. Enforce verified Gmail OTP + BD mobile session before serving ANY React ERP HTML or JS assets
    const session = await readVerifiedDemoSession(env, request.headers.get('Cookie') || '');
    if (!session) {
      const isStaticAsset =
        url.pathname.startsWith('/assets/') ||
        url.pathname === '/demo-manifest.json' ||
        /\.(?:js|mjs|css|map|json|png|jpg|jpeg|webp|svg|woff2?)$/i.test(url.pathname);
      if (isStaticAsset) {
        return jsonReply(
          {
            ok: false,
            error: 'DEMO_AUTH_REQUIRED',
            message: 'Verify your Gmail and Bangladesh mobile number to access the demo.',
          },
          401,
        );
      }
      const preselected = normalizeDemoCategory(
        url.searchParams.get('demo') ?? url.searchParams.get('category') ?? '',
      ) || '';
      const gateHtml = renderDemoAccessGateHtml({
        turnstileSiteKey: resolveTurnstileSiteKey(env),
        signupUrl: env?.DEMO_SIGNUP_URL || 'https://pos.myhisabiq.com/signup',
        preselectedCategory: preselected,
      });
      return new Response(request.method === 'HEAD' ? null : gateHtml, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': buildGateCsp(env),
          ...BASE_SECURITY_HEADERS,
        },
      });
    }

    // 4. Verified single-category demo session -> serve gated HisabIQ React preview assets
    const assets = env?.ASSETS;
    if (typeof assets?.fetch !== 'function') {
      return jsonReply({ ok: false, error: 'DEMO_ASSETS_UNAVAILABLE' }, 503);
    }

    let response = await assets.fetch(request);
    if (response.status === 404 && !url.pathname.startsWith('/assets/')) {
      const fallbackReq = new Request(new URL('/index.html', url.origin), {
        method: request.method,
      });
      response = await assets.fetch(fallbackReq);
    }

    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(BASE_SECURITY_HEADERS)) {
      headers.set(key, value);
    }

    const contentType = (headers.get('Content-Type') || '').toLowerCase();
    if (url.pathname.startsWith('/assets/') && response.status === 200) {
      // Private cache only: never allow shared CDN caches to leak gated demo JS bundles.
      headers.set('Cache-Control', 'private, max-age=3600');
      headers.set('Vary', 'Cookie');
      return new Response(request.method === 'HEAD' ? null : response.body, {
        status: response.status,
        headers,
      });
    }

    if (contentType.includes('text/html') && response.status === 200) {
      const uxConfig = resolveDemoUxAnalyticsConfig(env);
      headers.set('Cache-Control', 'no-store');
      headers.set('Vary', 'Cookie');
      headers.set('Content-Security-Policy', applyUxAnalyticsCsp(DEMO_APP_HTML_CSP, uxConfig));
      if (request.method === 'HEAD') {
        return new Response(null, { status: response.status, headers });
      }
      const rawHtml = await response.text();
      const lockedHtml = injectUxAnalyticsMeta(injectDemoSessionMeta(rawHtml, session), uxConfig);
      headers.delete('Content-Length');
      return new Response(lockedHtml, { status: response.status, headers });
    }

    headers.set('Cache-Control', 'no-store');
    return new Response(request.method === 'HEAD' ? null : response.body, {
      status: response.status,
      headers,
    });
  },
};
