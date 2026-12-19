import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readParty = (name) => readFileSync(
  new URL(`../frontend/hisabiq-ui/src/components/parties/${name}`, import.meta.url),
  'utf8',
);

test('Party directory selected indicator (Style 2): soft wash + 280ms layoutId glide + avatar ring & dot + inverse-foreground chip', () => {
  for (const [file, layoutId] of [
    ['PartyDirectory.tsx', 'party-directory-active-card'],
    ['PartyDirectoryResponsive.tsx', 'party-directory-responsive-active-card'],
  ]) {
    const src = readParty(file);
    assert.match(src, /text-inverse-foreground/, `${file} must use text-inverse-foreground on active role chip`);
    assert.doesNotMatch(src, /bg-inverse text-white/, `${file} must not hardcode text-white on active role chip`);
    assert.doesNotMatch(src, /border-l-2/, `${file} must not render legacy flush border-l-2 indicator`);
    assert.doesNotMatch(src, /data-party-selected-pointer/, `${file} must omit right pointer chevron in Style 2`);
    assert.match(src, /data-party-selected-wash/, `${file} must render borderless soft wash indicator`);
    assert.match(src, /data-party-selected-dot/, `${file} must render avatar active dot`);
    assert.match(src, new RegExp(`layoutId=\\{reducedMotion \\? undefined : '${layoutId}'\\}`), `${file} must wire ${layoutId}`);
    assert.match(src, /duration: reducedMotion \? 0 : 0\.28/, `${file} must use 280ms layoutId glide`);
    assert.match(src, /ring-2 ring-sidebar-primary ring-offset-2 ring-offset-card/, `${file} must render active avatar ring`);
  }
});
