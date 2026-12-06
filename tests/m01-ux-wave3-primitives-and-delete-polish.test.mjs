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

test('Dialog and FloatingPanel align on smooth 250-300ms Sabab overlay motion and respect reduced motion', () => {
  const motion = readUi('motion/sababMotion.ts');
  assert.match(motion, /export const sababOverlayDurationMs\s*=\s*260/);
  assert.match(motion, /fast:\s*0\.25/);

  const dialog = readUi('components/Dialog.tsx');
  assert.match(dialog, /import\s+\{[^}]*sababOverlayDurationMs[^}]*\}\s+from\s+['"]\.\.\/motion\/sababMotion['"]/);
  assert.match(dialog, /duration:\s*sababOverlayDurationMs/);
  assert.match(dialog, /duration:\s*sababDuration\.fast/);
  assert.match(dialog, /data-dialog-entry-duration=\{reduceMotion\?'0':String\(sababOverlayDurationMs\)\}/);

  const panel = readUi('components/layout/FloatingPanel.tsx');
  assert.match(panel, /import\s+\{[^}]*sababDuration[^}]*sababEase[^}]*sababOverlayDurationMs[^}]*\}\s+from\s+['"]\.\.\/\.\.\/motion\/sababMotion['"]/);
  assert.match(panel, /duration:\s*reducedMotion\s*\?\s*0\s*:\s*sababDuration\.fast/);
  assert.match(panel, /data-floating-panel-duration=\{reducedMotion\s*\?\s*'0'\s*:\s*String\(sababOverlayDurationMs\)\}/);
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
