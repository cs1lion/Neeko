#!/usr/bin/env node
/**
 * Deterministic Rendering Lab QA capture (G1/G2 groundwork, zero npm dependencies).
 *
 * Drives the installed Google Chrome headless via the DevTools Protocol (Node 22
 * global WebSocket + fetch), loads the Rendering Lab, switches fixed camera
 * presets / expressions / lighting sweeps / view modes, reads the WebGL canvas
 * back as lossless PNG (the Lab renderer uses `preserveDrawingBuffer: true`) and
 * writes a manifest with telemetry + errors.
 *
 * Captures are written to a staging directory and only published to --out after
 * every case succeeded. Without --out a fresh timestamped directory under
 * docs/rendering/evidence/qa_runs/ is used, so the committed qa_g1 baseline is
 * never overwritten by accident.
 *
 * Usage:
 *   node scripts/rendering-lab/qa-capture.mjs --out docs/rendering/evidence/qa_g1
 *   node scripts/rendering-lab/qa-capture.mjs --start-dev --out <new-dir> --only front_full,eye_closeup
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const FETCH_TIMEOUT_MS = 2000;
const ACTIVE_CONTROL_LABELS = new Set(['桌面全屏', '390×844 竖屏']);

const DEFAULT_CHROME =
  process.env.CHROME_PATH ||
  (process.platform === 'win32'
    ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
    : process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      : '/usr/bin/google-chrome');

const USAGE =
  'Usage: node scripts/rendering-lab/qa-capture.mjs [--start-dev] [--out <dir>] [--url <url>] [--chrome <path>] [--only case_a,case_b] [--settle <ms>] [--load-timeout <ms>] [--hair-spec <0..2>] [--mtoon-rim <0..2>] [--mtoon-soft <-0.3..0.3>] [--profile-button <label>] [--keep-browser]';

function parseNumberOption(flag, raw, { allowZero }) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || (!allowZero && value === 0)) {
    throw new Error(`${flag} expects ${allowZero ? 'a non-negative' : 'a positive'} finite number, got: ${raw}`);
  }
  return value;
}

function parseArgs(argv) {
  const opts = {
    url: 'http://127.0.0.1:5178',
    out: null,
    chrome: DEFAULT_CHROME,
    only: null,
    startDev: false,
    loadTimeoutMs: 120_000,
    settleMs: 900,
    hairSpecDefault: 1,
    mtoonRimDefault: 1,
    mtoonSoftDefault: 0,
    profileButton: null,
    keepBrowser: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`Unexpected positional argument: ${a}`);
    const eq = a.indexOf('=');
    const flag = eq >= 0 ? a.slice(0, eq) : a;
    let inline = eq >= 0 ? a.slice(eq + 1) : undefined;
    const value = () => {
      if (inline === undefined) {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) throw new Error(`Missing value for ${flag}`);
        inline = next;
        i++;
      }
      if (inline === '') throw new Error(`Empty value for ${flag}`);
      return inline;
    };
    if (flag === '--url') opts.url = value();
    else if (flag === '--out') opts.out = path.resolve(value());
    else if (flag === '--chrome') opts.chrome = value();
    else if (flag === '--only') {
      opts.only = value()
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (!opts.only.length) throw new Error('--only expects at least one case id');
    } else if (flag === '--start-dev') {
      if (inline !== undefined) throw new Error('--start-dev does not take a value');
      opts.startDev = true;
    } else if (flag === '--keep-browser') {
      if (inline !== undefined) throw new Error('--keep-browser does not take a value');
      opts.keepBrowser = true;
    } else if (flag === '--settle') opts.settleMs = parseNumberOption(flag, value(), { allowZero: true });
    else if (flag === '--load-timeout') opts.loadTimeoutMs = parseNumberOption(flag, value(), { allowZero: false });
    else if (flag === '--hair-spec') {
      // Global default for the celExtension.hairSpecScale slider (0..2); per-case `hairSpecScale` still overrides.
      const scale = parseNumberOption(flag, value(), { allowZero: true });
      if (scale > 2) throw new Error(`--hair-spec expects a value in [0, 2], got: ${scale}`);
      opts.hairSpecDefault = scale;
    } else if (flag === '--mtoon-rim') {
      // Global default for RenderingProfile.materialRules.mtoonTuning.rimLightIntensity (0..2).
      const rim = parseNumberOption(flag, value(), { allowZero: true });
      if (rim > 2) throw new Error(`--mtoon-rim expects a value in [0, 2], got: ${rim}`);
      opts.mtoonRimDefault = rim;
    } else if (flag === '--mtoon-soft') {
      // Global default for mtoonTuning.shadeSoftnessOffset (-0.3..0.3; schema clamp is ±0.5).
      const softRaw = value();
      const soft = Number(softRaw);
      if (!Number.isFinite(soft) || soft < -0.3 || soft > 0.3) {
        throw new Error(`--mtoon-soft expects a finite value in [-0.3, 0.3], got: ${softRaw}`);
      }
      opts.mtoonSoftDefault = soft;
    } else if (flag === '--profile-button') {
      opts.profileButton = value();
    }
    else throw new Error(`Unknown option: ${flag}`);
  }
  return opts;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchWithTimeout(url, timeoutMs = FETCH_TIMEOUT_MS) {
  return fetch(url, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) });
}

/** Default QA matrix: 9 fixed presets + expressions + light sweeps + lighting preset + mobile silhouette
 *  + G2 pose/head-rotation cases (relaxed stance & head yaw/pitch for bang/face-shadow inspection). */
const DEFAULT_CASES = [
  { id: 'front_full', preset: '正面全身' },
  { id: 'face_closeup', preset: '面部特写' },
  { id: 'left_45', preset: '左 45°' },
  { id: 'right_45', preset: '右 45°' },
  { id: 'left_side', preset: '左侧面' },
  { id: 'right_side', preset: '右侧面' },
  { id: 'back', preset: '背面' },
  { id: 'hair_closeup', preset: '头发特写' },
  { id: 'eye_closeup', preset: '眼部特写' },
  { id: 'expr_happy', preset: '面部特写', expressions: { Happy: 0.85 } },
  { id: 'expr_blink', preset: '面部特写', expressions: { Blink: 1.0 } },
  { id: 'expr_mouth_aa', preset: '面部特写', expressions: { 'Mouth Aa': 0.8 } },
  { id: 'face_light_sweep_neg60', preset: '面部特写', lightAzimuth: -60 },
  { id: 'face_light_sweep_pos60', preset: '面部特写', lightAzimuth: 60 },
  { id: 'night_lamp_rim', preset: '左 45°', lighting: '台灯夜景' },
  { id: 'mobile_390x844_silhouette', preset: '正面全身', viewMode: 'Silhouette', frameMode: '390×844 竖屏' },
  { id: 'relaxed_front_full', preset: '正面全身', poseMode: '放松站姿' },
  { id: 'relaxed_left_45', preset: '左 45°', poseMode: '放松站姿' },
  { id: 'relaxed_back', preset: '背面', poseMode: '放松站姿' },
  { id: 'relaxed_hair_closeup', preset: '头发特写', poseMode: '放松站姿' },
  { id: 'relaxed_head_yaw_pos35', preset: '面部特写', poseMode: '放松站姿', headYaw: 35 },
  { id: 'relaxed_head_yaw_neg35', preset: '面部特写', poseMode: '放松站姿', headYaw: -35 },
  { id: 'relaxed_head_pitch_down12', preset: '面部特写', poseMode: '放松站姿', headPitch: 12 },
  { id: 'g3_face_closeup_hair_spec0', preset: '面部特写', hairSpecScale: 0 },
  { id: 'g3_hair_closeup_hair_spec0', preset: '头发特写', hairSpecScale: 0 },
  { id: 'g3_eye_closeup_hair_spec0', preset: '眼部特写', hairSpecScale: 0 },
  { id: 'g3_relaxed_hair_closeup_hair_spec0', preset: '头发特写', poseMode: '放松站姿', hairSpecScale: 0 },
];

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
      this.ws.addEventListener('error', (e) => reject(new Error(`CDP websocket error: ${e.message ?? e.type}`)), { once: true });
    });
    // Avoid unhandled rejections if setup throws before `await cdp.ready`.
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
    this.ws.addEventListener('error', (e) => this.fail(`CDP websocket error: ${e.message ?? e.type}`));
    this.ws.addEventListener('message', (ev) => this.handleMessage(ev));
  }

  handleMessage(ev) {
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
        const d = msg.params?.exceptionDetails;
        this.exceptions.push(d?.exception?.description ?? d?.text ?? 'unknown exception');
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ');
        this.consoleErrors.push(text);
      } else if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
        this.consoleErrors.push(`[log] ${msg.params.entry.text}`);
      }
    };
    const data = ev.data;
    if (typeof data === 'string') onText(data);
    else if (data instanceof ArrayBuffer) onText(Buffer.from(data).toString('utf8'));
    else if (ArrayBuffer.isView(data)) onText(Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8'));
    else if (typeof data?.text === 'function') data.text().then(onText).catch(() => {});
  }

  send(method, params = {}) {
    if (this.closed || this.ws.readyState !== 1) {
      return Promise.reject(new Error(`CDP not connected: ${method}`));
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 60_000);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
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
      throw new Error(`Page eval failed: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`);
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

/** --start-dev may only target the local Vite Lab origin on port 5178 (no userinfo, no port-prefix tricks). */
function assertLocal5178Url(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Invalid --url: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`--start-dev only supports http(s) URLs, got: ${raw}`);
  }
  if (url.username || url.password) throw new Error('--start-dev URL must not contain credentials');
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
    throw new Error('--start-dev only works with 127.0.0.1 or localhost');
  }
  if (url.port !== '5178') throw new Error('--start-dev only works with port 5178');
  return url;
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
      // devServer is spawned detached, so -pid targets its whole process group (pnpm + Vite).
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
  const exited = await waitForExit(child, 3000);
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

async function removeDirWithRetries(dir, attempts = 10) {
  if (!dir) return;
  for (let i = 0; i < attempts; i++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch {
      await sleep(200);
    }
  }
}

function spawnDevServer() {
  const child = spawn('pnpm', ['--filter', '@neeko/rendering-lab', 'dev'], {
    cwd: REPO_ROOT,
    shell: process.platform === 'win32',
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const state = { child, output: '', actualUrl: null };
  const append = (chunk) => {
    state.output = (state.output + chunk.toString()).slice(-8000);
    const clean = state.output.replace(/\x1b\[[0-9;]*m/g, '');
    const m = clean.match(/Local:\s+(https?:\/\/[^\s]+)/);
    if (m && !state.actualUrl) state.actualUrl = m[1].replace(/\/+$/, '');
  };
  // Always drain both pipes so Vite never blocks on backpressure and output stays available for errors.
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  return state;
}

/** Vite may print `localhost` while we poll `127.0.0.1`; only a port change means Vite fell back to another port. */
function sameEffectivePort(a, b) {
  try {
    const pa = new URL(a).port || (new URL(a).protocol === 'https:' ? '443' : '80');
    const pb = new URL(b).port || (new URL(b).protocol === 'https:' ? '443' : '80');
    return pa === pb;
  } catch {
    return false;
  }
}

async function waitForHttp(url, timeoutMs, dev) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (dev.child.exitCode !== null) {
      throw new Error(`Dev server exited early (code ${dev.child.exitCode}): ${dev.output.slice(-1200)}`);
    }
    if (dev.actualUrl && !sameEffectivePort(dev.actualUrl, url)) {
      throw new Error(
        `Vite started on ${dev.actualUrl} instead of ${url} (port 5178 is probably occupied). Free port 5178, or pass --url ${dev.actualUrl} without --start-dev.`,
      );
    }
    try {
      const res = await fetchWithTimeout(url);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await sleep(400);
  }
  throw new Error(`Timed out waiting for ${url}. Dev server output:\n${dev.output.slice(-1200)}`);
}

function findChrome(configured) {
  if (fs.existsSync(configured)) return configured;
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error(`Chrome executable not found: ${configured}`);
}

async function launchChrome(chromePath) {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-qa-chrome-'));
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    '--window-size=1440,900',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--mute-audio',
    '--hide-scrollbars',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--enable-unsafe-swiftshader',
    'about:blank',
  ];
  const child = spawn(chromePath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let stderr = '';
  const onData = (d) => {
    stderr = (stderr + d.toString()).slice(-4000);
  };
  child.stderr.on('data', onData);
  let cleanedUp = false;
  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    child.stderr.off('data', onData);
    await stopProcessTree(child);
    await removeDirWithRetries(profileDir);
  };
  try {
    const portFile = path.join(profileDir, 'DevToolsActivePort');
    const started = Date.now();
    while (!fs.existsSync(portFile)) {
      if (child.exitCode !== null) throw new Error(`Chrome exited early (${child.exitCode}): ${stderr.slice(-800)}`);
      if (Date.now() - started > 20_000) throw new Error(`Chrome DevToolsActivePort not found: ${stderr.slice(-800)}`);
      await sleep(150);
    }
    await sleep(150);
    const port = fs.readFileSync(portFile, 'utf8').split('\n')[0].trim();
    let targets = [];
    for (let i = 0; i < 30; i++) {
      try {
        targets = await (await fetchWithTimeout(`http://127.0.0.1:${port}/json/list`, 1500)).json();
        if (targets.some((t) => t.type === 'page')) break;
      } catch {
        /* retry */
      }
      await sleep(150);
    }
    const page = targets.find((t) => t.type === 'page');
    if (!page) throw new Error('No page target in headless Chrome');
    return { child, profileDir, wsUrl: page.webSocketDebuggerUrl, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

function pngSize(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** Move staged capture artifacts into outDir; remove stale PNGs from previous runs; manifest last. */
function publishStaged(stageDir, outDir, caseIds) {
  const newFiles = caseIds.map((id) => `${id}.png`);
  if (!fs.existsSync(outDir)) {
    fs.renameSync(stageDir, outDir);
    return;
  }
  for (const name of newFiles) {
    fs.copyFileSync(path.join(stageDir, name), path.join(outDir, name));
  }
  const expected = new Set(newFiles);
  for (const name of fs.readdirSync(outDir)) {
    if (name.endsWith('.png') && !expected.has(name)) {
      fs.rmSync(path.join(outDir, name), { force: true });
    }
  }
  fs.copyFileSync(path.join(stageDir, 'manifest.json'), path.join(outDir, 'manifest.json'));
  fs.rmSync(stageDir, { recursive: true, force: true });
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Argument error: ${err instanceof Error ? err.message : String(err)}`);
    console.error(USAGE);
    process.exit(1);
  }
  const cases = opts.only ? DEFAULT_CASES.filter((c) => opts.only.includes(c.id)) : DEFAULT_CASES;
  if (!cases.length) {
    console.error(`No QA cases selected. Known ids: ${DEFAULT_CASES.map((c) => c.id).join(', ')}`);
    process.exit(1);
  }
  if (opts.startDev) assertLocal5178Url(opts.url);

  // Resolve Chrome before spawning anything so an early failure cannot leak a dev server.
  const chromePath = findChrome(opts.chrome);
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = opts.out ?? path.join(REPO_ROOT, 'docs', 'rendering', 'evidence', 'qa_runs', `qa_${timestamp}`);
  const stagingParent = path.dirname(outDir);
  fs.mkdirSync(stagingParent, { recursive: true });
  const stageDir = fs.mkdtempSync(path.join(stagingParent, `.${path.basename(outDir)}.staging-`));

  let devServer = null;
  let browser = null;
  let cdp = null;
  let exitCode = 0;
  let published = false;
  try {
    if (opts.startDev) {
      let alreadyUp = false;
      try {
        const res = await fetchWithTimeout(opts.url);
        if (res.ok) {
          const html = await res.text();
          if (!/Neeko\s*·?\s*Rendering Lab/i.test(html)) {
            throw new Error(`A non-Rendering-Lab service is already listening on ${opts.url}; refusing to capture it.`);
          }
          alreadyUp = true;
        }
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('A non-Rendering-Lab')) throw err;
        alreadyUp = false;
      }
      if (alreadyUp) {
        console.error(
          `[qa-capture] Reusing the already-running Rendering Lab server at ${opts.url}; make sure it serves the current working tree.`,
        );
      } else {
        devServer = spawnDevServer();
        await waitForHttp(opts.url, 60_000, devServer);
      }
    }

    browser = await launchChrome(chromePath);
    cdp = new CdpClient(browser.wsUrl);
    await cdp.ready;
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Log.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const navigation = await cdp.send('Page.navigate', { url: opts.url });
    if (navigation?.errorText) {
      throw new Error(`Navigation to ${opts.url} failed: ${navigation.errorText}`);
    }

    const waitLoaded = async () => {
      const started = Date.now();
      let lastEvalError = null;
      while (Date.now() - started < opts.loadTimeoutMs) {
        let state = null;
        try {
          state = await cdp.eval(`(() => {
            const t = document.body ? document.body.innerText : '';
            const loading = t.includes('正在加载并归一化');
            const totalMatch = t.match(/总面数\\s*([\\d,]+)/);
            const totalTris = totalMatch ? Number(totalMatch[1].replace(/,/g, '')) : 0;
            const tm = t.match(/FPS\\s*(\\d+)[\\s\\S]{0,20}?DC\\s*(\\d+)[\\s\\S]{0,20}?Tris\\s*([\\d,]+)/);
            const dc = tm ? Number(tm[2]) : 0;
            const tris = tm ? Number(tm[3].replace(/,/g, '')) : 0;
            const canvas = document.querySelector('canvas');
            const ready = !loading && totalTris > 0 && dc > 0 && tris >= totalTris;
            return { loading, ready, dc, tris, totalTris, canvas: canvas ? { w: canvas.width, h: canvas.height } : null };
          })()`);
        } catch (err) {
          // Execution-context errors can happen transiently while the page is navigating/reloading.
          lastEvalError = err;
          await sleep(500);
          continue;
        }
        if (state?.ready && state.canvas && state.canvas.w > 0 && state.canvas.h > 0) return state;
        await sleep(500);
      }
      throw new Error(
        `Rendering Lab did not finish loading the VRM model within timeout${lastEvalError ? ` (last eval error: ${lastEvalError.message})` : ''}`,
      );
    };

    const initial = await waitLoaded();
    await sleep(1200);

    const clickButton = async (label) => {
      const ok = await cdp.eval(`(() => {
        const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)});
        if (!b) return false;
        b.click();
        return true;
      })()`);
      if (!ok) throw new Error(`Button not found: ${label}`);
    };

    if (opts.profileButton) {
      await clickButton(opts.profileButton);
      await sleep(800);
      await waitLoaded();
      await sleep(1200);
    }

    const setSliderByLabel = async (label, value) => {
      const ok = await cdp.eval(`(() => {
        const lab = [...document.querySelectorAll('label')].find((l) => {
          const span = l.querySelector('span');
          return span && span.textContent.trim() === ${JSON.stringify(label)};
        });
        if (!lab) return false;
        const input = lab.querySelector('input[type="range"]');
        if (!input) return false;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, ${JSON.stringify(String(value))});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`);
      if (!ok) throw new Error(`Slider not found: ${label}`);
    };

    const resetControls = async () => {
      await clickButton('桌面全屏');
      await sleep(250);
      await clickButton('归零姿态');
      await clickButton('归零');
      await clickButton('基线');
      await clickButton('Normal');
      await clickButton('自动');
      if (opts.profileButton) {
        await clickButton(opts.profileButton);
        await sleep(250);
      } else {
        await setSliderByLabel('方位角', 36);
        await setSliderByLabel('仰角', 44);
        await setSliderByLabel('头发高光强度', opts.hairSpecDefault);
        await setSliderByLabel('Rim 强度', opts.mtoonRimDefault);
        await setSliderByLabel('明暗柔和度', opts.mtoonSoftDefault);
      }
      await sleep(300);
    };

    const results = [];
    for (const qaCase of cases) {
      await resetControls();
      if (qaCase.frameMode) {
        await clickButton(qaCase.frameMode);
        await sleep(450);
      }
      await clickButton(qaCase.preset);
      if (qaCase.poseMode) {
        await clickButton(qaCase.poseMode);
        await sleep(350);
      }
      if (qaCase.headYaw !== undefined) await setSliderByLabel('头部左右', qaCase.headYaw);
      if (qaCase.headPitch !== undefined) await setSliderByLabel('头部俯仰', qaCase.headPitch);
      if (qaCase.lighting) await clickButton(qaCase.lighting);
      if (qaCase.viewMode) await clickButton(qaCase.viewMode);
      if (qaCase.lightAzimuth !== undefined) await setSliderByLabel('方位角', qaCase.lightAzimuth);
      if (qaCase.lightElevation !== undefined) await setSliderByLabel('仰角', qaCase.lightElevation);
      if (qaCase.hairSpecScale !== undefined) {
        await setSliderByLabel('头发高光强度', qaCase.hairSpecScale);
      }
      if (qaCase.expressions) {
        for (const [label, value] of Object.entries(qaCase.expressions)) {
          await setSliderByLabel(label, value);
        }
      }
      await sleep(opts.settleMs);
      const activeLabels = JSON.stringify([...ACTIVE_CONTROL_LABELS]);
      const state = await cdp.eval(`(() => {
        const t = document.body.innerText;
        const m = t.match(/FPS\\s*(\\d+)[\\s\\S]{0,10}?DC\\s*(\\d+)[\\s\\S]{0,10}?Tris\\s*([\\d,]+)/);
        const canvas = document.querySelector('canvas');
        const expr = [...document.querySelectorAll('label')]
          .filter((l) => l.querySelector('input[type="range"][max="1"]'))
          .map((l) => [l.querySelector('span')?.textContent?.trim(), l.querySelector('input')?.value]);
        const az = [...document.querySelectorAll('label')].find((l) => l.querySelector('span')?.textContent?.trim() === '方位角')?.querySelector('input')?.value;
        const headYaw = [...document.querySelectorAll('label')].find((l) => l.querySelector('span')?.textContent?.trim() === '头部左右')?.querySelector('input')?.value;
        const headPitch = [...document.querySelectorAll('label')].find((l) => l.querySelector('span')?.textContent?.trim() === '头部俯仰')?.querySelector('input')?.value;
        const hairSpecScale = [...document.querySelectorAll('label')].find((l) => l.querySelector('span')?.textContent?.trim() === '头发高光强度')?.querySelector('input')?.value;
        const mtoonRim = [...document.querySelectorAll('label')].find((l) => l.querySelector('span')?.textContent?.trim() === 'Rim 强度')?.querySelector('input')?.value;
        const mtoonSoft = [...document.querySelectorAll('label')].find((l) => l.querySelector('span')?.textContent?.trim() === '明暗柔和度')?.querySelector('input')?.value;
        // Active toggles use border-indigo-400 (presets/FOV/lighting/toneMap/viewMode); frame-mode
        // buttons use solid bg-indigo-600. Static indigo CTAs (截图 PNG, 上传本地 .vrm) are excluded.
        const frameLabels = new Set(${activeLabels});
        const activePreset = [...document.querySelectorAll('button')]
          .filter((b) => {
            const tokens = (b.className || '').split(/\\s+/);
            const label = b.textContent.trim();
            if (tokens.includes('border-indigo-400')) return true;
            return frameLabels.has(label) && tokens.includes('bg-indigo-600');
          })
          .map((b) => b.textContent.trim());
        return {
          telemetry: m ? { fps: Number(m[1]), dc: Number(m[2]), tris: m[3] } : null,
          canvas: canvas ? { width: canvas.width, height: canvas.height } : null,
          expressions: Object.fromEntries(expr),
          azimuth: az ?? null,
          headYaw: headYaw ?? null,
          headPitch: headPitch ?? null,
          hairSpecScale: hairSpecScale ?? null,
          mtoonRim: mtoonRim ?? null,
          mtoonShadeSoftness: mtoonSoft ?? null,
          activeControls: activePreset,
        };
      })()`);
      const dataUrl = await cdp.eval(`document.querySelector('canvas').toDataURL('image/png')`);
      if (!dataUrl || !dataUrl.startsWith('data:image/png;base64,')) {
        throw new Error(`Failed to read canvas PNG for case ${qaCase.id}`);
      }
      const png = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64');
      const stagedFile = path.join(stageDir, `${qaCase.id}.png`);
      fs.writeFileSync(stagedFile, png);
      const finalFile = path.join(outDir, `${qaCase.id}.png`);
      const record = {
        id: qaCase.id,
        request: qaCase,
        file: path.relative(REPO_ROOT, finalFile).replaceAll('\\', '/'),
        bytes: png.length,
        png: pngSize(png),
        state,
      };
      results.push(record);
      console.log(JSON.stringify({ id: record.id, png: record.png, bytes: record.bytes, telemetry: state.telemetry, active: state.activeControls }));
    }

    const manifest = {
      capturedAt: new Date().toISOString(),
      url: opts.url,
      viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
      chrome: path.basename(chromePath),
      hairSpecDefault: opts.hairSpecDefault,
      mtoonRimDefault: opts.mtoonRimDefault,
      mtoonShadeSoftnessDefault: opts.mtoonSoftDefault,
      initialLoad: initial,
      consoleErrors: cdp.consoleErrors,
      exceptions: cdp.exceptions,
      cases: results,
    };
    fs.writeFileSync(path.join(stageDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    publishStaged(
      stageDir,
      outDir,
      results.map((r) => r.id),
    );
    published = true;
    if (opts.out && (fs.existsSync(path.join(outDir, 'metrics.json')) || fs.existsSync(path.join(outDir, 'metrics.md')))) {
      console.error(`Note: existing metrics.json/metrics.md in ${outDir} were not regenerated; re-run qa-analyze.py to refresh them.`);
    }
    if (cdp.consoleErrors.length || cdp.exceptions.length) {
      console.error(`Runtime errors detected: console=${cdp.consoleErrors.length} exceptions=${cdp.exceptions.length}`);
      exitCode = 2;
    }
    console.log(`QA capture complete: ${results.length} cases -> ${outDir}`);
  } catch (err) {
    console.error(err instanceof Error ? err.stack ?? err.message : String(err));
    exitCode = 1;
  } finally {
    cdp?.close();
    if (browser && !opts.keepBrowser) {
      try {
        await browser.cleanup();
      } catch (err) {
        console.error(`Failed to clean up Chrome: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else if (browser) {
      console.error(`[qa-capture] --keep-browser: left Chrome pid ${browser.child.pid} running (profile ${browser.profileDir}).`);
    }
    if (devServer) {
      try {
        await stopProcessTree(devServer.child);
      } catch (err) {
        console.error(`Failed to stop dev server: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (!published && fs.existsSync(stageDir)) {
      await removeDirWithRetries(stageDir);
    }
  }
  process.exit(exitCode);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
