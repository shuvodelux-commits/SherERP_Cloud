import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('buttonFeedback.css defines shared ERP animation tokens, working/success states, and reduced-motion rules', () => {
  const css = readFileSync(
    new URL('../frontend/hisabiq-ui/src/motion/buttonFeedback.css', import.meta.url),
    'utf8',
  );
  assert.match(css, /--duration-fast:\s*100ms/);
  assert.match(css, /--duration-normal:\s*150ms/);
  assert.match(css, /--duration-dropdown:\s*200ms/);
  assert.match(css, /--duration-modal:\s*250ms/);
  assert.match(css, /--duration-drawer:\s*350ms/);
  assert.match(css, /--duration-page:\s*400ms/);
  assert.match(css, /--ease-standard:\s*cubic-bezier\(0\.2,\s*0,\s*0,\s*1\)/);
  assert.match(css, /--ease-enter:\s*cubic-bezier\(0,\s*0,\s*0\.2,\s*1\)/);
  assert.match(css, /--ease-exit:\s*cubic-bezier\(0\.4,\s*0,\s*1,\s*1\)/);
  assert.match(css, /--stagger-delay:\s*30ms/);
  assert.match(css, /--hisabiq-ease-spring:\s*cubic-bezier\(0\.22,\s*1,\s*0\.36,\s*1\)/);
  assert.match(css, /\[data-hisabiq-feedback="working"\]/);
  assert.match(css, /\[data-hisabiq-feedback="success"\]/);
  assert.match(css, /\[data-hisabiq-feedback="error"\]/);
  assert.match(css, /\[data-hisabiq-feedback="returning"\]/);
  assert.match(css, /@keyframes hisabiq-draw-tick/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
});

test('useActionFeedback.ts exports ActionFeedbackState, 250-300ms spinner/settle defaults, and timer cleanup', () => {
  const hook = readFileSync(
    new URL('../frontend/hisabiq-ui/src/hooks/useActionFeedback.ts', import.meta.url),
    'utf8',
  );
  assert.match(hook, /export type ActionFeedbackState = 'idle' \| 'working' \| 'success' \| 'returning' \| 'error'/);
  assert.match(hook, /minWorkingMs:\s*280/);
  assert.match(hook, /successHoldMs:\s*1000/);
  assert.match(hook, /returnSettleMs:\s*300/);
  assert.match(hook, /startWorking/);
  assert.match(hook, /export function useActionFeedback/);
  assert.match(hook, /globalThis\.clearTimeout/);
});

test('Button.tsx preserves HisabIQ attributes while adding stateful working spinner and green animated tick', () => {
  const btn = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/Button.tsx', import.meta.url),
    'utf8',
  );
  assert.match(btn, /data-hisabiq-button=""/);
  assert.match(btn, /data-hisabiq-size=\{size \?\? 'default'\}/);
  assert.match(btn, /data-hisabiq-variant=\{variant \?\? 'default'\}/);
  assert.match(btn, /data-hisabiq-feedback=\{feedbackState\}/);
  assert.match(btn, /aria-busy=\{isWorking \|\| undefined\}/);
  assert.match(btn, /hisabiq-btn-tick-path/);
  assert.match(btn, /Loader2/);
  assert.match(btn, /className=\{`hisabiq-button hisabiq-btn-tactile \$\{className\}`\}/);
});

test('SaveBar.tsx wires useActionFeedback and index.tsx loads buttonFeedback.css', () => {
  const saveBar = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/magic/SaveBar.tsx', import.meta.url),
    'utf8',
  );
  const entry = readFileSync(
    new URL('../frontend/hisabiq-ui/src/index.tsx', import.meta.url),
    'utf8',
  );
  assert.match(saveBar, /useActionFeedback/);
  assert.match(saveBar, /feedbackState=\{buttonFeedbackState\}/);
  assert.match(saveBar, /workingLabel="Saving…"/);
  assert.match(saveBar, /successLabel=\{savedLabel\}/);
  assert.match(saveBar, /role="status" aria-live="polite"/);
  assert.match(entry, /import "\.\/motion\/buttonFeedback\.css";/);
});
