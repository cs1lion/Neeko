#!/usr/bin/env node
/**
 * Anime Material Lab headless capture CLI (zero npm dependencies).
 *
 * Drives the installed Google Chrome via the DevTools Protocol (Node 22
 * built-in WebSocket + fetch), reusing the same local-CDP pattern as
 * scripts/rendering-lab/qa-capture.mjs.
 *
 * Usage:
 *   node scripts/capture.mjs --experiments baseline__front_bust,hair__flow_dual__three_quarter --out <dir>
 *   node scripts/capture.mjs --suite hair --out <dir>
 *   node scripts/capture.mjs --all --out <dir> --masks --diagnostics
 *   node scripts/capture.mjs --list
 */
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXPERIMENT_DIR = path.resolve(__dirname, '..');
const RENDERING_LAB_DIR = path.resolve(EXPERIMENT_DIR, '../..');
const REPO_ROOT = path.resolve(RENDERING_LAB_DIR, '../..');
const VITE_BIN = path.join(RENDERING_LAB_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
const WIDTH = 1080;
const HEIGHT = 852;
const DEFAULT_MASK_CAMERAS = ['front_bust', 'three_quarter', 'full_back', 'accessory_head', 'accessory_torso'];
const DEFAULT_ISOLATION_CAMERAS = {
  hair: 'hair_macro',
  metal: 'accessory_torso',
  crystal: 'accessory_head',
  ribbon: 'full_back',
};

const DEFAULT_CHROME =
  process.env.CHROME_PATH ||
  (process.platform === 'win32'
    ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
    : process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      : '/usr/bin/google-chrome');

const USAGE = [
  'Usage: node scripts/capture.mjs [--experiments id1,id2] [--suite name] [--all] [--list] --out <dir>',
  '       [--masks] [--mask-cameras front_bust,three_quarter,...] [--diagnostics]',
  '       [--query hairAssets=off] [--settle <ms>] [--load-timeout <ms>] [--chrome <path>]',
  'Env: ANIME_LAB_PORT (default 5188), ANIME_LAB_TIMESTAMP (optional fixed capturedAt), CHROME_PATH.',
].join('\n');

function parsePositiveNumber(flag, raw, { allowZero = false } = {}) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || (!allowZero && value === 0)) {
    throw new Error(`${flag} expects ${allowZero ? 'a non-negative' : 'a positive'} finite number, got: ${raw}`);
  }
  return value;
}

function parseCsv(flag, raw) {
  const items = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!items.length) throw new Error(`${flag} expects at least one value`);
  return items;
}

function parseArgs(argv) {
  const rawPort = Number(process.env.ANIME_LAB_PORT ?? 5188);
  const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort < 65536 ? rawPort : 5188;
  const opts = {
    port,
    url: `http://127.0.0.1:${port}/`,
    out: null,
    chrome: DEFAULT_CHROME,
    experiments: [],
    suite: null,
    all: false,
    list: false,
    masks: false,
    maskCameras: DEFAULT_MASK_CAMERAS,
    diagnostics: false,
    query: '',
    settleMs: 120,
    loadTimeoutMs: 180_000,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new Error(`Unexpected positional argument: ${arg}`);
    const eq = arg.indexOf('=');
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    let inline = eq >= 0 ? arg.slice(eq + 1) : undefined;
    const value = () => {
      if (inline === undefined) {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) throw new Error(`Missing value for ${flag}`);
        inline = next;
        i += 1;
      }
      if (inline === '') throw new Error(`Empty value for ${flag}`);
      return inline;
    };
    const noValue = () => {
      if (inline !== undefined) throw new Error(`${flag} does not take a value`);
    };
    if (flag === '--experiments') opts.experiments.push(...parseCsv(flag, value()));
    else if (flag === '--suite') opts.suite = value();
    else if (flag === '--all') {
      noValue();
      opts.all = true;
    } else if (flag === '--list') {
      noValue();
      opts.list = true;
    } else if (flag === '--out') opts.out = path.resolve(value());
    else if (flag === '--masks') {
      noValue();
      opts.masks = true;
    } else if (flag === '--query') {
      opts.query = value().replace(/^[?&]+/, '');
      opts.url = `http://127.0.0.1:${opts.port}/${opts.query ? `?${opts.query}` : ''}`;
    } else if (flag === '--mask-cameras') opts.maskCameras = parseCsv(flag, value());
    else if (flag === '--diagnostics') {
      noValue();
      opts.diagnostics = true;
    } else if (flag === '--settle') opts.settleMs = parsePositiveNumber(flag, value(), { allowZero: true });
    else if (flag === '--load-timeout') opts.loadTimeoutMs = parsePositiveNumber(flag, value());
    else if (flag === '--chrome') opts.chrome = value();
    else if (flag === '--help' || flag === '-h') {
      console.log(USAGE);
      process.exit(0);
    } else if (flag === '--port') {
      const next = Number(value());
      if (!Number.isInteger(next) || next <= 0 || next >= 65536) throw new Error(`Invalid --port: ${next}`);
      opts.port = next;
      opts.url = `http://127.0.0.1:${next}/${opts.query ? `?${opts.query}` : ''}`;
    } else {
      throw new Error(`Unknown option: ${flag}`);
    }
  }
  const selectionCount = Number(opts.all) + Number(Boolean(opts.suite)) + Number(opts.experiments.length > 0);
  if (selectionCount > 1) throw new Error('Use only one of --experiments, --suite, or --all');
  if (!opts.list && selectionCount === 0 && !opts.masks && !opts.diagnostics) {
    throw new Error('No work selected: pass --experiments, --suite, --all, --masks, or --diagnostics');
  }
  return opts;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchWithTimeout(url, timeoutMs = 2000) {
  return fetch(url, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) });
}

function pngSize(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function decodePngDataUrl(dataUrl, context) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) {
    throw new Error(`Expected PNG data URL for ${context}`);
  }
  const png = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64');
  const size = pngSize(png);
  if (!size) throw new Error(`Decoded buffer is not a PNG for ${context}`);
  return { png, size };
}

function relativeToRepo(filePath) {
  return path.relative(REPO_ROOT, filePath).replaceAll('\\', '/');
}

function hashAsset(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    return {
      path: relativeToRepo(filePath),
      exists: true,
      bytes: buf.length,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    };
  } catch {
    return { path: relativeToRepo(filePath), exists: false, bytes: null, sha256: null };
  }
}

function findChrome(configured) {
  const candidates = [
    configured,
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(`Chrome executable not found: ${configured}`);
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => {
        if (port > 0) resolve(port);
        else reject(new Error('Failed to allocate a free TCP port'));
      });
    });
  });
}

function waitForExit(child, timeoutMs) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      resolve(false);
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once('exit', onExit);
  });
}

async function stopProcessTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        child.kill('SIGTERM');
      }
    }
  } catch {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }
  const exited = await waitForExit(child, 3500);
  if (!exited && process.platform !== 'win32') {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }
    await waitForExit(child, 2000);
  }
}

async function removeDirWithRetries(dir, attempts = 12) {
  if (!dir) return;
  for (let i = 0; i < attempts; i += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
      return;
    } catch {
      await sleep(180);
    }
  }
}

/* -------------------------------------------------------------------------- */
/*                                Dev server                                  */
/* -------------------------------------------------------------------------- */

async function checkExistingLabServer(url) {
  try {
    const res = await fetchWithTimeout(url, 2000);
    if (!res.ok) return { up: false };
    const html = await res.text();
    if (!/Anime Material Lab/i.test(html)) {
      throw new Error(`A non-Anime-Material-Lab service is already listening on ${url}; refusing to use it.`);
    }
    return { up: true };
  } catch (err) {
    if (err instanceof Error && (err.message.startsWith('A non-Anime') || err.message.includes('refusing'))) {
      throw err;
    }
    return { up: false };
  }
}

async function ensureDevServer(opts) {
  const existing = await checkExistingLabServer(opts.url);
  if (existing.up) {
    console.error(`[anime-material-lab] Reusing already-running dev server at ${opts.url}`);
    return null;
  }
  if (!fs.existsSync(VITE_BIN)) {
    throw new Error(`Vite bin not found at ${VITE_BIN}`);
  }
  const child = spawn(
    process.execPath,
    [VITE_BIN, '--host', '127.0.0.1', '--port', String(opts.port), '--strictPort'],
    {
      cwd: EXPERIMENT_DIR,
      env: { ...process.env, ANIME_LAB_PORT: String(opts.port) },
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  let output = '';
  let spawnError = null;
  child.on('error', (err) => {
    spawnError = err;
  });
  const append = (chunk) => {
    output = (output + chunk.toString()).slice(-8000);
  };
  child.stdout.on('data', append);
  child.stderr.on('data', append);

  const started = Date.now();
  while (Date.now() - started < 60_000) {
    if (spawnError) {
      await stopProcessTree(child);
      throw new Error(`Failed to spawn Vite dev server: ${spawnError.message}`);
    }
    if (child.exitCode !== null) {
      throw new Error(`Vite dev server exited early (code ${child.exitCode}):\n${output.slice(-1600)}`);
    }
    try {
      const res = await fetchWithTimeout(opts.url, 1500);
      if (res.ok) {
        const html = await res.text();
        if (!/Anime Material Lab/i.test(html)) {
          await stopProcessTree(child);
          throw new Error(`Port ${opts.port} is serving a different page; free the port or set ANIME_LAB_PORT.`);
        }
        return child;
      }
    } catch (err) {
      if (err instanceof Error && (err.message.includes('Port ') || err.message.includes('different page'))) {
        throw err;
      }
    }
    await sleep(350);
  }
  await stopProcessTree(child);
  throw new Error(`Timed out waiting for dev server ${opts.url}. Output:\n${output.slice(-1600)}`);
}

/* -------------------------------------------------------------------------- */
/*                              Headless Chrome                               */
/* -------------------------------------------------------------------------- */

async function launchChrome(chromePath) {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-anime-lab-chrome-'));
  let debugPort = await findFreePort();
  let child = null;
  let stderr = '';

  const cleanup = async () => {
    try {
      await stopProcessTree(child);
    } finally {
      await removeDirWithRetries(profileDir);
    }
  };

  try {
    const args = [
      '--headless=new',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profileDir}`,
      '--window-size=1440,900',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-component-update',
      '--disable-sync',
      '--disable-background-networking',
      '--mute-audio',
      '--hide-scrollbars',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--enable-unsafe-swiftshader',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      'about:blank',
    ];
    child = spawn(chromePath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });

    let targets = [];
    const started = Date.now();
    while (Date.now() - started < 25_000) {
      if (child.exitCode !== null) {
        throw new Error(`Chrome exited early (code ${child.exitCode}): ${stderr.slice(-800)}`);
      }
      try {
        const res = await fetchWithTimeout(`http://127.0.0.1:${debugPort}/json/list`, 1500);
        if (res.ok) {
          targets = await res.json();
          if (Array.isArray(targets) && targets.some((t) => t.type === 'page' && t.webSocketDebuggerUrl)) break;
        }
      } catch {
        /* retry */
      }
      await sleep(150);
    }
    const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!page) throw new Error(`No page target found on debugging port ${debugPort}: ${stderr.slice(-800)}`);
    return { child, wsUrl: page.webSocketDebuggerUrl, cleanup, debugPort, profileDir };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

/* -------------------------------------------------------------------------- */
/*                                CDP client                                  */
/* -------------------------------------------------------------------------- */

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.ws.binaryType = 'arraybuffer';
    this.nextId = 0;
    this.pending = new Map();
    this.consoleErrors = [];
    this.exceptions = [];
    this.closed = false;
    let rejectReady;
    this.ready = new Promise((resolve, reject) => {
      rejectReady = reject;
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener(
        'error',
        (event) => reject(new Error(`CDP websocket error: ${event.message ?? event.type}`)),
        { once: true },
      );
    });
    this.ready.catch(() => {});
    this.fail = (reason) => {
      if (this.closed) return;
      this.closed = true;
      const err = new Error(reason);
      for (const { reject } of this.pending.values()) reject(err);
      this.pending.clear();
      rejectReady(err);
    };
    this.ws.addEventListener('close', () => this.fail('CDP websocket closed'));
    this.ws.addEventListener('error', (event) =>
      this.fail(`CDP websocket error: ${event.message ?? event.type}`),
    );
    this.ws.addEventListener('message', (event) => this.handleMessage(event));
  }

  handleMessage(event) {
    const onText = (text) => {
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP ${msg.error.message}`));
        else resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const details = msg.params?.exceptionDetails;
        this.exceptions.push(
          details?.exception?.description ?? details?.text ?? 'unknown exception',
        );
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args ?? [])
          .map((arg) => arg.value ?? arg.description ?? '')
          .join(' ');
        this.consoleErrors.push(text);
      } else if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
        this.consoleErrors.push(`[log] ${msg.params.entry.text}`);
      }
    };
    const data = event.data;
    if (typeof data === 'string') onText(data);
    else if (data instanceof ArrayBuffer) onText(Buffer.from(data).toString('utf8'));
    else if (ArrayBuffer.isView(data)) {
      onText(Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8'));
    } else if (typeof data?.text === 'function') {
      data
        .text()
        .then(onText)
        .catch(() => {});
    }
  }

  send(method, params = {}, timeoutMs = 180_000) {
    if (this.closed || this.ws.readyState !== 1) {
      return Promise.reject(new Error(`CDP not connected: ${method}`));
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const description =
        res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? 'unknown eval error';
      throw new Error(`Page eval failed: ${description}`);
    }
    return res.result?.value;
  }

  close() {
    this.closed = true;
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

/* -------------------------------------------------------------------------- */
/*                              Page helpers                                  */
/* -------------------------------------------------------------------------- */

async function waitForApi(cdp, timeoutMs) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const state = await cdp.eval(
        `(() => ({ hasApi: !!window.__animeLab, readyState: document.readyState, title: document.title }))()`,
      );
      if (state?.hasApi) return state;
    } catch (err) {
      lastError = err;
    }
    await sleep(200);
  }
  throw new Error(
    `window.__animeLab did not appear within ${timeoutMs}ms${lastError ? ` (${lastError.message})` : ''}`,
  );
}

async function waitForLabReady(cdp, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const state = await cdp.eval(
      `(() => { const l = window.__animeLab; return { has: !!l, bootError: l && l.bootError ? String(l.bootError) : null }; })()`,
    );
    if (state?.has) {
      if (state.bootError) throw new Error(`Lab boot failed: ${state.bootError}`);
      const remaining = Math.max(1000, timeoutMs - (Date.now() - started));
      const res = await cdp.eval(`(async () => {
        try {
          const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('ready timed out after ${remaining}ms')), ${remaining}));
          await Promise.race([window.__animeLab.ready, timeout]);
          return { ok: true };
        } catch (e) {
          return { ok: false, error: String(e && (e.stack || e.message) || e) };
        }
      })()`);
      if (res?.ok) return;
      throw new Error(`Lab failed to become ready: ${res?.error}`);
    }
    await sleep(250);
  }
  throw new Error(`Lab did not expose window.__animeLab within ${timeoutMs}ms`);
}

async function pageCall(cdp, expression, label) {
  const res = await cdp.eval(`(async () => {
    try {
      return { ok: true, value: await (${expression}) };
    } catch (e) {
      return { ok: false, error: String(e && (e.stack || e.message) || e) };
    }
  })()`);
  if (!res || !res.ok) {
    throw new Error(`${label} failed: ${res?.error ?? 'unknown page error'}`);
  }
  return res.value;
}

function makeRuntimeGuard(cdp) {
  let seenErrors = 0;
  let seenExceptions = 0;
  return {
    check(context) {
      if (cdp.consoleErrors.length > seenErrors || cdp.exceptions.length > seenExceptions) {
        const errors = cdp.consoleErrors.slice(seenErrors);
        const exceptions = cdp.exceptions.slice(seenExceptions);
        seenErrors = cdp.consoleErrors.length;
        seenExceptions = cdp.exceptions.length;
        throw new Error(
          `Runtime error during ${context}: console=${errors.length} exceptions=${exceptions.length}\n` +
            [...errors.map((e) => `console: ${e}`), ...exceptions.map((e) => `exception: ${e}`)].join('\n'),
        );
      }
      seenErrors = cdp.consoleErrors.length;
      seenExceptions = cdp.exceptions.length;
    },
  };
}

function selectExperiments(all, opts) {
  if (opts.all) return all;
  if (opts.suite) {
    if (opts.suite === 'all') return all;
    const filtered = all.filter((exp) => exp.suite === opts.suite);
    if (!filtered.length) {
      const suites = [...new Set(all.map((exp) => exp.suite))].join(', ');
      throw new Error(`Unknown suite "${opts.suite}". Known suites: ${suites}`);
    }
    return filtered;
  }
  if (opts.experiments.length) {
    const byId = new Map(all.map((exp) => [exp.id, exp]));
    const missing = opts.experiments.filter((id) => !byId.has(id));
    if (missing.length) {
      throw new Error(`Unknown experiment id(s): ${missing.join(', ')}`);
    }
    return opts.experiments.map((id) => byId.get(id));
  }
  if (opts.list) return all;
  if (opts.masks || opts.diagnostics) return [];
  throw new Error('Select experiments with --experiments, --suite, or --all');
}

/* -------------------------------------------------------------------------- */
/*                                    Main                                    */
/* -------------------------------------------------------------------------- */

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Argument error: ${err instanceof Error ? err.message : String(err)}\n`);
    console.error(USAGE);
    process.exit(1);
  }

  const chromePath = findChrome(opts.chrome);
  const timestamp =
    process.env.ANIME_LAB_TIMESTAMP || new Date().toISOString().replace(/[:.]/g, '-');
  const outDir =
    opts.out ?? path.join(os.tmpdir(), `anime-material-lab-capture-${Date.now()}`);
  fs.mkdirSync(outDir, { recursive: true });

  let devServer = null;
  let browser = null;
  let cdp = null;
  let cleanedUp = false;
  let exitCode = 0;

  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    cdp?.close();
    if (browser) {
      try {
        await browser.cleanup();
      } catch (err) {
        console.error(`Failed to clean up Chrome: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (devServer) {
      try {
        await stopProcessTree(devServer);
      } catch (err) {
        console.error(`Failed to stop dev server: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };

  const onSignal = () => {
    console.error('[anime-material-lab] interrupted, cleaning up…');
    void cleanup().finally(() => process.exit(130));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    devServer = await ensureDevServer(opts);
    browser = await launchChrome(chromePath);
    cdp = new CdpClient(browser.wsUrl);
    await cdp.ready;
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Log.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: WIDTH,
      height: HEIGHT,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const navigation = await cdp.send('Page.navigate', { url: opts.url });
    if (navigation?.errorText) {
      throw new Error(`Navigation to ${opts.url} failed: ${navigation.errorText}`);
    }

    await waitForApi(cdp, Math.min(opts.loadTimeoutMs, 30_000));
    const allExperiments = await pageCall(
      cdp,
      `window.__animeLab.listExperiments().map((e) => ({ id: e.id, suite: e.suite, description: e.description }))`,
      'listExperiments',
    );
    if (!Array.isArray(allExperiments) || !allExperiments.length) {
      throw new Error('window.__animeLab.listExperiments() returned no experiments');
    }
    const cases = selectExperiments(allExperiments, opts);

    if (opts.list) {
      for (const exp of cases) process.stdout.write(`${exp.id}\n`);
      console.error(`[anime-material-lab] listed ${cases.length} experiment(s)`);
      await cleanup();
      process.exit(0);
    }

    await waitForLabReady(cdp, opts.loadTimeoutMs);
    const guard = makeRuntimeGuard(cdp);
    // Clear any console entries emitted during startup only after verifying
    // they were empty; startup errors must fail the run.
    guard.check('startup');

    const diagnostics = await pageCall(cdp, `window.__animeLab.getSceneDiagnostics()`, 'getSceneDiagnostics');
    if (Array.isArray(diagnostics?.shaderErrors) && diagnostics.shaderErrors.length > 0) {
      throw new Error(`Shader errors reported by page:\n${diagnostics.shaderErrors.join('\n')}`);
    }

    const assets = {
      model: hashAsset(path.join(REPO_ROOT, 'apps/client/public/models/neeko.vrm')),
      faceSdf: hashAsset(path.join(REPO_ROOT, 'apps/client/public/models/neeko_face_sdf.png')),
      hairSpecMask: hashAsset(path.join(REPO_ROOT, 'apps/client/public/models/neeko_hair_spec_mask.png')),
      hairFlowMap: hashAsset(path.join(EXPERIMENT_DIR, 'assets/hair_flow_map.png')),
      hairStrandMask: hashAsset(path.join(EXPERIMENT_DIR, 'assets/hair_strand_mask.png')),
    };

    const results = [];
    for (const experiment of cases) {
      const applyRes = await pageCall(
        cdp,
        `window.__animeLab.applyExperiment(${JSON.stringify(experiment.id)})`,
        `applyExperiment(${experiment.id})`,
      );
      if (opts.settleMs > 0) await sleep(opts.settleMs);
      const capture = await pageCall(cdp, `window.__animeLab.capture()`, `capture(${experiment.id})`);
      const { png, size } = decodePngDataUrl(capture.dataUrl, experiment.id);
      const file = path.join(outDir, `${experiment.id}.png`);
      fs.writeFileSync(file, png);
      if (capture.canvas?.width !== WIDTH || capture.canvas?.height !== HEIGHT) {
        throw new Error(
          `Canvas size mismatch for ${experiment.id}: ${JSON.stringify(capture.canvas)} (expected ${WIDTH}x${HEIGHT})`,
        );
      }
      if (size.width !== WIDTH || size.height !== HEIGHT) {
        throw new Error(
          `PNG size mismatch for ${experiment.id}: ${size.width}x${size.height} (expected ${WIDTH}x${HEIGHT})`,
        );
      }
      const record = {
        id: experiment.id,
        suite: experiment.suite,
        description: experiment.description,
        file: relativeToRepo(file),
        bytes: png.length,
        png: size,
        config: capture.state.config,
        state: capture.state,
        telemetry: capture.telemetry,
        appliedStateMatches: applyRes?.experimentId === experiment.id,
      };
      results.push(record);
      guard.check(experiment.id);
      console.log(
        JSON.stringify({
          id: record.id,
          png: record.png,
          bytes: record.bytes,
          telemetry: { drawCalls: record.telemetry.drawCalls, triangles: record.telemetry.triangles, renderMode: record.telemetry.renderMode },
        }),
      );
    }

    const maskResults = [];
    if (opts.masks) {
      await pageCall(
        cdp,
        `window.__animeLab.applyExperiment('diagnostics__material_id__three_quarter')`,
        'applyExperiment(masks-baseline)',
      );
      const masksDir = path.join(outDir, 'masks');
      fs.mkdirSync(masksDir, { recursive: true });
      for (const camera of opts.maskCameras) {
        const dataUrl = await pageCall(
          cdp,
          `window.__animeLab.renderMaterialId(${JSON.stringify(camera)})`,
          `renderMaterialId(${camera})`,
        );
        const { png, size } = decodePngDataUrl(dataUrl, `mask:${camera}`);
        const file = path.join(masksDir, `${camera}.png`);
        fs.writeFileSync(file, png);
        maskResults.push({ camera, file: relativeToRepo(file), bytes: png.length, png: size });
        guard.check(`mask:${camera}`);
        console.log(JSON.stringify({ mask: camera, file: relativeToRepo(file), png: size, bytes: png.length }));
      }
    }

    const isolationResults = [];
    if (opts.diagnostics) {
      const isolationDir = path.join(outDir, 'isolation');
      fs.mkdirSync(isolationDir, { recursive: true });
      for (const [role, camera] of Object.entries(DEFAULT_ISOLATION_CAMERAS)) {
        await pageCall(
          cdp,
          `window.__animeLab.applyExperiment({ camera: ${JSON.stringify(camera)} })`,
          `applyExperiment(isolation:${role})`,
        );
        await pageCall(
          cdp,
          `window.__animeLab.setIsolation(${JSON.stringify(role)})`,
          `setIsolation(${role})`,
        );
        if (opts.settleMs > 0) await sleep(Math.min(opts.settleMs, 80));
        const capture = await pageCall(cdp, `window.__animeLab.capture()`, `capture(isolation:${role})`);
        const { png, size } = decodePngDataUrl(capture.dataUrl, `isolation:${role}`);
        const file = path.join(isolationDir, `${role}.png`);
        fs.writeFileSync(file, png);
        isolationResults.push({
          role,
          camera,
          file: relativeToRepo(file),
          bytes: png.length,
          png: size,
          telemetry: capture.telemetry,
          state: {
            isolation: capture.state.isolation,
            camera: capture.state.camera,
            experimentId: capture.state.experimentId,
          },
        });
        guard.check(`isolation:${role}`);
        console.log(JSON.stringify({ isolation: role, camera, file: relativeToRepo(file), png: size, bytes: png.length }));
        await pageCall(cdp, `window.__animeLab.setIsolation(null)`, `setIsolation(null:${role})`);
        guard.check(`isolation-restore:${role}`);
      }
    }

    const manifest = {
      capturedAt: timestamp,
      url: opts.url,
      viewport: { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1 },
      chrome: path.basename(chromePath),
      node: process.version,
      selection: {
        requestedIds: cases.map((exp) => exp.id),
        totalListed: allExperiments.length,
        suite: opts.suite ?? null,
        all: opts.all,
      },
      assets,
      sceneDiagnostics: diagnostics,
      consoleErrors: [...cdp.consoleErrors],
      exceptions: [...cdp.exceptions],
      cases: results,
      masks: maskResults,
      isolation: isolationResults,
    };
    const manifestPath = path.join(outDir, 'manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    if (cdp.consoleErrors.length || cdp.exceptions.length) {
      console.error(
        `Runtime errors detected: console=${cdp.consoleErrors.length} exceptions=${cdp.exceptions.length}`,
      );
      exitCode = 2;
    }
    console.log(
      `Capture complete: ${results.length} experiments, ${maskResults.length} masks, ${isolationResults.length} isolation -> ${outDir}`,
    );
  } catch (err) {
    console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
    exitCode = cdp && (cdp.consoleErrors.length || cdp.exceptions.length) ? 2 : 1;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await cleanup();
    process.exit(exitCode);
  }
}

main().catch(async (err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
