#!/usr/bin/env node
/**
 * Chromium launcher for the browser-runtime / browser-login images.
 *
 * Replaces the fragile inline `$(node -e 'require("playwright")...')` shell
 * substitution: resolution is explicit, it fails with a clear message, and it
 * forwards signals so `docker stop` reaps Chromium cleanly.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);

function resolveChromium() {
  for (const specifier of ['playwright', 'playwright-core']) {
    try {
      const mod = require(specifier);
      const executable = mod?.chromium?.executablePath?.();
      if (typeof executable === 'string' && fs.existsSync(executable)) return executable;
    } catch {
      // try the next strategy
    }
  }
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH || '/ms-playwright';
  if (fs.existsSync(root)) {
    const candidates = fs
      .readdirSync(root)
      .filter((entry) => entry.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const entry of candidates) {
      for (const relative of ['chrome-linux/chrome', 'chrome-linux/headless_shell']) {
        const candidate = path.join(root, entry, relative);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  throw new Error(
    `unable to resolve a Chromium executable (PLAYWRIGHT_BROWSERS_PATH=${root})`,
  );
}

const args = process.argv.slice(2);
const hasProfileArg = args.some((arg) => arg.startsWith('--user-data-dir'));
if (!hasProfileArg && process.env.PROFILE_DIR) {
  // Insert BEFORE the first positional argument (e.g. `about:blank`); appending
  // after it works today but relies on Chromium tolerating trailing switches.
  const profileArg = `--user-data-dir=${process.env.PROFILE_DIR}`;
  const firstPositional = args.findIndex((arg) => !arg.startsWith('-'));
  if (firstPositional === -1) args.push(profileArg);
  else args.splice(firstPositional, 0, profileArg);
}

const executable = resolveChromium();

// T5: every container Chromium must egress through the browser-egress-proxy.
const proxyServer =
  process.env.NEEKO_BROWSER_EGRESS_PROXY_URL?.trim() || 'http://browser-egress-proxy:4199';
let parsedProxy;
try {
  parsedProxy = new URL(proxyServer);
} catch {
  throw new Error(`invalid NEEKO_BROWSER_EGRESS_PROXY_URL: ${proxyServer}`);
}
if (parsedProxy.protocol !== 'http:') {
  throw new Error(`NEEKO_BROWSER_EGRESS_PROXY_URL must use http://: ${proxyServer}`);
}
for (let i = args.length - 1; i >= 0; i -= 1) {
  const arg = args[i];
  if (arg === '--proxy-server' || arg === '--proxy-bypass-list') {
    args.splice(i, 2);
  } else if (
    arg.startsWith('--proxy-server=') ||
    arg.startsWith('--proxy-bypass-list=') ||
    arg === '--no-proxy-server'
  ) {
    args.splice(i, 1);
  }
}
const firstPositional = args.findIndex((arg) => !arg.startsWith('-'));
const proxyServerArg = `--proxy-server=${proxyServer}`;
if (firstPositional === -1) {
  args.push(proxyServerArg, '--proxy-bypass-list=<-loopback>');
} else {
  args.splice(firstPositional, 0, proxyServerArg, '--proxy-bypass-list=<-loopback>');
}
console.log(`[browser-launch] chromium=${executable}`);
const child = spawn(executable, args, { stdio: 'inherit' });

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    try {
      child.kill(signal);
    } catch {
      // already gone
    }
  });
}
child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
