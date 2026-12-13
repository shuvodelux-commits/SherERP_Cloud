import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderPublicSignupHtml } from '../src/ui/public-signup-page.js';

test('Wave 16 HisabIQ Brand Guide auth pages: Phone + Google on same screen, clean 6-slot PIN, red alert banner, zero-UUID mobile-only Staff & 6-digit Gmail OTP', () => {
  const html = readFileSync(new URL('../frontend/owner-auth/index.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../frontend/owner-auth/owner-auth.css', import.meta.url), 'utf8');
  const js = readFileSync(new URL('../frontend/owner-auth/owner-auth.js', import.meta.url), 'utf8');

  // 1. HisabIQ Brand Guide split-card & SVG mark + Bangla tagline + red error alert styling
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
  assert.match(css, /\.pin-real-input::placeholder\s*\{\s*color:\s*transparent/);
  assert.match(css, /#status\[data-tone="error"\]/);

  // 2. Preserves all gated controls & zero-UUID Staff login/activation invariants
  assert.match(html, /id="auth-mode-tabs"[^>]*hidden/);
  assert.match(html, /id="inline-pin-section"[^>]*hidden/);
  assert.match(html, /id="open-quick-pin"[^>]*hidden/);
  assert.match(html, /id="open-staff-login"[^>]*hidden/);
  assert.match(html, /id="open-public-signup"[^>]*hidden/);
  assert.match(html, /id="open-quick-pin-setup"[^>]*hidden/);
  assert.doesNotMatch(html, /placeholder="••••••"/);
  assert.doesNotMatch(html, /placeholder="Shop UUID"/);
  assert.match(html, /id="activate-mobile"/);
  assert.match(html, /id="activate-shop-id"\s+type="hidden"/);
  assert.match(html, /id="activate-shop-picker-wrap"/);
  assert.match(html, /id="quick-pin-slots"/);
  assert.match(html, /id="setup-pin-slots"/);
  assert.match(html, /id="recovery-otp-slots"/);
  assert.match(html, /id="staff-shop-picker-wrap"/);
  assert.doesNotMatch(html, /<script(?![^>]*src="\/owner-auth\.js")/i);
  assert.doesNotMatch(js, /localStorage|sessionStorage/);
  assert.match(js, /\/staff\/resolve-shop/);
  assert.match(js, /\/staff\/simple-activate/);
  assert.match(js, /\/recovery\/otp\/send/);
  assert.match(js, /\/recovery\/otp\/verify/);
  assert.match(js, /status\.dataset\.tone/);
  assert.match(js, /normalizeBdMobile/);
  assert.match(js, /toLatinDigits/);
  assert.match(js, /syncPinSlots/);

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

  // 4. React shadcn InputOTP & HisabIQAuthScreen use AnimatedSegmentedSwitch + AppSelect + InputOTP
  const otpComp = readFileSync(new URL('../frontend/hisabiq-ui/src/components/InputOTP.tsx', import.meta.url), 'utf8');
  assert.match(otpComp, /data-slot="input-otp"/);
  assert.match(otpComp, /data-slot="input-otp-slot"/);
  const authScreen = readFileSync(new URL('../frontend/hisabiq-ui/src/features/auth/HisabIQAuthScreen.tsx', import.meta.url), 'utf8');
  assert.match(authScreen, /AnimatedSegmentedSwitch/);
  assert.match(authScreen, /AppSelect/);
  assert.match(authScreen, /InputOTP/);
  assert.match(authScreen, /\/api\/owner\/staff\/resolve-shop/);
  assert.match(authScreen, /\/api\/owner\/signup\/otp\/send/);
  assert.match(authScreen, /\/api\/owner\/recovery\/otp\/send/);
});
