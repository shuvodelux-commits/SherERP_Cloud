import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('parseSignupPrefillParams safely parses trial, shop, category aliases, and blocks injection', async () => {
  const { parseSignupPrefillParams, renderPublicSignupHtml } = await import(
    '../src/ui/public-signup-page.js'
  );

  // 1. Exact demo CTA query string
  const parsed = parseSignupPrefillParams(
    '?trial=15d&shop=Jamuna+Cloth+House&category=Fabric+%26+Cloth+Shop&source=interactive-demo',
  );
  assert.equal(parsed.trialDays, 15);
  assert.equal(parsed.shopName, 'Jamuna Cloth House');
  assert.equal(parsed.category, 'Fabric & Cloth Shop');
  assert.equal(parsed.source, 'interactive-demo');

  // 2. Alias resolution (e.g. ?category=pharmacy or ?category=tiles)
  assert.equal(parseSignupPrefillParams('?category=pharmacy').category, 'Pharmacy & Medicine');
  assert.equal(parseSignupPrefillParams('?category=fabric').category, 'Fabric & Cloth Shop');
  assert.equal(parseSignupPrefillParams('?category=tiles').category, 'Tiles & Ceramics');
  assert.equal(parseSignupPrefillParams('?category=unknown-xyz').category, '');
  assert.equal(parseSignupPrefillParams('').trialDays, null);

  // 3. Bounds & XSS safety
  const hostile = parseSignupPrefillParams(
    '?trial=999d&shop=<script>alert(1)</script>&source=bad!source',
  );
  assert.equal(hostile.trialDays, 90);
  assert.equal(hostile.source, '');

  const html = renderPublicSignupHtml({ prefill: '?trial=15d&shop=%3Cscript%3EHi%3C/script%3E&category=Fabric+%26+Cloth+Shop' });
  assert.doesNotMatch(html, /<script>Hi<\/script>/);
  assert.match(html, /&lt;script&gt;Hi&lt;\/script&gt;/);
  assert.match(html, /value="Fabric &amp; Cloth Shop" selected/);
  assert.match(html, /data-signup-trial-banner/);
  assert.match(html, /15-Day Free Trial/);
  assert.match(html, /১৫ দিনের ফ্রি ট্রায়াল/);

  // 4. Default /signup without trial hides the trial banner
  const defaultHtml = renderPublicSignupHtml();
  assert.match(defaultHtml, /id="signup-trial-banner"[^>]*hidden/);
});

test('m03-public-signup-routes forwards URL query prefill and demo fabric preset targets Fabric & Cloth Shop', () => {
  const routeSrc = readFileSync(
    new URL('../src/modules/m03-public-signup-routes.js', import.meta.url),
    'utf8',
  );
  assert.match(routeSrc, /renderPublicSignupHtml\([\s\S]*prefill:/);

  const demoPresetsSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/data/demoShopPresets.ts', import.meta.url),
    'utf8',
  );
  assert.match(demoPresetsSrc, /id:\s*'fabric'[\s\S]*?signupCategory:\s*'Fabric & Cloth Shop'/);
});
