import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readUi = (rel) => readFileSync(
  new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
  'utf8',
);

test('Wave 13 Shadcn theme presets (Corporate Blue & Zinc Neutral): palette store, TopBar switcher, and Light/Dark CSS token overrides', async () => {
  // 1. ThemePicker exposes Color theme switcher (HisabIQ Teal, Corporate Blue, Zinc Neutral) with only one blue
  const picker = readUi('components/layout/ThemePicker.tsx');
  assert.match(picker, /useThemePalette/);
  assert.match(picker, /data-theme-palette-picker/);
  assert.match(picker, /Corporate Blue/);
  assert.match(picker, /Slate Blue/);
  assert.match(picker, /Zinc Neutral/);
  assert.doesNotMatch(picker, /Cobalt Neutral/);

  // 2. AppShell imports theme-presets.css and syncs palette
  const appShell = readUi('components/layout/AppShell.tsx');
  assert.match(appShell, /import ['"]\.\.\/\.\.\/styles\/theme-presets\.css['"]/);
  assert.match(appShell, /useThemePalette/);

  // 3. theme-presets.css defines Light and Dark RGB-channel overrides for corporate, slate-blue & zinc presets
  const css = readUi('styles/theme-presets.css');
  assert.doesNotMatch(css, /:root\[data-palette="cobalt"\]/);
  assert.match(css, /:root\[data-palette="corporate"\]/);
  assert.match(css, /:root\.dark\[data-palette="corporate"\]/);
  assert.match(css, /:root\[data-palette="slate-blue"\]/);
  assert.match(css, /:root\.dark\[data-palette="slate-blue"\]/);
  assert.match(css, /:root\[data-palette="zinc"\]/);
  assert.match(css, /:root\.dark\[data-palette="zinc"\]/);
  assert.match(css, /--radius:\s*0\.45rem;/);
  assert.match(css, /--color-primary:\s*20 71 230;/);
  assert.match(css, /--color-primary:\s*37 99 235;/);
  assert.match(css, /--color-primary:\s*24 24 27;/);
  assert.match(css, /--color-background:\s*255 255 255;/);
  assert.match(css, /--color-background:\s*24 24 27;/);
  assert.match(css, /--color-background:\s*15 23 42;/);

  // 4. Behavioral persistence & DOM dataset sync test
  const store = new Map();
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const mockDoc = { documentElement: { dataset: {} } };
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
    },
  };
  globalThis.document = mockDoc;
  try {
    const mod = await import('../frontend/hisabiq-ui/src/utils/themePalette.ts');
    assert.equal(mod.getThemePalette(), 'default');

    let notified = 0;
    const unsub = mod.subscribeThemePalette(() => { notified += 1; });
    mod.setThemePalette('corporate');
    assert.equal(mod.getThemePalette(), 'corporate');
    assert.equal(mockDoc.documentElement.dataset.palette, 'corporate');
    assert.equal(store.get('hisabiq-theme-palette-v1'), 'corporate');
    assert.equal(notified, 1);

    mod.setThemePalette('zinc');
    assert.equal(mod.getThemePalette(), 'zinc');
    assert.equal(mockDoc.documentElement.dataset.palette, 'zinc');
    assert.equal(store.get('hisabiq-theme-palette-v1'), 'zinc');
    assert.equal(notified, 2);

    mod.setThemePalette('default');
    assert.equal(mod.getThemePalette(), 'default');
    assert.equal(mockDoc.documentElement.dataset.palette, undefined);
    assert.equal(notified, 3);
    unsub();
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});
