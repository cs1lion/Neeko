#!/usr/bin/env node
// Parallel full-workspace TypeScript typecheck runner (zero external dependencies).
// Runs the exact same `tsc --noEmit` checks as `pnpm -r typecheck` plus
// `tsconfig.scripts.json` and `tsconfig.tests.json`, without topological stalls
// (workspace packages export TypeScript source directly) or per-package pnpm
// shell wrapper overhead.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TSC_BIN = path.join(ROOT_DIR, 'node_modules', 'typescript', 'bin', 'tsc');

// Longest-processing-time-first priority hints (pure scheduling optimization;
// every discovered workspace project + root tsconfig is always executed).
const PRIORITY_ORDER = new Map([
  ['tsconfig.scripts.json', 100],
  ['tsconfig.tests.json', 99],
  ['apps/gateway', 95],
  ['apps/mcp-host', 90],
  ['apps/client', 88],
  ['apps/showcase', 85],
  ['apps/brain', 80],
  ['apps/rendering-lab', 75],
  ['packages/memory', 70],
  ['packages/protocol', 65],
  ['apps/model-gateway', 62],
  ['packages/live2d', 60],
  ['packages/model-pool', 58],
  ['packages/rendering-core', 55],
  ['packages/vrm-adapter', 50],
  ['packages/telemetry', 45],
]);

function discoverTargets() {
  const targets = [];

  for (const group of ['packages', 'apps']) {
    const groupDir = path.join(ROOT_DIR, group);
    if (!fs.existsSync(groupDir)) continue;
    for (const entry of fs.readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = path.join(groupDir, entry.name, 'package.json');
      const tsconfigPath = path.join(groupDir, entry.name, 'tsconfig.json');
      if (!fs.existsSync(pkgPath) || !fs.existsSync(tsconfigPath)) continue;
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (typeof pkg?.scripts?.typecheck !== 'string') continue;
      const label = `${group}/${entry.name}`;
      targets.push({ label, tsconfigPath });
    }
  }

  for (const rootCfg of ['tsconfig.scripts.json', 'tsconfig.tests.json']) {
    const tsconfigPath = path.join(ROOT_DIR, rootCfg);
    if (fs.existsSync(tsconfigPath)) {
      targets.push({ label: rootCfg, tsconfigPath });
    }
  }

  targets.sort((a, b) => {
    const pa = PRIORITY_ORDER.get(a.label) ?? 0;
    const pb = PRIORITY_ORDER.get(b.label) ?? 0;
    if (pa !== pb) return pb - pa;
    return a.label.localeCompare(b.label);
  });

  return targets;
}

function runTsc(target) {
  return new Promise((resolve) => {
    const start = performance.now();
    const child = spawn(process.execPath, [TSC_BIN, '-p', target.tsconfigPath, '--noEmit'], {
      cwd: ROOT_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      output += chunk.toString();
    });
    child.on('error', (err) => {
      resolve({
        label: target.label,
        exitCode: 1,
        durationMs: Math.round(performance.now() - start),
        output: `${output}\n${err.message}`.trim(),
      });
    });
    child.on('close', (code) => {
      resolve({
        label: target.label,
        exitCode: code ?? 1,
        durationMs: Math.round(performance.now() - start),
        output: output.trim(),
      });
    });
  });
}

async function main() {
  if (!fs.existsSync(TSC_BIN)) {
    console.error(`[typecheck] TypeScript compiler not found at ${TSC_BIN}`);
    process.exit(1);
  }

  const targets = discoverTargets();
  const envConc = Number.parseInt(process.env.NEEKO_TYPECHECK_CONCURRENCY ?? '', 10);
  const cpuCount = typeof os.availableParallelism === 'function'
    ? os.availableParallelism()
    : os.cpus().length;
  const concurrency = Number.isFinite(envConc) && envConc > 0
    ? envConc
    : Math.max(2, Math.min(8, cpuCount));

  const t0 = performance.now();
  const results = [];
  let cursor = 0;

  async function worker() {
    while (cursor < targets.length) {
      const idx = cursor;
      cursor += 1;
      const target = targets[idx];
      const res = await runTsc(target);
      results.push(res);
      if (res.exitCode === 0) {
        console.log(`[typecheck] PASS ${res.label} (${res.durationMs}ms)`);
      } else {
        console.error(`[typecheck] FAIL ${res.label} (exit=${res.exitCode}, ${res.durationMs}ms)`);
        if (res.output) {
          console.error(res.output);
        }
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, targets.length) }, () => worker()),
  );

  const totalMs = Math.round(performance.now() - t0);
  const failed = results.filter((r) => r.exitCode !== 0);
  if (failed.length > 0) {
    console.error(
      `[typecheck] ${failed.length}/${targets.length} targets failed in ${totalMs}ms (concurrency=${concurrency})`,
    );
    process.exit(1);
  }

  console.log(
    `[typecheck] ${targets.length}/${targets.length} targets passed in ${totalMs}ms (concurrency=${concurrency})`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
