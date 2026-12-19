import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createCloudBackupSnapshot,
  downloadCloudBackupSnapshot,
  fetchCloudBackupSnapshots,
  fetchCloudBackupStatus,
  formatBackupBytes,
  formatBackupTimestamp,
  verifyCloudBackupSnapshot,
} from '../frontend/hisabiq-ui/src/integration/shererp-r2-backup-client.ts';

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

test('M12 Settings Cloud Backup client: handles offline, 404 disabled, 401/403 owner-only, and live status/snapshots', async () => {
  // 1. Offline short-circuits without calling fetch
  let fetchCalled = false;
  const offlineStatus = await fetchCloudBackupStatus({
    isOnline: () => false,
    fetchImpl: async () => { fetchCalled = true; return jsonResponse({}); },
  });
  assert.equal(offlineStatus.source, 'offline');
  assert.equal(fetchCalled, false);

  // 2. 404 flag-OFF -> disabled
  const disabledStatus = await fetchCloudBackupStatus({
    isOnline: () => true,
    fetchImpl: async () => jsonResponse({ success: false }, 404),
  });
  assert.equal(disabledStatus.source, 'disabled');

  // 3. 403 Staff session -> owner-only
  const staffStatus = await fetchCloudBackupStatus({
    isOnline: () => true,
    fetchImpl: async () => jsonResponse({ success: false, code: 'OWNER_SESSION_REQUIRED' }, 403),
  });
  assert.equal(staffStatus.source, 'owner-only');

  // 4. 401 -> unauthorized
  const unauthSnaps = await fetchCloudBackupSnapshots({
    isOnline: () => true,
    fetchImpl: async () => jsonResponse({ success: false }, 401),
  });
  assert.equal(unauthSnaps.source, 'unauthorized');

  // 5. Live status & snapshot listing (verifies zero query params + same-origin credentials)
  const seenRequests = [];
  const mockFetch = async (url, init = {}) => {
    seenRequests.push({ url, method: init.method, credentials: init.credentials });
    if (url === '/api/owner/backup/r2/status') {
      return jsonResponse({
        success: true,
        data: {
          enabled: true,
          bucketBound: true,
          encryptionKeyConfigured: true,
          ready: true,
          format: 'hbr2-aes-256-gcm-gzip',
          shopId: 'shop-001',
          latestSnapshotId: 'snap-20261218T160000Z-abcdef12',
          snapshotCount: 1,
          updatedAtMs: 1797609600000,
        },
      });
    }
    if (url === '/api/owner/backup/r2/snapshots') {
      return jsonResponse({
        success: true,
        data: {
          shopId: 'shop-001',
          latestSnapshotId: 'snap-20261218T160000Z-abcdef12',
          updatedAtMs: 1797609600000,
          snapshots: [
            {
              snapshotId: 'snap-20261218T160000Z-abcdef12',
              utcDate: '2026-12-18',
              createdAtMs: 1797609600000,
              tableCount: 28,
              totalRows: 1420,
              plaintextBytes: 420000,
              compressedBytes: 68000,
              encryptedBytes: 68066,
              plaintextSha256: 'a'.repeat(64),
              ciphertextSha256: 'b'.repeat(64),
            },
          ],
        },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const liveStatus = await fetchCloudBackupStatus({ isOnline: () => true, fetchImpl: mockFetch });
  assert.equal(liveStatus.source, 'live');
  assert.equal(liveStatus.status?.ready, true);
  assert.equal(liveStatus.status?.snapshotCount, 1);

  const liveSnaps = await fetchCloudBackupSnapshots({ isOnline: () => true, fetchImpl: mockFetch });
  assert.equal(liveSnaps.source, 'live');
  assert.equal(liveSnaps.snapshots.length, 1);
  assert.equal(liveSnaps.snapshots[0].totalRows, 1420);

  for (const req of seenRequests) {
    assert.equal(req.url.includes('?'), false, 'Cloud backup client must never send URL query strings');
    assert.equal(req.credentials, 'same-origin');
  }
});

test('M12 Settings Cloud Backup client: create, verify (200 & 422), and binary download work accurately', async () => {
  const snapId = 'snap-20261218T163000Z-11223344';
  const created = await createCloudBackupSnapshot({
    isOnline: () => true,
    fetchImpl: async (url, init) => {
      assert.equal(url, '/api/owner/backup/r2/snapshot');
      assert.equal(init?.method, 'POST');
      assert.equal(init?.body, '{}');
      return jsonResponse({
        success: true,
        data: {
          shopId: 'shop-001',
          snapshotId: snapId,
          utcDate: '2026-12-18',
          createdAtMs: 1797611400000,
          tableCount: 30,
          totalRows: 2150,
          plaintextBytes: 512000,
          compressedBytes: 82000,
          encryptedBytes: 82066,
          plaintextSha256: 'c'.repeat(64),
          ciphertextSha256: 'd'.repeat(64),
        },
      }, 201);
    },
  });
  assert.equal(created.ok, true);
  assert.equal(created.status, 201);
  assert.equal(created.snapshot?.snapshotId, snapId);
  assert.equal(created.snapshot?.totalRows, 2150);

  const verifiedOk = await verifyCloudBackupSnapshot(snapId, {
    isOnline: () => true,
    fetchImpl: async (url, init) => {
      assert.equal(url, '/api/owner/backup/r2/verify');
      assert.deepEqual(JSON.parse(String(init?.body)), { snapshotId: snapId });
      return jsonResponse({
        success: true,
        data: {
          verified: true,
          snapshotId: snapId,
          tableCount: 30,
          totalRows: 2150,
          plaintextBytes: 512000,
          encryptedBytes: 82066,
          plaintextSha256: 'c'.repeat(64),
          ciphertextSha256: 'd'.repeat(64),
        },
      });
    },
  });
  assert.equal(verifiedOk.ok, true);
  assert.equal(verifiedOk.verified, true);
  assert.equal(verifiedOk.tableCount, 30);

  const verifiedTampered = await verifyCloudBackupSnapshot(snapId, {
    isOnline: () => true,
    fetchImpl: async () => jsonResponse({
      success: false,
      code: 'BACKUP_VERIFICATION_FAILED',
      message: 'Encrypted backup failed integrity or key verification.',
    }, 422),
  });
  assert.equal(verifiedTampered.ok, false);
  assert.equal(verifiedTampered.verified, false);
  assert.equal(verifiedTampered.status, 422);
  assert.equal(verifiedTampered.code, 'BACKUP_VERIFICATION_FAILED');

  const sampleEncrypted = new Uint8Array([0x48, 0x42, 0x52, 0x32, 0x01, 0x01, 0xde, 0xad, 0xbe, 0xef]);
  const downloaded = await downloadCloudBackupSnapshot('latest', {
    isOnline: () => true,
    fetchImpl: async (url, init) => {
      assert.equal(url, '/api/owner/backup/r2/download');
      assert.deepEqual(JSON.parse(String(init?.body)), { snapshotId: 'latest' });
      return new Response(sampleEncrypted, {
        status: 200,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename="hisabiq-shop-001-${snapId}.hbr2.enc"`,
          'X-Backup-Snapshot-Id': snapId,
          'X-Backup-Ciphertext-Sha256': 'd'.repeat(64),
        },
      });
    },
  });
  assert.equal(downloaded.ok, true);
  assert.equal(downloaded.filename, `hisabiq-shop-001-${snapId}.hbr2.enc`);
  assert.equal(downloaded.snapshotId, snapId);
  assert.deepEqual(downloaded.bytes, sampleEncrypted);

  assert.equal(formatBackupBytes(0), '0 B');
  assert.equal(formatBackupBytes(512), '512 B');
  assert.equal(formatBackupBytes(2048), '2.0 KB');
  assert.equal(formatBackupBytes(2 * 1024 * 1024), '2.00 MB');
  assert.equal(formatBackupTimestamp(null), '—');
  assert.notEqual(formatBackupTimestamp(1797611400000), '—');
});

test('M12 Settings Cloud Backup UI: CloudBackupCard mounts in DataSettings, maps session feature, and keeps clean user-facing copy', () => {
  const cardSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/CloudBackupCard.tsx', import.meta.url),
    'utf8',
  );
  const dataSettingsSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/DataSettings.tsx', import.meta.url),
    'utf8',
  );
  const bridgeSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/integration/shererp-session-bridge.ts', import.meta.url),
    'utf8',
  );

  // Wired into DataSettings & session feature map
  assert.match(dataSettingsSrc, /import \{ CloudBackupCard \} from "\.\/CloudBackupCard";/);
  assert.match(dataSettingsSrc, /<CloudBackupCard \/>/);
  assert.match(bridgeSrc, /\['r2BackupEnabled', 'r2-backup'\]/);

  // Uses calm tactile feedback + bilingual copy + all 3 primary user actions
  assert.match(cardSrc, /useActionFeedback/);
  assert.match(cardSrc, /data-cloud-backup-card/);
  assert.match(cardSrc, /data-cloud-backup-create/);
  assert.match(cardSrc, /handleCreateBackup/);
  assert.match(cardSrc, /handleVerifySnapshot/);
  assert.match(cardSrc, /handleDownloadSnapshot/);

  // Zero internal developer jargon in CloudBackupCard visible UI strings
  const forbiddenUiCopy = [
    /Cloudflare/i,
    /\bWorker\b/,
    /\bR2\b/,
    /\bD1\b/,
    /\bIndexedDB\b/i,
    /\bHBR2\b/,
    /\bSherERP\b/,
  ];
  // Check only string literals inside CloudBackupCard (skip import paths)
  const bodyWithoutImports = cardSrc
    .split('\n')
    .filter((line) => !line.trim().startsWith('import '))
    .join('\n');
  for (const pattern of forbiddenUiCopy) {
    assert.doesNotMatch(
      bodyWithoutImports,
      pattern,
      `CloudBackupCard UI must not expose internal developer copy matching ${pattern}`,
    );
  }
});
