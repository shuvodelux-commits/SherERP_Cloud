/**
 * Public Business Signup HTML renderer (origin-agnostic, mobile-first 320px-1440px).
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
  <title>Apply for Business Account — HisabIQ</title>
  <style>
    :root { --ink:#111827; --muted:#4b5563; --line:#e5e7eb; --bg:#f8fafc; --card:#ffffff; --accent:#0f766e; --accent-hover:#115e59; --danger:#b91c1c; --ok-bg:#ecfdf5; --ok-line:#a7f3d0; --ok-ink:#065f46; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--ink); min-height:100vh; display:flex; align-items:center; justify-content:center; padding:16px; }
    main { width:100%; max-width:440px; background:var(--card); border:1px solid var(--line); border-radius:12px; padding:24px; box-shadow:0 4px 16px rgba(15,23,42,.06); }
    .brand { font-size:13px; font-weight:700; letter-spacing:.04em; text-transform:uppercase; color:var(--accent); margin:0 0 6px; }
    h1 { margin:0 0 6px; font-size:22px; line-height:1.25; }
    .sub { margin:0 0 20px; font-size:13px; color:var(--muted); line-height:1.5; }
    label { display:block; font-size:13px; font-weight:600; margin:14px 0 6px; }
    .bn { font-weight:400; color:var(--muted); margin-left:4px; }
    input, select { width:100%; min-height:44px; padding:10px 12px; font-size:15px; border:1px solid #cbd5e1; border-radius:8px; background:#fff; color:var(--ink); }
    input:focus, select:focus { outline:2px solid var(--accent); outline-offset:1px; border-color:var(--accent); }
    button { width:100%; min-height:46px; margin-top:18px; border:0; border-radius:8px; background:var(--accent); color:#fff; font-size:15px; font-weight:600; cursor:pointer; }
    button:hover { background:var(--accent-hover); }
    button:disabled { opacity:.65; cursor:wait; }
    .error { margin:14px 0 0; padding:10px 12px; border-radius:8px; background:#fef2f2; border:1px solid #fecaca; color:var(--danger); font-size:13px; }
    .success-box { padding:16px; border-radius:10px; background:var(--ok-bg); border:1px solid var(--ok-line); color:var(--ok-ink); }
    .success-box h2 { margin:0 0 8px; font-size:18px; }
    .success-box p { margin:6px 0; font-size:14px; line-height:1.5; }
    .meta { margin-top:12px; padding-top:10px; border-top:1px solid var(--ok-line); font-size:13px; }
    .footer-link { display:block; text-align:center; margin-top:16px; font-size:13px; color:var(--accent); text-decoration:none; font-weight:500; }
    .footer-link:hover { text-decoration:underline; }
  </style>
</head>
<body>
  <main>
    <p class="brand">HisabIQ Business ERP</p>
    <section id="signup-view">
      <h1>Create your business account</h1>
      <p class="sub">Submit your business details below. Once reviewed, you will receive an approval email in your Gmail to activate your shop.<br>ব্যবসার তথ্য দিন—অ্যাডমিন অনুমোদনের পর জিমেইলে কনফার্মেশন পাবেন।</p>
      <form id="signup-form" novalidate>
        <label for="signup-business">Business Name <span class="bn">(ব্যবসার নাম)</span></label>
        <input id="signup-business" name="businessName" type="text" required minlength="2" maxlength="120" autocomplete="organization" placeholder="e.g. Kathmahal Hardware">

        <label for="signup-category">Business Category <span class="bn">(ব্যবসার ধরন)</span></label>
        <select id="signup-category" name="businessCategory" required>
          <option value="">Select category / ধরন নির্বাচন করুন</option>
          ${optionsHtml}
        </select>

        <label for="signup-gmail">Owner Gmail <span class="bn">(মালিকের জিমেইল)</span></label>
        <input id="signup-gmail" name="gmail" type="email" required maxlength="74" autocomplete="email" placeholder="yourshop@gmail.com">

        <label for="signup-mobile">Mobile Number <span class="bn">(মোবাইল নম্বর)</span></label>
        <input id="signup-mobile" name="mobile" type="tel" required maxlength="24" autocomplete="tel" placeholder="017XXXXXXXX">

        <button id="signup-submit" type="submit">Submit Business Application</button>
      </form>
      <p id="signup-error" class="error" role="alert" hidden></p>
      <a class="footer-link" href="/">Already approved? Sign in with Google →</a>
    </section>

    <section id="signup-done" hidden>
      <div class="success-box" role="status" aria-live="polite">
        <h2>Application submitted!</h2>
        <p><strong>Check your Gmail for administrator approval.</strong></p>
        <p>অ্যাডমিন যাচাই করে অনুমোদন দেওয়ার সাথে সাথে আপনার জিমেইলে সাইন-ইন লিংক পাঠানো হবে।</p>
        <div class="meta" id="signup-summary"></div>
      </div>
      <a class="footer-link" href="/">Go to Sign In →</a>
    </section>
  </main>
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
