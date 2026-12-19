import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readUi = (rel) => readFileSync(
  new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
  'utf8',
);

test('TopBar user menu shows logged-in staff/owner role badge and inline quick language switcher without navigating to Settings', () => {
  const topBar = readUi('components/layout/TopBar.tsx');

  // Role label formatting covers Owner, Cashier, Manager, Administrator, Staff
  assert.match(topBar, /ROLE_BANGLA/);
  assert.match(topBar, /owner:\s*'মালিক'/);
  assert.match(topBar, /cashier:\s*'ক্যাশিয়ার'/);
  assert.match(topBar, /function formatRoleLabel/);

  // User menu renders the role badge in both connectedAuth and shererp/preview menus
  const roleBadges = topBar.match(/data-topbar-user-role=""/g) ?? [];
  assert.equal(roleBadges.length, 2, 'Expected role badge in both connected and live/preview user menus');
  assert.match(topBar, /data-topbar-user-identity=""/);

  // Does not duplicate businessName/username directly underneath an identical userName
  assert.match(topBar, /shererpSubtitle\.trim\(\)\.toLowerCase\(\) !== userName\.trim\(\)\.toLowerCase\(\)/);

  // Inline quick language switcher updates personal settings directly via updatePersonal
  assert.match(topBar, /updatePersonal/);
  assert.match(topBar, /data-topbar-quick-language=""/);
  assert.match(topBar, /data-topbar-language-option=\{opt\.value\}/);
  assert.match(topBar, /updatePersonal\(\{ language: opt\.value \}\)/);
  assert.match(topBar, /value:\s*'English'/);
  assert.match(topBar, /value:\s*'English \+ Bangla'/);
  assert.match(topBar, /value:\s*'Bangla'/);

  // Quick language control is mounted in both connected and live/preview menus, and the old Settings link row is gone
  const quickMountCount = (topBar.match(/\{quickLanguageControl\}/g) ?? []).length;
  assert.equal(quickMountCount, 2, 'Expected quickLanguageControl in both connected and live/preview menus');
  assert.doesNotMatch(topBar, /label:\s*text\('Language','ভাষা'\)\s*\+\s*': '/);
});

test('TenantSettingsProvider restores saved personal language preference on reload in live SherERP mode', () => {
  const provider = readUi('settings/TenantSettingsProvider.tsx');
  assert.match(provider, /function readStoredPersonal\(\): PersonalSettings/);
  assert.match(provider, /mode === 'shererp'[\s\S]*?personal:\s*readStoredPersonal\(\)/);
});
