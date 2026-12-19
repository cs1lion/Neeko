/**
 * Playwright capture for the Self-Awareness M1 preview.
 *
 * Usage: pnpm exec tsx docs/design/evidence/build-view.ts && node docs/design/evidence/capture.cjs
 * Output: docs/design/evidence/self-awareness-preview.png
 *
 * playwright-core is a direct dependency of apps/mcp-host; resolved from the
 * workspace node_modules. Uses the locally installed Chrome channel with
 * SwiftShader (headless, no GPU required).
 */
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createRequire } = require('node:module');

const repoRoot = path.join(__dirname, '..', '..', '..');
const requireFromRoot = createRequire(path.join(repoRoot, 'package.json'));

function loadChromium() {
  try {
    return requireFromRoot('playwright-core').chromium;
  } catch {
    return require(path.join(repoRoot, 'apps', 'mcp-host', 'node_modules', 'playwright-core'))
      .chromium;
  }
}

const chromium = loadChromium();
const previewUrl = pathToFileURL(path.join(__dirname, 'preview.html')).href;
const outPng = path.join(__dirname, 'self-awareness-preview.png');

(async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
    await page.goto(previewUrl, { waitUntil: 'networkidle' });
    await page.screenshot({ path: outPng, fullPage: true });
    const stat = fs.statSync(outPng);
    console.log(`screenshot written: ${outPng} (${stat.size} bytes)`);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
