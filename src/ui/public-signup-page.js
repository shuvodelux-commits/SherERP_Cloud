/**
 * Public Business Signup HTML renderer (HisabIQ Brand Guide split-card, Bangladesh-first 1-step registration).
 * Collects ONLY Business Name, Bangladeshi Business Category, Owner Gmail, and
 * BD Mobile Number -> submits same-origin POST /api/owner/signup.
 */
import { BD_BUSINESS_CATEGORIES } from '../auth/platform-signup-requests.js';

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderPublicSignupHtml({ categories = BD_BUSINESS_CATEGORIES } = {}) {
  const optionsHtml = categories
    .map(cat => `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`)
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Register — HisabIQ</title>
  <style>
    :root {
      --bg:#f6f8fa; --surface:#ffffff; --subtle:#f1f5f9; --border:#e2e8f0; --input-border:#cbd5e1;
      --ink:#0b1a2c; --muted:#5a6a7e; --primary:#0d7c74; --primary-hover:#0a645d;
      --primary-soft:rgba(13,124,116,.10); --accent-iq:#3dd6b5;
      --danger:#b91c1c; --danger-bg:#fef2f2; --danger-border:#fecaca;
      --ok-bg:#ecfdf5; --ok-line:#a7f3d0; --ok-ink:#065f46;
    }
    * { box-sizing:border-box; }
    [hidden] { display:none !important; }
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
    }
    .auth-brand {
      position:relative; display:flex; flex-direction:column; justify-content:space-between;
      padding:32px; min-height:520px; background:var(--ink); color:#ffffff; overflow:hidden;
    }
    .auth-ledger { position:absolute; inset:0; opacity:.06; pointer-events:none; }
    .auth-ledger span { display:block; height:28px; border-bottom:1px solid #fff; }
    .auth-ledger i { position:absolute; top:0; bottom:0; left:48px; border-left:1px solid #fff; }
    .auth-ledger i:last-child { left:auto; right:96px; }
    .auth-brand-top, .auth-brand-copy { position:relative; z-index:1; }
    .login-brand { display:inline-flex; align-items:center; gap:10px; font-weight:700; font-size:20px; letter-spacing:-.03em; color:#fff; }
    .brand-iq { color:var(--accent-iq); }
    .auth-tagline { margin:0; font-size:25px; font-weight:600; line-height:1.4; color:#fff; }
    .auth-brand-desc { margin:10px 0 0; max-width:30ch; font-size:13.5px; line-height:1.6; color:#b7c2cf; }
    .auth-form-panel { padding:24px 32px 32px; align-self:center; min-width:0; }
    .auth-topbar { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:20px; }
    .auth-mode-tabs {
      display:inline-flex; align-items:center; gap:2px; padding:3px;
      border-radius:8px; border:1px solid var(--border); background:var(--subtle);
    }
    .auth-mode-tab {
      min-height:30px; padding:4px 12px; border:0; border-radius:6px;
      background:transparent; color:var(--muted); font:inherit; font-size:12.5px; font-weight:600;
      text-decoration:none; display:inline-flex; align-items:center; white-space:nowrap;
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
    .sub { margin:0 0 16px; font-size:13px; color:var(--muted); line-height:1.5; }
    .field { margin-bottom:12px; }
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
    button[type="submit"] {
      width:100%; min-height:42px; margin-top:6px; border:1px solid var(--primary); border-radius:8px;
      background:var(--primary); color:#fff; font:inherit; font-size:14px; font-weight:600; cursor:pointer;
      transition:background-color 150ms ease;
    }
    button[type="submit"]:hover:not(:disabled) { background:var(--primary-hover); }
    button[type="submit"]:disabled { opacity:.65; cursor:wait; }
    .error { margin:12px 0 0; padding:10px 12px; border-radius:8px; background:var(--danger-bg); border:1px solid var(--danger-border); color:var(--danger); font-size:13px; }
    .success-box { padding:16px; border-radius:10px; background:var(--ok-bg); border:1px solid var(--ok-line); color:var(--ok-ink); }
    .success-box h2 { margin:0 0 6px; font-size:18px; }
    .success-box p { margin:4px 0; font-size:13.5px; line-height:1.5; }
    .meta { margin-top:10px; padding-top:10px; border-top:1px solid var(--ok-line); font-size:13px; overflow-wrap:anywhere; }
    .footer-link { display:block; text-align:center; margin-top:14px; font-size:13px; color:var(--primary); text-decoration:none; font-weight:500; }
    .footer-link:hover { text-decoration:underline; }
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
          <h1 data-i18n="heading">Create account</h1>
          <p class="sub" data-i18n="sub">Approval link will be sent to your Gmail.</p>
          <form id="signup-form" novalidate>
            <div class="field">
              <label for="signup-business" data-i18n="bizLabel">Business Name</label>
              <input id="signup-business" name="businessName" type="text" required minlength="2" maxlength="120" autocomplete="organization" placeholder="e.g. Hossain Hardware">
            </div>

            <div class="field">
              <label for="signup-mobile" data-i18n="mobileLabel">Mobile</label>
              <div class="bd-phone-field">
                <span class="bd-phone-prefix" aria-hidden="true">+880</span>
                <input id="signup-mobile" name="mobile" type="tel" required maxlength="24" autocomplete="tel" placeholder="017XX-XXXXXX">
              </div>
            </div>

            <div class="field">
              <label for="signup-category" data-i18n="catLabel">Category</label>
              <select id="signup-category" name="businessCategory" required>
                <option value="" data-i18n="catPlaceholder">Select category</option>
                ${optionsHtml}
              </select>
            </div>

            <div class="field">
              <label for="signup-gmail" data-i18n="gmailLabel">Owner Gmail</label>
              <input id="signup-gmail" name="gmail" type="email" required maxlength="74" autocomplete="email" placeholder="yourshop@gmail.com">
            </div>

            <button id="signup-submit" type="submit" data-i18n="submitBtn">Create Account</button>
          </form>
          <p id="signup-error" class="error" role="alert" hidden></p>
          <a class="footer-link" href="/" data-i18n="haveAccount">Already have an account? Sign in</a>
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
      var btn = document.getElementById('signup-submit');
      var err = document.getElementById('signup-error');
      var view = document.getElementById('signup-view');
      var done = document.getElementById('signup-done');
      var summary = document.getElementById('signup-summary');

      function toLatinDigits(v) {
        return String(v || '').replace(/[০-৯]/g, function (d) { return String('০১২৩৪৫৬৭৮৯'.indexOf(d)); });
      }
      function normalizeBdMobile(v) {
        var c = toLatinDigits(v).trim().replace(/[\\s-]/g, '');
        if (/^\\+?8801[3-9]\\d{8}$/.test(c)) return c.replace(/^\\+?880/, '0');
        if (/^1[3-9]\\d{8}$/.test(c)) return '0' + c;
        return c;
      }

      var dict = {
        en: {
          brandDesc: 'Sales, stock, dues and cash — in one calm place.',
          tabSignIn: 'Sign in', tabRegister: 'Register', heading: 'Create account',
          sub: 'Approval link will be sent to your Gmail.', bizLabel: 'Business Name',
          mobileLabel: 'Mobile', catLabel: 'Category', catPlaceholder: 'Select category',
          gmailLabel: 'Owner Gmail', submitBtn: 'Create Account',
          haveAccount: 'Already have an account? Sign in', doneTitle: 'Application submitted',
          doneBody: 'Check your Gmail for administrator approval.', goSignIn: 'Go to Sign In'
        },
        bn: {
          brandDesc: 'বিক্রি, স্টক, বাকি ও নগদ — সব এক জায়গায়।',
          tabSignIn: 'সাইন ইন', tabRegister: 'রেজিস্ট্রেশন', heading: 'নতুন অ্যাকাউন্ট',
          sub: 'অনুমোদনের লিংক আপনার জিমেইলে পাঠানো হবে।', bizLabel: 'ব্যবসার নাম',
          mobileLabel: 'মোবাইল নম্বর', catLabel: 'ব্যবসার ধরন', catPlaceholder: 'ধরন নির্বাচন করুন',
          gmailLabel: 'মালিকের জিমেইল', submitBtn: 'অ্যাকাউন্ট খুলুন',
          haveAccount: 'আগেই অ্যাকাউন্ট আছে? সাইন ইন করুন', doneTitle: 'আবেদন জমা হয়েছে',
          doneBody: 'অনুমোদনের জন্য আপনার জিমেইল চেক করুন।', goSignIn: 'সাইন ইনে যান'
        }
      };
      var activeLang = 'en';
      document.querySelectorAll('[data-lang]').forEach(function (el) {
        el.addEventListener('click', function () {
          activeLang = el.dataset.lang === 'bn' ? 'bn' : 'en';
          var copy = dict[activeLang];
          document.documentElement.lang = activeLang;
          document.querySelectorAll('[data-i18n]').forEach(function (node) {
            var k = node.dataset.i18n;
            if (k && copy[k]) node.textContent = copy[k];
          });
          document.querySelectorAll('[data-lang]').forEach(function (b) {
            var on = b.dataset.lang === activeLang;
            b.classList.toggle('is-active', on);
            b.setAttribute('aria-pressed', String(on));
          });
        });
      });

      function showError(msg) {
        err.textContent = msg;
        err.hidden = !msg;
      }

      form.addEventListener('submit', async function (event) {
        event.preventDefault();
        showError('');
        var payload = {
          businessName: document.getElementById('signup-business').value.trim(),
          businessCategory: document.getElementById('signup-category').value.trim(),
          gmail: document.getElementById('signup-gmail').value.trim(),
          mobile: normalizeBdMobile(document.getElementById('signup-mobile').value)
        };
        if (payload.businessName.length < 2) return showError('Enter your business name (at least 2 characters).');
        if (!payload.businessCategory) return showError('Select a business category.');
        if (!/@gmail\\.com$/i.test(payload.gmail)) return showError('Enter a valid @gmail.com address.');
        if (!/^01[3-9]\\d{8}$/.test(payload.mobile)) return showError('Enter a valid Bangladeshi mobile number (01XXXXXXXXX).');

        btn.disabled = true;
        btn.textContent = activeLang === 'bn' ? 'জমা হচ্ছে…' : 'Submitting…';
        try {
          var res = await fetch('/api/owner/signup', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(payload),
            credentials: 'same-origin',
            cache: 'no-store'
          });
          var data = await res.json().catch(function () { return {}; });
          if (!res.ok || data.success !== true) {
            return showError(data.message || 'Could not submit application. Please check your details and try again.');
          }
          view.hidden = true;
          done.hidden = false;
          summary.textContent = data.data.businessName + ' (' + data.data.businessCategory + ') · ' + data.data.gmail + ' · ' + data.data.mobileKey;
        } catch (_e) {
          showError('Network error. Please try again.');
        } finally {
          btn.disabled = false;
          btn.textContent = dict[activeLang].submitBtn;
        }
      });
    })();
  </script>
</body>
</html>`;
}
