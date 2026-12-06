import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

function readUi(relPath) {
  return readFileSync(new URL(`../frontend/hisabiq-ui/src/${relPath}`, import.meta.url), 'utf8');
}

test('Wave 1 forms wire useActionFeedback and Button feedbackState across Purchases, Parties, and Expenses', () => {
  const billDialog = readUi('components/purchases/BillDialog.tsx');
  assert.match(billDialog, /import\s+\{\s*useActionFeedback\s*\}\s+from\s+['"]\.\.\/\.\.\/hooks\/useActionFeedback['"]/);
  assert.match(billDialog, /feedbackState=\{saveFeedbackState\}/);
  assert.match(billDialog, /workingLabel=/);
  assert.match(billDialog, /successLabel=/);

  const reviewDialog = readUi('components/TransactionReviewDialog.tsx');
  assert.match(reviewDialog, /import\s+\{\s*useActionFeedback\s*\}\s+from\s+['"]\.\.\/hooks\/useActionFeedback['"]/);
  assert.match(reviewDialog, /feedbackState=\{confirmFeedbackState\}/);

  const purchaseEditor = readUi('pages/PurchaseEditor.tsx');
  assert.match(purchaseEditor, /import\s+\{\s*useActionFeedback\s*\}\s+from\s+['"]\.\.\/hooks\/useActionFeedback['"]/);
  assert.match(purchaseEditor, /feedbackState=\{draftFeedbackState\}/);
  assert.match(purchaseEditor, /feedbackState=\{saveFeedbackState\}/);
  assert.match(purchaseEditor, /flashedPurchaseId:\s*purchase\.id/);

  const partyEditor = readUi('components/parties/PartyEditorDialog.tsx');
  assert.match(partyEditor, /import\s+\{\s*useActionFeedback\s*\}\s+from\s+['"]\.\.\/\.\.\/hooks\/useActionFeedback['"]/);
  assert.match(partyEditor, /feedbackState=\{saveFeedbackState\}/);

  const partyPayment = readUi('components/parties/PartyPaymentDialog.tsx');
  assert.match(partyPayment, /import\s+\{\s*useActionFeedback\s*\}\s+from\s+['"]\.\.\/\.\.\/hooks\/useActionFeedback['"]/);
  assert.match(partyPayment, /feedbackState=\{submitFeedbackState\}/);

  const expenses = readUi('pages/Expenses.tsx');
  assert.match(expenses, /import\s+\{\s*useActionFeedback\s*\}\s+from\s+['"]\.\.\/hooks\/useActionFeedback['"]/);
  assert.match(expenses, /feedbackState=\{categoryFeedbackState\}/);
});

test('Wave 1 tables and lists wire useRowFlash / rowFlashProps across Purchases, Parties, and Expenses', () => {
  const purchases = readUi('pages/Purchases.tsx');
  assert.match(purchases, /import\s+\{\s*useRowFlash\s*\}\s+from\s+['"]\.\.\/hooks\/useRowFlash['"]/);
  assert.match(purchases, /\{\.\.\.rowProps\(p\.id\)\}/);
  assert.match(purchases, /flashRow\(p\.id\)/);
  assert.match(purchases, /flashRow\(flashedPurchaseId\)/);

  const expenses = readUi('pages/Expenses.tsx');
  assert.match(expenses, /import\s+\{\s*useRowFlash\s*\}\s+from\s+['"]\.\.\/hooks\/useRowFlash['"]/);
  assert.match(expenses, /\{\.\.\.rowProps\(expense\.id\)\}/);
  assert.match(expenses, /flashRow\(expense\.id\)/);

  const parties = readUi('pages/Parties.tsx');
  assert.match(parties, /import\s+\{\s*useRowFlash\s*\}\s+from\s+['"]\.\.\/hooks\/useRowFlash['"]/);
  assert.match(parties, /flashedPartyId=\{partyFlash\.flashedId\}/);
  assert.match(parties, /flashedRowId=\{ledgerFlash\.flashedId\}/);

  const partyDir = readUi('components/parties/PartyDirectory.tsx');
  assert.match(partyDir, /rowFlashProps\(flashedPartyId === p\.id\)/);

  const partyDirResp = readUi('components/parties/PartyDirectoryResponsive.tsx');
  assert.match(partyDirResp, /rowFlashProps\(flashedPartyId === p\.id\)/);

  const ledgerTable = readUi('components/parties/LedgerTable.tsx');
  assert.match(ledgerTable, /rowFlashProps\(flashedRowId === row\.id\)/);

  const ledgerTableResp = readUi('components/parties/LedgerTableResponsive.tsx');
  assert.match(ledgerTableResp, /rowFlashProps\(flashedRowId === row\.id\)/);

  const partyDetail = readUi('components/parties/PartyDetail.tsx');
  assert.match(partyDetail, /flashedRowId=\{flashedRowId\}/);

  const partyDetailResp = readUi('components/parties/PartyDetailResponsive.tsx');
  assert.match(partyDetailResp, /flashedRowId=\{flashedRowId\}/);
});

test('Wave 1 touched components never block dialogs or saves with artificial setTimeout delays', () => {
  const files = [
    'components/purchases/BillDialog.tsx',
    'components/TransactionReviewDialog.tsx',
    'pages/PurchaseEditor.tsx',
    'pages/Purchases.tsx',
    'components/parties/PartyEditorDialog.tsx',
    'components/parties/PartyPaymentDialog.tsx',
    'pages/Parties.tsx',
    'pages/Expenses.tsx',
  ];
  for (const file of files) {
    const src = readUi(file);
    assert.doesNotMatch(src, /setTimeout\s*\(/, `${file} should delegate timers to useActionFeedback/useRowFlash and never delay saves`);
  }
});
