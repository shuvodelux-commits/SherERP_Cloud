import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PARTY_PHOTO_DIMENSION,
  PARTY_PHOTO_MAX_BYTES,
  computeSquareCropRect,
  sanitizePartyPhotoDataUrl,
  validatePartyPhotoFile,
} from '../frontend/hisabiq-ui/src/utils/partyPhotoUpload.ts';

const REPO_ROOT = process.cwd();
const UI = join(REPO_ROOT, 'frontend/hisabiq-ui/src');
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const TINY_WEBP_DATA_URL =
  'data:image/webp;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test('SB-RECEIPT-04-T01 (R11, R12): partyPhotoUpload.ts validates raster-only data URIs (<=96 KB), rejects SVG/URLs/oversize & computes 256x256 center square crop', () => {
  assert.equal(PARTY_PHOTO_DIMENSION, 256);
  assert.equal(PARTY_PHOTO_MAX_BYTES, 98_304);

  assert.equal(sanitizePartyPhotoDataUrl(TINY_PNG_DATA_URL), TINY_PNG_DATA_URL);
  assert.equal(sanitizePartyPhotoDataUrl(TINY_WEBP_DATA_URL), TINY_WEBP_DATA_URL);
  assert.equal(sanitizePartyPhotoDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='), '');
  assert.equal(sanitizePartyPhotoDataUrl('javascript:alert(1)'), '');
  assert.equal(sanitizePartyPhotoDataUrl('https://evil.example/photo.png'), '');
  assert.equal(sanitizePartyPhotoDataUrl('data:image/png;base64,***invalid***'), '');
  assert.equal(sanitizePartyPhotoDataUrl(`data:image/jpeg;base64,${'A'.repeat(132_000)}`), '');
  assert.equal(sanitizePartyPhotoDataUrl(undefined), '');

  // Center square crop math
  assert.deepEqual(computeSquareCropRect(800, 600), { sx: 100, sy: 0, sw: 600, sh: 600 });
  assert.deepEqual(computeSquareCropRect(400, 1000), { sx: 0, sy: 300, sw: 400, sh: 400 });
  assert.deepEqual(computeSquareCropRect(256, 256), { sx: 0, sy: 0, sw: 256, sh: 256 });

  // File pre-validation blocks SVG and huge files
  assert.equal(validatePartyPhotoFile({ type: 'image/svg+xml', size: 1024 }).ok, false);
  assert.equal(validatePartyPhotoFile({ type: 'text/html', size: 1024 }).ok, false);
  assert.equal(validatePartyPhotoFile({ type: 'image/jpeg', size: 20 * 1024 * 1024 }).ok, false);
  assert.equal(validatePartyPhotoFile({ type: 'image/jpeg', size: 500 * 1024 }).ok, true);
  assert.equal(validatePartyPhotoFile({ type: 'image/webp', size: 120 * 1024 }).ok, true);
});

test('SB-RECEIPT-04-T02 (R11): PartyAvatar.tsx sanitizes image via sanitizePartyPhotoDataUrl before rendering <img>', () => {
  const src = readFileSync(join(UI, 'components/PartyAvatar.tsx'), 'utf8');
  assert.ok(src.includes('sanitizePartyPhotoDataUrl'), 'PartyAvatar must import and use sanitizePartyPhotoDataUrl');
  assert.ok(src.includes('const safeImage = sanitizePartyPhotoDataUrl(image)'), 'PartyAvatar must guard image src');
  assert.ok(src.includes('src={safeImage}'), 'PartyAvatar must render sanitized image only');
});

test('SB-RECEIPT-04-T03 (R12 + Premium UX): PartyEditorDialog.tsx wires 256x256 photo picker, preview, remove control & Premium Plan lock notice', () => {
  const src = readFileSync(join(UI, 'components/parties/PartyEditorDialog.tsx'), 'utf8');
  assert.ok(src.includes('compressPartyPhotoFile'), 'PartyEditorDialog must use compressPartyPhotoFile');
  assert.ok(src.includes('PartyAvatar'), 'PartyEditorDialog must render PartyAvatar preview');
  assert.ok(src.includes('data-testid="party-photo-input"'), 'PartyEditorDialog must expose file input testid');
  assert.ok(src.includes('data-testid="party-photo-remove-btn"'), 'PartyEditorDialog must expose remove photo button');
  assert.ok(src.includes('partyPhotosUnlocked'), 'PartyEditorDialog must check partyPhotosUnlocked entitlement');
  assert.ok(src.includes('data-testid="party-photo-premium-badge"'), 'PartyEditorDialog must display Premium Plan badge/lock notice');
});

test('SB-RECEIPT-04-T04 (Live Hydration & Persistence): shererp-live-store.ts hydrates photoDataUrl + Premium entitlements and posts to /api/owner/parties/photo', () => {
  const src = readFileSync(join(UI, 'integration/shererp-live-store.ts'), 'utf8');
  assert.ok(src.includes('partyPhotosUnlocked'), 'SherErpHydratedSettings must parse partyPhotosUnlocked');
  assert.ok(src.includes('multiRoleReceiptBalanceUnlocked'), 'SherErpHydratedSettings must parse multiRoleReceiptBalanceUnlocked');
  assert.ok(src.includes('photoDataUrl'), 'Live party hydration must read photoDataUrl into Party.image');
  assert.ok(src.includes('/api/owner/parties/photo'), 'Live store must persist Party photos to POST /api/owner/parties/photo');
  assert.ok(src.includes('sanitizePartyPhotoDataUrl'), 'Live store must sanitize hydrated photoDataUrl');
});

test('SB-RECEIPT-04-T05 (Premium Lock UX for Multi-Role Balance): Settings & PartyTransactionReceiptBar show Premium lock when multiRoleReceiptBalanceUnlocked is false', () => {
  const liveSettingsSrc = readFileSync(join(UI, 'settings/magic/LiveSettingsSection.tsx'), 'utf8');
  assert.ok(liveSettingsSrc.includes('multiRoleReceiptBalanceUnlocked'), 'LiveSettingsSection must read multiRoleReceiptBalanceUnlocked');
  assert.ok(liveSettingsSrc.includes('data-settings-premium-lock="showMultiRoleBalanceOnReceipts"'), 'LiveSettingsSection must render Premium lock notice for showMultiRoleBalanceOnReceipts');

  const receiptBarSrc = readFileSync(join(UI, 'components/parties/PartyTransactionReceiptBar.tsx'), 'utf8');
  assert.ok(receiptBarSrc.includes('multiRoleUnlocked'), 'PartyTransactionReceiptBar must accept multiRoleUnlocked prop');
  assert.ok(receiptBarSrc.includes('data-testid="party-receipt-multi-role-premium-lock"'), 'PartyTransactionReceiptBar must render Premium badge when locked');

  const partyDeskSrc = readFileSync(join(UI, 'components/parties/PartyDetail.tsx'), 'utf8');
  const partyRespSrc = readFileSync(join(UI, 'components/parties/PartyDetailResponsive.tsx'), 'utf8');
  assert.ok(partyDeskSrc.includes('multiRoleReceiptBalanceUnlocked'), 'PartyDetail must read multiRoleReceiptBalanceUnlocked');
  assert.ok(partyRespSrc.includes('multiRoleReceiptBalanceUnlocked'), 'PartyDetailResponsive must read multiRoleReceiptBalanceUnlocked');
});

test('SB-RECEIPT-04-T06 (Super-review polish): Sales.tsx passes showMultiRoleBalanceOnReceipts on printInvoice and partyReceiptHelper.ts removes redundant branch', () => {
  const salesSrc = readFileSync(join(UI, 'pages/Sales.tsx'), 'utf8');
  const calls = salesSrc.match(/printInvoice\([^)]+\)/g) || [];
  assert.ok(calls.length >= 6, `Expected >= 6 printInvoice call sites, found ${calls.length}`);
  for (const call of calls) {
    assert.ok(
      call.includes('showMultiRoleBalance'),
      `Every Sales.tsx printInvoice call must pass showMultiRoleBalance flag: ${call}`,
    );
  }

  const helperSrc = readFileSync(join(UI, 'utils/partyReceiptHelper.ts'), 'utf8');
  assert.ok(!helperSrc.includes('isPayablePrimary'), 'Redundant isPayablePrimary if/else branch must be removed');
});
