/**
 * Static capture of the R11 drawer preview (proactive approval cards).
 *
 * Usage: pnpm exec tsx docs/design/evidence/self-r11/build-view.ts && node docs/design/evidence/self-r11/capture-static.cjs
 * Output: docs/design/evidence/self-r11/self-awareness-r11-static.png
 */
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createRequire } = require('node:module');

const repoRoot = path.join(__dirname, '..', '..', '..', '..');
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
const outPng = path.join(__dirname, 'self-awareness-r11-static.png');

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
    console.log(`static screenshot: ${outPng} (${stat.size} bytes)`);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
