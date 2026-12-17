/**
 * Standalone Server-Rendered Demo Access Gate HTML (Zero React ERP Bundle Leak).
 *
 * Served by `src/demo-preview-worker.js` to unauthenticated visitors before any
 * HisabIQ React ERP HTML or `/assets/*` JS bundles are accessible.
 * Enforces: 1 selected shop category + valid BD mobile (01XXXXXXXXX) + 6-digit Gmail OTP.
 */
import { DEMO_CATEGORIES } from '../auth/demo-access-gate.js';

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderDemoAccessGateHtml({
  turnstileSiteKey = '',
  signupUrl = 'https://pos.myhisabiq.com/signup',
  preselectedCategory = '',
} = {}) {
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
      <span class="cat-tag">${escapeHtml(cat.tagline)}</span>
    </label>`;
  }).join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>HisabIQ · Verify for Interactive Demo</title>
  <style>
    :root {
      --bg: #ffffff;
      --card: #ffffff;
      --subtle: #f8fafc;
      --ink: #0f172a;
      --muted: #52637a;
      --border: #e2e8f0;
      --primary: #0d7c74;
      --primary-hover: #0a635d;
      --primary-soft: rgba(13, 124, 116, 0.08);
      --danger: #b91c1c;
      --danger-bg: #fef2f2;
      --ok: #0f766e;
      --ok-bg: #f0fdfa;
    }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    body {
      margin: 0;
      min-height: 100vh;
      background: var(--bg);
      color: var(--ink);
      font-family: Inter, system-ui, -apple-system, 'Segoe UI', 'Hind Siliguri', sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px 14px;
      line-height: 1.45;
    }
    .shell {
      width: 100%;
      max-width: 680px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 20px;
      box-shadow: 0 12px 36px rgba(15, 23, 42, 0.06);
      overflow: hidden;
    }
    .head {
      padding: 22px 24px 18px;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-weight: 700;
      font-size: 18px;
      letter-spacing: -0.02em;
      color: var(--ink);
    }
    .brand-dot {
      width: 26px;
      height: 26px;
      border-radius: 8px;
      background: var(--primary);
      color: #fff;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 13px;
      font-weight: 800;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 999px;
      background: var(--primary-soft);
      color: var(--primary);
      font-size: 11.5px;
      font-weight: 600;
    }
    h1 {
      margin: 10px 0 4px;
      font-size: 20px;
      font-weight: 700;
      letter-spacing: -0.02em;
    }
    .sub {
      margin: 0;
      font-size: 13px;
      color: var(--muted);
    }
    .body {
      padding: 20px 24px 24px;
    }
    .sec-label {
      margin: 0 0 10px;
      font-size: 12.5px;
      font-weight: 600;
      color: var(--ink);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .lock-note {
      font-size: 11.5px;
      font-weight: 500;
      color: var(--primary);
    }
    .cat-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
      margin-bottom: 18px;
    }
    @media (max-width: 560px) {
      .cat-grid { grid-template-columns: 1fr; }
      .grid-2 { grid-template-columns: 1fr !important; }
      .head, .body { padding-left: 16px; padding-right: 16px; }
    }
    .cat-card {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 11px 12px;
      border: 1.5px solid var(--border);
      border-radius: 14px;
      background: var(--card);
      cursor: pointer;
      transition: border-color 250ms ease, background-color 250ms ease, box-shadow 250ms ease;
    }
    .cat-card:hover {
      border-color: #94a3b8;
      background: var(--subtle);
    }
    .cat-card.is-selected {
      border-color: var(--primary);
      background: var(--primary-soft);
      box-shadow: 0 0 0 1px rgba(13, 124, 116, 0.25);
    }
    .cat-card input {
      position: absolute;
      opacity: 0;
      pointer-events: none;
    }
    .cat-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .cat-name {
      font-size: 13px;
      font-weight: 650;
      color: var(--ink);
    }
    .cat-badge {
      font-size: 10px;
      font-weight: 600;
      padding: 2px 7px;
      border-radius: 999px;
      background: #f1f5f9;
      color: #334155;
      white-space: nowrap;
    }
    .cat-card.is-selected .cat-badge {
      background: var(--primary);
      color: #fff;
    }
    .cat-bn {
      font-size: 11.5px;
      color: var(--muted);
    }
    .cat-tag {
      font-size: 11px;
      color: var(--muted);
      margin-top: 2px;
    }
    .grid-2 {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
      margin-bottom: 12px;
    }
    .field {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .field label {
      font-size: 12px;
      font-weight: 600;
      color: var(--ink);
    }
    .field small {
      font-size: 11px;
      color: var(--muted);
    }
    .field input {
      height: 40px;
      padding: 0 12px;
      border: 1px solid var(--border);
      border-radius: 10px;
      font-size: 13.5px;
      color: var(--ink);
      background: #fff;
      transition: border-color 250ms ease, box-shadow 250ms ease;
    }
    .field input:focus {
      outline: none;
      border-color: var(--primary);
      box-shadow: 0 0 0 3px rgba(13, 124, 116, 0.14);
    }
    .otp-box {
      margin-top: 14px;
      padding: 14px;
      border-radius: 14px;
      border: 1px solid rgba(13, 124, 116, 0.32);
      background: var(--ok-bg);
    }
    .otp-input {
      letter-spacing: 0.35em;
      font-size: 18px !important;
      font-weight: 700;
      text-align: center;
    }
    .hp-field {
      position: absolute;
      left: -9999px;
      width: 1px;
      height: 1px;
      overflow: hidden;
      opacity: 0;
      pointer-events: none;
    }
    .status {
      margin: 12px 0 0;
      padding: 10px 12px;
      border-radius: 10px;
      font-size: 12.5px;
      font-weight: 500;
    }
    .status.error {
      background: var(--danger-bg);
      color: var(--danger);
      border: 1px solid #fecaca;
    }
    .status.ok {
      background: var(--ok-bg);
      color: var(--ok);
      border: 1px solid #99f6e4;
    }
    .actions {
      margin-top: 16px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .btn {
      height: 40px;
      padding: 0 20px;
      border-radius: 999px;
      border: 1px solid transparent;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      transition: background-color 250ms ease, opacity 250ms ease, border-color 250ms ease;
    }
    .btn:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .btn-primary {
      background: var(--primary);
      color: #fff;
    }
    .btn-primary:hover:not(:disabled) {
      background: var(--primary-hover);
    }
    .btn-ghost {
      background: #fff;
      color: var(--ink);
      border-color: var(--border);
    }
    .btn-ghost:hover:not(:disabled) {
      background: var(--subtle);
    }
    .foot {
      margin-top: 14px;
      padding-top: 12px;
      border-top: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      font-size: 12px;
      color: var(--muted);
    }
    .foot a {
      color: var(--primary);
      font-weight: 600;
      text-decoration: none;
    }
    .foot a:hover { text-decoration: underline; }
    .ts-wrap { margin-top: 10px; }
  </style>
</head>
<body data-demo-access-gate="true"${safeSiteKey ? ` data-turnstile-site-key="${escapeHtml(safeSiteKey)}"` : ''}>
  <main class="shell">
    <header class="head">
      <div>
        <div class="brand">
          <span class="brand-dot">H</span>
          <span>HisabIQ</span>
          <span class="pill">Verified Live Demo · ফ্রি ডেমো</span>
        </div>
        <h1>Unlock your shop category demo</h1>
        <p class="sub">
          Verify your Gmail &amp; Bangladesh mobile number to explore one complete, running shop demo.
          <span lang="bn">আপনার জিমেইল ও বাংলাদেশি মোবাইল নম্বর যাচাই করে আপনার ব্যবসার ধরন অনুযায়ী সম্পূর্ণ ডেমো দেখুন।</span>
        </p>
      </div>
    </header>

    <section class="body">
      <form id="demo-gate-form" novalidate>
        <div class="hp-field" aria-hidden="true">
          <label for="gate-website">Website</label>
          <input id="gate-website" name="website" type="text" tabindex="-1" autocomplete="off">
        </div>

        <p class="sec-label">
          <span>1. Choose your shop category · আপনার ব্যবসার ধরন</span>
          <span class="lock-note">Locked to 1 category per user</span>
        </p>
        <div class="cat-grid" role="radiogroup" aria-label="Business category">
          ${categoryCardsHtml}
        </div>

        <div class="grid-2">
          <div class="field">
            <label for="gate-shop">2. Your Shop Name · দোকানের নাম *</label>
            <input id="gate-shop" name="shopName" type="text" required minlength="2" maxlength="120" placeholder="e.g. Rahman Hardware / Shifa Pharmacy">
          </div>
          <div class="field">
            <label for="gate-owner">Your Name · আপনার নাম</label>
            <input id="gate-owner" name="ownerName" type="text" maxlength="80" placeholder="e.g. Mahmud Hasan">
          </div>
        </div>

        <div class="grid-2">
          <div class="field">
            <label for="gate-mobile">3. Bangladesh Mobile Number · মোবাইল নম্বর *</label>
            <input id="gate-mobile" name="mobile" type="tel" required maxlength="20" inputmode="tel" autocomplete="tel" placeholder="017XXXXXXXX">
            <small>Valid 11-digit BD mobile (013–019)</small>
          </div>
          <div class="field">
            <label for="gate-gmail">4. Gmail Address · জিমেইল *</label>
            <input id="gate-gmail" name="gmail" type="email" required maxlength="100" autocomplete="email" placeholder="yourshop@gmail.com">
            <small>6-digit OTP code will be sent here</small>
          </div>
        </div>

        <div id="gate-turnstile-wrap" class="ts-wrap" hidden></div>

        <div id="gate-otp-box" class="otp-box" hidden>
          <div class="field">
            <label for="gate-otp">Enter 6-Digit Gmail Verification Code · ৬ সংখ্যার কোড লিখুন *</label>
            <input id="gate-otp" name="otpCode" class="otp-input" type="text" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="000000">
            <small id="gate-otp-hint">Check your Gmail inbox (and Spam folder). Code expires in 10 minutes.</small>
          </div>
        </div>

        <p id="gate-status" class="status" role="status" aria-live="polite" hidden></p>

        <div class="actions">
          <button id="gate-resend-btn" type="button" class="btn btn-ghost" hidden>Resend code</button>
          <button id="gate-submit-btn" type="submit" class="btn btn-primary" data-gate-submit="true">
            Send 6-Digit Gmail Code
          </button>
        </div>
      </form>

      <footer class="foot">
        <span>Data stays safely in your browser · Protected by Gmail OTP</span>
        <a href="${escapeHtml(safeSignupUrl)}" target="_blank" rel="noopener noreferrer">Start 15-Day Free Trial →</a>
      </footer>
    </section>
  </main>

  <script>
    (function () {
      var form = document.getElementById('demo-gate-form');
      var cards = document.querySelectorAll('[data-cat-card]');
      var shopInput = document.getElementById('gate-shop');
      var ownerInput = document.getElementById('gate-owner');
      var mobileInput = document.getElementById('gate-mobile');
      var gmailInput = document.getElementById('gate-gmail');
      var hpInput = document.getElementById('gate-website');
      var otpBox = document.getElementById('gate-otp-box');
      var otpInput = document.getElementById('gate-otp');
      var statusEl = document.getElementById('gate-status');
      var submitBtn = document.getElementById('gate-submit-btn');
      var resendBtn = document.getElementById('gate-resend-btn');
      var tsWrap = document.getElementById('gate-turnstile-wrap');
      var siteKey = (document.body.getAttribute('data-turnstile-site-key') || '').trim();

      var challengeToken = '';
      var resendTimer = null;
      var resendLeft = 0;
      var tsWidgetId = null;
      var tsToken = '';

      function selectedCategory() {
        var checked = form.querySelector('input[name="category"]:checked');
        return checked ? checked.value : 'hardware';
      }

      function syncCardStyles() {
        var cur = selectedCategory();
        cards.forEach(function (card) {
          var isSel = card.getAttribute('data-cat-card') === cur;
          card.classList.toggle('is-selected', isSel);
        });
      }

      cards.forEach(function (card) {
        card.addEventListener('click', function () {
          if (challengeToken) return;
          var input = card.querySelector('input[name="category"]');
          if (input) input.checked = true;
          syncCardStyles();
        });
      });

      function showStatus(msg, kind) {
        if (!msg) {
          statusEl.hidden = true;
          statusEl.textContent = '';
          return;
        }
        statusEl.textContent = msg;
        statusEl.className = 'status ' + (kind === 'ok' ? 'ok' : 'error');
        statusEl.hidden = false;
      }

      function normalizeBdMobile(raw) {
        var bn = '০১২৩৪৫৬৭৮৯';
        var s = String(raw || '').replace(/[০-৯]/g, function (d) { return String(bn.indexOf(d)); })
          .trim().replace(/[\\s\\-()]/g, '');
        var m = /^\\+?880(1[3-9]\\d{8})$/.exec(s);
        if (m) return '0' + m[1];
        if (/^01[3-9]\\d{8}$/.test(s)) return s;
        return '';
      }

      function startResendCooldown(seconds) {
        if (resendTimer) clearInterval(resendTimer);
        resendLeft = seconds;
        resendBtn.hidden = false;
        resendBtn.disabled = true;
        resendBtn.textContent = 'Resend code (' + resendLeft + 's)';
        resendTimer = setInterval(function () {
          resendLeft -= 1;
          if (resendLeft <= 0) {
            clearInterval(resendTimer);
            resendTimer = null;
            resendBtn.disabled = false;
            resendBtn.textContent = 'Resend code';
          } else {
            resendBtn.textContent = 'Resend code (' + resendLeft + 's)';
          }
        }, 1000);
      }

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

      function lockStep1Inputs(locked) {
        shopInput.readOnly = locked;
        ownerInput.readOnly = locked;
        mobileInput.readOnly = locked;
        gmailInput.readOnly = locked;
        form.querySelectorAll('input[name="category"]').forEach(function (r) { r.disabled = locked; });
      }

      async function sendOtp() {
        var shopName = shopInput.value.trim();
        var ownerName = ownerInput.value.trim();
        var mobile = normalizeBdMobile(mobileInput.value);
        var gmail = gmailInput.value.trim().toLowerCase();
        var category = selectedCategory();

        if (shopName.length < 2) return showStatus('Enter your shop name (at least 2 characters).', 'error');
        if (!mobile) return showStatus('Enter a valid 11-digit Bangladesh mobile number (e.g. 017XXXXXXXX).', 'error');
        if (!/^[a-z0-9._%-]{1,64}@gmail\\.com$/.test(gmail) || gmail.indexOf('+') !== -1) {
          return showStatus('Enter a valid primary @gmail.com address without "+" aliases.', 'error');
        }
        if (siteKey && !tsToken) {
          return showStatus('Complete the security verification challenge first.', 'error');
        }

        submitBtn.disabled = true;
        resendBtn.disabled = true;
        showStatus('Sending 6-digit verification code to ' + gmail + '…', 'ok');

        try {
          var res = await fetch('/demo-auth/otp/send', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              category: category,
              shopName: shopName,
              ownerName: ownerName,
              mobile: mobile,
              gmail: gmail,
              website: hpInput.value || '',
              turnstileToken: tsToken || undefined
            })
          });
          var body = await res.json().catch(function () { return {}; });
          resetTurnstile();
          if (!res.ok || !body.ok) {
            if (body.lockedCategory) {
              var lockedRadio = form.querySelector('input[name="category"][value="' + body.lockedCategory + '"]');
              if (lockedRadio) { lockedRadio.checked = true; syncCardStyles(); }
            }
            showStatus(body.message || 'Could not send verification code. Please check your details.', 'error');
            return;
          }
          challengeToken = body.challengeToken;
          lockStep1Inputs(true);
          otpBox.hidden = false;
          submitBtn.textContent = 'Verify & Open Demo Shop';
          showStatus('6-digit code sent to ' + gmail + '. Enter the code below to unlock your demo.', 'ok');
          otpInput.focus();
          startResendCooldown(60);
        } catch (_) {
          showStatus('Network error. Please try again.', 'error');
        } finally {
          submitBtn.disabled = false;
        }
      }

      async function verifyOtp() {
        var code = otpInput.value.trim();
        if (!code || code.length < 6) {
          return showStatus('Enter the 6-digit code sent to your Gmail.', 'error');
        }
        submitBtn.disabled = true;
        showStatus('Verifying code and preparing your demo shop…', 'ok');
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
          if (!res.ok || !body.ok) {
            showStatus(body.message || 'Verification failed. Check your 6-digit code.', 'error');
            return;
          }
          showStatus('Verified! Loading your interactive demo shop…', 'ok');
          window.location.replace('/#/app/dashboard');
          window.location.reload();
        } catch (_) {
          showStatus('Network error while verifying. Please try again.', 'error');
        } finally {
          submitBtn.disabled = false;
        }
      }

      form.addEventListener('submit', function (event) {
        event.preventDefault();
        if (!challengeToken) void sendOtp();
        else void verifyOtp();
      });

      resendBtn.addEventListener('click', function () {
        if (resendLeft > 0) return;
        void sendOtp();
      });
    })();
  </script>
</body>
</html>`;
}
