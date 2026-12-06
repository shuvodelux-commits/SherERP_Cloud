import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('useRowFlash.ts exports DEFAULT_ROW_FLASH_MS, rowFlashProps, and useRowFlash with timer cleanup', () => {
  const hook = readFileSync(
    new URL('../frontend/hisabiq-ui/src/hooks/useRowFlash.ts', import.meta.url),
    'utf8',
  );
  assert.match(hook, /export const DEFAULT_ROW_FLASH_MS = 1400/);
  assert.match(hook, /export function rowFlashProps/);
  assert.match(hook, /'data-hisabiq-row-flash': 'success'/);
  assert.match(hook, /export function useRowFlash/);
  assert.match(hook, /globalThis\.clearTimeout/);
});

test('buttonFeedback.css defines soft green row flash without positional travel and respects reduced motion', () => {
  const css = readFileSync(
    new URL('../frontend/hisabiq-ui/src/motion/buttonFeedback.css', import.meta.url),
    'utf8',
  );
  assert.match(css, /\[data-hisabiq-row-flash="success"\]/);
  assert.match(css, /@keyframes hisabiq-row-flash-success/);
  assert.match(css, /rgba\(22,\s*163,\s*74,\s*0\.18\)/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);

  const rowKeyframes = css.slice(css.indexOf('@keyframes hisabiq-row-flash-success'));
  const blockEnd = rowKeyframes.indexOf('@media');
  const keyframeBody = blockEnd > 0 ? rowKeyframes.slice(0, blockEnd) : rowKeyframes;
  assert.doesNotMatch(keyframeBody, /transform\s*:/);
});
