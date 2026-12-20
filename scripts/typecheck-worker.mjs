#!/usr/bin/env node
/**
 * M13 Wave 1: Zero-Emit Worker Backend TypeScript Checker (`npm run typecheck:worker`).
 *
 * Resolves a local `tsc` binary (`node_modules/.bin/tsc` or
 * `frontend/hisabiq-ui/node_modules/.bin/tsc`) so root `package-lock.json` stays
 * untouched; falls back to `npx --yes -p typescript@5.5.4 tsc` when run interactively.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const TSC_BIN_NAME = process.platform === 'win32' ? 'tsc.cmd' : 'tsc';
const NPX_BIN_NAME = process.platform === 'win32' ? 'npx.cmd' : 'npx';

export function resolveTscCommand({ root = ROOT, allowNpxFallback = true } = {}) {
  const candidates = [
    join(root, 'node_modules', '.bin', TSC_BIN_NAME),
    join(root, 'frontend', 'hisabiq-ui', 'node_modules', '.bin', TSC_BIN_NAME),
  ];
  for (const binPath of candidates) {
    if (existsSync(binPath)) {
      return {
        command: binPath,
        args: ['-p', join(root, 'tsconfig.json'), '--noEmit'],
        source: binPath,
      };
    }
  }
  if (!allowNpxFallback) {
    return null;
  }
  return {
    command: NPX_BIN_NAME,
    args: ['--yes', '-p', 'typescript@5.5.4', 'tsc', '-p', join(root, 'tsconfig.json'), '--noEmit'],
    source: 'npx:typescript@5.5.4',
  };
}

export async function runWorkerTypecheck({
  root = ROOT,
  allowNpxFallback = true,
  silent = false,
} = {}) {
  const resolved = resolveTscCommand({ root, allowNpxFallback });
  if (!resolved) {
    return {
      ok: true,
      skipped: true,
      source: null,
      stdout: '',
      stderr: '',
    };
  }
  try {
    const { stdout, stderr } = await execFileAsync(resolved.command, resolved.args, {
      cwd: root,
      maxBuffer: 10 * 1024 * 1024,
    });
    if (!silent) {
      process.stdout.write(`Worker TypeScript check OK (${resolved.source})\n`);
    }
    return {
      ok: true,
      skipped: false,
      source: resolved.source,
      stdout: String(stdout || ''),
      stderr: String(stderr || ''),
    };
  } catch (err) {
    const stdout = String(err?.stdout || '');
    const stderr = String(err?.stderr || err?.message || 'Worker TypeScript check failed');
    if (!silent) {
      if (stdout) process.stdout.write(stdout);
      if (stderr) process.stderr.write(stderr);
    }
    return {
      ok: false,
      skipped: false,
      source: resolved.source,
      stdout,
      stderr,
    };
  }
}

async function main() {
  const localOnly = process.argv.includes('--local-only');
  const res = await runWorkerTypecheck({ allowNpxFallback: !localOnly, silent: false });
  if (res.skipped) {
    process.stdout.write('Worker TypeScript check skipped (--local-only and no local tsc found)\n');
    return;
  }
  if (!res.ok) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main();
}
