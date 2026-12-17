/**
 * Public Interactive Demo Preview Worker (DB-free, secret-free, zero backend writes).
 * Serves the static HisabIQ React preview bundle for prospective customers to explore
 * POS, invoicing, stock, parties, and reports safely in-browser.
 */

const DEMO_HTML_CSP = [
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

const BASE_SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
});

function jsonReply(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...BASE_SECURITY_HEADERS,
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Fail closed on every /api or /api/* path: zero backend reads or writes in demo mode.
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
      headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (contentType.includes('text/html')) {
      headers.set('Cache-Control', 'no-store');
      headers.set('Content-Security-Policy', DEMO_HTML_CSP);
    } else {
      headers.set('Cache-Control', 'no-store');
    }

    return new Response(request.method === 'HEAD' ? null : response.body, {
      status: response.status,
      headers,
    });
  },
};
