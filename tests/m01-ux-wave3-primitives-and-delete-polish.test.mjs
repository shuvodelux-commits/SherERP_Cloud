import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

function readUi(relPath) {
  return readFileSync(new URL(`../frontend/hisabiq-ui/src/${relPath}`, import.meta.url), 'utf8');
}

test('TableRow exposes opt-in flash prop wired to rowFlashProps while preserving forwarded ref and props', () => {
  const table = readUi('components/Table.tsx');
  assert.match(table, /import\s+\{\s*rowFlashProps\s*\}\s+from\s+['"]\.\.\/hooks\/useRowFlash['"]/);
  assert.match(table, /export type TableRowProps\s*=/);
  assert.match(table, /flash\?:\s*boolean/);
  assert.match(table, /export const TableRow\s*=\s*forwardRef/);
  assert.match(table, /<DesignTableRow\s+\{\.\.\.rowFlashProps\(Boolean\(flash\)\)\}\s+\{\.\.\.props\}\s+ref=\{ref\}\s*\/>/);
});

test('Dialog and FloatingPanel align on refined shared ERP animation tokens (250ms modal, 200ms/150ms dropdown) and respect reduced motion', () => {
  const motion = readUi('motion/sababMotion.ts');
  assert.match(motion, /fast:\s*100/);
  assert.match(motion, /normal:\s*150/);
  assert.match(motion, /dropdown:\s*200/);
  assert.match(motion, /modal:\s*250/);
  assert.match(motion, /drawer:\s*350/);
  assert.match(motion, /page:\s*400/);
  assert.match(motion, /stagger:\s*30/);

  const dialog = readUi('components/Dialog.tsx');
  assert.match(dialog, /import\s+\{[^}]*sababDurationMs[^}]*\}\s+from\s+['"]\.\.\/motion\/sababMotion['"]/);
  assert.match(dialog, /duration:\s*sababDurationMs\.modal/);
  assert.match(dialog, /duration:\s*sababDuration\.modal/);
  assert.match(dialog, /data-dialog-entry-duration=\{reduceMotion\?'0':String\(sababDurationMs\.modal\)\}/);

  const panel = readUi('components/layout/FloatingPanel.tsx');
  assert.match(panel, /import\s+\{[^}]*sababDuration[^}]*sababDurationMs[^}]*sababEase[^}]*\}\s+from\s+['"]\.\.\/\.\.\/motion\/sababMotion['"]/);
  assert.match(panel, /duration:\s*reducedMotion\s*\?\s*0\s*:\s*sababDuration\.dropdown/);
  assert.match(panel, /duration:\s*reducedMotion\s*\?\s*0\s*:\s*sababDuration\.dropdownExit/);
  assert.match(panel, /data-floating-panel-duration=\{reducedMotion\s*\?\s*'0'\s*:\s*String\(sababDurationMs\.dropdown\)\}/);

  const designDoc = readFileSync(new URL('../docs/design-system/HISABIQ_SHERERP.md', import.meta.url), 'utf8');
  assert.match(designDoc, /--duration-fast:\s*100ms/);
  assert.match(designDoc, /--duration-modal:\s*250ms/);
  assert.match(designDoc, /--duration-drawer:\s*350ms/);
  assert.match(designDoc, /--stagger-delay:\s*30ms/);
});

test('SourceDeleteAction, ActionMenuItem, and useRecoveryDelete wire tactile feedback with zero artificial delays', () => {
  const actionMenu = readUi('components/layout/ActionMenu.tsx');
  assert.match(actionMenu, /active:scale-\[0\.98\]/);
  assert.match(actionMenu, /motion-reduce:transition-none/);

  const sourceDelete = readUi('deletion/SourceDeleteAction.tsx');
  assert.match(sourceDelete, /import\s+\{\s*useActionFeedback\s*\}\s+from\s+['"]\.\.\/hooks\/useActionFeedback['"]/);
  assert.match(sourceDelete, /data-hisabiq-feedback=\{deleteFeedbackState\}/);
  assert.match(sourceDelete, /aria-busy=\{isWorking\|\|undefined\}/);
  assert.doesNotMatch(sourceDelete, /setTimeout\s*\(/);

  const recoveryDelete = readUi('recovery/useRecoveryDelete.tsx');
  assert.match(recoveryDelete, /import\s+\{\s*useActionFeedback\s*\}\s+from\s+['"]\.\.\/hooks\/useActionFeedback['"]/);
  assert.match(recoveryDelete, /feedbackState=\{deleteFeedbackState\}/);
  assert.match(recoveryDelete, /workingLabel=/);
  assert.match(recoveryDelete, /successLabel=/);
  assert.doesNotMatch(recoveryDelete, /setTimeout\s*\(/);
});
