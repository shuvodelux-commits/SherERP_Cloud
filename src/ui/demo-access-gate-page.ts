/** M13-W9 TypeScript */
/**
 * Standalone Server-Rendered Demo Access Gate HTML (Zero React ERP Bundle Leak).
 *
 * Served by `src/demo-preview-worker.js` to unauthenticated visitors before any
 * HisabIQ React ERP HTML or `/assets/*` JS bundles are accessible.
 * Enforces: 1 selected shop category + valid BD mobile (01XXXXXXXXX) + 6-digit Gmail OTP.
 */
import { DEMO_CATEGORIES } from '../auth/demo-access-gate.ts';

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export interface DemoAccessGatePageOptions {
  readonly turnstileSiteKey?: string;
  readonly signupUrl?: string;
  readonly preselectedCategory?: string;
}

export function renderDemoAccessGateHtml({
  turnstileSiteKey = '',
  signupUrl = 'https://pos.myhisabiq.com/signup',
  preselectedCategory = '',
}: DemoAccessGatePageOptions = {}): string {
  const safeSiteKey = /^[A-Za-z0-9_-]{8,128}$/.test(String(turnstileSiteKey || '').trim())
    ? String(turnstileSiteKey).trim()
    : '';
  const safeSignupUrl = typeof signupUrl === 'string' && /^https:\/\//.test(signupUrl)
    ? signupUrl
    : 'https://pos.myhisabiq.com/signup';
  const defaultCat = DEMO_CATEGORIES.some((c) => c.id === preselectedCategory)
    ? preselectedCategory
    : 'hardware';
  const categoryCardsHtml = DEMO_CATEGORIES.map((cat) => {
    const selected = cat.id === defaultCat;
    return `<label class="cat-card${selected ? ' is-selected' : ''}" data-cat-card="${escapeHtml(cat.id)}">
      <input type="radio" name="category" value="${escapeHtml(cat.id)}"${selected ? ' checked' : ''}>
      <div class="cat-top">
        <span class="cat-name">${escapeHtml(cat.label)}</span>
        <span class="cat-badge">${escapeHtml(cat.badge)}</span>
      </div>
      <span class="cat-bn" lang="bn">${escapeHtml(cat.labelBn)}</span>
    </label>`;
  }).join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Live Demo — HisabIQ</title>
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
      width:100%; display:grid; grid-template-columns:minmax(0,0.92fr) minmax(0,1.08fr);
      overflow:hidden; border-radius:12px; border:1px solid var(--border);
      background:var(--surface); box-shadow:0 12px 32px -8px rgba(11,26,44,.14);
      animation:hisabiq-card-enter var(--duration-drawer) var(--ease-enter) both;
      transition:opacity var(--duration-dropdown) var(--ease-exit), transform var(--duration-dropdown) var(--ease-exit);
    }
    main.is-exiting { opacity:0; transform:translateY(-4px) scale(.992); }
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
    .brand-pill {
      display:inline-flex; align-items:center; gap:6px; margin-top:14px;
      padding:4px 10px; border-radius:999px; background:rgba(61,214,181,.14);
      border:1px solid rgba(61,214,181,.32); color:var(--accent-iq);
      font-size:11.5px; font-weight:600;
      animation:hisabiq-field-in var(--duration-drawer) var(--ease-enter) 70ms both;
    }
    .auth-tagline { margin:0; font-size:25px; font-weight:600; line-height:1.4; color:#fff; animation:hisabiq-field-in var(--duration-drawer) var(--ease-enter) 90ms both; }
    .auth-brand-desc { margin:10px 0 0; max-width:30ch; font-size:13.5px; line-height:1.6; color:#b7c2cf; animation:hisabiq-field-in var(--duration-drawer) var(--ease-enter) 140ms both; }
    .auth-form-panel { padding:24px 32px 30px; align-self:center; min-width:0; overflow-x:hidden; }
    .auth-topbar { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:16px; }
    .step-meta { display:inline-flex; align-items:center; gap:8px; font-size:12px; font-weight:600; color:var(--primary); }
    .step-dots { display:inline-flex; align-items:center; gap:5px; }
    .step-dot {
      width:20px; height:5px; border-radius:999px; background:var(--border);
      transition:background-color 250ms ease, width 250ms ease;
    }
    .step-dot.is-active { width:28px; background:var(--primary); }
    .step-dot.is-done { background:var(--accent-iq); }
    .lang-switch {
      display:inline-flex; align-items:center; gap:2px; padding:2px;
      border-radius:7px; border:1px solid var(--border); background:var(--surface); margin-left:auto;
    }
    .lang-btn {
      min-height:26px; padding:2px 8px; border:0; border-radius:5px;
      background:transparent; color:var(--muted); font:inherit; font-size:11.5px; font-weight:600; cursor:pointer;
      transition:background-color 250ms ease, color 250ms ease;
    }
    .lang-btn.is-active { background:var(--ink); color:#fff; }
    h1 { margin:0 0 6px; font-size:21px; line-height:1.3; font-weight:650; letter-spacing:-.02em; }
    .sub { margin:0 0 16px; font-size:13px; color:var(--muted); line-height:1.5; }
    .step-pane { animation:hisabiq-step-forward var(--duration-modal) var(--ease-enter) both; }
    .step-pane[data-step-dir="backward"] { animation:hisabiq-step-backward var(--duration-modal) var(--ease-enter) both; }
    .step-pane > .field, .step-pane > .cat-grid, .step-pane > .actions { animation:hisabiq-field-in var(--duration-modal) var(--ease-enter) both; }
    .step-pane > .field:nth-of-type(1) { animation-delay:calc(var(--stagger-delay) * 0); }
    .step-pane > .field:nth-of-type(2) { animation-delay:calc(var(--stagger-delay) * 1); }
    .step-pane > .actions { animation-delay:calc(var(--stagger-delay) * 2); }
    .is-shake { animation:hisabiq-shake var(--duration-modal) var(--ease-standard) !important; }
    .field { margin-bottom:13px; }
    label { display:block; font-size:13px; font-weight:500; margin:0 0 5px; color:var(--ink); }
    .field-hint { display:block; margin-top:4px; font-size:11.5px; color:var(--muted); }
    input {
      width:100%; min-height:42px; padding:8px 12px; font:inherit; font-size:14px;
      border:1px solid var(--input-border); border-radius:8px; background:#fff; color:var(--ink);
      transition:border-color 250ms ease, box-shadow 250ms ease;
    }
    input:focus { outline:none; border-color:var(--primary); box-shadow:0 0 0 3px var(--primary-soft); }
    .bd-phone-field {
      display:flex; align-items:stretch; min-height:42px; border:1px solid var(--input-border);
      border-radius:8px; background:#fff; overflow:hidden;
      transition:border-color 250ms ease, box-shadow 250ms ease;
    }
    .bd-phone-field:focus-within { border-color:var(--primary); box-shadow:0 0 0 3px var(--primary-soft); }
    .bd-phone-prefix {
      display:inline-flex; align-items:center; padding:0 11px; border-right:1px solid var(--border);
      background:var(--subtle); color:var(--muted); font-size:13px; font-weight:600; user-select:none;
    }
    .bd-phone-field input { border:0; border-radius:0; box-shadow:none; min-height:40px; }
    .bd-phone-field input:focus { box-shadow:none; }
    .cat-head {
      display:flex; align-items:center; justify-content:space-between; gap:8px;
      margin:0 0 8px; font-size:12.5px; font-weight:600; color:var(--ink);
    }
    .lock-note { font-size:11px; font-weight:600; color:var(--primary); }
    .cat-grid {
      display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; margin-bottom:13px;
    }
    .cat-card {
      position:relative; display:flex; flex-direction:column; gap:2px;
      padding:9px 10px; border:1.5px solid var(--border); border-radius:10px;
      background:#fff; cursor:pointer; margin:0;
      transition:border-color 250ms ease, background-color 250ms ease, box-shadow 250ms ease;
    }
    .cat-card:hover { border-color:#94a3b8; background:#f8fafc; }
    .cat-card.is-selected {
      border-color:var(--primary); background:var(--primary-soft);
      box-shadow:0 0 0 1px rgba(13,124,116,.22);
    }
    .cat-card input { position:absolute; opacity:0; pointer-events:none; min-height:0; }
    .cat-top { display:flex; align-items:center; justify-content:space-between; gap:4px; }
    .cat-name { font-size:12.5px; font-weight:650; color:var(--ink); }
    .cat-badge {
      font-size:9.5px; font-weight:600; padding:2px 6px; border-radius:999px;
      background:var(--subtle); color:#334155; white-space:nowrap;
    }
    .cat-card.is-selected .cat-badge { background:var(--primary); color:#fff; }
    .cat-bn { font-size:11px; color:var(--muted); }
    .pin-field { position:relative; }
    .pin-real-input {
      position:absolute; inset:0; z-index:2; width:100%; height:46px; min-height:46px;
      margin:0; padding:0; border:0; background:transparent; color:transparent; caret-color:transparent;
      box-shadow:none; font-size:16px;
    }
    .pin-real-input::placeholder { color:transparent; opacity:0; }
    .pin-real-input:focus { box-shadow:none; border:0; }
    .pin-slots { display:grid; grid-template-columns:repeat(6,minmax(0,1fr)); gap:6px; }
    .pin-slots span {
      display:grid; place-items:center; height:46px; border:1px solid var(--input-border);
      border-radius:8px; background:#fff; color:var(--ink); font-size:19px; font-weight:650;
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
    .otp-row { display:flex; align-items:center; justify-content:space-between; margin-top:8px; font-size:12px; color:var(--muted); }
    .otp-resend {
      border:0; background:transparent; color:var(--primary); font:inherit; font-size:12px;
      font-weight:600; cursor:pointer; padding:2px 4px;
    }
    .otp-resend:hover:not(:disabled) { text-decoration:underline; }
    .otp-resend:disabled { opacity:.55; cursor:not-allowed; }
    .actions { display:flex; align-items:center; gap:8px; margin-top:10px; }
    .btn {
      min-height:42px; padding:0 16px; border-radius:999px; font:inherit; font-size:14px; font-weight:600;
      cursor:pointer; display:inline-flex; align-items:center; justify-content:center; gap:8px;
      transition:background-color var(--duration-normal) var(--ease-enter), border-color var(--duration-normal) var(--ease-enter), box-shadow var(--duration-normal) var(--ease-enter), opacity var(--duration-normal) ease, transform var(--duration-fast) var(--ease-enter);
    }
    .btn:active:not(:disabled) { transform:scale(.98); }
    .btn:disabled { opacity:.72; cursor:wait; }
    .btn.is-loading::before {
      content:''; width:14px; height:14px; border-radius:999px;
      border:2px solid currentColor; border-top-color:transparent;
      display:inline-block; flex-shrink:0; animation:auth-spin .7s linear infinite;
    }
    .btn.is-success {
      border-color:#15803d !important; background:#16a34a !important; color:#fff !important;
      opacity:1 !important; cursor:default !important; box-shadow:0 0 0 3px rgba(22,163,74,.18);
      animation:hisabiq-btn-pop var(--duration-modal) var(--ease-enter);
    }
    .btn-primary { flex:1; border:1px solid var(--primary); background:var(--primary); color:#fff; }
    .btn-primary:hover:not(:disabled) { background:var(--primary-hover); }
    .btn-ghost { border:1px solid var(--border); background:#fff; color:var(--ink); }
    .btn-ghost:hover:not(:disabled) { background:var(--subtle); }
    .status { margin:10px 0 0; padding:10px 12px; border-radius:8px; font-size:12.5px; font-weight:500; animation:hisabiq-status-in var(--duration-modal) var(--ease-enter) both; }
    .status.error { background:var(--danger-bg); color:var(--danger); border:1px solid var(--danger-border); }
    .status.ok { background:var(--ok-bg); color:var(--ok-ink); border:1px solid var(--ok-line); }
    .ts-wrap { margin-bottom:10px; }
    .ts-wrap:not([hidden]) {
      min-height:68px; border-radius:8px;
      background:linear-gradient(90deg,var(--subtle) 25%,#e8eef4 50%,var(--subtle) 75%);
      background-size:200% 100%; animation:hisabiq-shimmer 1.4s ease-in-out infinite;
    }
    .ts-wrap:has(iframe), .ts-wrap:has(input) { background:transparent; animation:none; }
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
    @keyframes hisabiq-shimmer { 0% { background-position:200% 0; } 100% { background-position:-200% 0; } }
    @media (prefers-reduced-motion: reduce) {
      main, .auth-ledger, .login-brand, .login-brand svg, .login-brand svg circle,
      .brand-pill, .auth-tagline, .auth-brand-desc, .step-pane, .step-pane *,
      .pin-slots span, .is-shake, .status, .ts-wrap, .btn.is-loading::before, .btn.is-success {
        animation:none !important; transition:none !important; transform:none !important;
      }
    }
    .foot {
      margin-top:16px; padding-top:12px; border-top:1px solid var(--border);
      display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;
      font-size:12px; color:var(--muted);
    }
    .foot a { color:var(--primary); font-weight:600; text-decoration:none; }
    .foot a:hover { text-decoration:underline; }
    @media (max-width:767px) {
      body { display:block; padding:0; background:var(--surface); }
      .auth-shell { max-width:480px; margin-inline:auto; }
      main { display:block; border:0; border-radius:0; box-shadow:none; }
      .auth-brand { min-height:0; padding:18px 16px; gap:10px; }
      .auth-tagline { font-size:17px; }
      .auth-brand-desc, .auth-desktop-break, .brand-pill { display:none; }
      .auth-form-panel { padding:18px 16px 26px; }
      .cat-grid { grid-template-columns:1fr; }
      input, .bd-phone-field, .btn { min-height:44px; font-size:15px; }
    }
  </style>
</head>
<body data-demo-access-gate="true"${safeSiteKey ? ` data-turnstile-site-key="${escapeHtml(safeSiteKey)}"` : ''}>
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
          <div class="brand-pill" data-i18n="brandPill">Interactive Live Demo</div>
        </div>
        <div class="auth-brand-copy">
          <p lang="bn" class="auth-tagline">সহজ হিসাব,<br class="auth-desktop-break"> স্মার্ট ব্যবসা</p>
          <p class="auth-brand-desc" data-i18n="brandDesc">Try a complete running Bangladeshi shop with POS, FIFO stock, dues &amp; reports.</p>
        </div>
      </header>

      <div class="auth-form-panel">
        <div class="auth-topbar">
          <div class="step-meta" aria-live="polite">
            <span id="gate-step-label" data-step-indicator="1">Step 1 of 3</span>
            <span class="step-dots" aria-hidden="true">
              <span class="step-dot is-active" data-step-dot="1"></span>
              <span class="step-dot" data-step-dot="2"></span>
              <span class="step-dot" data-step-dot="3"></span>
            </span>
          </div>
          <div class="lang-switch" role="group" aria-label="Language">
            <button type="button" class="lang-btn is-active" data-lang="en" aria-pressed="true">EN</button>
            <button type="button" class="lang-btn" data-lang="bn" aria-pressed="false">বাংলা</button>
          </div>
        </div>

        <h1 id="gate-title" data-i18n="s1Title">Try HisabIQ Live Demo</h1>
        <p id="gate-sub" class="sub" data-i18n="s1Sub">Enter your mobile &amp; Gmail to unlock your shop demo in 30 seconds.</p>

        <form id="demo-gate-form" novalidate>
          <div class="hp-field" aria-hidden="true">
            <label for="gate-website">Website</label>
            <input id="gate-website" name="website" type="text" tabindex="-1" autocomplete="off">
          </div>

          <div id="gate-step-1" class="step-pane" data-gate-step="1">
            <div class="field">
              <label for="gate-mobile" data-i18n="mobileLabel">Bangladesh Mobile</label>
              <div class="bd-phone-field">
                <span class="bd-phone-prefix" aria-hidden="true">+880</span>
                <input id="gate-mobile" name="mobile" type="tel" required maxlength="20" inputmode="tel" autocomplete="tel" placeholder="017XX-XXXXXX">
              </div>
            </div>

            <div class="field">
              <label for="gate-gmail" data-i18n="gmailLabel">Gmail Address</label>
              <input id="gate-gmail" name="gmail" type="email" required maxlength="100" autocomplete="email" placeholder="yourshop@gmail.com">
              <span class="field-hint" data-i18n="gmailHint">We will send a 6-digit verification code here.</span>
            </div>

            <div class="actions">
              <button id="gate-next-btn" type="button" class="btn btn-primary" data-gate-next="1" data-i18n="nextBtn">Continue →</button>
            </div>
          </div>

          <div id="gate-step-2" class="step-pane" data-gate-step="2" hidden>
            <div class="cat-head">
              <span data-i18n="catLabel">Choose your shop type</span>
              <span class="lock-note" data-i18n="lockNote">1 category per user</span>
            </div>
            <div class="cat-grid" role="radiogroup" aria-label="Business category">
              ${categoryCardsHtml}
            </div>

            <div class="field">
              <label for="gate-shop" data-i18n="shopLabel">Your Shop Name</label>
              <input id="gate-shop" name="shopName" type="text" required minlength="2" maxlength="120" placeholder="e.g. Rahman Hardware">
            </div>

            <div id="gate-turnstile-wrap" class="ts-wrap" hidden></div>

            <div class="actions">
              <button id="gate-back-1" type="button" class="btn btn-ghost" data-gate-back="1" data-i18n="backBtn">← Back</button>
              <button id="gate-send-btn" type="submit" class="btn btn-primary" data-gate-submit="true" data-i18n="sendBtn">Send 6-Digit Code</button>
            </div>
          </div>

          <div id="gate-step-3" class="step-pane" data-gate-step="3" hidden>
            <div class="field">
              <label for="gate-otp" data-i18n="otpLabel">6-Digit Gmail Code</label>
              <div class="pin-field">
                <input id="gate-otp" name="otpCode" class="pin-real-input" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code">
                <div id="gate-otp-slots" class="pin-slots" aria-hidden="true">
                  <span data-current="true"></span><span></span><span></span><span></span><span></span><span></span>
                </div>
              </div>
              <div class="otp-row">
                <span id="gate-otp-hint" data-i18n="otpHint">Check your Gmail inbox</span>
                <button id="gate-resend-btn" type="button" class="otp-resend" data-i18n="resendBtn">Resend code</button>
              </div>
            </div>

            <div class="actions">
              <button id="gate-back-2" type="button" class="btn btn-ghost" data-gate-back="2" data-i18n="backBtn">← Back</button>
              <button id="gate-verify-btn" type="submit" class="btn btn-primary" data-gate-verify="true" data-i18n="verifyBtn">Verify &amp; Open Demo</button>
            </div>
          </div>
        </form>

        <p id="gate-status" class="status" role="status" aria-live="polite" hidden></p>

        <footer class="foot">
          <span data-i18n="footNote">Protected by Gmail OTP</span>
          <a href="${escapeHtml(safeSignupUrl)}" target="_blank" rel="noopener noreferrer" data-i18n="trialLink">Start 15-Day Free Trial →</a>
        </footer>
      </div>
    </main>
  </div>

  <script>
    (function () {
      var form = document.getElementById('demo-gate-form');
      var step1 = document.getElementById('gate-step-1');
      var step2 = document.getElementById('gate-step-2');
      var step3 = document.getElementById('gate-step-3');
      var stepLabel = document.getElementById('gate-step-label');
      var titleEl = document.getElementById('gate-title');
      var subEl = document.getElementById('gate-sub');
      var cards = document.querySelectorAll('[data-cat-card]');
      var mobileInput = document.getElementById('gate-mobile');
      var gmailInput = document.getElementById('gate-gmail');
      var shopInput = document.getElementById('gate-shop');
      var hpInput = document.getElementById('gate-website');
      var otpInput = document.getElementById('gate-otp');
      var otpSlots = document.getElementById('gate-otp-slots');
      var statusEl = document.getElementById('gate-status');
      var nextBtn = document.getElementById('gate-next-btn');
      var back1Btn = document.getElementById('gate-back-1');
      var back2Btn = document.getElementById('gate-back-2');
      var sendBtn = document.getElementById('gate-send-btn');
      var verifyBtn = document.getElementById('gate-verify-btn');
      var resendBtn = document.getElementById('gate-resend-btn');
      var tsWrap = document.getElementById('gate-turnstile-wrap');
      var siteKey = (document.body.getAttribute('data-turnstile-site-key') || '').trim();

      var currentStep = 1;
      var activeLang = 'en';
      var challengeToken = '';
      var resendTimer = null;
      var resendLeft = 0;
      var tsWidgetId = null;
      var tsToken = '';

      var shopPlaceholders = {
        hardware: 'e.g. Rahman Hardware',
        pharmacy: 'e.g. Shifa Model Pharmacy',
        fabric: 'e.g. Jamuna Cloth House',
        tiles: 'e.g. Mirpur Tiles Gallery',
        electronics: 'e.g. Multiplan Electronics',
        grocery: 'e.g. Dhaka Fresh Mart'
      };

      var dict = {
        en: {
          brandPill: 'Interactive Live Demo',
          brandDesc: 'Try a complete running Bangladeshi shop with POS, FIFO stock, dues & reports.',
          s1Title: 'Try HisabIQ Live Demo',
          s1Sub: 'Enter your mobile & Gmail to unlock your shop demo in 30 seconds.',
          s2Title: 'Pick your shop type',
          s2Sub: 'We will load real products, invoices & reports for your business.',
          s3Title: 'Enter Gmail code',
          s3Sub: 'Type the 6-digit code sent to your Gmail to open your demo.',
          mobileLabel: 'Bangladesh Mobile',
          gmailLabel: 'Gmail Address',
          gmailHint: 'We will send a 6-digit verification code here.',
          catLabel: 'Choose your shop type',
          lockNote: '1 category per user',
          shopLabel: 'Your Shop Name',
          otpLabel: '6-Digit Gmail Code',
          otpHint: 'Check your Gmail inbox',
          nextBtn: 'Continue →',
          backBtn: '← Back',
          sendBtn: 'Send 6-Digit Code',
          verifyBtn: 'Verify & Open Demo',
          resendBtn: 'Resend code',
          footNote: 'Protected by Gmail OTP',
          trialLink: 'Start 15-Day Free Trial →',
          stepFmt: function (n) { return 'Step ' + n + ' of 3'; }
        },
        bn: {
          brandPill: 'লাইভ ইন্টারেক্টিভ ডেমো',
          brandDesc: 'পিওএস, FIFO স্টক, বকেয়া ও রিপোর্টসহ সম্পূর্ণ চলমান দোকান দেখুন।',
          s1Title: 'HisabIQ লাইভ ডেমো দেখুন',
          s1Sub: '৩০ সেকেন্ডে ডেমো খুলতে আপনার মোবাইল ও জিমেইল লিখুন।',
          s2Title: 'আপনার ব্যবসার ধরন বাছুন',
          s2Sub: 'আপনার ব্যবসার উপযোগী পণ্য, বিল ও রিপোর্ট লোড করা হবে।',
          s3Title: 'জিমেইল কোড লিখুন',
          s3Sub: 'আপনার জিমেইলে পাঠানো ৬ সংখ্যার কোড লিখে ডেমো খুলুন।',
          mobileLabel: 'বাংলাদেশি মোবাইল নম্বর',
          gmailLabel: 'জিমেইল ঠিকানা',
          gmailHint: 'এই জিমেইলে ৬ সংখ্যার যাচাইকরণ কোড পাঠানো হবে।',
          catLabel: 'ব্যবসার ধরন নির্বাচন করুন',
          lockNote: 'একজনে ১টি ক্যাটাগরি',
          shopLabel: 'আপনার দোকানের নাম',
          otpLabel: '৬ সংখ্যার জিমেইল কোড',
          otpHint: 'আপনার জিমেইল ইনবক্স দেখুন',
          nextBtn: 'পরবর্তী →',
          backBtn: '← পেছনে',
          sendBtn: '৬ সংখ্যার কোড পাঠান',
          verifyBtn: 'যাচাই করে ডেমো খুলুন',
          resendBtn: 'আবার কোড পাঠান',
          footNote: 'জিমেইল OTP সুরক্ষিত',
          trialLink: '১৫ দিনের ফ্রি ট্রায়াল →',
          stepFmt: function (n) { return 'ধাপ ' + ['০','১','২','৩'][n] + '/৩'; }
        }
      };

      function toLatinDigits(v) {
        return String(v || '').replace(/[০-৯]/g, function (d) { return String('০১২৩৪৫৬৭৮৯'.indexOf(d)); });
      }
      function normalizeBdMobile(raw) {
        var s = toLatinDigits(raw).trim().replace(/[\\s\\-()]/g, '');
        var m = /^\\+?880(1[3-9]\\d{8})$/.exec(s);
        if (m) return '0' + m[1];
        if (/^01[3-9]\\d{8}$/.test(s)) return s;
        if (/^1[3-9]\\d{8}$/.test(s)) return '0' + s;
        return '';
      }
      function selectedCategory() {
        var checked = form.querySelector('input[name="category"]:checked');
        return checked ? checked.value : 'hardware';
      }
      function syncCardStyles() {
        var cur = selectedCategory();
        cards.forEach(function (card) {
          card.classList.toggle('is-selected', card.getAttribute('data-cat-card') === cur);
        });
        shopInput.placeholder = shopPlaceholders[cur] || 'e.g. Rahman Hardware';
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
      function markOtpVerified(verified) {
        otpSlots.classList.toggle('is-verified', Boolean(verified));
        if (verified) otpSlots.dataset.verified = 'true';
        else delete otpSlots.dataset.verified;
      }
      function showStatus(msg, kind) {
        if (!msg) { statusEl.hidden = true; statusEl.textContent = ''; return; }
        statusEl.textContent = msg;
        statusEl.className = 'status ' + (kind === 'ok' ? 'ok' : 'error');
        statusEl.hidden = false;
        if (kind !== 'ok') triggerShake(statusEl);
      }
      function applyStepHeader() {
        var copy = dict[activeLang];
        stepLabel.textContent = copy.stepFmt(currentStep);
        stepLabel.setAttribute('data-step-indicator', String(currentStep));
        titleEl.textContent = copy['s' + currentStep + 'Title'];
        subEl.textContent = currentStep === 3 && gmailInput.value.trim()
          ? (activeLang === 'bn'
              ? gmailInput.value.trim().toLowerCase() + '-এ পাঠানো ৬ সংখ্যার কোড লিখুন।'
              : 'Enter the 6-digit code sent to ' + gmailInput.value.trim().toLowerCase() + '.')
          : copy['s' + currentStep + 'Sub'];
        document.querySelectorAll('[data-step-dot]').forEach(function (dot) {
          var n = Number(dot.getAttribute('data-step-dot'));
          dot.classList.toggle('is-active', n === currentStep);
          dot.classList.toggle('is-done', n < currentStep);
        });
      }
      function goToStep(step) {
        var dir = step < currentStep ? 'backward' : 'forward';
        currentStep = step;
        var activePane = step === 1 ? step1 : step === 2 ? step2 : step3;
        if (activePane) activePane.setAttribute('data-step-dir', dir);
        step1.hidden = step !== 1;
        step2.hidden = step !== 2;
        step3.hidden = step !== 3;
        markOtpVerified(false);
        applyStepHeader();
        if (step === 1) mobileInput.focus();
        else if (step === 2) shopInput.focus();
        else if (step === 3) { syncOtpSlots(); otpInput.focus(); }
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

      function startResendCooldown(seconds) {
        if (resendTimer) clearInterval(resendTimer);
        resendLeft = Math.max(1, Number(seconds) || 60);
        resendBtn.disabled = true;
        resendBtn.textContent = (activeLang === 'bn' ? 'আবার পাঠান (' : 'Resend in ') + resendLeft + 's' + (activeLang === 'bn' ? ')' : '');
        resendTimer = setInterval(function () {
          resendLeft -= 1;
          if (resendLeft <= 0) {
            clearInterval(resendTimer);
            resendTimer = null;
            resendBtn.disabled = false;
            resendBtn.textContent = dict[activeLang].resendBtn;
          } else {
            resendBtn.textContent = (activeLang === 'bn' ? 'আবার পাঠান (' : 'Resend in ') + resendLeft + 's' + (activeLang === 'bn' ? ')' : '');
          }
        }, 1000);
      }

      cards.forEach(function (card) {
        card.addEventListener('click', function () {
          var input = card.querySelector('input[name="category"]');
          if (input) input.checked = true;
          syncCardStyles();
        });
      });

      document.querySelectorAll('[data-lang]').forEach(function (el) {
        el.addEventListener('click', function () {
          activeLang = el.dataset.lang === 'bn' ? 'bn' : 'en';
          var copy = dict[activeLang];
          document.documentElement.lang = activeLang;
          document.querySelectorAll('[data-i18n]').forEach(function (node) {
            var k = node.dataset.i18n;
            if (k && typeof copy[k] === 'string' && !(node === resendBtn && resendLeft > 0)) {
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

      if (siteKey && tsWrap) {
        tsWrap.hidden = false;
        var s = document.createElement('script');
        s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        s.async = true;
        s.defer = true;
        s.onload = function () {
          if (window.turnstile && typeof window.turnstile.render === 'function') {
            tsWidgetId = window.turnstile.render(tsWrap, {
              sitekey: siteKey,
              action: 'demo-otp',
              theme: 'light',
              callback: function (tok) { tsToken = tok || ''; },
              'expired-callback': function () { tsToken = ''; },
              'error-callback': function () { tsToken = ''; }
            });
          }
        };
        document.head.appendChild(s);
      }
      function resetTurnstile() {
        tsToken = '';
        if (tsWidgetId !== null && window.turnstile && typeof window.turnstile.reset === 'function') {
          try { window.turnstile.reset(tsWidgetId); } catch (_) {}
        }
      }

      function validateStep1() {
        var mobile = normalizeBdMobile(mobileInput.value);
        var gmail = gmailInput.value.trim().toLowerCase();
        if (!mobile) {
          showStatus('Enter a valid 11-digit Bangladesh mobile number (e.g. 017XXXXXXXX).', 'error');
          mobileInput.focus();
          return false;
        }
        if (!/^[a-z0-9._%-]{1,64}@gmail\\.com$/.test(gmail) || gmail.indexOf('+') !== -1) {
          showStatus('Enter a valid primary @gmail.com address without "+" aliases.', 'error');
          gmailInput.focus();
          return false;
        }
        showStatus('', '');
        return true;
      }

      nextBtn.addEventListener('click', function () {
        if (!validateStep1()) return;
        syncCardStyles();
        goToStep(2);
      });
      back1Btn.addEventListener('click', function () {
        showStatus('', '');
        goToStep(1);
      });
      back2Btn.addEventListener('click', function () {
        showStatus('', '');
        challengeToken = '';
        otpInput.value = '';
        syncOtpSlots();
        goToStep(2);
      });

      async function sendOtp() {
        if (!validateStep1()) { goToStep(1); return; }
        var shopName = shopInput.value.trim();
        var mobile = normalizeBdMobile(mobileInput.value);
        var gmail = gmailInput.value.trim().toLowerCase();
        var category = selectedCategory();

        if (shopName.length < 2) {
          showStatus('Enter your shop name (at least 2 characters).', 'error');
          shopInput.focus();
          return;
        }
        if (siteKey && !tsToken) {
          showStatus('Complete the security verification challenge first.', 'error');
          return;
        }

        var startedAt = Date.now();
        sendBtn.disabled = true;
        resendBtn.disabled = true;
        setBtnState(sendBtn, 'loading', activeLang === 'bn' ? 'কোড পাঠানো হচ্ছে…' : 'Sending code…');
        showStatus('Sending 6-digit code to ' + gmail + '…', 'ok');

        try {
          var res = await fetch('/demo-auth/otp/send', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              category: category,
              shopName: shopName,
              mobile: mobile,
              gmail: gmail,
              website: hpInput.value || '',
              turnstileToken: tsToken || undefined
            })
          });
          var body = await res.json().catch(function () { return {}; });
          await waitMinBeat(startedAt, 280);
          resetTurnstile();
          if (!res.ok || !body.ok) {
            if (body.lockedCategory) {
              var lockedRadio = form.querySelector('input[name="category"][value="' + body.lockedCategory + '"]');
              if (lockedRadio) { lockedRadio.checked = true; syncCardStyles(); }
            }
            var retryAfter = Number(res.headers.get('Retry-After') || 0);
            if (res.status === 429 && retryAfter > 0 && currentStep === 3) startResendCooldown(retryAfter);
            else resendBtn.disabled = false;
            showStatus(body.message || 'Could not send verification code. Please check your details.', 'error');
            return;
          }
          challengeToken = body.challengeToken;
          setBtnState(sendBtn, 'success', activeLang === 'bn' ? 'কোড পাঠানো হয়েছে ✓' : 'Code sent ✓');
          await sleep(prefersReducedMotion() ? 0 : 280);
          setBtnState(sendBtn, 'idle', dict[activeLang].sendBtn);
          otpInput.value = '';
          goToStep(3);
          showStatus('6-digit code sent to ' + gmail + '.', 'ok');
          startResendCooldown(60);
        } catch (_) {
          await waitMinBeat(startedAt, 280);
          resendBtn.disabled = false;
          showStatus('Network error. Please try again.', 'error');
        } finally {
          sendBtn.disabled = false;
          if (!sendBtn.classList.contains('is-success')) {
            setBtnState(sendBtn, 'idle', dict[activeLang].sendBtn);
          }
        }
      }

      async function verifyOtp() {
        var code = toLatinDigits(otpInput.value).replace(/\\D/g, '').trim();
        if (!/^[0-9]{6}$/.test(code)) {
          triggerShake(otpSlots);
          showStatus('Enter the 6-digit code sent to your Gmail.', 'error');
          otpInput.focus();
          return;
        }
        var startedAt = Date.now();
        verifyBtn.disabled = true;
        setBtnState(verifyBtn, 'loading', activeLang === 'bn' ? 'যাচাই হচ্ছে…' : 'Verifying…');
        showStatus('Verifying code and opening your demo shop…', 'ok');
        try {
          var res = await fetch('/demo-auth/otp/verify', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              challengeToken: challengeToken,
              otpCode: code,
              gmail: gmailInput.value.trim().toLowerCase(),
              mobile: normalizeBdMobile(mobileInput.value)
            })
          });
          var body = await res.json().catch(function () { return {}; });
          await waitMinBeat(startedAt, 280);
          if (!res.ok || !body.ok) {
            triggerShake(otpSlots);
            showStatus(body.message || 'Verification failed. Check your 6-digit code.', 'error');
            return;
          }
          markOtpVerified(true);
          setBtnState(verifyBtn, 'success', activeLang === 'bn' ? 'যাচাই সফল ✓' : 'Verified ✓');
          showStatus('Verified! Loading your interactive demo shop…', 'ok');
          await sleep(prefersReducedMotion() ? 0 : 280);
          var card = document.querySelector('main');
          if (card && !prefersReducedMotion()) {
            card.classList.add('is-exiting');
            await sleep(180);
          }
          window.location.replace('/#/app/dashboard');
          window.location.reload();
        } catch (_) {
          await waitMinBeat(startedAt, 280);
          showStatus('Network error while verifying. Please try again.', 'error');
        } finally {
          verifyBtn.disabled = false;
          if (!verifyBtn.classList.contains('is-success')) {
            setBtnState(verifyBtn, 'idle', dict[activeLang].verifyBtn);
          }
        }
      }

      form.addEventListener('submit', function (event) {
        event.preventDefault();
        if (currentStep === 1) {
          if (validateStep1()) { syncCardStyles(); goToStep(2); }
        } else if (currentStep === 2) {
          void sendOtp();
        } else {
          void verifyOtp();
        }
      });

      resendBtn.addEventListener('click', function () {
        if (resendLeft > 0) return;
        void sendOtp();
      });

      syncCardStyles();
    })();
  </script>
</body>
</html>`;
}
