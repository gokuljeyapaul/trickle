// Make a Chrome/Chromium available for the browser checks.
//
// Run by `npm ci` (best effort, so a clone without the download still
// installs) and by `npm test` (strict, so the message says how to fix it).
// With --install, a missing browser is downloaded into the project's own
// cache; after that the checks work with the network switched off.

import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { INSTALL_HINT, LOCAL_BROWSERS, ROOT, findChrome } from './find-browser.mjs';

const bestEffort = process.argv.includes('--install');
const playwrightCli = join(ROOT, 'node_modules', 'playwright', 'cli.js');

function install() {
  if (!existsSync(playwrightCli)) return false;
  process.stdout.write('Downloading Chromium for the browser checks (one time)…\n');
  const result = spawnSync(process.execPath, [playwrightCli, 'install', 'chromium'], {
    cwd: ROOT,
    stdio: 'inherit',
    timeout: 600_000,
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: LOCAL_BROWSERS },
  });
  return result.status === 0;
}

let chrome = findChrome();
if (!chrome) {
  install();
  chrome = findChrome();
}

if (chrome) {
  process.stdout.write(`browser checks will use ${chrome}\n`);
  process.exit(0);
}

process.stderr.write(`${INSTALL_HINT}\n`);
// A clone with no network at install time still finishes `npm ci`; the test
// command then stops with the instructions above instead of a vague failure.
process.exit(bestEffort ? 0 : 1);
