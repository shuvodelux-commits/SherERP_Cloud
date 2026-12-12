/**
 * Public Business Signup HTML renderer (HisabIQ Brand Guide split-card, 320px-1440px).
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
  <title>Create Business Account — HisabIQ</title>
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
      padding:32px; min-height:540px; background:var(--ink); color:#ffffff; overflow:hidden;
    }
    .auth-ledger { position:absolute; inset:0; opacity:.06; pointer-events:none; }
    .auth-ledger span { display:block; height:28px; border-bottom:1px solid #fff; }
    .auth-ledger i { position:absolute; top:0; bottom:0; left:48px; border-left:1px solid #fff; }
    .auth-ledger i:last-child { left:auto; right:96px; }
    .auth-brand-top, .auth-brand-copy { position:relative; z-index:1; }
    .login-brand { display:inline-flex; align-items:center; gap:10px; font-weight:700; font-size:20px; letter-spacing:-.03em; color:#fff; }
    .brand-iq { color:var(--accent-iq); }
    .auth-tagline { margin:0; font-size:25px; font-weight:600; line-height:1.4; color:#fff; }
    .auth-brand-desc { margin:12px 0 0; max-width:32ch; font-size:13.5px; line-height:1.6; color:#b7c2cf; }
    .auth-steps { margin:18px 0 0; padding:0; list-style:none; display:grid; gap:8px; font-size:12.5px; color:#d8e2ec; }
    .auth-steps li { display:flex; align-items:center; gap:8px; }
    .auth-steps b {
      width:20px; height:20px; border-radius:999px; display:inline-grid; place-items:center;
      background:rgba(61,214,181,.16); color:var(--accent-iq); font-size:11px; flex:none;
    }
    .auth-form-panel { padding:32px; align-self:center; min-width:0; }
    .back-link { display:inline-flex; align-items:center; gap:6px; margin-bottom:12px; color:var(--muted); font-size:12.5px; text-decoration:none; }
    .back-link:hover { color:var(--primary); text-decoration:underline; }
    h1 { margin:0 0 6px; font-size:22px; line-height:1.3; font-weight:650; letter-spacing:-.02em; }
    .sub { margin:0 0 18px; font-size:13px; color:var(--muted); line-height:1.5; }
    .field { margin-bottom:12px; }
    label { display:block; font-size:13px; font-weight:500; margin:0 0 5px; color:var(--ink); }
    .bn { font-weight:400; color:var(--muted); margin-left:4px; }
    input, select {
      width:100%; min-height:40px; padding:8px 12px; font:inherit; font-size:14px;
      border:1px solid var(--input-border); border-radius:8px; background:#fff; color:var(--ink);
      transition:border-color 150ms ease, box-shadow 150ms ease;
    }
    input:focus, select:focus { outline:none; border-color:var(--primary); box-shadow:0 0 0 3px var(--primary-soft); }
    button {
      width:100%; min-height:42px; margin-top:6px; border:1px solid var(--primary); border-radius:8px;
      background:var(--primary); color:#fff; font:inherit; font-size:14px; font-weight:600; cursor:pointer;
      transition:background-color 150ms ease;
    }
    button:hover:not(:disabled) { background:var(--primary-hover); }
    button:disabled { opacity:.65; cursor:wait; }
    .error { margin:12px 0 0; padding:10px 12px; border-radius:8px; background:var(--danger-bg); border:1px solid var(--danger-border); color:var(--danger); font-size:13px; }
    .success-box { padding:16px; border-radius:10px; background:var(--ok-bg); border:1px solid var(--ok-line); color:var(--ok-ink); }
    .success-box h2 { margin:0 0 8px; font-size:18px; }
    .success-box p { margin:6px 0; font-size:13.5px; line-height:1.5; }
    .meta { margin-top:12px; padding-top:10px; border-top:1px solid var(--ok-line); font-size:13px; overflow-wrap:anywhere; }
    .footer-link { display:block; text-align:center; margin-top:14px; font-size:13px; color:var(--primary); text-decoration:none; font-weight:500; }
    .footer-link:hover { text-decoration:underline; }
    @media (max-width:767px) {
      body { display:block; padding:0; background:var(--surface); }
      .auth-shell { max-width:480px; margin-inline:auto; }
      main { display:block; border:0; border-radius:0; box-shadow:none; }
      .auth-brand { min-height:0; padding:20px 16px; gap:10px; }
      .auth-tagline { font-size:18px; }
      .auth-brand-desc, .auth-steps, .auth-desktop-break { display:none; }
      .auth-form-panel { padding:22px 16px 28px; }
      input, select, button { min-height:44px; font-size:15px; }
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
          <p class="auth-brand-desc">Sales, stock, dues and cash — in one calm place.</p>
          <ol class="auth-steps">
            <li><b>1</b> Submit business &amp; Gmail details</li>
            <li><b>2</b> Receive admin approval email</li>
            <li><b>3</b> Sign in with Google &amp; set Quick PIN</li>
          </ol>
        </div>
      </header>

      <div class="auth-form-panel">
        <section id="signup-view">
          <a class="back-link" href="/">← Back to sign in</a>
          <h1>Create your business account</h1>
          <p class="sub">Submit your business details below. Once reviewed, you will receive an approval email in your Gmail to activate your shop.<br><span lang="bn">ব্যবসার তথ্য দিন—অ্যাডমিন অনুমোদনের পর জিমেইলে কনফার্মেশন পাবেন।</span></p>
          <form id="signup-form" novalidate>
            <div class="field">
              <label for="signup-business">Business Name <span class="bn">(ব্যবসার নাম)</span></label>
              <input id="signup-business" name="businessName" type="text" required minlength="2" maxlength="120" autocomplete="organization" placeholder="e.g. Kathmahal Hardware">
            </div>

            <div class="field">
              <label for="signup-category">Business Category <span class="bn">(ব্যবসার ধরন)</span></label>
              <select id="signup-category" name="businessCategory" required>
                <option value="">Select category / ধরন নির্বাচন করুন</option>
                ${optionsHtml}
              </select>
            </div>

            <div class="field">
              <label for="signup-gmail">Owner Gmail <span class="bn">(মালিকের জিমেইল)</span></label>
              <input id="signup-gmail" name="gmail" type="email" required maxlength="74" autocomplete="email" placeholder="yourshop@gmail.com">
            </div>

            <div class="field">
              <label for="signup-mobile">Mobile Number <span class="bn">(মোবাইল নম্বর)</span></label>
              <input id="signup-mobile" name="mobile" type="tel" required maxlength="24" autocomplete="tel" placeholder="017XXXXXXXX">
            </div>

            <button id="signup-submit" type="submit">Submit Business Application</button>
          </form>
          <p id="signup-error" class="error" role="alert" hidden></p>
          <a class="footer-link" href="/">Already approved? Sign in with Google →</a>
        </section>

        <section id="signup-done" hidden>
          <div class="success-box" role="status" aria-live="polite">
            <h2>Application submitted!</h2>
            <p><strong>Check your Gmail for administrator approval.</strong></p>
            <p lang="bn">অ্যাডমিন যাচাই করে অনুমোদন দেওয়ার সাথে সাথে আপনার জিমেইলে সাইন-ইন লিংক পাঠানো হবে।</p>
            <div class="meta" id="signup-summary"></div>
          </div>
          <a class="footer-link" href="/">Go to Sign In →</a>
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
          mobile: document.getElementById('signup-mobile').value.trim()
        };
        if (payload.businessName.length < 2) return showError('Enter your business name (at least 2 characters).');
        if (!payload.businessCategory) return showError('Select a business category.');
        if (!/@gmail\\.com$/i.test(payload.gmail)) return showError('Enter a valid @gmail.com address.');
        if (!payload.mobile) return showError('Enter a valid Bangladeshi mobile number (01XXXXXXXXX).');

        btn.disabled = true;
        btn.textContent = 'Submitting…';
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
          btn.textContent = 'Submit Business Application';
        }
      });
    })();
  </script>
</body>
</html>`;
}
