import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readUi = (rel) => readFileSync(
  new URL(`../frontend/hisabiq-ui/${rel}`, import.meta.url),
  'utf8',
);

test('Corporate Dark UI consistency: sky-blue sidebar icons, white active tabs, unified Switch/SettingsToggle, and dark-safe tooltips', () => {
  const tailwind = readUi('tailwind.config.js');
  const theme = readUi('src/theme.css');
  const presets = readUi('src/styles/theme-presets.css');
  const logo = readUi('src/components/brand/Logo.tsx');
  const settingsTabs = readUi('src/settings/SettingsTabs.tsx');
  const motionTabs = readUi('src/motion/MotionTabList.tsx');
  const settingsNav = readUi('src/settings/magic/SettingsNav.tsx');
  const settingsDir = readUi('src/settings/SettingsDirectory.tsx');
  const sharedSwitch = readUi('src/components/Switch.tsx');
  const settingsToggle = readUi('src/settings/magic/SettingsToggle.tsx');
  const settingsUi = readUi('src/settings/ui.tsx');
  const tooltip = readUi('src/components/Tooltip.tsx');

  // 1. Dedicated --color-sidebar-primary wired through Tailwind, Logo, and navigation active icons
  assert.match(tailwind, /'sidebar-primary':\s*'rgb\(var\(--color-sidebar-primary\) \/ <alpha-value>\)'/);
  assert.match(theme, /--color-sidebar-primary:\s*13 124 116;/);
  assert.match(theme, /--color-sidebar-primary:\s*61 184 172;/);
  assert.match(theme, /--sidebar-primary:\s*rgb\(var\(--color-sidebar-primary\)\);/);
  assert.match(presets, /:root\.dark\[data-palette="corporate"\][\s\S]*?--color-sidebar-primary:\s*147 197 253;/);
  assert.match(logo, /var\(--sidebar-primary\)/);
  assert.match(settingsNav, /text-sidebar-primary/);
  assert.match(settingsDir, /text-sidebar-primary/);

  // 2. Corporate Dark active tabs render white text with bright sky-blue indicator and high-contrast .text-primary
  assert.match(presets, /:root\.dark\[data-palette="corporate"\]\s+\.text-primary\s*\{\s*color:\s*rgb\(147 197 253\);/);
  assert.match(presets, /:root\.dark\[data-palette="corporate"\]\s+\[role="tab"\]\[aria-selected="true"\]\s*\{\s*color:\s*rgb\(248 250 252\);/);
  assert.match(settingsTabs, /text-primary dark:text-ink/);
  assert.match(motionTabs, /bg-sidebar-primary/);

  // 3. Switch.tsx and SettingsToggle.tsx share consistent 42x24 track, 18px white thumb, and primary ON color
  assert.match(sharedSwitch, /h-6 w-\[42px\]/);
  assert.match(sharedSwitch, /size-\[18px\]/);
  assert.match(sharedSwitch, /bg-white shadow-sm/);
  assert.doesNotMatch(sharedSwitch, /bg-background/);
  assert.match(settingsToggle, /h-6 w-\[42px\]/);
  assert.match(settingsToggle, /size-\[18px\]/);
  assert.match(settingsToggle, /bg-primary/);
  assert.match(settingsToggle, /data-slot="switch-thumb"/);
  assert.match(presets, /:root\.dark\[data-palette="zinc"\]\s+\[data-slot="switch"\]:is\(\[data-checked\], \[data-state="checked"\]\)\s+\[data-slot="switch-thumb"\]/);

  // 4. Tooltips never pair dark-inverting bg-ink/bg-inverse with hardcoded text-white
  assert.match(settingsUi, /role="tooltip"[\s\S]*?border border-border bg-inverse[\s\S]*?text-inverse-foreground/);
  assert.doesNotMatch(settingsUi, /role="tooltip"[\s\S]*?bg-ink[\s\S]*?text-white/);
  assert.match(tooltip, /role="tooltip"[\s\S]*?bg-inverse[\s\S]*?text-inverse-foreground/);
  assert.doesNotMatch(tooltip, /role="tooltip"[\s\S]*?bg-inverse[\s\S]*?text-white/);
});
