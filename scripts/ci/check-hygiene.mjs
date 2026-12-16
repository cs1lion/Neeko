#!/usr/bin/env node
// Neeko repository hygiene gate (zero dependencies, runs before `pnpm install`).
//
// Mechanical guardrails for rules that are easy to state in AGENTS.md and easy to
// forget in a hurry. Pattern inspired by Joye-Co/qqbot scripts/ci/check-hygiene.mjs
// (MIT), re-implemented for Neeko's own layout.
//
// Every allowlist below is a one-way ratchet: listed entries may shrink, never grow.
// If an allowlisted entry is no longer needed, the gate fails so the list gets pruned.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CURRENT_STATE_PATH = 'docs/CURRENT_STATE.md';
export const CURRENT_STATE_MAX_LINES = 80;
export const LARGE_FILE_LIMIT_BYTES = 2 * 1024 * 1024;
export const MAX_LINES_REPORTED_PER_FILE = 5;

// Frozen inventory of legacy tracked `.cache/` artifacts (42.7 MB of rendering-lab
// texture caches committed before this gate existed). Shrink this list, never append.
export const TRACKED_CACHE_ALLOWLIST = Object.freeze([
  'apps/rendering-lab/experiments/anime-material-lab/.cache/asset-audit/hair_maps_stats.json',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/asset-audit/hair_uv_occupancy_1024.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/asset-audit/hair_uv_occupancy_512.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/asset-audit/hair_uv_triangles.json',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/00_Neeko_Upper_Desktop_2K.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/01_Neeko_Upper_Shade_2K.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/02_Neeko_Upper_Normal_1K.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/03_Neeko_Lower_Desktop_2K.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/04_Neeko_Lower_Shade_2K.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/05_Neeko_Lower_Normal_1K.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/06_Neeko_Hair_Desktop_2K.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/07_Neeko_Hair_Shade_2K.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/08_Neeko_Hair_Normal_1K.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/09_Neeko_Head_Desktop_2K.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/10_Neeko_Head_Shade_2K.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/11_Neeko_Face_OutlineMask.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/_flow_overlay.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/_hair_flow_triptych.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/_hair_spec_mask_512.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/_sheet_desktop.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/_sheet_normals.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/_sheet_shade.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/hair_flow_rgba_v1.png',
  'apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/hair_strand_mask_v1.png',
]);

// Large binaries are only tolerated inside these evidence/research trees.
export const LARGE_FILE_PREFIX_ALLOWLIST = Object.freeze([
  'apps/rendering-lab/experiments/anime-material-lab/.cache/',
  'deepresearch/',
  'docs/rendering/evidence/',
]);

// Legacy tracked files that predate a rule. One-way ratchet, same as above.
export const PERSONAL_PATH_ALLOWLIST = Object.freeze(['devlog/001-neeko-genesis.md']);
export const DEAD_LINK_ALLOWLIST = Object.freeze(['devlog/007-lookdev-v2-and-qa-tooling.md']);

const TEXT_FILE_RE = /\.(?:[cm]?[jt]sx?|jsonc?|md|ya?ml|py|sh|css|html|txt)$/i;
const CONTROL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const SECRET_FILE_RE =
  /(?:^|\/)(?:\.env(?:\.(?!example$|sample$|template$)[^/]+)?|id_rsa(?:\.\w+)?|[^/]+\.(?:pem|p12|pfx|key))$/;
const SAFE_HOME_NAMES = new Set([
  'example',
  'test-only',
  'your-user',
  'runner',
  'runneradmin',
  'ubuntu',
  'ci',
  'user',
  'username',
]);
const HOME_PATH_RE = /(?:[A-Za-z]:\\Users\\([A-Za-z0-9._-]+)\\|(?:\/Users|\/home)\/([A-Za-z0-9._-]+)\/)/g;
const MARKDOWN_LINK_RE = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const FENCED_CODE_RE = /```[\s\S]*?```/g;
const SHA_PINNED_USES_RE = /^\.\/|^[^@\s]+@[0-9a-f]{40}$/;

function stripRange(text, start, end) {
  // Keep line numbering stable: replace removed characters with spaces/newlines.
  return text.slice(0, start) + text.slice(start, end).replace(/[^\n]/g, ' ') + text.slice(end);
}

/** Remove fenced code blocks without shifting line numbers. */
export function stripFencedCode(text) {
  let out = text;
  for (const match of text.matchAll(FENCED_CODE_RE)) {
    const start = match.index ?? 0;
    out = stripRange(out, start, start + match[0].length);
  }
  return out;
}

export function controlCharProblems(files) {
  const problems = [];
  for (const file of files) {
    if (!TEXT_FILE_RE.test(file.path)) continue;
    const lines = file.text.split('\n');
    lines.forEach((line, index) => {
      const match = CONTROL_CHAR_RE.exec(line);
      if (match) {
        const code = match[0].charCodeAt(0).toString(16).padStart(4, '0');
        problems.push(`${file.path}:${index + 1}: control character U+${code}`);
      }
    });
  }
  return problems;
}

export function currentStateLineBudgetProblems(files) {
  const state = files.find((file) => file.path === CURRENT_STATE_PATH);
  if (!state) return [];
  const lineCount = state.text.split('\n').length - (state.text.endsWith('\n') ? 1 : 0);
  if (lineCount <= CURRENT_STATE_MAX_LINES) return [];
  return [
    `${CURRENT_STATE_PATH}: ${lineCount} lines exceeds the ${CURRENT_STATE_MAX_LINES}-line budget (rule in the file header)`,
  ];
}

export function secretFileProblems(trackedPaths) {
  return trackedPaths
    .filter((filePath) => SECRET_FILE_RE.test(filePath))
    .map((filePath) => `${filePath}: tracked secret/local-config file must not be committed`);
}

export function trackedCacheProblems(trackedPaths, options = {}) {
  const allowlist = options.allowlist ?? TRACKED_CACHE_ALLOWLIST;
  const problems = [];
  const allow = new Set(allowlist);
  const tracked = new Set(trackedPaths);
  for (const filePath of trackedPaths) {
    if (/(?:^|\/)\.cache\//.test(filePath) && !allow.has(filePath)) {
      problems.push(`${filePath}: tracked .cache artifact must not be committed (gitignore it)`);
    }
  }
  for (const allowed of allowlist) {
    if (!tracked.has(allowed)) {
      problems.push(`TRACKED_CACHE_ALLOWLIST: stale entry ${allowed} is no longer tracked; remove it`);
    }
  }
  return problems;
}

export function largeFileProblems(entries) {
  const problems = [];
  for (const entry of entries) {
    if (entry.size <= LARGE_FILE_LIMIT_BYTES) continue;
    const allowed = LARGE_FILE_PREFIX_ALLOWLIST.some((prefix) => entry.path.startsWith(prefix));
    if (allowed) continue;
    const mib = (entry.size / (1024 * 1024)).toFixed(1);
    problems.push(`${entry.path}: ${mib} MiB tracked file exceeds 2 MiB outside allowed evidence trees`);
  }
  return problems;
}

export function personalPathProblems(files, options = {}) {
  const allowlist = options.allowlist ?? PERSONAL_PATH_ALLOWLIST;
  const allowed = new Set(allowlist);
  const problems = [];
  const seenAllowlistHit = new Set();
  for (const file of files) {
    if (!TEXT_FILE_RE.test(file.path)) continue;
    if (file.path === 'pnpm-lock.yaml') continue;
    const lines = file.text.split('\n');
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      HOME_PATH_RE.lastIndex = 0;
      let match;
      while ((match = HOME_PATH_RE.exec(line)) !== null) {
        const homeName = match[1] ?? match[2] ?? '';
        if (SAFE_HOME_NAMES.has(homeName)) continue;
        if (allowed.has(file.path)) {
          seenAllowlistHit.add(file.path);
          continue;
        }
        problems.push(`${file.path}:${index + 1}: personal home path "${match[0]}" (use a placeholder or relative path)`);
        break;
      }
    }
  }
  for (const entry of allowlist) {
    if (!seenAllowlistHit.has(entry)) {
      problems.push(`PERSONAL_PATH_ALLOWLIST: stale entry ${entry} no longer matches; remove it`);
    }
  }
  return problems;
}

export function deadMarkdownLinkProblems(files, exists, options = {}) {
  const allowlist = options.allowlist ?? DEAD_LINK_ALLOWLIST;
  const allowed = new Set(allowlist);
  const problems = [];
  const seenAllowlistHit = new Set();
  for (const file of files) {
    if (!file.path.endsWith('.md')) continue;
    const text = stripFencedCode(file.text);
    const lines = text.split('\n');
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      MARKDOWN_LINK_RE.lastIndex = 0;
      let match;
      while ((match = MARKDOWN_LINK_RE.exec(line)) !== null) {
        const raw = match[1];
        if (/^(?:https?:|mailto:|#|app:|file:)/i.test(raw)) continue;
        const withoutAnchor = raw.split('#')[0].split('?')[0];
        if (!withoutAnchor.endsWith('.md')) continue;
        if (withoutAnchor.includes('<') || withoutAnchor.includes('*') || withoutAnchor.includes('$')) continue;
        let target = withoutAnchor;
        try {
          target = decodeURIComponent(target);
        } catch {
          // keep raw target when it is not valid percent-encoding
        }
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file.path), target));
        if (exists(resolved)) continue;
        if (allowed.has(file.path)) {
          seenAllowlistHit.add(file.path);
          continue;
        }
        problems.push(`${file.path}:${index + 1}: dead local markdown link -> ${raw}`);
      }
    }
  }
  for (const entry of allowlist) {
    if (!seenAllowlistHit.has(entry)) {
      problems.push(`DEAD_LINK_ALLOWLIST: stale entry ${entry} no longer has dead links; remove it`);
    }
  }
  return problems;
}

/** Parse the `jobs:` block and return `{ jobName: blockLines }` for 2-space-indented jobs. */
export function parseWorkflowJobs(text) {
  const lines = text.split('\n');
  const jobsStart = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  if (jobsStart === -1) return {};
  const jobs = {};
  let current = null;
  for (let index = jobsStart + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\S/.test(line) && !line.startsWith('#')) break;
    const header = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (header) {
      current = header[1];
      jobs[current] = [];
      continue;
    }
    if (current) jobs[current].push(line);
  }
  return jobs;
}

export function workflowProblems(workflowFiles) {
  const problems = [];
  for (const file of workflowFiles) {
    const { path: filePath, text } = file;
    if (!/^permissions:/m.test(text)) {
      problems.push(`${filePath}: missing top-level \`permissions:\` (least-privilege default required)`);
    }
    if (!/^concurrency:/m.test(text)) {
      problems.push(`${filePath}: missing top-level \`concurrency:\` (cancel superseded runs required)`);
    }
    const jobs = parseWorkflowJobs(text);
    if (Object.keys(jobs).length === 0) {
      problems.push(`${filePath}: no jobs found`);
    }
    for (const [jobName, blockLines] of Object.entries(jobs)) {
      const block = blockLines.join('\n');
      if (!/^ {4}timeout-minutes:\s*\d+/m.test(block)) {
        problems.push(`${filePath}: job "${jobName}" is missing \`timeout-minutes:\``);
      }
    }
    const lines = text.split('\n');
    lines.forEach((line, index) => {
      const uses = /^\s*(?:-\s*)?uses:\s*([^\s#]+)/.exec(line);
      if (!uses) return;
      if (!SHA_PINNED_USES_RE.test(uses[1])) {
        problems.push(`${filePath}:${index + 1}: action ${uses[1]} must be pinned to a full 40-hex commit SHA`);
      }
    });
  }
  return problems;
}

export function listTrackedFiles(repoRoot) {
  return execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
}

export function collectHygieneProblems(repoRoot) {
  const tracked = listTrackedFiles(repoRoot);
  const trackedSet = new Set(tracked);
  const textFiles = [];
  const sizeEntries = [];
  for (const filePath of tracked) {
    const abs = path.resolve(repoRoot, filePath);
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue; // tracked but deleted in the working tree
    }
    if (!stat.isFile()) continue;
    sizeEntries.push({ path: filePath, size: stat.size });
    if (TEXT_FILE_RE.test(filePath) && stat.size <= LARGE_FILE_LIMIT_BYTES) {
      textFiles.push({ path: filePath, text: fs.readFileSync(abs, 'utf8') });
    }
  }
  const workflowFiles = textFiles.filter((file) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file.path));
  const exists = (repoPath) => trackedSet.has(repoPath) || fs.existsSync(path.resolve(repoRoot, repoPath));

  return [
    ...controlCharProblems(textFiles),
    ...currentStateLineBudgetProblems(textFiles),
    ...secretFileProblems(tracked),
    ...trackedCacheProblems(tracked),
    ...largeFileProblems(sizeEntries),
    ...personalPathProblems(textFiles),
    ...deadMarkdownLinkProblems(textFiles.filter((file) => file.path.endsWith('.md')), exists),
    ...workflowProblems(workflowFiles),
  ];
}

function main() {
  const repoRoot = process.cwd();
  const problems = collectHygieneProblems(repoRoot);
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    console.error(`\nhygiene failed: ${problems.length} problem(s)`);
    process.exit(1);
  }
  const count = listTrackedFiles(repoRoot).length;
  console.log(`hygiene ok (${count} tracked files checked)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}