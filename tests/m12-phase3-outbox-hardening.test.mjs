import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryOfflineDb } from '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts';
import {
  STRICT_UUID_V4_RE,
  SherErpOfflineSyncEngine,
  computeOutboxPayloadSha256,
  generateOperationId,
  isStrictUuidV4,
  isValidOutboxShopId,
} from '../frontend/hisabiq-ui/src/integration/shererp-offline-sync.ts';

const SHOP_A = '14b0d3af-fa43-4018-8882-62b7efa90276';
const SHOP_B = '29c1e4bf-0b54-4129-9993-73c8fba01387';

test('P3-T1 RED/GREEN: generateOperationId emits strict RFC 4122 UUID-v4 and enqueue stamps canonical payloadSha256', async () => {
  const seen = new Set();
  for (let i = 0; i < 20; i += 1) {
    const id = generateOperationId();
    assert.equal(id.length, 36, 'UUID-v4 operationId must be exactly 36 chars');
    assert.match(id, STRICT_UUID_V4_RE);
    assert.equal(isStrictUuidV4(id), true);
    seen.add(id);
  }
  assert.equal(seen.size, 20, 'Generated UUID-v4 operationIds must be unique');
  assert.equal(isStrictUuidV4('op-sale-001'), false);
  assert.equal(isValidOutboxShopId(SHOP_A), true);
  assert.equal(isValidOutboxShopId('../evil-shop'), false);

  // Canonical SHA-256 is key-order invariant and rejects cyclic objects
  const hash1 = await computeOutboxPayloadSha256({ b: 2, a: { y: 1, x: 0 } });
  const hash2 = await computeOutboxPayloadSha256({ a: { x: 0, y: 1 }, b: 2 });
  assert.match(hash1, /^[0-9a-f]{64}$/);
  assert.equal(hash1, hash2);

  const cyclic = {};
  cyclic.self = cyclic;
  await assert.rejects(() => computeOutboxPayloadSha256(cyclic), /cyclic/i);

  const db = createMemoryOfflineDb();
  const engine = new SherErpOfflineSyncEngine({
    db,
    shopId: SHOP_A,
    isOnline: () => false,
    fetchImpl: async () => new Response('{}', { status: 200 }),
  });

  const rec = await engine.enqueue({
    endpoint: '/api/owner/v2/sales',
    method: 'POST',
    payload: { total: 1250, customerName: 'Karim Traders' },
  });

  assert.equal(isStrictUuidV4(rec.operationId), true, 'Auto-generated operationId must be strict UUID-v4');
  assert.equal(rec.payload.operationId, rec.operationId);
  assert.equal(rec.shopId, SHOP_A);
  assert.match(rec.payloadSha256 || '', /^[0-9a-f]{64}$/);
  assert.equal(typeof rec.updatedAtMs, 'number');

  // Rejects invalid explicit operationId or self-dependency
  await assert.rejects(
    () => engine.enqueue({
      operationId: 'bad op\nid',
      endpoint: '/api/owner/v2/sales',
      method: 'POST',
      payload: { total: 10 },
    }),
    /Invalid operationId/i,
  );
  await assert.rejects(
    () => engine.enqueue({
      operationId: rec.operationId,
      dependsOnOperationId: rec.operationId,
      endpoint: '/api/owner/v2/sales',
      method: 'POST',
      payload: { total: 1250, customerName: 'Karim Traders' },
    }),
    /dependsOnOperationId/i,
  );
});

test('P3-T1 RED/GREEN: outbox enforces strict per-shop isolation, session shopId auto-binding, and conflict-safe duplicate operationId checks', async () => {
  const db = createMemoryOfflineDb();
  const replayed = [];
  const fetchImpl = async (url, init) => {
    replayed.push({ url, body: JSON.parse(String(init?.body || '{}')) });
    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const engineA = new SherErpOfflineSyncEngine({
    db,
    shopId: SHOP_A,
    isOnline: () => true,
    fetchImpl,
  });
  const engineB = new SherErpOfflineSyncEngine({
    db,
    shopId: SHOP_B,
    isOnline: () => true,
    fetchImpl,
  });

  // Cross-shop enqueue on Shop A engine fails closed
  await assert.rejects(
    () => engineA.enqueue({
      shopId: SHOP_B,
      endpoint: '/api/owner/v2/sales',
      method: 'POST',
      payload: { total: 999 },
    }),
    /Cross-shop/i,
  );

  const opA = await engineA.enqueue({
    endpoint: '/api/owner/v2/sales',
    method: 'POST',
    payload: { total: 500, label: 'Shop A Sale' },
  });
  const opB = await engineB.enqueue({
    endpoint: '/api/owner/v2/sales',
    method: 'POST',
    payload: { total: 800, label: 'Shop B Sale' },
  });

  // Idempotent re-enqueue with identical payload returns cleanly without duplicating
  const opADup = await engineA.enqueue({
    operationId: opA.operationId,
    endpoint: '/api/owner/v2/sales',
    method: 'POST',
    payload: { label: 'Shop A Sale', total: 500 },
  });
  assert.equal(opADup.operationId, opA.operationId);
  assert.equal((await db.listOutbox({ shopId: SHOP_A })).length, 1);

  // Reusing same operationId with mutated payload or different shop fails closed
  await assert.rejects(
    () => engineA.enqueue({
      operationId: opA.operationId,
      endpoint: '/api/owner/v2/sales',
      method: 'POST',
      payload: { total: 9999, label: 'Tampered' },
    }),
    /Conflicting/i,
  );
  await assert.rejects(
    () => engineB.enqueue({
      operationId: opA.operationId,
      endpoint: '/api/owner/v2/sales',
      method: 'POST',
      payload: { total: 500, label: 'Shop A Sale' },
    }),
    /Conflicting/i,
  );

  // Shop A list & syncNow ONLY touch Shop A's records; Shop B's record stays untouched
  assert.equal((await engineA.refreshFromDb()).pendingCount, 1);
  assert.equal((await engineB.refreshFromDb()).pendingCount, 1);

  const syncA = await engineA.syncNow();
  assert.equal(syncA.syncedCount, 1);
  assert.equal(replayed.length, 1);
  assert.equal(replayed[0].body.operationId, opA.operationId);

  const remainingB = await db.listOutbox({ shopId: SHOP_B });
  assert.equal(remainingB.length, 1);
  assert.equal(remainingB[0].operationId, opB.operationId);

  // Shop A cannot dismiss or retry Shop B's conflict item
  await db.updateOutboxItem(opB.operationId, { status: 'conflict', lastError: 'Conflict on B' });
  await engineA.dismissConflict(opB.operationId);
  await engineA.retryConflict(opB.operationId);
  const stillB = await db.listOutbox({ shopId: SHOP_B });
  assert.equal(stillB.length, 1);
  assert.equal(stillB[0].status, 'conflict');

  // Auto-binds shopId from verified offline session when constructor shopId is omitted
  const dbWithSession = createMemoryOfflineDb();
  await dbWithSession.saveVerifiedSession({
    shopId: SHOP_A,
    userId: 'USR-1',
    username: 'owner',
    displayName: 'Owner',
    roleName: 'Owner',
    businessName: 'Shermohammad Sanitary',
    timezone: 'Asia/Dhaka',
    currencySymbol: '৳',
    permissions: [],
    features: [],
    verifiedAtMs: Date.now(),
  });
  const sessionEngine = new SherErpOfflineSyncEngine({
    db: dbWithSession,
    isOnline: () => false,
    fetchImpl,
  });
  const sessionRec = await sessionEngine.enqueue({
    endpoint: '/api/owner/expenses',
    method: 'POST',
    payload: { amount: 250 },
  });
  assert.equal(sessionRec.shopId, SHOP_A);
});

test('P3-T1 RED/GREEN: interrupted syncing items recover safely to queued with identical UUID-v4 operationId, and child ops wait behind conflicted parents', async () => {
  const db = createMemoryOfflineDb();
  const strandedOpA = generateOperationId();
  const strandedOpB = generateOperationId();

  await db.enqueueOutbox({
    operationId: strandedOpA,
    shopId: SHOP_A,
    endpoint: '/api/owner/v2/sales',
    method: 'POST',
    payload: { operationId: strandedOpA, total: 1400 },
    createdAtMs: 1000,
    status: 'syncing',
    retryCount: 1,
  });
  await db.enqueueOutbox({
    operationId: strandedOpB,
    shopId: SHOP_B,
    endpoint: '/api/owner/v2/sales',
    method: 'POST',
    payload: { operationId: strandedOpB, total: 2200 },
    createdAtMs: 1001,
    status: 'syncing',
    retryCount: 0,
  });

  const sentIds = [];
  let failNextParent = false;
  const engineA = new SherErpOfflineSyncEngine({
    db,
    shopId: SHOP_A,
    isOnline: () => true,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      sentIds.push(body.operationId);
      if (failNextParent && body.kind === 'parent') {
        return new Response(JSON.stringify({ message: 'Duplicate party phone' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  // 1. init() recovers Shop A's stranded 'syncing' record to 'queued' without touching Shop B
  const snapAfterInit = await engineA.init();
  assert.equal(snapAfterInit.pendingCount, 1);
  assert.equal(snapAfterInit.items.length, 1);
  assert.equal(snapAfterInit.items[0].operationId, strandedOpA);
  assert.equal(snapAfterInit.items[0].status, 'queued');
  assert.equal(snapAfterInit.items[0].interruptedRecoveryCount, 1);

  const shopBStillSyncing = await db.listOutbox({ shopId: SHOP_B });
  assert.equal(shopBStillSyncing[0].status, 'syncing', 'Shop A recovery must never mutate Shop B records');

  // 2. syncNow() replays recovered item using the exact original UUID-v4 operationId
  const syncRes = await engineA.syncNow();
  assert.equal(syncRes.syncedCount, 1);
  assert.deepEqual(sentIds, [strandedOpA]);

  // 3. Dependency hold: child op with dependsOnOperationId must NOT fire when parent hits 409 Conflict
  //    Force child UUID < parent UUID on the exact same timestamp to verify multi-pass topological replay!
  failNextParent = true;
  const parentId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const childId = '00000000-0000-4000-8000-000000000001';
  await db.enqueueOutbox({
    operationId: parentId,
    shopId: SHOP_A,
    endpoint: '/api/owner/parties',
    method: 'POST',
    payload: { operationId: parentId, kind: 'parent', name: 'Rahim Hardware' },
    createdAtMs: 5000,
    status: 'queued',
    retryCount: 0,
  });
  await db.enqueueOutbox({
    operationId: childId,
    shopId: SHOP_A,
    dependsOnOperationId: parentId,
    endpoint: '/api/owner/v2/sales',
    method: 'POST',
    payload: { operationId: childId, kind: 'child', total: 3500 },
    createdAtMs: 5000,
    status: 'queued',
    retryCount: 0,
  });

  const conflictSync = await engineA.syncNow();
  assert.equal(conflictSync.conflictCount, 1);
  assert.equal(conflictSync.syncedCount, 0);
  assert.deepEqual(sentIds, [strandedOpA, parentId], 'Child op must NOT be dispatched while parent is in conflict');

  // 4. Once parent is retried and succeeds, child op proceeds cleanly in topological order in the same sync pass
  failNextParent = false;
  await engineA.retryConflict(parentId);
  assert.deepEqual(sentIds, [strandedOpA, parentId, parentId, childId]);
  assert.equal((await db.listOutbox({ shopId: SHOP_A })).length, 0);
});
