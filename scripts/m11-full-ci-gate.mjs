#!/usr/bin/env node
/**
 * M11 Full-CI Acceptance Gate evaluator & runner (Issue #594).
 *
 * Pure, dependency-free Node ESM module that derives the exact expected
 * GitHub Actions PR check-run names directly from `.github/workflows/*.yml`
 * on the checked-out PR head and fails closed unless 100% of expected checks
 * conclude `success` on the exact current `headSha`.
 *
 * Read-only: uses only GitHub Checks / PR Files GET APIs via `github.token`.
 * Zero secrets, zero deploys, zero remote D1 writes.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const GATE_JOB_NAME = 'Full SherERP Acceptance Gate';
const SHA_RE = /^[0-9a-f]{40}$/i;

function unquoteYaml(raw) {
  const s = String(raw ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

/** Minimal glob matcher supporting `**`, `*`, `?` for GitHub Actions `paths:`. */
export function matchWorkflowPathPattern(pattern, filePath) {
  const normPattern = unquoteYaml(pattern).replace(/^\/+/, '');
  const normFile = String(filePath ?? '').replace(/^\/+/, '');
  if (!normPattern || !normFile) return false;
  let re = '^';
  for (let i = 0; i < normPattern.length; i++) {
    const ch = normPattern[i];
    if (ch === '*' && normPattern[i + 1] === '*') {
      if (normPattern[i + 2] === '/') {
        re += '(?:.*/)?';
        i += 2;
      } else {
        re += '.*';
        i += 1;
      }
    } else if (ch === '*') {
      re += '[^/]*';
    } else if (ch === '?') {
      re += '[^/]';
    } else {
      re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  re += '$';
  return new RegExp(re).test(normFile);
}

/**
 * Extracts PR trigger status, optional `paths:` filters, and exact GitHub
 * Actions check-run job names (including `matrix.include` expansion) from a
 * workflow YAML file.
 */
export function extractWorkflowExpectedJobs(yamlText) {
  const text = String(yamlText ?? '');
  const lines = text.split(/\r?\n/);

  // 1. Detect `pull_request:` trigger and optional `paths:` under `on:`
  let inOn = false;
  let inPr = false;
  let inPaths = false;
  let isPrWorkflow = false;
  const paths = [];

  for (const line of lines) {
    if (/^\s*#/.test(line) || !line.trim()) continue;
    if (/^[a-zA-Z0-9_-]+:/.test(line)) {
      inOn = /^on:\s*(?:#.*)?$/.test(line) || /^on:\s*\[.*pull_request/.test(line);
      if (/^on:\s*\[.*pull_request/.test(line)) isPrWorkflow = true;
      inPr = false;
      inPaths = false;
      continue;
    }
    if (!inOn) continue;
    if (/^ {2}pull_request:\s*(?:#.*)?$/.test(line)) {
      isPrWorkflow = true;
      inPr = true;
      inPaths = false;
      continue;
    }
    if (/^ {2}[a-zA-Z0-9_-]+:/.test(line)) {
      inPr = false;
      inPaths = false;
      continue;
    }
    if (inPr && /^ {4}paths:\s*(?:#.*)?$/.test(line)) {
      inPaths = true;
      continue;
    }
    if (inPr && /^ {4}[a-zA-Z0-9_-]+:/.test(line)) {
      inPaths = false;
      continue;
    }
    if (inPaths) {
      const m = /^ {6}-\s+(.+?)\s*$/.exec(line);
      if (m) paths.push(unquoteYaml(m[1]));
    }
  }

  if (!isPrWorkflow) {
    return { isPrWorkflow: false, paths: [], jobs: [] };
  }

  // 2. Parse top-level job blocks under `jobs:`
  const jobsIdx = lines.findIndex(l => /^jobs:\s*(?:#.*)?$/.test(l));
  if (jobsIdx < 0) return { isPrWorkflow: true, paths, jobs: [] };

  const jobBlocks = [];
  let current = null;
  for (let i = jobsIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^[a-zA-Z0-9_-]+:/.test(line)) break;
    const jobMatch = /^ {2}([a-zA-Z0-9_-]+):\s*(?:#.*)?$/.exec(line);
    if (jobMatch) {
      if (current) jobBlocks.push(current);
      current = { id: jobMatch[1], name: null, body: [] };
      continue;
    }
    if (current) {
      const nameMatch = /^ {4}name:\s*(.+?)\s*$/.exec(line);
      if (nameMatch && current.name === null) {
        current.name = unquoteYaml(nameMatch[1]);
      }
      current.body.push(line);
    }
  }
  if (current) jobBlocks.push(current);

  const jobs = [];
  for (const job of jobBlocks) {
    const template = job.name || job.id;
    const matrixExpr = /\$\{\{\s*matrix\.([a-zA-Z0-9_-]+)\s*\}\}/.exec(template);
    if (matrixExpr) {
      const key = matrixExpr[1];
      const values = [];
      const itemRe = new RegExp(`^\\s+(?:-\\s+)?${key}:\\s*(.+?)\\s*$`);
      for (const bline of job.body) {
        const m = itemRe.exec(bline);
        if (m) values.push(unquoteYaml(m[1]));
      }
      for (const val of values) {
        jobs.push(template.replace(matrixExpr[0], val));
      }
    } else {
      jobs.push(template);
    }
  }

  return { isPrWorkflow: true, paths, jobs };
}

/**
 * Collects the deterministic list of expected GitHub Actions check-run names
 * from `.github/workflows/*.yml`.
 */
export function collectExpectedPrChecks({
  workflowsDir,
  changedFiles = null,
  excludeNames = [GATE_JOB_NAME],
}) {
  const excluded = new Set(excludeNames);
  const files = readdirSync(workflowsDir)
    .filter(f => /\.ya?ml$/.test(f))
    .sort();

  const expectedSet = new Set();
  let unconditionalWorkflowCount = 0;
  const pathFilteredMatched = [];

  for (const file of files) {
    const yaml = readFileSync(join(workflowsDir, file), 'utf8');
    const parsed = extractWorkflowExpectedJobs(yaml);
    if (!parsed.isPrWorkflow) continue;

    if (parsed.paths.length === 0) {
      unconditionalWorkflowCount += 1;
      for (const name of parsed.jobs) {
        if (!excluded.has(name)) expectedSet.add(name);
      }
    } else if (Array.isArray(changedFiles) && changedFiles.length > 0) {
      const matched = changedFiles.some(cf =>
        parsed.paths.some(pat => matchWorkflowPathPattern(pat, cf)),
      );
      if (matched) {
        pathFilteredMatched.push(file);
        for (const name of parsed.jobs) {
          if (!excluded.has(name)) expectedSet.add(name);
        }
      }
    }
  }

  return {
    expectedChecks: [...expectedSet].sort(),
    unconditionalWorkflowCount,
    pathFilteredMatched,
  };
}

function isGitHubActionsRun(run) {
  if (run?.app?.slug === 'github-actions') return true;
  if (typeof run?.html_url === 'string' && run.html_url.includes('/actions/runs/')) return true;
  if (typeof run?.details_url === 'string' && run.details_url.includes('/actions/runs/')) return true;
  return false;
}

/**
 * Pure fail-closed check-run evaluator for the exact current PR head SHA.
 */
export function evaluateCheckRuns({
  expectedChecks,
  checkRuns,
  headSha,
  gateJobName = GATE_JOB_NAME,
}) {
  if (!Array.isArray(expectedChecks) || expectedChecks.length === 0 || !SHA_RE.test(String(headSha ?? ''))) {
    return {
      status: 'fail',
      reason: 'INVALID_GATE_INPUT',
      expectedCount: 0,
      passedCount: 0,
      missing: [],
      pending: [],
      failed: [],
      unexpectedFailed: [],
      ignoredExternal: [],
    };
  }

  const normalizedHead = headSha.toLowerCase();
  const latestByName = new Map();
  const ignoredExternal = [];

  for (const run of Array.isArray(checkRuns) ? checkRuns : []) {
    if (!run || typeof run.name !== 'string') continue;
    if (run.name === gateJobName) continue;
    if (typeof run.head_sha === 'string' && run.head_sha.toLowerCase() !== normalizedHead) {
      continue;
    }
    if (!isGitHubActionsRun(run)) {
      ignoredExternal.push({
        name: run.name,
        status: run.status || 'unknown',
        conclusion: run.conclusion ?? null,
      });
      continue;
    }
    const prev = latestByName.get(run.name);
    if (!prev || Number(run.id || 0) >= Number(prev.id || 0)) {
      latestByName.set(run.name, run);
    }
  }

  const expectedSet = new Set(expectedChecks);
  const passed = [];
  const missing = [];
  const pending = [];
  const failed = [];

  for (const name of expectedChecks) {
    const run = latestByName.get(name);
    if (!run) {
      missing.push(name);
    } else if (run.status !== 'completed') {
      pending.push({ name, status: run.status });
    } else if (run.conclusion === 'success') {
      passed.push(name);
    } else {
      failed.push({ name, conclusion: run.conclusion || 'unknown' });
    }
  }

  // Any other GitHub Actions check on the same head SHA that failed or is still running
  // also blocks merge so newly added or path-triggered jobs cannot silently fail.
  const unexpectedFailed = [];
  for (const [name, run] of latestByName.entries()) {
    if (expectedSet.has(name)) continue;
    if (run.status !== 'completed') {
      pending.push({ name, status: run.status });
    } else if (run.conclusion !== 'success') {
      unexpectedFailed.push({ name, conclusion: run.conclusion || 'unknown' });
    }
  }

  let status = 'pass';
  if (failed.length > 0 || unexpectedFailed.length > 0) {
    status = 'fail';
  } else if (missing.length > 0 || pending.length > 0) {
    status = 'pending';
  }

  return {
    status,
    expectedCount: expectedChecks.length,
    passedCount: passed.length,
    missing,
    pending,
    failed,
    unexpectedFailed,
    ignoredExternal,
  };
}

async function fetchJson(fetchImpl, url, token) {
  const res = await fetchImpl(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'shererp-m11-full-ci-gate',
    },
  });
  if (!res.ok) {
    throw new Error(`GitHub API HTTP ${res.status}`);
  }
  return res.json();
}

async function fetchAllPrFiles(fetchImpl, { owner, repo, pullNumber, token }) {
  if (!pullNumber) return [];
  const files = [];
  for (let page = 1; page <= 10; page++) {
    const url = `https://api.github.com/repos/${owner}/${repo}/pulls/${pullNumber}/files?per_page=100&page=${page}`;
    const batch = await fetchJson(fetchImpl, url, token);
    if (!Array.isArray(batch) || batch.length === 0) break;
    for (const item of batch) {
      if (typeof item?.filename === 'string') files.push(item.filename);
    }
    if (batch.length < 100) break;
  }
  return files;
}

async function fetchAllCheckRuns(fetchImpl, { owner, repo, headSha, token }) {
  const runs = [];
  for (let page = 1; page <= 10; page++) {
    const url = `https://api.github.com/repos/${owner}/${repo}/commits/${headSha}/check-runs?per_page=100&page=${page}`;
    const payload = await fetchJson(fetchImpl, url, token);
    const batch = Array.isArray(payload?.check_runs) ? payload.check_runs : [];
    runs.push(...batch);
    if (batch.length < 100 || runs.length >= Number(payload?.total_count || 0)) break;
  }
  return runs;
}

/**
 * Polls GitHub Actions check runs on the exact PR head SHA until all expected
 * checks pass, any check fails, or the timeout expires (fail-closed).
 */
export async function waitForFullCiAcceptance({
  owner,
  repo,
  headSha,
  pullNumber = null,
  token,
  workflowsDir,
  fetchImpl = globalThis.fetch,
  pollIntervalMs = 15_000,
  timeoutMs = 20 * 60 * 1000,
  sleepImpl = ms => new Promise(r => setTimeout(r, ms)),
  nowImpl = () => Date.now(),
}) {
  if (!owner || !repo || !SHA_RE.test(String(headSha ?? '')) || !token) {
    throw new Error('M11 Full-CI Gate requires owner, repo, 40-char headSha, and read-only token');
  }

  const changedFiles = await fetchAllPrFiles(fetchImpl, { owner, repo, pullNumber, token });
  const { expectedChecks, unconditionalWorkflowCount, pathFilteredMatched } = collectExpectedPrChecks({
    workflowsDir,
    changedFiles,
  });

  const deadline = nowImpl() + timeoutMs;
  let lastEval = null;

  while (true) {
    const checkRuns = await fetchAllCheckRuns(fetchImpl, { owner, repo, headSha, token });
    lastEval = evaluateCheckRuns({ expectedChecks, checkRuns, headSha });

    if (lastEval.status === 'pass' || lastEval.status === 'fail') {
      return {
        ...lastEval,
        unconditionalWorkflowCount,
        pathFilteredMatched,
      };
    }

    if (nowImpl() >= deadline) {
      return {
        ...lastEval,
        status: 'fail',
        reason: 'TIMEOUT_WAITING_FOR_CHECKS',
        unconditionalWorkflowCount,
        pathFilteredMatched,
      };
    }

    await sleepImpl(pollIntervalMs);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [owner, repo] = String(process.env.GITHUB_REPOSITORY || '').split('/');
  const headSha = String(process.env.PR_HEAD_SHA || '').trim();
  const pullNumber = process.env.PR_NUMBER ? Number(process.env.PR_NUMBER) : null;
  const token = String(process.env.GITHUB_TOKEN || '').trim();
  const pollIntervalMs = Number(process.env.POLL_INTERVAL_MS || 15_000);
  const timeoutMs = Number(process.env.TIMEOUT_MS || 20 * 60 * 1000);
  const workflowsDir = resolve(fileURLToPath(new URL('../.github/workflows', import.meta.url)));

  waitForFullCiAcceptance({
    owner,
    repo,
    headSha,
    pullNumber,
    token,
    workflowsDir,
    pollIntervalMs,
    timeoutMs,
  })
    .then(result => {
      console.log(
        `M11 Full SherERP Acceptance Gate: ${result.status.toUpperCase()} ` +
          `(${result.passedCount}/${result.expectedCount} expected GitHub Actions checks passed; ` +
          `${result.unconditionalWorkflowCount} unconditional + ${result.pathFilteredMatched.length} path-matched workflows)`,
      );
      if (result.failed.length > 0) {
        console.error('Failed checks:', result.failed.map(f => `${f.name} (${f.conclusion})`).join(', '));
      }
      if (result.unexpectedFailed.length > 0) {
        console.error(
          'Unexpected failed checks:',
          result.unexpectedFailed.map(f => `${f.name} (${f.conclusion})`).join(', '),
        );
      }
      if (result.missing.length > 0) {
        console.error('Missing checks:', result.missing.join(', '));
      }
      if (result.pending.length > 0) {
        console.error('Pending checks:', result.pending.map(p => `${p.name} (${p.status})`).join(', '));
      }
      if (result.ignoredExternal.length > 0) {
        console.log(
          'Ignored non-GitHub-Actions external checks:',
          result.ignoredExternal.map(e => `${e.name} (${e.conclusion || e.status})`).join(', '),
        );
      }
      if (result.status !== 'pass') process.exitCode = 1;
    })
    .catch(err => {
      console.error('M11 Full SherERP Acceptance Gate error:', err?.message || 'unknown');
      process.exitCode = 1;
    });
}
