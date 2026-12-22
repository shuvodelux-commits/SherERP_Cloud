// M13-W10b RED/GREEN TDD suite: direct zero-shim strict TypeScript migration
// for the 7 Tier 2 Owner sessions & shop binding modules under src/auth/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditMigratedM03GasRuntime } from '../scripts/audit-m03-forbidden-gas-runtime.mjs';
import * as shopBindingTs from '../src/auth/platform-shop-binding.ts';
import * as invitationsTs from '../src/auth/platform-owner-invitations.ts';
import * as acceptanceTs from '../src/auth/platform-owner-acceptance.ts';
import * as gmailApprovalsTs from '../src/auth/platform-owner-gmail-approvals.ts';
import * as writeSessionTs from '../src/auth/platform-owner-write-session.ts';
import * as gmailLoginTs from '../src/auth/platform-owner-gmail-login.ts';
import * as ownerSessionsTs from '../src/auth/platform-owner-sessions.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

function readRepoFile(relPath) {
  return readFileSync(join(ROOT, relPath), 'utf8');
}

async function collectBackendTsFiles(dir, out = []) {
  const entries = (await readdir(dir, { withFileTypes: true }))
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectBackendTsFiles(abs, out);
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      out.push('src/' + relative(join(ROOT, 'src'), abs).split(sep).join('/'));
    }
  }
  return out;
}

const W10B_MODULES = [
  [
    'src/auth/platform-shop-binding',
    shopBindingTs,
    [
      'pilotShopConfiguration',
      'pilotShopIdentityMatches',
      'readPilotShopIdentityMatch',
      'verifyPlatformShopBinding',
    ],
  ],
  ['src/auth/platform-owner-invitations', invitationsTs, ['issuePlatformOwnerInvitation']],
  ['src/auth/platform-owner-acceptance', acceptanceTs, ['acceptOwnerInvite', 'readOwnerInviteChallenge']],
  ['src/auth/platform-owner-gmail-approvals', gmailApprovalsTs, ['approvePlatformOwnerGmail']],
  [
    'src/auth/platform-owner-write-session',
    writeSessionTs,
    [
      'disablePlatformShopOwner',
      'fenceOwnerSession',
      'finishOwnerLogin',
      'publishCurrentOwnerWriteSession',
    ],
  ],
  [
    'src/auth/platform-owner-gmail-login',
    gmailLoginTs,
    ['beginFirstOwnerGmailLogin', 'loginFirstOwnerWithGmail'],
  ],
  [
    'src/auth/platform-owner-sessions',
    ownerSessionsTs,
    [
      'beginOwnerGoogleLogin',
      'issueOwnerSession',
      'loginOwnerWithGoogle',
      'prepareCurrentOwnerPlacement',
      'revokeOwnerSession',
      'signOutOwnerBrowser',
      'validateOwnerSession',
    ],
  ],
];

test('M13-W10b RED/GREEN: tsconfig.json includes all 7 Tier 2 Owner sessions & shop binding modules', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const [basePath] of W10B_MODULES) {
    const pattern = `${basePath}.ts`;
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }
});

test('M13-W10b RED/GREEN: all 7 W10b auth modules are migrated directly to strict erasable .ts with zero legacy .js files', () => {
  for (const [basePath, tsMod, expectedExports] of W10B_MODULES) {
    assert.equal(existsSync(join(ROOT, `${basePath}.ts`)), true, `Missing migrated ${basePath}.ts`);
    assert.equal(existsSync(join(ROOT, `${basePath}.js`)), false, `Legacy ${basePath}.js must be removed`);
    assert.deepEqual(Object.keys(tsMod).sort(), expectedExports.slice().sort());
  }
});

test('M13-W10b RED/GREEN: all 7 migrated Owner auth .ts modules preserve exact fail-closed runtime contracts under Node 22 strip-types', async () => {
  const emptyEnv = {};

  // 1. platform-shop-binding.ts
  assert.equal(shopBindingTs.pilotShopConfiguration(emptyEnv), null);
  assert.equal(shopBindingTs.pilotShopConfiguration(null), null);
  assert.equal(await shopBindingTs.pilotShopIdentityMatches(null), false);
  assert.equal(
    await shopBindingTs.verifyPlatformShopBinding(emptyEnv, { shopId: 'bad', sessionToken: '' }),
    'invalid',
  );
  assert.equal(
    await shopBindingTs.verifyPlatformShopBinding(emptyEnv, {
      shopId: '11111111-1111-4111-8111-111111111111',
      sessionToken: '',
    }),
    'unavailable',
  );

  // 2. platform-owner-invitations.ts
  assert.deepEqual(
    await invitationsTs.issuePlatformOwnerInvitation(emptyEnv, { googleSubject: '', sessionToken: '' }),
    { status: 'invalid' },
  );
  assert.deepEqual(
    await invitationsTs.issuePlatformOwnerInvitation(emptyEnv, { googleSubject: 'sub-1', sessionToken: '' }),
    { status: 'unavailable' },
  );

  // 3. platform-owner-acceptance.ts
  assert.equal(await acceptanceTs.readOwnerInviteChallenge(emptyEnv, ''), null);
  assert.equal(await acceptanceTs.acceptOwnerInvite(emptyEnv, { inviteCode: '', credential: '' }), null);

  // 4. platform-owner-gmail-approvals.ts
  assert.deepEqual(
    await gmailApprovalsTs.approvePlatformOwnerGmail(emptyEnv, { email: 'not-gmail@example.com', sessionToken: '' }),
    { status: 'invalid' },
  );
  assert.deepEqual(
    await gmailApprovalsTs.approvePlatformOwnerGmail(emptyEnv, { email: 'owner@gmail.com', sessionToken: '' }),
    { status: 'unavailable' },
  );

  // 5. platform-owner-write-session.ts
  assert.equal(await writeSessionTs.publishCurrentOwnerWriteSession(emptyEnv, ''), false);
  assert.equal(await writeSessionTs.fenceOwnerSession(emptyEnv, null), undefined);
  assert.equal(await writeSessionTs.finishOwnerLogin(emptyEnv, null), null);
  assert.equal(await writeSessionTs.finishOwnerLogin(emptyEnv, 'tok-1'), 'tok-1');
  assert.equal(
    await writeSessionTs.disablePlatformShopOwner(emptyEnv, '11111111-1111-4111-8111-111111111111', ''),
    'denied',
  );

  // 6. platform-owner-gmail-login.ts
  assert.equal(await gmailLoginTs.beginFirstOwnerGmailLogin(emptyEnv), null);
  assert.equal(
    await gmailLoginTs.loginFirstOwnerWithGmail(emptyEnv, { browserToken: '', credential: '' }),
    null,
  );

  // 7. platform-owner-sessions.ts
  assert.equal(await ownerSessionsTs.issueOwnerSession(emptyEnv, null), null);
  assert.equal(await ownerSessionsTs.validateOwnerSession(emptyEnv, ''), null);
  assert.equal(await ownerSessionsTs.revokeOwnerSession(emptyEnv, ''), false);
  assert.equal(await ownerSessionsTs.beginOwnerGoogleLogin(emptyEnv), null);
  assert.equal(
    await ownerSessionsTs.loginOwnerWithGoogle(emptyEnv, { browserToken: '', credential: '' }),
    null,
  );
  assert.equal(
    await ownerSessionsTs.signOutOwnerBrowser(emptyEnv, { sessionToken: '', browserToken: '' }),
    false,
  );

  // PORT-00 P0 inventory tracks src/auth/platform-shop-binding.ts directly
  const p0Script = readRepoFile('scripts/port-p0-inventory.mjs');
  assert.match(p0Script, /'src\/auth\/platform-shop-binding\.ts'/);
});

test('M13-W10b RED/GREEN (M13-F02 & M13-F06): 133+ backend .ts files pass Node 22 strip + GAS audit and zero c.req.query in src/modules/*.ts', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 133, `Expected at least 133 migrated backend .ts files, found ${tsFiles.length}`);

  const strippedSources = {};
  for (const relPath of tsFiles) {
    const raw = await readFile(join(ROOT, relPath), 'utf8');
    if (relPath.startsWith('src/modules/')) {
      assert.doesNotMatch(
        raw,
        /\bc\.req\.query\b/,
        `${relPath} must never call c.req.query (protectLogin rejects URL query strings fail-closed)`,
      );
    }
    const stripped = stripTypeScriptTypes(raw, { mode: 'strip' });
    strippedSources[relPath.replace(/\.ts$/, '.ts-audit.js')] = stripped;
  }

  const gasAudit = auditMigratedM03GasRuntime(strippedSources);
  assert.equal(gasAudit.status, 'MIGRATED_BACKEND_NO_DIRECT_GAS_RUNTIME');
  assert.equal(gasAudit.files, tsFiles.length);
  assert.equal(gasAudit.violations, 0);
});
