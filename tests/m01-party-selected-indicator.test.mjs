import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readParty = (name) => readFileSync(
  new URL(`../frontend/hisabiq-ui/src/components/parties/${name}`, import.meta.url),
  'utf8',
);

test('Party directory selected indicator: inset card + 280ms layoutId glide + avatar ring + right pointer + inverse-foreground chip', () => {
  for (const [file, layoutId] of [
    ['PartyDirectory.tsx', 'party-directory-active-card'],
    ['PartyDirectoryResponsive.tsx', 'party-directory-responsive-active-card'],
  ]) {
    const src = readParty(file);
    assert.match(src, /text-inverse-foreground/, `${file} must use text-inverse-foreground on active role chip`);
    assert.doesNotMatch(src, /bg-inverse text-white/, `${file} must not hardcode text-white on active role chip`);
    assert.doesNotMatch(src, /border-l-2/, `${file} must remove legacy flush border-l-2 indicator`);
    assert.match(src, /data-party-selected-card/, `${file} must render inset floating card indicator`);
    assert.match(src, new RegExp(`layoutId=\\{reducedMotion \\? undefined : '${layoutId}'\\}`), `${file} must wire ${layoutId}`);
    assert.match(src, /duration: reducedMotion \? 0 : 0\.28/, `${file} must use 280ms layoutId glide`);
    assert.match(src, /ring-2 ring-sidebar-primary ring-offset-2 ring-offset-card/, `${file} must render active avatar ring`);
    assert.match(src, /data-party-selected-pointer/, `${file} must render right-edge pointer chevron`);
  }
});
