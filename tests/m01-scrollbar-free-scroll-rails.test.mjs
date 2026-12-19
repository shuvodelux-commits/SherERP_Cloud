import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readUi = (rel) => readFileSync(
  new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
  'utf8',
);

test('Scrollbar-free horizontal rail primitive & CSS utilities provide cross-browser hidden scrollbars, edge fades, borderless chevrons, and reduced-motion support', () => {
  const css = readUi('index.css');
  assert.match(css, /\.erp-scroll-rail\s*\{\s*scrollbar-width:\s*none;/);
  assert.match(css, /\.erp-scroll-rail::-webkit-scrollbar\s*\{\s*display:\s*none;\s*\}/);
  assert.match(css, /\.erp-scroll-rail-fade\[data-edge="left"\]/);
  assert.match(css, /\.erp-scroll-rail-fade\[data-edge="right"\]/);
  assert.match(css, /\.erp-scroll-rail-fade\[data-surface="background"\]/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.erp-scroll-rail-fade/);

  const rail = readUi('components/HorizontalScrollRail.tsx');
  assert.match(rail, /export function HorizontalScrollRail/);
  assert.match(rail, /data-horizontal-scroll-rail=/);
  assert.match(rail, /data-scroll-rail-edge="left"/);
  assert.match(rail, /data-scroll-rail-edge="right"/);
  assert.match(rail, /data-scroll-rail-arrow="left"/);
  assert.match(rail, /data-scroll-rail-arrow="right"/);
  assert.match(rail, /erp-scroll-rail/);
  assert.match(rail, /erp-scroll-rail-fade/);
  assert.match(rail, /ResizeObserver/);
  assert.match(rail, /useReducedMotion/);
});

test('TopBar, Settings, MotionTabList, Reports, Dialogs, Brand & SaaS horizontal strips use scrollbar-free HorizontalScrollRail without scrollbar-thin', () => {
  // TopBar & Control Center horizontal module strips
  const sababTopNav = readUi('components/layout/SababTopNavStrip.tsx');
  assert.match(sababTopNav, /<HorizontalScrollRail/);
  assert.doesNotMatch(sababTopNav, /bg-card\/90/);

  const controlCenter = readUi('magic-saas/components/saas/ControlCenterShell.tsx');
  assert.match(controlCenter, /<HorizontalScrollRail/);
  assert.match(controlCenter, /data-saas-top-nav/);

  // Settings directory & sub-tabs
  const settingsNav = readUi('settings/magic/SettingsNav.tsx');
  assert.match(settingsNav, /<HorizontalScrollRail/);
  assert.match(settingsNav, /hideArrowsClassName="lg:hidden"/);
  assert.doesNotMatch(settingsNav, /scrollbar-thin/);

  const settingsTabs = readUi('settings/SettingsTabs.tsx');
  assert.match(settingsTabs, /<HorizontalScrollRail/);
  assert.doesNotMatch(settingsTabs, /scrollbar-thin/);

  const interfaceTabs = readUi('settings/magic/interface/InterfaceTabs.tsx');
  assert.match(interfaceTabs, /<HorizontalScrollRail/);
  assert.doesNotMatch(interfaceTabs, /scrollbar-thin/);

  // MotionTabList automatically wraps horizontal scrollable tab lists
  for (const rel of [
    'motion/MotionTabList.tsx',
    'magic-saas/hisabiq-library/motion/MotionTabList.tsx',
  ]) {
    const src = readUi(rel);
    assert.match(src, /<HorizontalScrollRail/);
    assert.match(src, /role:\s*'tablist'/);
  }

  // Secondary tab strips no longer render scrollbar-thin
  for (const rel of [
    'components/parties/PartyDetail.tsx',
    'components/vendor/VendorTabs.tsx',
    'magic-saas/prototype/Ui.tsx',
  ]) {
    const src = readUi(rel);
    assert.doesNotMatch(src, /MotionTabList[\s\S]*?scrollbar-thin/, `${rel} tab strip must not use scrollbar-thin`);
  }

  // Reports, Product dialog tabs, Brand & SaaS strips wire HorizontalScrollRail
  for (const rel of [
    'pages/Reports.tsx',
    'components/products/ProductInventoryDialogs.tsx',
    'components/brand/BrandNav.tsx',
    'components/brand/DesignGuideExamples.tsx',
    'components/brand/VisualComponentLibrary.tsx',
    'saas/components.tsx',
  ]) {
    const src = readUi(rel);
    assert.match(src, /<HorizontalScrollRail/, `${rel} should use HorizontalScrollRail`);
  }
});
