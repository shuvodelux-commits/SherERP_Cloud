import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderPublicSignupHtml } from '../src/ui/public-signup-page.js';
import { renderDemoAccessGateHtml } from '../src/ui/demo-access-gate-page.js';

test('HisabIQ auth motion: Sign-In, Public Sign-Up, Demo Gate, and React Auth share tokens, brand reveal, directional steps, OTP states, 280ms spinner-to-green-check & reduced motion', () => {
  const ownerCss = readFileSync(new URL('../frontend/owner-auth/owner-auth.css', import.meta.url), 'utf8');
  const ownerJs = readFileSync(new URL('../frontend/owner-auth/owner-auth.js', import.meta.url), 'utf8');
  const signupHtml = renderPublicSignupHtml();
  const demoHtml = renderDemoAccessGateHtml();
  const reactCss = readFileSync(new URL('../frontend/hisabiq-ui/src/features/auth/auth-preview.css', import.meta.url), 'utf8');
  const reactAuth = readFileSync(new URL('../frontend/hisabiq-ui/src/features/auth/HisabIQAuthScreen.tsx', import.meta.url), 'utf8');
  const otpComp = readFileSync(new URL('../frontend/hisabiq-ui/src/components/InputOTP.tsx', import.meta.url), 'utf8');

  // 1. Standalone auth pages (owner-auth, /signup, demo gate) define shared ERP motion tokens & animations
  for (const [label, src] of [
    ['owner-auth.css', ownerCss],
    ['public-signup-page', signupHtml],
    ['demo-access-gate-page', demoHtml],
  ]) {
    assert.match(src, /--duration-modal:\s*250ms/, `${label} must define --duration-modal: 250ms`);
    assert.match(src, /--duration-drawer:\s*350ms/, `${label} must define --duration-drawer: 350ms`);
    assert.match(src, /--duration-page:\s*400ms/, `${label} must define --duration-page: 400ms`);
    assert.match(src, /--stagger-delay:\s*30ms/, `${label} must define --stagger-delay: 30ms`);
    assert.match(src, /@keyframes\s+hisabiq-card-enter/, `${label} must animate auth card entrance`);
    assert.match(src, /@keyframes\s+hisabiq-dot-pulse/, `${label} must animate HisabIQ emblem teal dot`);
    assert.match(src, /@keyframes\s+hisabiq-step-forward/, `${label} must animate forward step transition`);
    assert.match(src, /@keyframes\s+hisabiq-step-backward/, `${label} must animate backward step transition`);
    assert.match(src, /@keyframes\s+hisabiq-digit-pop/, `${label} must animate OTP/PIN digit entry`);
    assert.match(src, /@keyframes\s+hisabiq-shake/, `${label} must animate validation shake`);
    assert.match(src, /\.is-verified\s+span/, `${label} must style verified OTP/PIN green state`);
    assert.match(src, /\.is-loading::before/, `${label} must style spinner button loading state`);
    assert.match(src, /\.is-success/, `${label} must style green success button state`);
    assert.match(src, /@media\s*\(prefers-reduced-motion:\s*reduce\)/, `${label} must respect prefers-reduced-motion`);
  }

  // 2. Runtime controllers enforce >= 280ms spinner beat, directional data-step-dir, and OTP verified green state
  assert.match(ownerJs, /const MIN_WORKING_MS=280/);
  assert.match(ownerJs, /waitMinBeat/);
  assert.match(ownerJs, /dataset\.stepDir=stepDir/);
  assert.match(ownerJs, /markSlotsVerified/);
  assert.match(ownerJs, /navigateToApp/);
  assert.doesNotMatch(ownerJs, /localStorage|sessionStorage/);

  assert.match(signupHtml, /waitMinBeat\(startedAt,\s*280\)/);
  assert.match(signupHtml, /data-step-dir/);
  assert.match(signupHtml, /markOtpVerified\(true\)/);
  assert.match(signupHtml, /setBtnState\(activeBtn,\s*'success'/);

  assert.match(demoHtml, /waitMinBeat\(startedAt,\s*280\)/);
  assert.match(demoHtml, /data-step-dir/);
  assert.match(demoHtml, /markOtpVerified\(true\)/);
  assert.match(demoHtml, /setBtnState\(verifyBtn,\s*'success'/);

  // 3. React HisabIQAuthScreen & InputOTP wire shared useActionFeedback, directional step pane & verified OTP slots
  assert.match(reactCss, /@keyframes\s+hisabiq-auth-card-enter/);
  assert.match(reactCss, /@keyframes\s+hisabiq-auth-step-forward/);
  assert.match(reactCss, /@keyframes\s+hisabiq-auth-step-backward/);
  assert.match(reactCss, /\[data-slot="input-otp"\]\[data-verified="true"\]/);
  assert.match(reactAuth, /useActionFeedback/);
  assert.match(reactAuth, /feedbackState=/);
  assert.match(reactAuth, /data-step-dir=/);
  assert.match(otpComp, /data-verified=/);
  assert.match(otpComp, /data-filled=/);
});
