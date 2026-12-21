import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import {
  EXCLUDED_BACKUP_TABLES,
  R2_BACKUP_ENVELOPE_MAGIC,
  buildShopR2Keys,
  buildSnapshotId,
  decryptSnapshotEnvelope,
  encryptSnapshotEnvelope,
  exportShopD1Snapshot,
  getR2BackupConfigStatus,
  listShopSnapshotsFromR2,
  readEncryptedShopSnapshotFromR2,
  writeEncryptedShopSnapshotToR2,
} from '../src/backup/r2-encrypted-backup.ts';
import { registerOwnerR2BackupRoutes } from '../src/modules/m12-owner-r2-backup-routes.ts';
import {
  evaluateStaffRouteAccess,
  resolveStaffRouteRequirement,
} from '../src/auth/m04-staff-rbac-policy.ts';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';

const STRONG_MASTER_KEY = 'hisabiq-phase1-test-master-key-0123456789abcdef';
const OTHER_MASTER_KEY = 'different-master-key-for-negative-test-9876543210';

function createMockR2Bucket() {
  const store = new Map();
  return {
    _store: store,
    async put(key, value, options = {}) {
      let bytes;
      if (value instanceof Uint8Array) {
        bytes = new Uint8Array(value);
      } else if (value instanceof ArrayBuffer) {
        bytes = new Uint8Array(value);
      } else if (typeof value === 'string') {
        bytes = new TextEncoder().encode(value);
      } else {
        throw new TypeError('Unsupported mock R2 value');
      }
      store.set(key, {
        key,
        bytes,
        httpMetadata: options.httpMetadata || {},
        customMetadata: options.customMetadata || {},
      });
      return { key, size: bytes.length };
    },
    async get(key) {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        key: entry.key,
        size: entry.bytes.length,
        httpMetadata: entry.httpMetadata,
        customMetadata: entry.customMetadata,
        async arrayBuffer() {
          return entry.bytes.slice().buffer;
        },
        async text() {
          return new TextDecoder().decode(entry.bytes);
        },
      };
    },
    async list({ prefix = '' } = {}) {
      const objects = [];
      for (const [k, v] of store.entries()) {
        if (k.startsWith(prefix)) {
          objects.push({ key: k, size: v.bytes.length, customMetadata: v.customMetadata });
        }
      }
      return { objects, truncated: false };
    },
  };
}

test('M12 Phase 1: buildShopR2Keys enforces strict shop prefixing and rejects traversal or invalid IDs', () => {
  const ts = Date.UTC(2026, 11, 18, 15, 30, 0);
  const snapId = buildSnapshotId(ts, new Uint8Array([0xab, 0xcd, 0xef, 0x12]));
  assert.equal(snapId, 'snap-20261218T153000Z-abcdef12');

  const keys = buildShopR2Keys('shop-alpha-01', { snapshotId: snapId });
  assert.equal(keys.shopPrefix, 'shops/shop-alpha-01');
  assert.equal(keys.manifestKey, 'shops/shop-alpha-01/manifest.json');
  assert.equal(keys.latestKey, 'shops/shop-alpha-01/snapshots/latest.json.gz.enc');
  assert.equal(
    keys.dailyKey,
    'shops/shop-alpha-01/snapshots/daily/2026-12-18/snap-20261218T153000Z-abcdef12.json.gz.enc',
  );

  // Path traversal & invalid IDs must fail closed
  assert.throws(() => buildShopR2Keys('../other-shop'), /Invalid shopId/);
  assert.throws(() => buildShopR2Keys('shop/nested'), /Invalid shopId/);
  assert.throws(() => buildShopR2Keys(''), /Invalid shopId/);
  assert.throws(() => buildShopR2Keys('shop-alpha-01', { snapshotId: '../../secret' }), /Invalid snapshotId/);
});

test('M12 Phase 1: HBR2 AES-256-GCM envelope round-trip, tamper detection, and cross-shop key isolation', async () => {
  const snapshotId = buildSnapshotId(Date.UTC(2026, 11, 18, 16, 0, 0), new Uint8Array([1, 2, 3, 4]));
  const samplePayload = {
    format: 'hisabiq-d1-snapshot-v1',
    formatVersion: 1,
    shopId: 'shop-001',
    snapshotId,
    createdAtMs: Date.UTC(2026, 11, 18, 16, 0, 0),
    utcDate: '2026-12-18',
    exportedBy: 'owner-1',
    tableCount: 1,
    totalRows: 2,
    tableChecksums: { products: { rowCount: 2, sha256: 'abc' } },
    tables: {
      products: {
        ddl: 'CREATE TABLE products(id TEXT PRIMARY KEY, name TEXT, price_paisa INTEGER)',
        rowCount: 2,
        sha256: 'abc',
        rows: [
          { id: 'P1', name: 'Basin Mixer', price_paisa: 185000 },
          { id: 'P2', name: 'PVC Pipe 4in', price_paisa: 62500 },
        ],
      },
    },
  };

  const encrypted = await encryptSnapshotEnvelope(samplePayload, {
    masterKey: STRONG_MASTER_KEY,
    shopId: 'shop-001',
    snapshotId,
  });

  // Starts with HBR2 magic and does not contain plaintext strings
  assert.equal(new TextDecoder().decode(encrypted.bytes.subarray(0, 4)), R2_BACKUP_ENVELOPE_MAGIC);
  assert.equal(new TextDecoder().decode(encrypted.bytes).includes('Basin Mixer'), false);
  assert.ok(encrypted.encryptedBytes > 50);

  // Valid decryption succeeds and preserves exact payload & SHA-256
  const decrypted = await decryptSnapshotEnvelope(encrypted.bytes, {
    masterKey: STRONG_MASTER_KEY,
    shopId: 'shop-001',
    snapshotId,
  });
  assert.deepEqual(decrypted.payload, samplePayload);
  assert.equal(decrypted.plaintextSha256, encrypted.plaintextSha256);

  // Wrong master key fails closed
  await assert.rejects(
    decryptSnapshotEnvelope(encrypted.bytes, {
      masterKey: OTHER_MASTER_KEY,
      shopId: 'shop-001',
      snapshotId,
    }),
    /authentication failed/,
  );

  // Cross-shop decryption fails closed (HKDF per-shop key + AAD mismatch)
  await assert.rejects(
    decryptSnapshotEnvelope(encrypted.bytes, {
      masterKey: STRONG_MASTER_KEY,
      shopId: 'shop-002',
      snapshotId,
    }),
    /authentication failed/,
  );

  // Snapshot ID swap fails closed (AAD mismatch)
  const otherSnapId = buildSnapshotId(Date.UTC(2026, 11, 18, 17, 0, 0), new Uint8Array([9, 9, 9, 9]));
  await assert.rejects(
    decryptSnapshotEnvelope(encrypted.bytes, {
      masterKey: STRONG_MASTER_KEY,
      shopId: 'shop-001',
      snapshotId: otherSnapId,
    }),
    /authentication failed/,
  );

  // Single-bit ciphertext tamper fails closed
  const tampered = new Uint8Array(encrypted.bytes);
  tampered[tampered.length - 1] ^= 0x01;
  await assert.rejects(
    decryptSnapshotEnvelope(tampered, {
      masterKey: STRONG_MASTER_KEY,
      shopId: 'shop-001',
      snapshotId,
    }),
    /authentication failed/,
  );

  // Weak master key rejected up front
  await assert.rejects(
    encryptSnapshotEnvelope(samplePayload, {
      masterKey: 'too-short',
      shopId: 'shop-001',
      snapshotId,
    }),
    /at least 32 characters/,
  );
});

test('M12 Phase 1: exportShopD1Snapshot reads real SQLite Shop D1 without mutating it and excludes ephemeral auth tables', async () => {
  const { sqlite, scope } = await openRealOwnerShopDb();
  try {
    const tablesBefore = sqlite.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`,
    ).all().map(r => r.name);

    const snapshot = await exportShopD1Snapshot(scope.shopDb, {
      shopId: scope.shopId,
      exportedBy: 'owner-subject-1',
      nowMs: Date.UTC(2026, 11, 18, 18, 0, 0),
    });

    assert.equal(snapshot.format, 'hisabiq-d1-snapshot-v1');
    assert.equal(snapshot.shopId, scope.shopId);
    assert.ok(snapshot.tableCount >= 10, 'Expected real Shop D1 tables to be exported');
    assert.ok(snapshot.tables.shop_identity, 'shop_identity should be included in snapshot');
    assert.equal(snapshot.tables.shop_identity.rowCount, 1);
    assert.equal(snapshot.tables.shop_identity.rows[0].shop_id, scope.shopId);

    // Sensitive/ephemeral tables must NEVER be exported
    for (const excluded of EXCLUDED_BACKUP_TABLES) {
      assert.equal(Object.hasOwn(snapshot.tables, excluded), false, `Excluded table leaked: ${excluded}`);
    }

    // Confirm zero D1 schema mutations
    const tablesAfter = sqlite.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`,
    ).all().map(r => r.name);
    assert.deepEqual(tablesAfter, tablesBefore);
  } finally {
    sqlite.close();
  }
});

test('M12 Phase 1: R2 persistence maintains strict multi-shop prefix isolation and manifest integrity', async () => {
  const r2 = createMockR2Bucket();
  const { sqlite, scope } = await openRealOwnerShopDb();
  try {
    const snapA = await exportShopD1Snapshot(scope.shopDb, {
      shopId: 'shop-alpha',
      nowMs: Date.UTC(2026, 11, 18, 10, 0, 0),
    });
    const snapB = await exportShopD1Snapshot(scope.shopDb, {
      shopId: 'shop-beta',
      nowMs: Date.UTC(2026, 11, 18, 11, 0, 0),
    });

    const entryA = await writeEncryptedShopSnapshotToR2(r2, {
      masterKey: STRONG_MASTER_KEY,
      shopId: 'shop-alpha',
      snapshotPayload: snapA,
      nowMs: Date.UTC(2026, 11, 18, 10, 0, 0),
    });
    const entryB = await writeEncryptedShopSnapshotToR2(r2, {
      masterKey: STRONG_MASTER_KEY,
      shopId: 'shop-beta',
      snapshotPayload: snapB,
      nowMs: Date.UTC(2026, 11, 18, 11, 0, 0),
    });

    const listA = await listShopSnapshotsFromR2(r2, { shopId: 'shop-alpha' });
    const listB = await listShopSnapshotsFromR2(r2, { shopId: 'shop-beta' });
    assert.equal(listA.snapshots.length, 1);
    assert.equal(listA.latestSnapshotId, entryA.snapshotId);
    assert.equal(listB.snapshots.length, 1);
    assert.equal(listB.latestSnapshotId, entryB.snapshotId);

    // Shop A cannot fetch Shop B's snapshotId
    const crossRead = await readEncryptedShopSnapshotFromR2(r2, {
      shopId: 'shop-alpha',
      snapshotId: entryB.snapshotId,
      masterKey: STRONG_MASTER_KEY,
      decrypt: true,
    });
    assert.equal(crossRead, null);

    // Shop A decrypts its own latest snapshot accurately
    const ownRead = await readEncryptedShopSnapshotFromR2(r2, {
      shopId: 'shop-alpha',
      snapshotId: 'latest',
      masterKey: STRONG_MASTER_KEY,
      decrypt: true,
    });
    assert.equal(ownRead.snapshotId, entryA.snapshotId);
    assert.equal(ownRead.plaintextSha256, entryA.plaintextSha256);
    assert.equal(ownRead.payload.shopId, 'shop-alpha');
  } finally {
    sqlite.close();
  }
});

test('M12 Phase 1: Owner R2 Backup HTTP routes enforce fail-closed flags, Owner-only RBAC, snapshot/verify/download, and secret safety', async () => {
  const { sqlite, scope, token, ownerSubject } = await openRealOwnerShopDb();
  const r2 = createMockR2Bucket();

  try {
    let activeCtx = { token, isStaff: false, ownerSubject, scope };
    const app = new Hono();
    registerOwnerR2BackupRoutes(app, {
      protectLogin: async (_c, next) => next(),
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => activeCtx,
    });

    const enabledEnv = {
      OWNER_R2_BACKUP_ENABLED: 'true',
      OWNER_WRITE_GRANTS_ENABLED: 'true',
      HISABIQ_SYNC_R2: r2,
      R2_BACKUP_MASTER_KEY: STRONG_MASTER_KEY,
    };

    // 1. Flag-OFF by default -> 404 on every endpoint
    for (const [method, path] of [
      ['GET', '/api/owner/backup/r2/status'],
      ['GET', '/api/owner/backup/r2/snapshots'],
      ['POST', '/api/owner/backup/r2/snapshot'],
      ['POST', '/api/owner/backup/r2/verify'],
      ['POST', '/api/owner/backup/r2/download'],
    ]) {
      const offRes = await app.request(`https://erp.test${path}`, { method }, {});
      assert.equal(offRes.status, 404, `${method} ${path} must return 404 when flag is OFF`);
    }

    // 2. Unauthenticated -> 401
    activeCtx = null;
    const unauthRes = await app.request('https://erp.test/api/owner/backup/r2/status', {}, enabledEnv);
    assert.equal(unauthRes.status, 401);

    // 3. Staff session blocked both by RBAC policy (even Administrator) and route handler
    const adminStaff = { authenticated: true, role: 'Administrator', permissions: { all: true } };
    for (const [method, path] of [
      ['GET', '/api/owner/backup/r2/status'],
      ['GET', '/api/owner/backup/r2/snapshots'],
      ['POST', '/api/owner/backup/r2/snapshot'],
      ['POST', '/api/owner/backup/r2/verify'],
      ['POST', '/api/owner/backup/r2/download'],
    ]) {
      assert.equal(resolveStaffRouteRequirement(method, path).ownerOnly, true);
      assert.equal(evaluateStaffRouteAccess(method, path, adminStaff).allowed, false);
    }

    activeCtx = { token, isStaff: true, ownerSubject: 'staff:USR-1', scope };
    const staffRes = await app.request('https://erp.test/api/owner/backup/r2/snapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }, enabledEnv);
    assert.equal(staffRes.status, 403);
    assert.equal((await staffRes.json()).code, 'OWNER_SESSION_REQUIRED');

    // 4. Owner checks status when master key is missing -> secret-free ready: false, snapshot returns 503
    activeCtx = { token, isStaff: false, ownerSubject, scope };
    const noKeyEnv = {
      OWNER_R2_BACKUP_ENABLED: 'true',
      OWNER_WRITE_GRANTS_ENABLED: 'true',
      HISABIQ_SYNC_R2: r2,
    };
    const statusNotReady = await app.request('https://erp.test/api/owner/backup/r2/status', {}, noKeyEnv);
    assert.equal(statusNotReady.status, 200);
    const statusNotReadyJson = await statusNotReady.json();
    assert.equal(statusNotReadyJson.data.ready, false);
    assert.equal(statusNotReadyJson.data.bucketBound, true);
    assert.equal(statusNotReadyJson.data.encryptionKeyConfigured, false);

    const snapNoKey = await app.request('https://erp.test/api/owner/backup/r2/snapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }, noKeyEnv);
    assert.equal(snapNoKey.status, 503);

    // 5. Rejects unknown request fields and bad snapshotId
    const badFieldRes = await app.request('https://erp.test/api/owner/backup/r2/snapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shopId: 'spoofed-shop' }),
    }, enabledEnv);
    assert.equal(badFieldRes.status, 400);

    const badSnapIdRes = await app.request('https://erp.test/api/owner/backup/r2/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ snapshotId: '../evil' }),
    }, enabledEnv);
    assert.equal(badSnapIdRes.status, 400);

    // 6. Full Owner lifecycle: snapshot -> status -> snapshots -> verify -> download
    const createRes = await app.request('https://erp.test/api/owner/backup/r2/snapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }, enabledEnv);
    assert.equal(createRes.status, 201);
    const createdBody = await createRes.json();
    assert.equal(createdBody.success, true);
    assert.equal(createdBody.data.shopId, scope.shopId);
    assert.match(createdBody.data.snapshotId, /^snap-/);
    assert.equal(JSON.stringify(createdBody).includes(STRONG_MASTER_KEY), false);

    const snapId = createdBody.data.snapshotId;

    const statusRes = await app.request('https://erp.test/api/owner/backup/r2/status', {}, enabledEnv);
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.data.ready, true);
    assert.equal(statusBody.data.latestSnapshotId, snapId);
    assert.equal(statusBody.data.snapshotCount, 1);

    const listRes = await app.request('https://erp.test/api/owner/backup/r2/snapshots', {}, enabledEnv);
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.data.snapshots.length, 1);
    assert.equal(listBody.data.snapshots[0].snapshotId, snapId);

    const verifyRes = await app.request('https://erp.test/api/owner/backup/r2/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ snapshotId: snapId }),
    }, enabledEnv);
    assert.equal(verifyRes.status, 200);
    const verifyBody = await verifyRes.json();
    assert.equal(verifyBody.data.verified, true);
    assert.equal(verifyBody.data.plaintextSha256, createdBody.data.plaintextSha256);
    assert.equal(verifyBody.data.tables, undefined, 'Verify must not expose raw table rows');

    const downloadRes = await app.request('https://erp.test/api/owner/backup/r2/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ snapshotId: 'latest' }),
    }, enabledEnv);
    assert.equal(downloadRes.status, 200);
    assert.equal(downloadRes.headers.get('Content-Type'), 'application/octet-stream');
    assert.equal(downloadRes.headers.get('X-Backup-Snapshot-Id'), snapId);
    const downloadedBytes = new Uint8Array(await downloadRes.arrayBuffer());
    assert.equal(new TextDecoder().decode(downloadedBytes.subarray(0, 4)), R2_BACKUP_ENVELOPE_MAGIC);
    const decoded = await decryptSnapshotEnvelope(downloadedBytes, {
      masterKey: STRONG_MASTER_KEY,
      shopId: scope.shopId,
      snapshotId: snapId,
    });
    assert.equal(decoded.payload.shopId, scope.shopId);

    // 7. Tampering with the R2 object makes /verify fail closed with 422
    const keys = buildShopR2Keys(scope.shopId, { snapshotId: snapId });
    const stored = r2._store.get(keys.dailyKey);
    stored.bytes[stored.bytes.length - 2] ^= 0xff;
    const tamperedVerify = await app.request('https://erp.test/api/owner/backup/r2/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ snapshotId: snapId }),
    }, enabledEnv);
    assert.equal(tamperedVerify.status, 422);
    assert.equal((await tamperedVerify.json()).code, 'BACKUP_VERIFICATION_FAILED');
  } finally {
    sqlite.close();
  }
});

test('M12 Phase 1: Owner Worker mounts R2 backup routes while preview and demo Wrangler configs stay R2-free', () => {
  const workerSrc = readFileSync(new URL('../src/m03-owner-redemption-worker.js', import.meta.url), 'utf8');
  assert.match(workerSrc, /registerOwnerR2BackupRoutes/);
  assert.match(workerSrc, /r2BackupEnabled:true/);

  const previewCfg = JSON.parse(readFileSync(new URL('../wrangler.preview.jsonc', import.meta.url), 'utf8'));
  assert.equal(previewCfg.r2_buckets, undefined);

  const demoCfg = JSON.parse(readFileSync(new URL('../wrangler.demo.jsonc', import.meta.url), 'utf8'));
  assert.equal(demoCfg.r2_buckets, undefined);

  assert.equal(getR2BackupConfigStatus({}).ready, false);
});
