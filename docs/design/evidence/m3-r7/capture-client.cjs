/**
 * Real-client capture for M6 R7: boots the client Vite dev server against a
 * tiny local stub gateway (HTTP + WS). The stub serves the self-awareness
 * view/reply built from the real engine (including the retained profile
 * revision history), and pushes a dedicated `self_awareness.updated` WS signal
 * after the snapshot (the full-chain refresh path). Opens the "自我认知" drawer
 * and screenshots it.
 *
 * Run: node docs/design/evidence/m3-r7/capture-client.cjs
 * Output: docs/design/evidence/m3-r7/self-awareness-m3-r7-client.png
 */
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createRequire } = require('node:module');

const repoRoot = path.join(__dirname, '..', '..', '..', '..');
const requireFromRoot = createRequire(path.join(repoRoot, 'package.json'));

function requireVite() {
  try {
    return requireFromRoot('vite');
  } catch {
    return require(path.join(repoRoot, 'apps', 'client', 'node_modules', 'vite', 'dist', 'node', 'index.js'));
  }
}

function loadChromium() {
  try {
    return requireFromRoot('playwright-core').chromium;
  } catch {
    return require(path.join(repoRoot, 'apps', 'mcp-host', 'node_modules', 'playwright-core')).chromium;
  }
}

function loadWs() {
  return require(path.join(repoRoot, 'apps', 'gateway', 'node_modules', 'ws'));
}

const view = JSON.parse(fs.readFileSync(path.join(__dirname, 'self-awareness-view.json'), 'utf8'));
const reply = JSON.parse(fs.readFileSync(path.join(__dirname, 'reply.json'), 'utf8'));

const STUB_PORT = 4199;

function startStubGateway() {
  const WebSocketServer = loadWs().WebSocketServer;
  const server = http.createServer((req, res) => {
    const url = req.url ?? '';
    const sendJson = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && url === '/api/room/self-awareness') {
      sendJson(200, view);
      return;
    }
    if (req.method === 'POST' && url === '/api/room/self-awareness/reply') {
      sendJson(200, reply.reply);
      return;
    }
    if (req.method === 'GET' && url === '/api/auth/me') {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end('{}');
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{}');
  });

  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (ws) => {
    const now = new Date().toISOString();
    const snapshot = {
      emotionState: {
        baseline: { valence: 0, arousal: 0.5, affection: 0.5 },
        current: { valence: 0.35, arousal: 0.55, affection: 0.8 },
        activeMoment: null,
        updatedAt: now,
      },
      avatarCommand: {
        expressions: { happy: 0.2, angry: 0, sad: 0, relaxed: 0.4, surprised: 0, neutral: 0.8 },
        gazeTarget: { mode: 'camera', x: 0, y: 0.05, z: 1 },
        gesture: 'idle',
        roomLighting: { preset: 'cozy_warm', colorHex: '#ffbe76', intensity: 0.45 },
      },
      ambientState: {
        monitorMode: 'idle',
        accentHex: '#7cc6fe',
        pulse: 'steady',
        label: '待机巡检中',
        updatedAt: now,
      },
      weatherState: null,
      pendingApprovals: [],
      activeCallInvite: null,
      recentOutbox: [],
      memorySummary: {
        diaryCount: 0,
        noteCount: 0,
        pendingApprovalCount: 0,
        lastDreamingDate: null,
        lastDigestedAt: null,
      },
    };
    ws.send(
      JSON.stringify({
        protocolVersion: 1,
        serverEpoch: 'stub-epoch',
        seq: 1,
        timestamp: now,
        type: 'session.snapshot',
        snapshot,
      }),
    );

    // R4 dedicated signal: profile / idea book / gate changed server-side.
    const signalTimer = setTimeout(() => {
      if (ws.readyState === ws.OPEN) {
        ws.send(
          JSON.stringify({
            protocolVersion: 1,
            serverEpoch: 'stub-epoch',
            seq: 2,
            timestamp: new Date().toISOString(),
            type: 'self_awareness.updated',
            profileRevision: view.profile.revision,
            generatedAt: view.generatedAt,
            ideaCount: view.ideas.length,
            gateAllowed: view.gate.allowed,
          }),
        );
      }
    }, 900);
    ws.on('close', () => clearTimeout(signalTimer));
    ws.on('message', () => {});
  });

  return new Promise((resolve) => {
    server.listen(STUB_PORT, '127.0.0.1', () => resolve(server));
  });
}

(async () => {
  const stub = await startStubGateway();
  process.env.VITE_GATEWAY_PROXY_TARGET = `http://127.0.0.1:${STUB_PORT}`;

  const vite = requireVite();
  const server = await vite.createServer({
    root: path.join(repoRoot, 'apps', 'client'),
    server: { host: '127.0.0.1', port: 5292, open: false },
    logLevel: 'error',
  });
  await server.listen();

  const chromium = loadChromium();
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 420, height: 900 } });

    // Safety-net route fulfillment; the stub gateway already serves these.
    await page.route('**/api/room/self-awareness/reply', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(reply.reply),
      }),
    );
    await page.route('**/api/room/self-awareness', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(view),
      }),
    );
    await page.route('**/api/auth/me', (route) => route.fulfill({ status: 401, body: '{}' }));

    const url = server.resolvedUrls.local[0];
    await page.goto(url, { waitUntil: 'networkidle', timeout: 20_000 });

    const trigger = await page.waitForSelector('[aria-label="打开自我认知"]', { timeout: 15_000 });
    await trigger.click();
    await page.waitForSelector('[aria-label="自我认知"]', { timeout: 10_000 });
    // Wait for the R4 self_awareness.updated signal to arrive and refresh the open drawer.
    await page.waitForTimeout(1200);

    const outPng = path.join(__dirname, 'self-awareness-m3-r7-client.png');
    await page.screenshot({ path: outPng, fullPage: true });
    const stat = fs.statSync(outPng);
    console.log(`client screenshot: ${outPng} (${stat.size} bytes)`);

    // Ask a self-state question so the Stage B persona reply renders in-sheet.
    await page.fill('[aria-label="自我状态问题"]', '你喜欢什么？');
    await page.click('button:has-text("问问")');
    await page.waitForTimeout(600);

    await page.evaluate(() => {
      const scroller = document.querySelector('.neeko-drawer-scroll');
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
    });
    await page.waitForTimeout(300);
    const bottomPng = path.join(__dirname, 'self-awareness-m3-r7-client-bottom.png');
    await page.screenshot({ path: bottomPng, fullPage: true });
    const bottomStat = fs.statSync(bottomPng);
    console.log(`client bottom screenshot: ${bottomPng} (${bottomStat.size} bytes)`);
  } finally {
    await browser.close();
    await server.close();
    stub.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
