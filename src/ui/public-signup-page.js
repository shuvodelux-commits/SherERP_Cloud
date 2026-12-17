/**
 * Public Business Signup HTML Page (served at GET /signup when flag-ON).
 *
 * Wave 16 HisabIQ Brand Guide + Bangladesh-First Standard Registration UI:
 * - Split Brand + Form Card matching `frontend/owner-auth/index.html`
 * - Clean 1-step registration: Business Name, Category, +880 Mobile (Bangla digits
 *   accepted), Owner Gmail, then inline 6-digit Gmail OTP verification step
 * - Optional Demo-to-Trial prefill (`?type=`, `?trial=`, `?source=`) forwarded into
 *   the signup payload + secondary "Try Live Demo" link
 * - Built-in EN / বাংলা switcher (session memory only, zero localStorage)
 * - Origin-agnostic (same-origin /api/owner/signup), zero hardcoded domains
 */
import { BD_BUSINESS_CATEGORIES } from '../auth/platform-signup-requests.js';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const BUSINESS_TYPE_QUERY_ALIASES = Object.freeze({
  hardware: 'Hardware & Sanitary',
  sanitary: 'Hardware & Sanitary',
  tiles: 'Tiles & Ceramics',
  ceramics: 'Tiles & Ceramics',
  electronics: 'Electronics & Mobile',
  mobile: 'Electronics & Mobile',
  grocery: 'Grocery & General Store',
  mudir: 'Grocery & General Store',
  pharmacy: 'Pharmacy & Medical',
  medicine: 'Pharmacy & Medical',
  medical: 'Pharmacy & Medical',
  clothing: 'Clothing & Fabrics',
  fabrics: 'Clothing & Fabrics',
  garments: 'Clothing & Fabrics',
  sweets: 'Sweets & Bakery',
  bakery: 'Sweets & Bakery',
  misti: 'Sweets & Bakery',
  furniture: 'Furniture & Wood / CNC',
  wood: 'Furniture & Wood / CNC',
  cnc: 'Furniture & Wood / CNC',
  autoparts: 'Auto Parts & Garage',
  garage: 'Auto Parts & Garage',
  stationery: 'Stationery & Books',
  books: 'Stationery & Books',
  cosmetics: 'Cosmetics & Beauty',
  beauty: 'Cosmetics & Beauty',
  wholesale: 'Wholesale & Distribution',
  distribution: 'Wholesale & Distribution',
  agro: 'Poultry, Feed & Agro',
  poultry: 'Poultry, Feed & Agro',
  feed: 'Poultry, Feed & Agro',
  restaurant: 'Restaurant & Cafe',
  cafe: 'Restaurant & Cafe',
  other: 'Other Retail / Trade',
});

export function parseSignupPrefillParams(searchParams, categories = BD_BUSINESS_CATEGORIES) {
  if (!searchParams) return { businessCategory: '', trialDays: null, source: '' };
  const getParam = (key) => {
    if (typeof searchParams.get === 'function') return searchParams.get(key) ?? '';
    return typeof searchParams[key] === 'string' ? searchParams[key] : '';
  };

  const rawType = String(getParam('type') || getParam('category') || '').trim();
  let businessCategory = '';
  if (rawType) {
    const exact = categories.find(c => c.toLowerCase() === rawType.toLowerCase());
    if (exact) {
      businessCategory = exact;
    } else {
      const normalizedKey = rawType.toLowerCase().replace(/[^a-z0-9]/g, '');
      const aliased = BUSINESS_TYPE_QUERY_ALIASES[normalizedKey];
      if (aliased && categories.includes(aliased)) {
        businessCategory = aliased;
      } else {
        const partial = categories.find(c => c.toLowerCase().includes(rawType.toLowerCase()));
        if (partial) businessCategory = partial;
      }
    }
  }

  const rawTrial = String(getParam('trial') || '').trim();
  const parsedTrial = /^\d{1,2}$/.test(rawTrial) ? Number(rawTrial) : NaN;
  const trialDays = Number.isInteger(parsedTrial) && parsedTrial >= 1 && parsedTrial <= 90
    ? parsedTrial
    : null;

  const rawSource = String(getParam('source') || '').trim().toLowerCase();
  const source = /^[a-z0-9_-]{1,40}$/.test(rawSource) ? rawSource : '';

  return { businessCategory, trialDays, source };
}

function renderSignupPrefillBanner({ businessCategory, trialDays, source }) {
  if (!businessCategory && !trialDays && !source) return '';
  const parts = [];
  if (trialDays) {
    parts.push(`${trialDays}-Day Free Trial`);
  }
  if (businessCategory) {
    parts.push(`Preset: ${businessCategory}`);
  }
  if (source === 'interactive-demo') {
    parts.push('Continued from Interactive Demo');
  }
  if (!parts.length) return '';
  return `<div id="prefill-banner" class="prefill-banner" role="status">${escapeHtml(parts.join(' · '))}</div>`;
}

export function renderPublicSignupHtml({
  categories = BD_BUSINESS_CATEGORIES,
  turnstileSiteKey = '',
  prefill = null,
} = {}) {
  const safeSiteKey = typeof turnstileSiteKey === 'string' ? turnstileSiteKey.trim() : '';
  const pre = parseSignupPrefillParams(prefill, categories);
  const prefillBanner = renderSignupPrefillBanner(pre);
  const optionsHtml = categories
    .map(cat => {
      const selected = pre.businessCategory && pre.businessCategory === cat ? ' selected' : '';
      return `<option value="${escapeHtml(cat)}"${selected}>${escapeHtml(cat)}</option>`;
    })
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Create Business Account — HisabIQ</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #f8fafb;
      --surface: #ffffff;
      --surface-subtle: #f4f6f8;
      --ink: #0b1a2c;
      --ink-700: #29384a;
      --ink-500: #5c6c7d;
      --border: #dfe5eb;
      --border-strong: #c8d2dc;
      --primary: #0d7c74;
      --primary-hover: #0a635c;
      --primary-soft: #eef8f7;
      --danger: #b91c1c;
      --danger-bg: #fef2f2;
      --danger-border: #fecaca;
      --ok-bg: #ecfdf5;
      --ok-border: #a7f3d0;
      --ok-ink: #065f46;
      --radius-card: 12px;
      --radius-control: 8px;
      --shadow-card: 0 12px 32px -8px rgba(11, 26, 44, 0.14);
      --brand-bg-start: #0b1a2c;
      --brand-bg-end: #0d4a4c;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 20px 16px;
      font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Hind Siliguri", sans-serif;
      color: var(--ink);
      background:
        radial-gradient(circle at 12% 10%, rgba(13, 124, 116, 0.08), transparent 40%),
        radial-gradient(circle at 88% 90%, rgba(11, 26, 44, 0.06), transparent 44%),
        var(--bg);
    }
    .auth-shell {
      width: 100%;
      max-width: 880px;
      display: grid;
      grid-template-columns: 320px minmax(0, 1fr);
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius-card);
      box-shadow: var(--shadow-card);
      overflow: hidden;
    }
    .auth-brand {
      position: relative;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      padding: 32px 26px;
      color: #ffffff;
      background: linear-gradient(155deg, var(--brand-bg-start) 0%, #102a42 54%, var(--brand-bg-end) 100%);
    }
    .brand-lockup { display: flex; align-items: center; gap: 11px; }
    .brand-mark { width: 34px; height: 34px; flex: 0 0 34px; display: block; }
    .brand-wordmark {
      font-size: 21px;
      font-weight: 700;
      letter-spacing: -0.025em;
      line-height: 1;
      color: #ffffff;
    }
    .brand-wordmark .iq { color: #5eead4; }
    .brand-copy { margin-top: 28px; }
    .brand-tagline-bn {
      margin: 0;
      font-size: 20px;
      font-weight: 700;
      line-height: 1.35;
      color: #ffffff;
    }
    .brand-desc {
      margin: 10px 0 0;
      font-size: 13px;
      line-height: 1.55;
      color: rgba(255, 255, 255, 0.78);
    }
    .brand-footer {
      margin-top: 28px;
      padding-top: 14px;
      border-top: 1px solid rgba(255, 255, 255, 0.14);
      font-size: 12px;
      color: rgba(255, 255, 255, 0.65);
    }
    .auth-ledger {
      padding: 24px 32px 28px;
      display: flex;
      flex-direction: column;
      justify-content: center;
      min-width: 0;
    }
    .ledger-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 14px;
    }
    .mode-tabs {
      display: inline-flex;
      padding: 3px;
      background: var(--surface-subtle);
      border: 1px solid var(--border);
      border-radius: 9px;
      gap: 2px;
    }
    .mode-tab {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 30px;
      padding: 0 12px;
      border-radius: 7px;
      font: 600 12.5px/1 inherit;
      color: var(--ink-500);
      text-decoration: none;
    }
    .mode-tab:hover { color: var(--ink); }
    .mode-tab.active {
      background: var(--surface);
      color: var(--ink);
      box-shadow: 0 1px 2px rgba(11, 26, 44, 0.08);
    }
    .lang-switch {
      display: inline-flex;
      padding: 2px;
      border: 1px solid var(--border);
      border-radius: 7px;
      background: var(--surface-subtle);
    }
    .lang-btn {
      width: auto;
      min-height: 26px;
      margin: 0;
      padding: 0 9px;
      border: 0;
      border-radius: 5px;
      background: transparent;
      color: var(--ink-500);
      font: 600 11.5px/1 inherit;
      cursor: pointer;
    }
    .lang-btn.active {
      background: var(--surface);
      color: var(--ink);
      box-shadow: 0 1px 2px rgba(11, 26, 44, 0.08);
    }
    h1 {
      margin: 0 0 4px;
      font-size: 20px;
      font-weight: 700;
      letter-spacing: -0.02em;
      color: var(--ink);
    }
    .sub {
      margin: 0 0 16px;
      font-size: 13px;
      color: var(--ink-500);
    }
    .field { margin-bottom: 12px; }
    label {
      display: block;
      font-size: 12.5px;
      font-weight: 600;
      margin: 0 0 5px;
      color: var(--ink-700);
    }
    input, select {
      width: 100%;
      min-height: 40px;
      padding: 8px 12px;
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-control);
      background: var(--surface);
      color: var(--ink);
      font: 14px/1.4 inherit;
      transition: border-color 140ms ease, box-shadow 140ms ease;
    }
    input:focus, select:focus {
      outline: none;
      border-color: var(--primary);
      box-shadow: 0 0 0 3px rgba(13, 124, 116, 0.14);
    }
    .bd-phone-field {
      display: flex;
      align-items: stretch;
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-control);
      background: var(--surface);
      overflow: hidden;
    }
    .bd-phone-field:focus-within {
      border-color: var(--primary);
      box-shadow: 0 0 0 3px rgba(13, 124, 116, 0.14);
    }
    .bd-phone-prefix {
      display: inline-flex;
      align-items: center;
      padding: 0 11px;
      background: var(--surface-subtle);
      border-right: 1px solid var(--border);
      color: var(--ink-700);
      font-weight: 600;
      font-size: 13px;
      user-select: none;
    }
    .bd-phone-field input {
      border: 0;
      border-radius: 0;
      box-shadow: none;
      min-height: 38px;
    }
    .bd-phone-field input:focus { border: 0; box-shadow: none; }
    .pin-otp-wrap { position: relative; width: 100%; }
    .pin-otp-slots {
      display: grid;
      grid-template-columns: repeat(6, minmax(0, 1fr));
      gap: 7px;
      pointer-events: none;
    }
    .pin-slot {
      height: 44px;
      border: 1.5px solid var(--border-strong);
      border-radius: 8px;
      background: var(--surface);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 18px;
      font-weight: 700;
      color: var(--ink);
    }
    .pin-slot.filled { border-color: var(--primary); background: var(--primary-soft); }
    .pin-slot.active { border-color: var(--primary); box-shadow: 0 0 0 3px rgba(13, 124, 116, 0.16); }
    .pin-real-input {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      opacity: 0;
      color: transparent;
      background: transparent;
      border: 0;
      cursor: text;
      caret-color: transparent;
      font-size: 16px;
    }
    .pin-real-input::placeholder { color:transparent; }
    .otp-box {
      margin: 12px 0;
      padding: 12px;
      border: 1px solid var(--border);
      border-radius: 9px;
      background: var(--surface-subtle);
    }
    .otp-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 8px;
    }
    .otp-note { margin: 0; font-size: 12.5px; color: var(--ink-700); }
    .resend-btn {
      width: auto;
      min-height: 28px;
      margin: 0;
      padding: 0 8px;
      border: 0;
      background: transparent;
      color: var(--primary);
      font: 600 12px/1 inherit;
      cursor: pointer;
    }
    .resend-btn:hover { text-decoration: underline; }
    .btn {
      width: 100%;
      min-height: 42px;
      margin-top: 6px;
      padding: 10px 14px;
      border: 1px solid var(--primary);
      border-radius: var(--radius-control);
      background: var(--primary);
      color: #ffffff;
      font: 600 14px/1.2 inherit;
      cursor: pointer;
      transition: background-color 150ms ease;
    }
    .btn:hover:not(:disabled) { background: var(--primary-hover); border-color: var(--primary-hover); }
    .btn:disabled { opacity: 0.65; cursor: wait; }
    .msg {
      margin-top: 12px;
      padding: 10px 12px;
      border-radius: var(--radius-control);
      font-size: 13px;
      line-height: 1.45;
    }
    .msg.err { background: var(--danger-bg); color: var(--danger); border: 1px solid var(--danger-border); }
    .msg.ok { background: var(--ok-bg); color: var(--ok-ink); border: 1px solid var(--ok-border); }
    .prefill-banner {
      margin: 0 0 12px;
      padding: 8px 12px;
      border-radius: var(--radius-control);
      background: var(--primary-soft);
      border: 1px solid rgba(13, 124, 116, 0.25);
      color: var(--primary-hover);
      font-size: 12.5px;
      font-weight: 600;
      line-height: 1.4;
    }
    .footer-link {
      margin-top: 14px;
      padding-top: 12px;
      border-top: 1px solid var(--border);
      text-align: center;
      font-size: 13px;
      color: var(--ink-500);
    }
    .footer-link a { color: var(--primary); font-weight: 600; text-decoration: none; }
    .footer-link a:hover { text-decoration: underline; }
    .demo-row {
      margin-top: 10px;
      text-align: center;
    }
    .demo-link {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 6px 12px;
      border-radius: 999px;
      border: 1px solid rgba(13, 124, 116, 0.28);
      background: var(--primary-soft);
      color: var(--primary-hover);
      font-size: 12.5px;
      font-weight: 600;
      text-decoration: none;
      transition: background-color 150ms ease, border-color 150ms ease;
    }
    .demo-link:hover {
      background: #dcf5f2;
      border-color: var(--primary);
      text-decoration: none;
    }
    .hp-trap { position: absolute; left: -9999px; width: 1px; height: 1px; overflow: hidden; opacity: 0; pointer-events: none; }
    .turnstile-slot { margin: 8px 0 4px; min-height: 0; }
    [hidden] { display: none !important; }
    @media (max-width: 760px) {
      .auth-shell { grid-template-columns: 1fr; max-width: 440px; }
      .auth-brand { padding: 20px 22px; }
      .brand-copy { margin-top: 12px; }
      .brand-tagline-bn { font-size: 17px; }
      .brand-desc, .brand-footer { display: none; }
      .auth-ledger { padding: 22px 20px 24px; }
    }
  </style>
  ${safeSiteKey ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ''}
</head>
<body>
  <div class="auth-shell">
    <aside class="auth-brand" aria-label="HisabIQ Brand">
      <div>
        <div class="brand-lockup">
          <svg class="brand-mark" viewBox="0 0 32 32" fill="none" aria-hidden="true">
            <rect width="32" height="32" rx="8" fill="#0D7C74"/>
            <path d="M9 8v16M23 8v16M9 16h14" stroke="#ffffff" stroke-width="2.5" stroke-linecap="round"/>
            <circle cx="23" cy="24" r="2.6" fill="#5eead4"/>
          </svg>
          <span class="brand-wordmark">Hisab<span class="iq">IQ</span></span>
        </div>
        <div class="brand-copy">
          <p class="brand-tagline-bn" lang="bn">সহজ হিসাব, সমৃদ্ধ ব্যবসা</p>
          <p class="brand-desc" data-i18n="brandDesc">Sales, stock, dues and cash — in one calm place.</p>
        </div>
      </div>
      <div class="brand-footer">HisabIQ</div>
    </aside>

    <main class="auth-ledger">
      <div class="ledger-top">
        <div class="mode-tabs" role="navigation" aria-label="Authentication mode">
          <a class="mode-tab" href="/" data-i18n="tabSignIn">Sign in</a>
          <a class="mode-tab active" href="/signup" aria-current="page" data-i18n="tabRegister">Register</a>
        </div>
        <div class="lang-switch" role="group" aria-label="Language">
          <button type="button" class="lang-btn active" data-lang="en">EN</button>
          <button type="button" class="lang-btn" data-lang="bn">বাংলা</button>
        </div>
      </div>

      <h1 data-i18n="title">Create business account</h1>
      <p class="sub" data-i18n="subtitle">Submit your details to register your shop. Check your Gmail for administrator approval.</p>
      ${prefillBanner}

      <form id="signup-form" novalidate data-trial-days="${pre.trialDays ? String(pre.trialDays) : ''}" data-signup-source="${escapeHtml(pre.source)}">
        <div class="hp-trap" aria-hidden="true">
          <label for="signup-website">Website</label>
          <input id="signup-website" name="website" type="text" tabindex="-1" autocomplete="off">
        </div>
        <div class="field">
          <label for="signup-business" data-i18n="businessLabel">Business name</label>
          <input id="signup-business" name="businessName" type="text" required minlength="2" maxlength="120" autocomplete="organization" placeholder="e.g. Dhaka Sanitary &amp; Hardware">
        </div>
        <div class="field">
          <label for="signup-category" data-i18n="categoryLabel">Business type</label>
          <select id="signup-category" name="businessCategory" required>
            <option value="" data-i18n="selectCategory">Select category…</option>
            ${optionsHtml}
          </select>
        </div>
        <div class="field">
          <label for="signup-mobile" data-i18n="mobileLabel">Mobile</label>
          <div class="bd-phone-field">
            <span class="bd-phone-prefix" aria-hidden="true">+880</span>
            <input id="signup-mobile" name="mobile" type="tel" required maxlength="24" autocomplete="tel" placeholder="017XX-XXXXXX">
          </div>
        </div>
        <div class="field">
          <label for="signup-gmail" data-i18n="gmailLabel">Owner Gmail</label>
          <input id="signup-gmail" name="gmail" type="email" required maxlength="74" autocomplete="email" placeholder="owner@gmail.com">
        </div>

        <div id="signup-otp-wrap" class="otp-box" hidden>
          <div class="otp-row">
            <p id="signup-otp-note" class="otp-note" data-i18n="otpPrompt">Enter the 6-digit code sent to your Gmail.</p>
            <button type="button" id="signup-resend-btn" class="resend-btn" data-i18n="resendBtn">Resend</button>
          </div>
          <div class="pin-otp-wrap">
            <div class="pin-otp-slots" id="signup-otp-slots" aria-hidden="true">
              <span class="pin-slot"></span><span class="pin-slot"></span><span class="pin-slot"></span>
              <span class="pin-slot"></span><span class="pin-slot"></span><span class="pin-slot"></span>
            </div>
            <input id="signup-otp-code" class="pin-real-input" type="text" inputmode="numeric" maxlength="6" autocomplete="one-time-code" aria-label="6-digit Gmail verification code">
          </div>
        </div>

        ${safeSiteKey ? `<div id="signup-turnstile-wrap" class="turnstile-slot"><div class="cf-turnstile" data-sitekey="${escapeHtml(safeSiteKey)}" data-theme="light"></div></div>` : ''}
        <button id="signup-submit" class="btn" type="submit" data-i18n="submitBtn">Create account</button>
      </form>

      <div id="signup-error" class="msg err" role="alert" hidden></div>
      <div id="signup-success" class="msg ok" role="status" hidden></div>
      <div class="footer-link">
        <span data-i18n="haveAccount">Already have an account?</span> <a href="/" data-i18n="signInLink">Sign in</a>
        <div class="demo-row">
          <a id="try-live-demo" class="demo-link" href="https://demo.myhisabiq.com" target="_blank" rel="noopener noreferrer" data-i18n="tryDemo">Try Live Demo (No sign-up needed) →</a>
        </div>
      </div>
    </main>
  </div>
  <script>
    (function () {
      var form = document.getElementById('signup-form');
      var submitBtn = document.getElementById('signup-submit');
      var errEl = document.getElementById('signup-error');
      var okEl = document.getElementById('signup-success');
      var otpWrap = document.getElementById('signup-otp-wrap');
      var otpInput = document.getElementById('signup-otp-code');
      var otpNote = document.getElementById('signup-otp-note');
      var resendBtn = document.getElementById('signup-resend-btn');
      var otpChallengeToken = '';
      var activeLang = 'en';

      var dict = {
        en: {
          brandDesc: 'Sales, stock, dues and cash — in one calm place.',
          tabSignIn: 'Sign in',
          tabRegister: 'Register',
          title: 'Create business account',
          subtitle: 'Submit your details to register your shop. Check your Gmail for administrator approval.',
          businessLabel: 'Business name',
          categoryLabel: 'Business type',
          selectCategory: 'Select category…',
          mobileLabel: 'Mobile',
          gmailLabel: 'Owner Gmail',
          otpPrompt: 'Enter the 6-digit code sent to your Gmail.',
          resendBtn: 'Resend',
          submitBtn: 'Create account',
          verifyBtn: 'Verify & submit',
          haveAccount: 'Already have an account?',
          signInLink: 'Sign in',
          tryDemo: 'Try Live Demo (No sign-up needed) →'
        },
        bn: {
          brandDesc: 'বিক্রি, স্টক, বাকি ও নগদ — সব এক জায়গায়।',
          tabSignIn: 'সাইন ইন',
          tabRegister: 'রেজিস্ট্রেশন',
          title: 'ব্যবসার অ্যাকাউন্ট খুলুন',
          subtitle: 'দোকান নিবন্ধনের জন্য তথ্য দিন। অ্যাডমিন অনুমোদনের জন্য জিমেইল দেখুন।',
          businessLabel: 'দোকান বা ব্যবসার নাম',
          categoryLabel: 'ব্যবসার ধরন',
          selectCategory: 'ক্যাটাগরি বাছুন…',
          mobileLabel: 'মোবাইল নম্বর',
          gmailLabel: 'মালিকের জিমেইল',
          otpPrompt: 'আপনার জিমেইলে পাঠানো ৬ সংখ্যার কোড দিন।',
          resendBtn: 'আবার পাঠান',
          submitBtn: 'অ্যাকাউন্ট খুলুন',
          verifyBtn: 'যাচাই করে জমা দিন',
          haveAccount: 'আগেই অ্যাকাউন্ট আছে?',
          signInLink: 'সাইন ইন',
          tryDemo: 'লাইভ ডেমো চালিয়ে দেখুন (সাইন-আপ ছাড়াই) →'
        }
      };

      function toLatinDigits(raw) {
        return String(raw || '').replace(/[০-৯]/g, function (d) { return String('০১২৩৪৫৬৭৮৯'.indexOf(d)); });
      }
      function normalizeBdMobile(raw) {
        var cleaned = toLatinDigits(raw).trim().replace(/[\\s-]/g, '');
        if (/^\\+?8801[3-9]\\d{8}$/.test(cleaned)) return cleaned.replace(/^\\+?880/, '0');
        if (/^1[3-9]\\d{8}$/.test(cleaned)) return '0' + cleaned;
        return cleaned;
      }
      function syncOtpSlots() {
        var slots = document.getElementById('signup-otp-slots');
        if (!slots || !otpInput) return;
        var val = toLatinDigits(otpInput.value).replace(/\\D/g, '').slice(0, 6);
        if (otpInput.value !== val) otpInput.value = val;
        var focused = document.activeElement === otpInput;
        var children = slots.children;
        for (var i = 0; i < children.length; i++) {
          children[i].textContent = i < val.length ? val[i] : '';
          children[i].classList.toggle('filled', i < val.length);
          children[i].classList.toggle('active', focused && (i === val.length || (val.length === 6 && i === 5)));
        }
      }
      if (otpInput) {
        otpInput.addEventListener('input', syncOtpSlots);
        otpInput.addEventListener('focus', syncOtpSlots);
        otpInput.addEventListener('blur', syncOtpSlots);
      }

      function applyLang(lang) {
        activeLang = lang === 'bn' ? 'bn' : 'en';
        var copy = dict[activeLang];
        document.querySelectorAll('[data-i18n]').forEach(function (el) {
          var key = el.getAttribute('data-i18n');
          if (copy[key]) el.textContent = copy[key];
        });
        if (otpChallengeToken) submitBtn.textContent = copy.verifyBtn;
        document.querySelectorAll('[data-lang]').forEach(function (btn) {
          btn.classList.toggle('active', btn.getAttribute('data-lang') === activeLang);
        });
      }
      document.querySelectorAll('[data-lang]').forEach(function (btn) {
        btn.addEventListener('click', function () { applyLang(btn.getAttribute('data-lang')); });
      });

      function showError(msg) {
        errEl.textContent = msg;
        errEl.hidden = !msg;
        if (msg) okEl.hidden = true;
      }
      function showSuccess(msg) {
        okEl.textContent = msg;
        okEl.hidden = !msg;
        if (msg) errEl.hidden = true;
      }

      function readTurnstileToken() {
        var el = form.querySelector('input[name="cf-turnstile-response"]');
        return el ? String(el.value || '').trim() : '';
      }

      function readHoneypot() {
        var el = document.getElementById('signup-website');
        return el ? String(el.value || '') : '';
      }

      function resetTurnstile() {
        try { if (window.turnstile && typeof window.turnstile.reset === 'function') window.turnstile.reset(); } catch (_) {}
      }

      async function requestOtp(payload) {
        var res = await fetch('/api/owner/signup/otp/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            gmail: payload.gmail,
            mobile: payload.mobile,
            businessName: payload.businessName,
            turnstileToken: readTurnstileToken(),
            website: readHoneypot()
          }),
          credentials: 'same-origin',
          cache: 'no-store'
        });
        var data = await res.json().catch(function () { return {}; });
        return { ok: res.ok, status: res.status, data: data };
      }

      async function submitFinal(payload) {
        var body = Object.assign({}, payload, {
          turnstileToken: readTurnstileToken(),
          website: readHoneypot()
        });
        if (otpChallengeToken) {
          body.otpChallengeToken = otpChallengeToken;
          body.otpCode = toLatinDigits(otpInput.value).replace(/\\D/g, '');
        }
        var res = await fetch('/api/owner/signup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(body),
          credentials: 'same-origin',
          cache: 'no-store'
        });
        var data = await res.json().catch(function () { return {}; });
        return { ok: res.ok, data: data };
      }

      resendBtn.addEventListener('click', async function () {
        showError('');
        var gmail = document.getElementById('signup-gmail').value.trim();
        var mobile = normalizeBdMobile(document.getElementById('signup-mobile').value);
        var businessName = document.getElementById('signup-business').value.trim();
        if (!/@gmail\\.com$/i.test(gmail)) return showError('Enter a valid @gmail.com address.');
        resendBtn.disabled = true;
        try {
          var out = await requestOtp({ gmail: gmail, mobile: mobile, businessName: businessName });
          if (out.ok && out.data && out.data.data && out.data.data.challengeToken) {
            otpChallengeToken = out.data.data.challengeToken;
            otpInput.value = '';
            syncOtpSlots();
            otpNote.textContent = 'New 6-digit code sent to ' + gmail;
          } else {
            showError((out.data && out.data.message) || 'Could not resend code.');
          }
        } catch (_) {
          showError('Network error. Try again.');
        } finally {
          resendBtn.disabled = false;
        }
      });

      form.addEventListener('submit', async function (ev) {
        ev.preventDefault();
        showError('');
        var payload = {
          businessName: document.getElementById('signup-business').value.trim(),
          businessCategory: document.getElementById('signup-category').value,
          mobile: normalizeBdMobile(document.getElementById('signup-mobile').value),
          gmail: document.getElementById('signup-gmail').value.trim()
        };
        var trialAttr = Number(form.getAttribute('data-trial-days') || 0);
        if (Number.isInteger(trialAttr) && trialAttr >= 1 && trialAttr <= 90) {
          payload.trialDays = trialAttr;
        }
        var srcAttr = (form.getAttribute('data-signup-source') || '').trim().toLowerCase();
        if (srcAttr) {
          payload.source = srcAttr;
        }
        if (payload.businessName.length < 2) return showError('Enter your business name.');
        if (!payload.businessCategory) return showError('Select a business category.');
        if (!/^01[3-9]\\d{8}$/.test(payload.mobile)) return showError('Enter a valid Bangladesh mobile number (01XXXXXXXXX).');
        if (!/@gmail\\.com$/i.test(payload.gmail)) return showError('Enter a valid @gmail.com address.');

        submitBtn.disabled = true;
        try {
          if (!otpChallengeToken) {
            submitBtn.textContent = activeLang === 'bn' ? 'কোড পাঠানো হচ্ছে…' : 'Sending code…';
            var otpRes = await requestOtp(payload);
            if (otpRes.ok && otpRes.data && otpRes.data.data && otpRes.data.data.challengeToken) {
              otpChallengeToken = otpRes.data.data.challengeToken;
              otpWrap.hidden = false;
              otpNote.textContent = (activeLang === 'bn' ? '৬ সংখ্যার কোড পাঠানো হয়েছে: ' : '6-digit code sent to ') + payload.gmail;
              submitBtn.textContent = dict[activeLang].verifyBtn;
              otpInput.focus();
              return;
            }
            if (otpRes.data && otpRes.data.otpProviderDisabled) {
              // Email OTP disabled in this environment — submit directly
              var direct = await submitFinal(payload);
              if (!direct.ok) {
                resetTurnstile();
                showError((direct.data && direct.data.message) || 'Could not submit application.');
              } else {
                form.reset();
                showSuccess((direct.data && direct.data.message) || 'Application submitted. Check your Gmail for administrator approval.');
              }
              return;
            }
            resetTurnstile();
            showError((otpRes.data && otpRes.data.message) || 'Could not send verification code.');
            return;
          }

          var code = toLatinDigits(otpInput.value).replace(/\\D/g, '');
          if (code.length !== 6) return showError('Enter the 6-digit code sent to your Gmail.');
          submitBtn.textContent = activeLang === 'bn' ? 'যাচাই হচ্ছে…' : 'Submitting…';
          var done = await submitFinal(payload);
          if (!done.ok) {
            resetTurnstile();
            showError((done.data && done.data.message) || 'Verification failed. Check your 6-digit code.');
          } else {
            otpChallengeToken = '';
            otpWrap.hidden = true;
            form.reset();
            syncOtpSlots();
            showSuccess((done.data && done.data.message) || 'Application submitted. Check your Gmail for administrator approval.');
          }
        } catch (_) {
          showError('Network error. Check your connection and try again.');
        } finally {
          submitBtn.disabled = false;
          submitBtn.textContent = otpChallengeToken ? dict[activeLang].verifyBtn : dict[activeLang].submitBtn;
        }
      });
    })();
  </script>
</body>
</html>`;
}
