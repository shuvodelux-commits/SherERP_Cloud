import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderPublicSignupHtml } from '../src/ui/public-signup-page.js';

test('Wave 16 HisabIQ Brand Guide auth pages: Bangladesh-first Login & 1-step Registration with +880, Bangla digits & EN/BN toggle', () => {
  const html = readFileSync(new URL('../frontend/owner-auth/index.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../frontend/owner-auth/owner-auth.css', import.meta.url), 'utf8');
  const js = readFileSync(new URL('../frontend/owner-auth/owner-auth.js', import.meta.url), 'utf8');

  // 1. HisabIQ Brand Guide split-card & SVG mark + Bangla tagline
  assert.match(html, /class="auth-brand"/);
  assert.match(html, /class="auth-ledger"/);
  assert.match(html, /সহজ হিসাব/);
  assert.match(html, /Hisab<span class="brand-iq">IQ<\/span>/);
  assert.match(html, /class="auth-mode-tabs"/);
  assert.match(html, /class="lang-switch"/);
  assert.match(html, /class="bd-phone-prefix"[^>]*>\+880</);
  assert.match(css, /--ink:\s*#0b1a2c/i);
  assert.match(css, /--primary:\s*#0d7c74/i);
  assert.match(css, /max-width:\s*880px/);
  assert.match(css, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s*minmax\(0,\s*1fr\)/);

  // 2. Preserves all gated controls & security invariants (no inline scripts/styles, no browser storage)
  assert.match(html, /id="auth-mode-tabs"[^>]*hidden/);
  assert.match(html, /id="open-quick-pin"[^>]*hidden/);
  assert.match(html, /id="open-staff-login"[^>]*hidden/);
  assert.match(html, /id="open-public-signup"[^>]*hidden/);
  assert.match(html, /id="open-quick-pin-setup"[^>]*hidden/);
  assert.match(html, /id="quick-pin-slots"/);
  assert.match(html, /id="setup-pin-slots"/);
  assert.match(html, /id="recovery"/);
  assert.match(html, /id="open-recovery"/);
  assert.doesNotMatch(html, /<script(?![^>]*src="\/owner-auth\.js")/i);
  assert.doesNotMatch(js, /localStorage|sessionStorage/);
  assert.match(js, /normalizeBdMobile/);
  assert.match(js, /toLatinDigits/);
  assert.match(js, /syncPinSlots/);
  assert.match(js, /data-pw-toggle/);

  // 3. Public Signup page matches the exact Bangladesh-first 1-step HisabIQ Brand Guide split-card
  const signupHtml = renderPublicSignupHtml();
  assert.match(signupHtml, /class="auth-brand"/);
  assert.match(signupHtml, /class="auth-mode-tabs"/);
  assert.match(signupHtml, /class="lang-switch"/);
  assert.match(signupHtml, /class="bd-phone-prefix"[^>]*>\+880</);
  assert.match(signupHtml, /normalizeBdMobile/);
  assert.match(signupHtml, /id="signup-form"/);
  assert.match(signupHtml, /id="signup-done"/);
  assert.match(signupHtml, /\/api\/owner\/signup/);
});
