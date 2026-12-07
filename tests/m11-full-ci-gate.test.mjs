import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectExpectedPrChecks,
  evaluateCheckRuns,
  extractWorkflowExpectedJobs,
  GATE_JOB_NAME,
  matchWorkflowPathPattern,
  waitForFullCiAcceptance,
} from '../scripts/m11-full-ci-gate.mjs';

const WORKFLOWS_DIR = resolve(fileURLToPath(new URL('../.github/workflows', import.meta.url)));
const HEAD_SHA = 'a'.repeat(40);
const STALE_SHA = 'b'.repeat(40);

const makeGhRun = (id, name, { status = 'completed', conclusion = 'success', headSha = HEAD_SHA } = {}) => ({
  id,
  name,
  status,
  conclusion,
  head_sha: headSha,
  app: { slug: 'github-actions' },
  html_url: `https://ci.example.test/actions/runs/100/job/${id}`,
});

test('collectExpectedPrChecks discovers all 74 unconditional PR workflows (81 check runs), expands all 6 Workerd shards, and never self-includes', () => {
  const { expectedChecks, unconditionalWorkflowCount, pathFilteredMatched } = collectExpectedPrChecks({
    workflowsDir: WORKFLOWS_DIR,
  });

  // 74 existing unconditional PR workflows + m11-full-ci-acceptance-gate.yml (excluded from expectedChecks)
  assert.ok(unconditionalWorkflowCount >= 74, `expected >=74 unconditional workflows, got ${unconditionalWorkflowCount}`);
  assert.equal(pathFilteredMatched.length, 0);
  assert.equal(expectedChecks.includes(GATE_JOB_NAME), false, 'gate must never evaluate its own check run');
  assert.equal(expectedChecks.length, 81, `expected 81 unconditional check runs, got ${expectedChecks.length}`);

  for (const required of [
    'm00-audit',
    'Fast PR confidence',
    'Verify source, Worker and safe preview configuration',
    'Chromium desktop, mobile and synthetic A4 print',
    'Verify repository and test-only Worker isolation policy',
    'Local Workerd/D1 exact coverage (shard-1)',
    'Local Workerd/D1 exact coverage (shard-2)',
    'Local Workerd/D1 exact coverage (shard-3)',
    'Local Workerd/D1 exact coverage (shard-4)',
    'Local Workerd/D1 exact coverage (shard-5)',
    'Local Workerd/D1 exact coverage (shard-6)',
    'Test read-only adapters against local workerd and D1',
  ]) {
    assert.ok(expectedChecks.includes(required), `missing expected check: ${required}`);
  }
});

test('path-filtered PR workflows are added only when PR changedFiles match their paths patterns', () => {
  assert.equal(matchWorkflowPathPattern('frontend/hisabiq-ui/**', 'frontend/hisabiq-ui/src/App.tsx'), true);
  assert.equal(matchWorkflowPathPattern('frontend/hisabiq-ui/**', 'src/index.js'), false);

  const uiMatch = collectExpectedPrChecks({
    workflowsDir: WORKFLOWS_DIR,
    changedFiles: ['frontend/hisabiq-ui/src/App.tsx'],
  });
  assert.ok(uiMatch.pathFilteredMatched.includes('hisabiq-react-ui-qa.yml'));
  assert.ok(
    uiMatch.expectedChecks.includes('HisabIQ React UI build, offline tests & Playwright 1440px/390px screenshots'),
  );

  const nonUi = collectExpectedPrChecks({
    workflowsDir: WORKFLOWS_DIR,
    changedFiles: ['docs/README.md'],
  });
  assert.equal(nonUi.pathFilteredMatched.length, 0);
});

test('evaluateCheckRuns fails closed on failed, cancelled, skipped, missing, stale-SHA, or unexpected-failed checks while ignoring external non-GHA builds', () => {
  const expected = [
    'm00-audit',
    'Fast PR confidence',
    'Verify source, Worker and safe preview configuration',
    'Local Workerd/D1 exact coverage (shard-1)',
  ];

  // 1. All 4 expected pass + external Cloudflare Workers Builds failure -> PASS
  const allPass = evaluateCheckRuns({
    expectedChecks: expected,
    headSha: HEAD_SHA,
    checkRuns: [
      ...expected.map((name, i) => makeGhRun(i + 1, name)),
      makeGhRun(99, GATE_JOB_NAME, { status: 'in_progress', conclusion: null }),
      {
        id: 100,
        name: 'Workers Builds: admin',
        status: 'completed',
        conclusion: 'failure',
        head_sha: HEAD_SHA,
        app: { slug: 'cloudflare-workers-and-pages' },
        html_url: 'https://ci.example.test/runs/100',
      },
    ],
  });
  assert.equal(allPass.status, 'pass');
  assert.equal(allPass.passedCount, 4);
  assert.equal(allPass.ignoredExternal.length, 1);

  // 2. One failed member blocks even when the 3 original ruleset checks pass
  const oneFailed = evaluateCheckRuns({
    expectedChecks: expected,
    headSha: HEAD_SHA,
    checkRuns: [
      makeGhRun(1, 'm00-audit'),
      makeGhRun(2, 'Fast PR confidence'),
      makeGhRun(3, 'Verify source, Worker and safe preview configuration'),
      makeGhRun(4, 'Local Workerd/D1 exact coverage (shard-1)', { conclusion: 'failure' }),
    ],
  });
  assert.equal(oneFailed.status, 'fail');
  assert.deepEqual(oneFailed.failed, [{ name: 'Local Workerd/D1 exact coverage (shard-1)', conclusion: 'failure' }]);

  // 3. Cancelled or skipped member fails closed
  for (const conclusion of ['cancelled', 'timed_out', 'skipped', 'action_required']) {
    const res = evaluateCheckRuns({
      expectedChecks: expected,
      headSha: HEAD_SHA,
      checkRuns: [
        ...expected.slice(0, 3).map((name, i) => makeGhRun(i + 1, name)),
        makeGhRun(4, expected[3], { conclusion }),
      ],
    });
    assert.equal(res.status, 'fail', conclusion);
  }

  // 4. Stale head_sha runs cannot satisfy current head
  const stale = evaluateCheckRuns({
    expectedChecks: expected,
    headSha: HEAD_SHA,
    checkRuns: expected.map((name, i) => makeGhRun(i + 1, name, { headSha: STALE_SHA })),
  });
  assert.equal(stale.status, 'pending');
  assert.equal(stale.missing.length, 4);

  // 5. Latest re-run supersedes earlier run by check-run ID
  const rerunFixed = evaluateCheckRuns({
    expectedChecks: expected,
    headSha: HEAD_SHA,
    checkRuns: [
      ...expected.slice(0, 3).map((name, i) => makeGhRun(i + 1, name)),
      makeGhRun(10, expected[3], { conclusion: 'failure' }),
      makeGhRun(20, expected[3], { conclusion: 'success' }),
    ],
  });
  assert.equal(rerunFixed.status, 'pass');

  const rerunBroken = evaluateCheckRuns({
    expectedChecks: expected,
    headSha: HEAD_SHA,
    checkRuns: [
      ...expected.slice(0, 3).map((name, i) => makeGhRun(i + 1, name)),
      makeGhRun(10, expected[3], { conclusion: 'success' }),
      makeGhRun(20, expected[3], { conclusion: 'failure' }),
    ],
  });
  assert.equal(rerunBroken.status, 'fail');

  // 6. Unexpected GitHub Actions failure on same headSha also fails closed
  const unexpectedFail = evaluateCheckRuns({
    expectedChecks: expected,
    headSha: HEAD_SHA,
    checkRuns: [
      ...expected.map((name, i) => makeGhRun(i + 1, name)),
      makeGhRun(50, 'Extra GitHub Actions Job', { conclusion: 'failure' }),
    ],
  });
  assert.equal(unexpectedFail.status, 'fail');
  assert.equal(unexpectedFail.unexpectedFailed.length, 1);
});

test('waitForFullCiAcceptance polls pending -> pass and fails closed on timeout', async () => {
  const { expectedChecks } = collectExpectedPrChecks({ workflowsDir: WORKFLOWS_DIR });
  let poll = 0;
  let now = 1_000_000;

  const mockFetchPass = async url => {
    if (url.includes('/pulls/999/files')) {
      return Response.json([{ filename: 'docs/README.md' }]);
    }
    if (url.includes(`/commits/${HEAD_SHA}/check-runs`)) {
      poll += 1;
      const runs = expectedChecks.map((name, idx) =>
        makeGhRun(idx + 1, name, {
          status: poll === 1 && idx === 0 ? 'in_progress' : 'completed',
          conclusion: poll === 1 && idx === 0 ? null : 'success',
        }),
      );
      return Response.json({ total_count: runs.length, check_runs: runs });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const passed = await waitForFullCiAcceptance({
    owner: 'shuvodelux-commits',
    repo: 'SherERP_Cloud',
    headSha: HEAD_SHA,
    pullNumber: 999,
    token: 'synthetic-token',
    workflowsDir: WORKFLOWS_DIR,
    fetchImpl: mockFetchPass,
    pollIntervalMs: 10,
    timeoutMs: 1000,
    sleepImpl: async ms => {
      now += ms;
    },
    nowImpl: () => now,
  });
  assert.equal(passed.status, 'pass');
  assert.equal(poll, 2);

  // Timeout with a missing check fails closed
  const mockFetchMissing = async url => {
    if (url.includes('/pulls/999/files')) return Response.json([]);
    const partial = expectedChecks.slice(1).map((name, idx) => makeGhRun(idx + 1, name));
    return Response.json({ total_count: partial.length, check_runs: partial });
  };
  let now2 = 2_000_000;
  const timedOut = await waitForFullCiAcceptance({
    owner: 'shuvodelux-commits',
    repo: 'SherERP_Cloud',
    headSha: HEAD_SHA,
    pullNumber: 999,
    token: 'synthetic-token',
    workflowsDir: WORKFLOWS_DIR,
    fetchImpl: mockFetchMissing,
    pollIntervalMs: 50,
    timeoutMs: 100,
    sleepImpl: async ms => {
      now2 += ms;
    },
    nowImpl: () => now2,
  });
  assert.equal(timedOut.status, 'fail');
  assert.equal(timedOut.reason, 'TIMEOUT_WAITING_FOR_CHECKS');
  assert.deepEqual(timedOut.missing, [expectedChecks[0]]);
});

test('m11-full-ci-acceptance-gate.yml obeys read-only, no-secrets, and concurrency CI policy', () => {
  const yml = readFileSync(new URL('../.github/workflows/m11-full-ci-acceptance-gate.yml', import.meta.url), 'utf8');
  const parsed = extractWorkflowExpectedJobs(yml);
  assert.equal(parsed.isPrWorkflow, true);
  assert.deepEqual(parsed.jobs, [GATE_JOB_NAME]);
  assert.match(yml, /checks:\s*read/);
  assert.match(yml, /pull-requests:\s*read/);
  assert.match(yml, /github\.token/);
  assert.doesNotMatch(yml, /\bsecrets\./);
  assert.doesNotMatch(yml, /--remote|wrangler deploy/i);
});
