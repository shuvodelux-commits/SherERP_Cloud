/** M13-W9 TypeScript */
/**
 * Public Business Signup HTML renderer (HisabIQ Brand Guide split-card, Bangladesh-first 1-step registration + 6-digit Gmail OTP).
 * Collects Business Name, Bangladeshi Business Category, Owner Gmail, and BD Mobile Number,
 * verifies 6-digit Gmail OTP via /api/owner/signup/otp/send when Resend/email provider is active,
 * supports optional Cloudflare Turnstile challenge + honeypot bot trap + 60s resend cooldown,
 * forwards optional Demo-to-Trial metadata (`trialDays`, `source`),
 * then submits same-origin POST /api/owner/signup.
 */
import { BD_BUSINESS_CATEGORIES } from '../auth/platform-signup-requests.ts';

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function resolveCategoryMatch(rawCategory: unknown, categories: readonly string[]): string {
  const clean = String(rawCategory ?? '').trim();
  if (!clean) return '';
  const lower = clean.toLowerCase();
  const exact = categories.find(cat => cat.toLowerCase() === lower);
  if (exact) return exact;
  if (lower.includes('fabric') || lower.includes('cloth') || lower.includes('gira')) {
    return categories.find(cat => cat === 'Fabric & Cloth Shop') || '';
  }
  if (lower.includes('pharma') || lower.includes('med')) {
    return categories.find(cat => cat === 'Pharmacy & Medicine') || '';
  }
  if (lower.includes('tile') || lower.includes('ceramic')) {
    return categories.find(cat => cat === 'Tiles & Ceramics') || '';
  }
  if (lower.includes('hard') || lower.includes('sanitary')) {
    return categories.find(cat => cat === 'Hardware & Sanitary') || '';
  }
  if (lower.includes('elec') || lower.includes('mobile')) {
    return categories.find(cat => cat === 'Electronics & Mobile') || '';
  }
  if (lower.includes('groc') || lower.includes('super')) {
    return categories.find(cat => cat === 'Grocery / Super Shop') || '';
  }
  return '';
}

export interface SignupPrefillParams {
  readonly category: string;
  readonly shopName: string;
  readonly trialDays: number | null;
  readonly source: string;
}

export interface PublicSignupPageOptions {
  readonly categories?: readonly string[];
  readonly turnstileSiteKey?: string;
  readonly prefill?: URLSearchParams | string | null;
}

export function parseSignupPrefillParams(input: unknown, categories: readonly string[] = BD_BUSINESS_CATEGORIES): SignupPrefillParams {
  let params: URLSearchParams | null = null;
  if (input instanceof URLSearchParams) {
    params = input;
  } else if (typeof input === 'string' && input.trim()) {
    const trimmed = input.trim();
    try {
      params = trimmed.includes('://')
        ? new URL(trimmed).searchParams
        : new URLSearchParams(trimmed.startsWith('?') ? trimmed.slice(1) : trimmed);
    } catch {
      params = null;
    }
  }
  if (!params) {
    return { shopName: '', category: '', trialDays: null, source: '' };
  }
  const rawShop = String(params.get('shop') ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .trim()
    .slice(0, 120);
  const category = resolveCategoryMatch(params.get('category') ?? params.get('type'), categories);
  const rawTrial = String(params.get('trial') ?? '').trim().toLowerCase();
  const trialMatch = /^(\d{1,3})d?$/.exec(rawTrial);
  const parsedTrial = trialMatch ? Number(trialMatch[1]) : 0;
  const trialDays = parsedTrial > 0 ? Math.min(90, Math.max(1, Math.trunc(parsedTrial))) : null;
  const rawSource = String(params.get('source') ?? '').trim().toLowerCase();
  const source = /^[a-z0-9_-]{1,40}$/.test(rawSource) ? rawSource : '';
  return { shopName: rawShop, category, trialDays, source };
}

export function renderPublicSignupHtml({
  categories = BD_BUSINESS_CATEGORIES,
  turnstileSiteKey = '',
  prefill = null,
}: PublicSignupPageOptions = {}): string {
  const pre = parseSignupPrefillParams(prefill, categories);
  const optionsHtml = categories
    .map(cat => {
      const sel = pre.category && cat === pre.category ? ' selected' : '';
      return `<option value="${escapeHtml(cat)}"${sel}>${escapeHtml(cat)}</option>`;
    })
    .join('');
  const trialDays = pre.trialDays ?? 15;
  const trialBannerHidden = pre.trialDays ? '' : ' hidden';
  const businessValueAttr = pre.shopName ? ` value="${escapeHtml(pre.shopName)}"` : '';
  const formTrialAttr = pre.trialDays ? String(pre.trialDays) : '';
  const formSourceAttr = escapeHtml(pre.source);
  const safeSiteKey = /^[A-Za-z0-9_-]{8,128}$/.test(String(turnstileSiteKey || '').trim())
    ? String(turnstileSiteKey).trim()
    : '';
  const turnstileHeadTag = safeSiteKey
    ? '\n  <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>'
    : '';
  const turnstileWidgetHtml = safeSiteKey
    ? `\n            <div class="field">\n              <div class="cf-turnstile" data-sitekey="${escapeHtml(safeSiteKey)}" data-action="signup" data-theme="light"></div>\n            </div>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Register — HisabIQ</title>${turnstileHeadTag}
  <style>
    :root {
      --bg:#f6f8fa; --surface:#ffffff; --subtle:#f1f5f9; --border:#e2e8f0; --input-border:#cbd5e1;
      --ink:#0b1a2c; --muted:#5a6a7e; --primary:#0d7c74; --primary-hover:#0a645d;
      --primary-soft:rgba(13,124,116,.10); --accent-iq:#3dd6b5;
      --danger:#b91c1c; --danger-bg:#fef2f2; --danger-border:#fecaca;
      --ok-bg:#ecfdf5; --ok-line:#a7f3d0; --ok-ink:#065f46;
      --duration-fast:100ms; --duration-normal:150ms; --duration-dropdown:200ms;
      --duration-modal:250ms; --duration-drawer:350ms; --duration-page:400ms;
      --ease-standard:cubic-bezier(0.2,0,0,1); --ease-enter:cubic-bezier(0,0,0.2,1);
      --ease-exit:cubic-bezier(0.4,0,1,1); --stagger-delay:30ms;
    }
    * { box-sizing:border-box; }
    [hidden] { display:none !important; }
    .hp-field { position:absolute; left:-9999px; width:1px; height:1px; overflow:hidden; opacity:0; pointer-events:none; }
    body {
      margin:0; min-height:100vh; min-height:100dvh; display:grid; place-items:center; padding:24px;
      background:var(--bg); color:var(--ink);
      font:14px/1.5 "Inter","Geist","Noto Sans Bengali","Segoe UI",system-ui,-apple-system,sans-serif;
      -webkit-font-smoothing:antialiased;
    }
    .auth-shell { width:100%; max-width:880px; }
    main {
      width:100%; display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr);
      overflow:hidden; border-radius:12px; border:1px solid var(--border);
      background:var(--surface); box-shadow:0 12px 32px -8px rgba(11,26,44,.14);
      animation:hisabiq-card-enter var(--duration-drawer) var(--ease-enter) both;
    }
    .auth-brand {
      position:relative; display:flex; flex-direction:column; justify-content:space-between;
      padding:32px; min-height:520px; background:var(--ink); color:#ffffff; overflow:hidden;
    }
    .auth-ledger { position:absolute; inset:0; opacity:.06; pointer-events:none; animation:hisabiq-ledger-fade var(--duration-page) var(--ease-enter) both; }
    .auth-ledger span { display:block; height:28px; border-bottom:1px solid #fff; }
    .auth-ledger i { position:absolute; top:0; bottom:0; left:48px; border-left:1px solid #fff; }
    .auth-ledger i:last-child { left:auto; right:96px; }
    .auth-brand-top, .auth-brand-copy { position:relative; z-index:1; }
    .login-brand { display:inline-flex; align-items:center; gap:10px; font-weight:700; font-size:20px; letter-spacing:-.03em; color:#fff; animation:hisabiq-field-in var(--duration-drawer) var(--ease-enter) 40ms both; }
    .login-brand svg { animation:hisabiq-brand-pop var(--duration-drawer) var(--ease-enter) both; }
    .login-brand svg circle { transform-box:fill-box; transform-origin:center; animation:hisabiq-dot-pulse var(--duration-page) var(--ease-enter) 180ms both; }
    .brand-iq { color:var(--accent-iq); }
    .auth-tagline { margin:0; font-size:25px; font-weight:600; line-height:1.4; color:#fff; animation:hisabiq-field-in var(--duration-drawer) var(--ease-enter) 90ms both; }
    .auth-brand-desc { margin:10px 0 0; max-width:30ch; font-size:13.5px; line-height:1.6; color:#b7c2cf; animation:hisabiq-field-in var(--duration-drawer) var(--ease-enter) 140ms both; }
    .auth-form-panel { padding:24px 32px 32px; align-self:center; min-width:0; overflow-x:hidden; }
    .auth-topbar { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:18px; }
    .auth-mode-tabs {
      display:inline-flex; align-items:center; gap:2px; padding:3px;
      border-radius:8px; border:1px solid var(--border); background:var(--subtle);
    }
    .auth-mode-tab {
      min-height:30px; padding:4px 12px; border:0; border-radius:6px;
      background:transparent; color:var(--muted); font:inherit; font-size:12.5px; font-weight:600;
      text-decoration:none; display:inline-flex; align-items:center; white-space:nowrap;
      transition:background-color 180ms cubic-bezier(.22,1,.36,1), color 150ms ease;
    }
    .auth-mode-tab.is-active { background:var(--ink); color:#fff; }
    .auth-mode-tab:not(.is-active):hover { color:var(--ink); }
    .lang-switch {
      display:inline-flex; align-items:center; gap:2px; padding:2px;
      border-radius:7px; border:1px solid var(--border); background:var(--surface); margin-left:auto;
    }
    .lang-btn {
      min-height:26px; padding:2px 8px; border:0; border-radius:5px;
      background:transparent; color:var(--muted); font:inherit; font-size:11.5px; font-weight:600; cursor:pointer;
    }
    .lang-btn.is-active { background:var(--ink); color:#fff; }
    h1 { margin:0 0 6px; font-size:22px; line-height:1.3; font-weight:650; letter-spacing:-.02em; }
    .sub { margin:0 0 14px; font-size:13px; color:var(--muted); line-height:1.5; }
    .field { margin-bottom:11px; }
    label { display:block; font-size:13px; font-weight:500; margin:0 0 5px; color:var(--ink); }
    input, select {
      width:100%; min-height:40px; padding:8px 12px; font:inherit; font-size:14px;
      border:1px solid var(--input-border); border-radius:8px; background:#fff; color:var(--ink);
      transition:border-color 150ms ease, box-shadow 150ms ease;
    }
    input:focus, select:focus { outline:none; border-color:var(--primary); box-shadow:0 0 0 3px var(--primary-soft); }
    .bd-phone-field {
      display:flex; align-items:stretch; min-height:40px; border:1px solid var(--input-border);
      border-radius:8px; background:#fff; overflow:hidden;
      transition:border-color 150ms ease, box-shadow 150ms ease;
    }
    .bd-phone-field:focus-within { border-color:var(--primary); box-shadow:0 0 0 3px var(--primary-soft); }
    .bd-phone-prefix {
      display:inline-flex; align-items:center; padding:0 10px; border-right:1px solid var(--border);
      background:var(--subtle); color:var(--muted); font-size:13px; font-weight:600; user-select:none;
    }
    .bd-phone-field input { border:0; border-radius:0; box-shadow:none; min-height:38px; }
    .bd-phone-field input:focus { box-shadow:none; }
    .pin-field { position:relative; }
    .pin-real-input {
      position:absolute; inset:0; z-index:2; width:100%; height:44px; min-height:44px;
      margin:0; padding:0; border:0; background:transparent; color:transparent; caret-color:transparent;
      box-shadow:none; font-size:16px;
    }
    .pin-real-input::placeholder { color:transparent; opacity:0; }
    .pin-real-input:focus { box-shadow:none; border:0; }
    .pin-slots { display:grid; grid-template-columns:repeat(6,minmax(0,1fr)); gap:6px; }
    .pin-slots span {
      display:grid; place-items:center; height:44px; border:1px solid var(--input-border);
      border-radius:8px; background:#fff; color:var(--ink); font-size:18px; font-weight:600;
      font-variant-numeric:tabular-nums;
      transition:border-color var(--duration-normal) var(--ease-enter), box-shadow var(--duration-normal) var(--ease-enter), background-color var(--duration-normal) var(--ease-enter), color var(--duration-normal) var(--ease-enter), transform var(--duration-dropdown) var(--ease-enter);
    }
    .pin-field:focus-within .pin-slots span[data-current="true"] {
      border-color:var(--primary); box-shadow:0 0 0 3px var(--primary-soft); transform:scale(1.03);
    }
    .pin-slots span[data-filled="true"] {
      border-color:rgba(13,124,116,.45); animation:hisabiq-digit-pop 180ms cubic-bezier(.22,1,.36,1);
    }
    .pin-slots.is-verified span, .pin-slots[data-verified="true"] span {
      border-color:#16a34a !important; background:#ecfdf5 !important; color:#065f46 !important;
      box-shadow:0 0 0 2px rgba(22,163,74,.16) !important; transform:scale(1.02);
    }
    .otp-row { display:flex; align-items:center; justify-content:space-between; margin-top:6px; font-size:12px; color:var(--muted); }
    .otp-resend {
      border:0; background:transparent; color:var(--primary); font:inherit; font-size:12px;
      font-weight:600; cursor:pointer; padding:2px 4px;
    }
    .otp-resend:hover:not(:disabled) { text-decoration:underline; }
    .otp-resend:disabled { opacity:.55; cursor:not-allowed; }
    .step-bar { display:flex; align-items:center; justify-content:space-between; gap:8px; margin:0 0 12px; }
    .step-meta { display:inline-flex; align-items:center; gap:8px; font-size:12px; font-weight:600; color:var(--primary); }
    .step-dots { display:inline-flex; align-items:center; gap:5px; }
    .step-dot {
      width:20px; height:5px; border-radius:999px; background:var(--border);
      transition:background-color var(--duration-modal) var(--ease-standard), width var(--duration-modal) var(--ease-standard);
    }
    .step-dot.is-active { width:28px; background:var(--primary); }
    .step-dot.is-done { background:var(--accent-iq); }
    .step-pane { animation:hisabiq-step-forward var(--duration-modal) var(--ease-enter) both; }
    .step-pane[data-step-dir="backward"] { animation:hisabiq-step-backward var(--duration-modal) var(--ease-enter) both; }
    .step-pane > .field, .step-pane > .actions { animation:hisabiq-field-in var(--duration-modal) var(--ease-enter) both; }
    .step-pane > .field:nth-of-type(1) { animation-delay:calc(var(--stagger-delay) * 0); }
    .step-pane > .field:nth-of-type(2) { animation-delay:calc(var(--stagger-delay) * 1); }
    .step-pane > .field:nth-of-type(3) { animation-delay:calc(var(--stagger-delay) * 2); }
    .step-pane > .actions { animation-delay:calc(var(--stagger-delay) * 3); }
    .is-shake { animation:hisabiq-shake var(--duration-modal) var(--ease-standard) !important; }
    .actions { display:flex; align-items:center; gap:8px; margin-top:8px; }
    .btn-ghost {
      min-height:42px; padding:0 16px; border:1px solid var(--border); border-radius:999px;
      background:#fff; color:var(--ink); font:inherit; font-size:14px; font-weight:600; cursor:pointer;
      transition:background-color var(--duration-normal) var(--ease-enter), border-color var(--duration-normal) var(--ease-enter), transform var(--duration-fast) var(--ease-enter);
    }
    .btn-ghost:hover:not(:disabled) { background:var(--subtle); }
    .btn-primary, button[type="submit"] {
      flex:1; width:100%; min-height:42px; margin-top:0; border:1px solid var(--primary); border-radius:999px;
      background:var(--primary); color:#fff; font:inherit; font-size:14px; font-weight:600; cursor:pointer;
      display:inline-flex; align-items:center; justify-content:center; gap:8px;
      transition:background-color var(--duration-normal) var(--ease-enter), border-color var(--duration-normal) var(--ease-enter), box-shadow var(--duration-normal) var(--ease-enter), transform var(--duration-fast) var(--ease-enter);
    }
    .btn-primary:active:not(:disabled), .btn-ghost:active:not(:disabled), button[type="submit"]:active:not(:disabled) { transform:scale(.98); }
    .btn-primary:hover:not(:disabled), button[type="submit"]:hover:not(:disabled) { background:var(--primary-hover); }
    .btn-primary:disabled, button[type="submit"]:disabled { opacity:.72; cursor:wait; }
    button.is-loading::before {
      content:''; width:14px; height:14px; border-radius:999px;
      border:2px solid currentColor; border-top-color:transparent;
      display:inline-block; flex-shrink:0; animation:auth-spin .7s linear infinite;
    }
    button.is-success {
      border-color:#15803d !important; background:#16a34a !important; color:#fff !important;
      opacity:1 !important; cursor:default !important; box-shadow:0 0 0 3px rgba(22,163,74,.18);
      animation:hisabiq-btn-pop var(--duration-modal) var(--ease-enter);
    }
    .error { margin:10px 0 0; padding:10px 12px; border-radius:8px; background:var(--danger-bg); border:1px solid var(--danger-border); color:var(--danger); font-size:13px; animation:hisabiq-status-in var(--duration-modal) var(--ease-enter) both; }
    .info { margin:10px 0 0; padding:9px 12px; border-radius:8px; background:var(--subtle); border:1px solid var(--border); color:var(--ink); font-size:12.5px; animation:hisabiq-status-in var(--duration-modal) var(--ease-enter) both; }
    .trial-banner { margin:0 0 14px; padding:10px 12px; border-radius:9px; background:var(--ok-bg); border:1px solid var(--ok-line); color:var(--ok-ink); font-size:12.5px; font-weight:600; line-height:1.45; }
    .trial-banner small { display:block; font-weight:400; margin-top:2px; opacity:.9; }
    .success-box { padding:16px; border-radius:10px; background:var(--ok-bg); border:1px solid var(--ok-line); color:var(--ok-ink); animation:hisabiq-card-enter var(--duration-drawer) var(--ease-enter) both; }
    @keyframes auth-spin { to { transform:rotate(360deg); } }
    @keyframes hisabiq-card-enter { from { opacity:0; transform:translateY(8px) scale(.992); } to { opacity:1; transform:translateY(0) scale(1); } }
    @keyframes hisabiq-ledger-fade { from { opacity:0; } to { opacity:.06; } }
    @keyframes hisabiq-brand-pop { from { opacity:0; transform:scale(.92); } to { opacity:1; transform:scale(1); } }
    @keyframes hisabiq-dot-pulse { 0% { opacity:0; transform:scale(.4); } 65% { opacity:1; transform:scale(1.18); } 100% { opacity:1; transform:scale(1); } }
    @keyframes hisabiq-field-in { from { opacity:0; transform:translateY(6px); } to { opacity:1; transform:translateY(0); } }
    @keyframes hisabiq-step-forward { from { opacity:0; transform:translateX(14px); } to { opacity:1; transform:translateX(0); } }
    @keyframes hisabiq-step-backward { from { opacity:0; transform:translateX(-14px); } to { opacity:1; transform:translateX(0); } }
    @keyframes hisabiq-status-in { from { opacity:0; transform:translateY(-4px); } to { opacity:1; transform:translateY(0); } }
    @keyframes hisabiq-digit-pop { 0% { transform:scale(.94); } 60% { transform:scale(1.06); } 100% { transform:scale(1); } }
    @keyframes hisabiq-btn-pop { 0% { transform:scale(.985); } 55% { transform:scale(1.015); } 100% { transform:scale(1); } }
    @keyframes hisabiq-shake { 0%,100% { transform:translateX(0); } 20% { transform:translateX(-5px); } 45% { transform:translateX(5px); } 70% { transform:translateX(-3px); } 88% { transform:translateX(3px); } }
    @media (prefers-reduced-motion: reduce) {
      main, .auth-ledger, .login-brand, .login-brand svg, .login-brand svg circle,
      .auth-tagline, .auth-brand-desc, .step-pane, .step-pane *, .pin-slots span,
      .is-shake, .error, .info, .success-box, button.is-loading::before, button.is-success {
        animation:none !important; transition:none !important; transform:none !important;
      }
    }
    .success-box h2 { margin:0 0 6px; font-size:18px; }
    .success-box p { margin:4px 0; font-size:13.5px; line-height:1.5; }
    .meta { margin-top:10px; padding-top:10px; border-top:1px solid var(--ok-line); font-size:13px; overflow-wrap:anywhere; }
    .footer-link { display:block; text-align:center; margin-top:14px; font-size:13px; color:var(--primary); text-decoration:none; font-weight:500; }
    .footer-link:hover { text-decoration:underline; }
    .demo-row { margin-top:10px; text-align:center; }
    .demo-link {
      display:inline-flex; align-items:center; justify-content:center; gap:6px;
      padding:6px 12px; border-radius:999px; border:1px solid rgba(13,124,116,.28);
      background:var(--primary-soft); color:var(--primary-hover);
      font-size:12.5px; font-weight:600; text-decoration:none;
      transition:background-color 150ms ease, border-color 150ms ease;
    }
    .demo-link:hover { background:rgba(13,124,116,.16); border-color:var(--primary); }
    @media (max-width:767px) {
      body { display:block; padding:0; background:var(--surface); }
      .auth-shell { max-width:480px; margin-inline:auto; }
      main { display:block; border:0; border-radius:0; box-shadow:none; }
      .auth-brand { min-height:0; padding:18px 16px; gap:10px; }
      .auth-tagline { font-size:17px; }
      .auth-brand-desc, .auth-desktop-break { display:none; }
      .auth-form-panel { padding:18px 16px 26px; }
      input, select, .bd-phone-field, button[type="submit"] { min-height:44px; font-size:15px; }
    }
  </style>
</head>
<body>
  <div class="auth-shell">
    <main>
      <header class="auth-brand">
        <div aria-hidden="true" class="auth-ledger">
          <span></span><span></span><span></span><span></span>
          <span></span><span></span><span></span><span></span>
          <span></span><span></span><span></span><span></span>
          <span></span><span></span><span></span><span></span>
          <i></i><i></i>
        </div>
        <div class="auth-brand-top">
          <div class="login-brand">
            <svg width="32" height="32" viewBox="0 0 40 40" role="img" aria-label="HisabIQ">
              <rect width="40" height="40" rx="10" fill="#FFFFFF" />
              <rect x="10.5" y="9.5" width="4.5" height="21" rx="1.4" fill="#0B1A2C" />
              <rect x="25" y="17" width="4.5" height="13.5" rx="1.4" fill="#0B1A2C" />
              <rect x="10.5" y="18.4" width="19" height="3.6" rx="1" fill="#0B1A2C" />
              <rect x="15" y="25" width="10" height="1.6" rx="0.8" fill="#0B1A2C" opacity="0.55" />
              <circle cx="27.25" cy="11.6" r="2.6" fill="#0D7C74" />
            </svg>
            <span>Hisab<span class="brand-iq">IQ</span></span>
          </div>
        </div>
        <div class="auth-brand-copy">
          <p lang="bn" class="auth-tagline">সহজ হিসাব,<br class="auth-desktop-break"> স্মার্ট ব্যবসা</p>
          <p class="auth-brand-desc" data-i18n="brandDesc">Sales, stock, dues and cash — in one calm place.</p>
        </div>
      </header>

      <div class="auth-form-panel">
        <div class="auth-topbar">
          <nav class="auth-mode-tabs" aria-label="Authentication mode">
            <a class="auth-mode-tab" href="/" data-i18n="tabSignIn">Sign in</a>
            <span class="auth-mode-tab is-active" aria-current="page" data-i18n="tabRegister">Register</span>
          </nav>
          <div class="lang-switch" role="group" aria-label="Language">
            <button type="button" class="lang-btn is-active" data-lang="en" aria-pressed="true">EN</button>
            <button type="button" class="lang-btn" data-lang="bn" aria-pressed="false">বাংলা</button>
          </div>
        </div>

        <section id="signup-view">
          <div class="step-bar">
            <div class="step-meta" aria-live="polite">
              <span id="signup-step-label" data-step-indicator="1">Step 1 of 3</span>
              <span class="step-dots" aria-hidden="true">
                <span class="step-dot is-active" data-step-dot="1"></span>
                <span class="step-dot" data-step-dot="2"></span>
                <span class="step-dot" data-step-dot="3"></span>
              </span>
            </div>
          </div>
          <h1 id="signup-heading" data-i18n="heading">Create account</h1>
          <p id="signup-sub" class="sub" data-i18n="sub">Start with your mobile number and Gmail.</p>
          <div id="signup-trial-banner" data-signup-trial-banner="" class="trial-banner" role="status"${trialBannerHidden}>
            <span data-i18n="trialBanner">${trialDays}-Day Free Trial · No card required</span>
            <small data-i18n="trialBannerSub">Full cloud backup, POS, stock &amp; branded invoices · ১৫ দিনের ফ্রি ট্রায়াল</small>
          </div>
          <form id="signup-form" novalidate data-trial-days="${formTrialAttr}" data-signup-source="${formSourceAttr}">
            <div class="hp-field" aria-hidden="true">
              <label for="signup-website">Website</label>
              <input id="signup-website" name="website" type="text" tabindex="-1" autocomplete="off">
            </div>

            <div id="signup-step-1" class="step-pane" data-signup-step="1">
              <div class="field">
                <label for="signup-mobile" data-i18n="mobileLabel">Mobile</label>
                <div class="bd-phone-field">
                  <span class="bd-phone-prefix" aria-hidden="true">+880</span>
                  <input id="signup-mobile" name="mobile" type="tel" required maxlength="24" autocomplete="tel" placeholder="017XX-XXXXXX">
                </div>
              </div>

              <div class="field">
                <label for="signup-gmail" data-i18n="gmailLabel">Owner Gmail</label>
                <input id="signup-gmail" name="gmail" type="email" required maxlength="74" autocomplete="email" placeholder="yourshop@gmail.com">
              </div>

              <div class="actions">
                <button id="signup-next-btn" type="button" class="btn-primary" data-signup-next="1" data-i18n="nextBtn">Continue →</button>
              </div>
            </div>

            <div id="signup-step-2" class="step-pane" data-signup-step="2" hidden>
              <div class="field">
                <label for="signup-business" data-i18n="bizLabel">Business Name</label>
                <input id="signup-business" name="businessName" type="text" required minlength="2" maxlength="120" autocomplete="organization" placeholder="e.g. Hossain Hardware"${businessValueAttr}>
              </div>

              <div class="field">
                <label for="signup-category" data-i18n="catLabel">Category</label>
                <select id="signup-category" name="businessCategory" required>
                  <option value="" data-i18n="catPlaceholder">Select category</option>
                  ${optionsHtml}
                </select>
              </div>${turnstileWidgetHtml}

              <div class="actions">
                <button id="signup-back-1" type="button" class="btn-ghost" data-signup-back="1" data-i18n="backBtn">← Back</button>
                <button id="signup-submit" type="submit" class="btn-primary" data-i18n="submitBtn">Send 6-Digit Code</button>
              </div>
            </div>

            <div id="signup-otp-wrap" class="step-pane" data-signup-step="3" hidden>
              <div class="field">
                <label for="signup-otp-code" data-i18n="otpLabel">6-digit Gmail code</label>
                <div class="pin-field">
                  <input id="signup-otp-code" class="pin-real-input" type="text" inputmode="numeric" pattern="[0-9]{6}" minlength="6" maxlength="6" autocomplete="one-time-code">
                  <div id="signup-otp-slots" class="pin-slots" aria-hidden="true">
                    <span data-current="true"></span><span></span><span></span><span></span><span></span><span></span>
                  </div>
                </div>
                <div class="otp-row">
                  <span data-i18n="otpSentHint">Check your Gmail inbox</span>
                  <button id="signup-otp-resend" class="otp-resend" type="button" data-i18n="resendBtn">Resend code</button>
                </div>
              </div>

              <div class="actions">
                <button id="signup-back-2" type="button" class="btn-ghost" data-signup-back="2" data-i18n="backBtn">← Back</button>
                <button id="signup-verify-btn" type="submit" class="btn-primary" data-i18n="verifyBtn">Verify &amp; Create Account</button>
              </div>
            </div>
          </form>
          <p id="signup-info" class="info" role="status" aria-live="polite" hidden></p>
          <p id="signup-error" class="error" role="alert" hidden></p>
          <a class="footer-link" href="/" data-i18n="haveAccount">Already have an account? Sign in</a>
          <div class="demo-row">
            <a id="try-live-demo" class="demo-link" href="https://demo.myhisabiq.com" target="_blank" rel="noopener noreferrer" data-i18n="tryDemo">Try Live Demo (No sign-up needed) →</a>
          </div>
        </section>

        <section id="signup-done" hidden>
          <div class="success-box" role="status" aria-live="polite">
            <h2 data-i18n="doneTitle">Application submitted</h2>
            <p data-i18n="doneBody">Check your Gmail for administrator approval.</p>
            <div class="meta" id="signup-summary"></div>
          </div>
          <a class="footer-link" href="/" data-i18n="goSignIn">Go to Sign In</a>
        </section>
      </div>
    </main>
  </div>
  <script>
    (function () {
      var form = document.getElementById('signup-form');
      var step1 = document.getElementById('signup-step-1');
      var step2 = document.getElementById('signup-step-2');
      var stepLabel = document.getElementById('signup-step-label');
      var headingEl = document.getElementById('signup-heading');
      var subEl = document.getElementById('signup-sub');
      var nextBtn = document.getElementById('signup-next-btn');
      var back1Btn = document.getElementById('signup-back-1');
      var back2Btn = document.getElementById('signup-back-2');
      var btn = document.getElementById('signup-submit');
      var verifyBtn = document.getElementById('signup-verify-btn');
      var err = document.getElementById('signup-error');
      var info = document.getElementById('signup-info');
      var view = document.getElementById('signup-view');
      var done = document.getElementById('signup-done');
      var summary = document.getElementById('signup-summary');
      var otpWrap = document.getElementById('signup-otp-wrap');
      var otpInput = document.getElementById('signup-otp-code');
      var otpSlots = document.getElementById('signup-otp-slots');
      var resendBtn = document.getElementById('signup-otp-resend');
      var honeypotInput = document.getElementById('signup-website');
      var mobileInput = document.getElementById('signup-mobile');
      var gmailInput = document.getElementById('signup-gmail');
      var businessInput = document.getElementById('signup-business');
      var categorySelect = document.getElementById('signup-category');
      var currentStep = 1;
      var otpChallengeToken = '';
      var resendTimer = null;
      var resendRemaining = 0;

      function toLatinDigits(v) {
        return String(v || '').replace(/[০-৯]/g, function (d) { return String('০১২৩৪৫৬৭৮৯'.indexOf(d)); });
      }
      function normalizeBdMobile(v) {
        var c = toLatinDigits(v).trim().replace(/[\\s-]/g, '');
        if (/^\\+?8801[3-9]\\d{8}$/.test(c)) return c.replace(/^\\+?880/, '0');
        if (/^1[3-9]\\d{8}$/.test(c)) return '0' + c;
        return c;
      }
      function readTurnstileToken() {
        var field = form.querySelector('input[name="cf-turnstile-response"]');
        return field && field.value ? field.value.trim() : '';
      }
      function resetTurnstileWidget() {
        if (window.turnstile && typeof window.turnstile.reset === 'function') {
          try { window.turnstile.reset(); } catch (_e) {}
        }
      }
      function startResendCooldown(seconds) {
        if (resendTimer) clearInterval(resendTimer);
        resendRemaining = Math.max(1, Number(seconds) || 60);
        resendBtn.disabled = true;
        resendBtn.textContent = (activeLang === 'bn' ? 'আবার পাঠান (' : 'Resend in ') + resendRemaining + 's' + (activeLang === 'bn' ? ')' : '');
        resendTimer = setInterval(function () {
          resendRemaining -= 1;
          if (resendRemaining <= 0) {
            clearInterval(resendTimer);
            resendTimer = null;
            resendBtn.disabled = false;
            resendBtn.textContent = dict[activeLang].resendBtn;
            return;
          }
          resendBtn.textContent = (activeLang === 'bn' ? 'আবার পাঠান (' : 'Resend in ') + resendRemaining + 's' + (activeLang === 'bn' ? ')' : '');
        }, 1000);
      }
      function prefersReducedMotion() {
        return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      }
      function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
      function waitMinBeat(startedAt, minMs) {
        if (prefersReducedMotion()) return Promise.resolve();
        var rem = Math.max(0, (minMs || 280) - (Date.now() - startedAt));
        return rem > 0 ? sleep(rem) : Promise.resolve();
      }
      function triggerShake(el) {
        if (!el || prefersReducedMotion()) return;
        el.classList.remove('is-shake');
        void el.offsetWidth;
        el.classList.add('is-shake');
        setTimeout(function () { el.classList.remove('is-shake'); }, 300);
      }
      function setBtnState(el, state, label) {
        if (!el) return;
        if (state === 'idle') {
          el.classList.remove('is-loading', 'is-success');
          el.removeAttribute('aria-busy');
          if (typeof label === 'string') el.textContent = label;
          return;
        }
        if (state === 'loading') {
          el.classList.remove('is-success');
          el.classList.add('is-loading');
          el.setAttribute('aria-busy', 'true');
          if (typeof label === 'string') el.textContent = label;
          return;
        }
        if (state === 'success') {
          el.classList.remove('is-loading');
          el.classList.add('is-success');
          el.removeAttribute('aria-busy');
          if (typeof label === 'string') el.textContent = label;
        }
      }
      function syncOtpSlots() {
        var raw = toLatinDigits(otpInput.value).replace(/\\D/g, '').slice(0, 6);
        if (otpInput.value !== raw) otpInput.value = raw;
        var cursor = Math.min(otpInput.selectionStart || raw.length, 5);
        for (var i = 0; i < otpSlots.children.length; i++) {
          var filled = Boolean(raw[i]);
          otpSlots.children[i].textContent = raw[i] || '';
          otpSlots.children[i].dataset.current = String(i === cursor);
          otpSlots.children[i].dataset.filled = String(filled);
        }
      }
      ['input', 'keyup', 'click', 'focus'].forEach(function (ev) {
        otpInput.addEventListener(ev, syncOtpSlots);
      });

      var dict = {
        en: {
          brandDesc: 'Sales, stock, dues and cash — in one calm place.',
          tabSignIn: 'Sign in', tabRegister: 'Register', heading: 'Create account',
          sub: 'Start with your mobile number and Gmail.',
          s2Heading: 'About your business', s2Sub: 'Tell us your shop name and business category.',
          s3Heading: 'Verify your Gmail', s3Sub: 'Enter the 6-digit verification code sent to your Gmail.',
          bizLabel: 'Business Name', mobileLabel: 'Mobile', catLabel: 'Category',
          catPlaceholder: 'Select category', gmailLabel: 'Owner Gmail', otpLabel: '6-digit Gmail code',
          otpSentHint: 'Check your Gmail inbox', resendBtn: 'Resend code',
          nextBtn: 'Continue →', backBtn: '← Back',
          submitBtn: 'Send 6-Digit Code', verifyBtn: 'Verify & Create Account',
          haveAccount: 'Already have an account? Sign in', doneTitle: 'Application submitted',
          doneBody: 'Check your Gmail for administrator approval.', goSignIn: 'Go to Sign In',
          trialBanner: '${trialDays}-Day Free Trial · No card required',
          trialBannerSub: 'Full cloud backup, POS, stock & branded invoices',
          tryDemo: 'Try Live Demo →',
          stepFmt: function (n) { return 'Step ' + n + ' of 3'; }
        },
        bn: {
          brandDesc: 'বিক্রি, স্টক, বাকি ও নগদ — সব এক জায়গায়।',
          tabSignIn: 'সাইন ইন', tabRegister: 'রেজিস্ট্রেশন', heading: 'নতুন অ্যাকাউন্ট',
          sub: 'প্রথমে আপনার মোবাইল নম্বর ও জিমেইল লিখুন।',
          s2Heading: 'আপনার ব্যবসার তথ্য', s2Sub: 'দোকানের নাম ও ব্যবসার ধরন নির্বাচন করুন।',
          s3Heading: 'জিমেইল কোড যাচাই', s3Sub: 'জিমেইলে পাঠানো ৬ সংখ্যার কোড লিখুন।',
          bizLabel: 'ব্যবসার নাম', mobileLabel: 'মোবাইল নম্বর', catLabel: 'ব্যবসার ধরন',
          catPlaceholder: 'ধরন নির্বাচন করুন', gmailLabel: 'মালিকের জিমেইল', otpLabel: '৬ সংখ্যার জিমেইল কোড',
          otpSentHint: 'আপনার জিমেইল ইনবক্স দেখুন', resendBtn: 'আবার কোড পাঠান',
          nextBtn: 'পরবর্তী →', backBtn: '← পেছনে',
          submitBtn: '৬ সংখ্যার কোড পাঠান', verifyBtn: 'যাচাই ও অ্যাকাউন্ট খুলুন',
          haveAccount: 'আগেই অ্যাকাউন্ট আছে? সাইন ইন করুন', doneTitle: 'আবেদন জমা হয়েছে',
          doneBody: 'অনুমোদনের জন্য আপনার জিমেইল চেক করুন।', goSignIn: 'সাইন ইনে যান',
          trialBanner: '১৫ দিনের ফ্রি ট্রায়াল · কোনো কার্ড লাগবে না',
          trialBannerSub: 'পূর্ণ ক্লাউড ব্যাকআপ, পিওএস, স্টক ও ব্র্যান্ডেড ইনভয়েস',
          tryDemo: 'লাইভ ডেমো দেখুন →',
          stepFmt: function (n) { return 'ধাপ ' + ['০','১','২','৩'][n] + '/৩'; }
        }
      };
      var activeLang = 'en';

      function showError(msg) {
        err.textContent = msg;
        err.hidden = !msg;
        if (msg) triggerShake(err);
      }
      function showInfo(msg) { info.textContent = msg; info.hidden = !msg; }
      function markOtpVerified(verified) {
        otpSlots.classList.toggle('is-verified', Boolean(verified));
        if (verified) otpSlots.dataset.verified = 'true';
        else delete otpSlots.dataset.verified;
      }

      function applyStepHeader() {
        var copy = dict[activeLang];
        stepLabel.textContent = copy.stepFmt(currentStep);
        stepLabel.setAttribute('data-step-indicator', String(currentStep));
        if (currentStep === 1) {
          headingEl.textContent = copy.heading;
          subEl.textContent = copy.sub;
        } else if (currentStep === 2) {
          headingEl.textContent = copy.s2Heading;
          subEl.textContent = copy.s2Sub;
        } else {
          headingEl.textContent = copy.s3Heading;
          subEl.textContent = gmailInput.value.trim()
            ? (activeLang === 'bn'
                ? gmailInput.value.trim().toLowerCase() + '-এ পাঠানো ৬ সংখ্যার কোড লিখুন।'
                : 'Enter the 6-digit code sent to ' + gmailInput.value.trim().toLowerCase() + '.')
            : copy.s3Sub;
        }
        document.querySelectorAll('[data-step-dot]').forEach(function (dot) {
          var n = Number(dot.getAttribute('data-step-dot'));
          dot.classList.toggle('is-active', n === currentStep);
          dot.classList.toggle('is-done', n < currentStep);
        });
      }

      function goToStep(step) {
        var dir = step < currentStep ? 'backward' : 'forward';
        currentStep = step;
        var activePane = step === 1 ? step1 : step === 2 ? step2 : otpWrap;
        if (activePane) activePane.setAttribute('data-step-dir', dir);
        step1.hidden = step !== 1;
        step2.hidden = step !== 2;
        otpWrap.hidden = step !== 3;
        markOtpVerified(false);
        applyStepHeader();
        if (step === 1) mobileInput.focus();
        else if (step === 2) businessInput.focus();
        else if (step === 3) { syncOtpSlots(); otpInput.focus(); }
      }

      function validateStep1() {
        var mobile = normalizeBdMobile(mobileInput.value);
        var gmail = gmailInput.value.trim();
        if (!/^01[3-9]\\d{8}$/.test(mobile)) {
          showError('Enter a valid Bangladeshi mobile number (01XXXXXXXXX).');
          mobileInput.focus();
          return false;
        }
        if (!/@gmail\\.com$/i.test(gmail)) {
          showError('Enter a valid @gmail.com address.');
          gmailInput.focus();
          return false;
        }
        if (gmail.indexOf('+') !== -1) {
          showError('Enter your primary @gmail.com address without "+" aliases.');
          gmailInput.focus();
          return false;
        }
        showError('');
        return true;
      }

      nextBtn.addEventListener('click', function () {
        showInfo('');
        if (!validateStep1()) return;
        goToStep(2);
      });
      back1Btn.addEventListener('click', function () {
        showError('');
        showInfo('');
        goToStep(1);
      });
      back2Btn.addEventListener('click', function () {
        showError('');
        showInfo('');
        otpChallengeToken = '';
        otpInput.value = '';
        syncOtpSlots();
        goToStep(2);
      });

      document.querySelectorAll('[data-lang]').forEach(function (el) {
        el.addEventListener('click', function () {
          activeLang = el.dataset.lang === 'bn' ? 'bn' : 'en';
          var copy = dict[activeLang];
          document.documentElement.lang = activeLang;
          document.querySelectorAll('[data-i18n]').forEach(function (node) {
            var k = node.dataset.i18n;
            if (k && typeof copy[k] === 'string' && !(node === resendBtn && resendRemaining > 0)) {
              node.textContent = copy[k];
            }
          });
          applyStepHeader();
          document.querySelectorAll('[data-lang]').forEach(function (b) {
            var on = b.dataset.lang === activeLang;
            b.classList.toggle('is-active', on);
            b.setAttribute('aria-pressed', String(on));
          });
        });
      });

      async function requestOtp(payload) {
        var reqBody = {
          gmail: payload.gmail,
          mobile: payload.mobile,
          businessName: payload.businessName,
          website: honeypotInput ? honeypotInput.value : ''
        };
        var turnstileToken = readTurnstileToken();
        if (turnstileToken) reqBody.turnstileToken = turnstileToken;
        var res = await fetch('/api/owner/signup/otp/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(reqBody),
          credentials: 'same-origin',
          cache: 'no-store'
        });
        var data = await res.json().catch(function () { return {}; });
        resetTurnstileWidget();
        return { ok: res.ok, status: res.status, retryAfter: Number(res.headers.get('Retry-After') || 0), data: data };
      }

      async function submitSignup(payload, activeBtn, startedAt) {
        var reqBody = Object.assign({}, payload, {
          website: honeypotInput ? honeypotInput.value : ''
        });
        var turnstileToken = readTurnstileToken();
        if (turnstileToken) reqBody.turnstileToken = turnstileToken;
        var res = await fetch('/api/owner/signup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(reqBody),
          credentials: 'same-origin',
          cache: 'no-store'
        });
        var data = await res.json().catch(function () { return {}; });
        resetTurnstileWidget();
        if (startedAt) await waitMinBeat(startedAt, 280);
        if (!res.ok || data.success !== true) {
          if (currentStep === 3) triggerShake(otpSlots);
          return showError(data.message || 'Could not submit application. Please check your details and try again.');
        }
        if (currentStep === 3) markOtpVerified(true);
        if (activeBtn) {
          setBtnState(activeBtn, 'success', activeLang === 'bn' ? 'অ্যাকাউন্ট তৈরি হয়েছে ✓' : 'Account created ✓');
          await sleep(prefersReducedMotion() ? 0 : 280);
        }
        view.hidden = true;
        done.hidden = false;
        summary.textContent = data.data.businessName + ' (' + data.data.businessCategory + ') · ' + data.data.gmail + ' · ' + data.data.mobileKey;
      }

      resendBtn.addEventListener('click', async function () {
        if (resendRemaining > 0) return;
        showError('');
        var gmail = gmailInput.value.trim();
        var mobile = normalizeBdMobile(mobileInput.value);
        var businessName = businessInput.value.trim();
        if (!/@gmail\\.com$/i.test(gmail)) return showError('Enter a valid @gmail.com address.');
        resendBtn.disabled = true;
        try {
          var out = await requestOtp({ gmail: gmail, mobile: mobile, businessName: businessName });
          if (out.ok && out.data && out.data.data && out.data.data.challengeToken) {
            otpChallengeToken = out.data.data.challengeToken;
            otpInput.value = '';
            syncOtpSlots();
            showInfo('New 6-digit code sent to ' + gmail);
            startResendCooldown(60);
            otpInput.focus();
          } else {
            if (out.status === 429 && out.retryAfter > 0) startResendCooldown(out.retryAfter);
            else resendBtn.disabled = false;
            showError((out.data && out.data.message) || 'Could not resend code.');
          }
        } catch (_e) {
          resendBtn.disabled = false;
          showError('Network error. Please try again.');
        }
      });

      form.addEventListener('submit', async function (event) {
        event.preventDefault();
        showError('');
        showInfo('');
        if (currentStep === 1) {
          if (validateStep1()) goToStep(2);
          return;
        }
        if (!validateStep1()) { goToStep(1); return; }

        var payload = {
          businessName: businessInput.value.trim(),
          businessCategory: categorySelect.value.trim(),
          gmail: gmailInput.value.trim(),
          mobile: normalizeBdMobile(mobileInput.value)
        };
        var trialAttr = Number(form.getAttribute('data-trial-days') || 0);
        if (Number.isInteger(trialAttr) && trialAttr >= 1 && trialAttr <= 90) {
          payload.trialDays = trialAttr;
        }
        var srcAttr = (form.getAttribute('data-signup-source') || '').trim().toLowerCase();
        if (srcAttr) {
          payload.source = srcAttr;
        }
        if (payload.businessName.length < 2) {
          showError('Enter your business name (at least 2 characters).');
          businessInput.focus();
          return;
        }
        if (!payload.businessCategory) {
          showError('Select a business category.');
          categorySelect.focus();
          return;
        }

        var activeBtn = currentStep === 3 ? verifyBtn : btn;
        var startedAt = Date.now();
        activeBtn.disabled = true;
        setBtnState(
          activeBtn,
          'loading',
          currentStep === 3
            ? (activeLang === 'bn' ? 'যাচাই হচ্ছে…' : 'Verifying…')
            : (activeLang === 'bn' ? 'কোড পাঠানো হচ্ছে…' : 'Sending code…')
        );
        try {
          if (currentStep === 2 || !otpChallengeToken) {
            var otpRes = await requestOtp(payload);
            await waitMinBeat(startedAt, 280);
            if (otpRes.ok && otpRes.data && otpRes.data.data && otpRes.data.data.challengeToken) {
              otpChallengeToken = otpRes.data.data.challengeToken;
              setBtnState(activeBtn, 'success', activeLang === 'bn' ? 'কোড পাঠানো হয়েছে ✓' : 'Code sent ✓');
              await sleep(prefersReducedMotion() ? 0 : 280);
              setBtnState(activeBtn, 'idle', dict[activeLang].submitBtn);
              otpInput.value = '';
              goToStep(3);
              showInfo('6-digit code sent to ' + payload.gmail);
              startResendCooldown(60);
              return;
            }
            if (otpRes.data && otpRes.data.otpProviderDisabled === true) {
              await submitSignup(payload, activeBtn, startedAt);
              return;
            }
            return showError((otpRes.data && otpRes.data.message) || 'Could not send 6-digit Gmail code.');
          }
          var code = toLatinDigits(otpInput.value).replace(/\\D/g, '').trim();
          if (!/^[0-9]{6}$/.test(code)) {
            triggerShake(otpSlots);
            return showError('Enter the 6-digit verification code sent to your Gmail.');
          }
          payload.otpChallengeToken = otpChallengeToken;
          payload.otpCode = code;
          await submitSignup(payload, activeBtn, startedAt);
        } catch (_e) {
          await waitMinBeat(startedAt, 280);
          showError('Network error. Please try again.');
        } finally {
          btn.disabled = false;
          verifyBtn.disabled = false;
          setBtnState(btn, 'idle', dict[activeLang].submitBtn);
          setBtnState(verifyBtn, 'idle', dict[activeLang].verifyBtn);
        }
      });
    })();
  </script>
</body>
</html>`;
}
