// Finding a Chrome/Chromium build for the browser checks.
//
// The tests launch a real Chrome, so something has to know where one lives.
// The order is deliberate: an explicit CHROME_PATH first, then a browser the
// system provides, then the browsers Playwright installed itself (either in
// the repository's own cache or in Playwright's standard cache). The last
// step matters because Playwright's own install puts Chromium somewhere that
// no /usr/bin wrapper points at.

import { existsSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// Browsers downloaded by `npm ci` / `node scripts/ensure-browser.mjs`, kept
// inside the project so they stay put even when a machine hides /opt.
export const LOCAL_BROWSERS = join(ROOT, 'node_modules', '.pw-browsers');

const SYSTEM_PATHS = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
];

const CHROME_NAMES = new Set(['chrome', 'chromium', 'chrome-headless-shell', 'headless_shell', 'chrome.exe']);

export const INSTALL_HINT = [
  'No runnable Chrome or Chromium was found for the browser checks.',
  'Install one with:',
  '  npx playwright install chromium',
  'or point CHROME_PATH at an existing Chrome/Chromium executable, then run the check again.',
].join('\n');

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

// A file at the expected place is not enough: a wrapper that points at a
// missing browser also exists. Ask it to print its version.
export function isRunnable(path) {
  if (!path || typeof path !== 'string' || !existsSync(path) || !isFile(path)) return false;
  const result = spawnSync(path, ['--version'], { encoding: 'utf8', timeout: 30_000 });
  return result.status === 0;
}

function scanForChrome(root, depth = 0, seen = new Set()) {
  if (!root || depth > 5 || !existsSync(root)) return null;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  const files = [];
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isFile() || (entry.isSymbolicLink() && isFile(path))) {
      if (CHROME_NAMES.has(entry.name) && isRunnable(path)) files.push(path);
    }
  }
  if (files.length) {
    // Prefer the full browser over the headless shell: it can run both modes.
    files.sort((a, b) => Number(a.includes('headless')) - Number(b.includes('headless')));
    return files[0];
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const path = join(root, entry.name);
    if (seen.has(path)) continue;
    seen.add(path);
    const found = scanForChrome(path, depth + 1, seen);
    if (found) return found;
  }
  return null;
}

export function defaultCacheRoots(env = process.env) {
  const roots = [LOCAL_BROWSERS, env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), '.cache', 'ms-playwright'), '/ms-playwright', '/opt/pw-browsers'];
  return [...new Set(roots.filter(Boolean))];
}

// Where a found browser lives, when it lives in one of Playwright's caches:
// the look check launches its own Playwright and needs the same root.
export function cacheRootFor(chrome, env = process.env) {
  if (!chrome) return null;
  const roots = defaultCacheRoots(env);
  return roots.find((root) => chrome === root || chrome.startsWith(`${root}/`)) ?? null;
}

export function findChrome(options = {}) {
  const env = options.env ?? process.env;
  const systemPaths = options.systemPaths ?? SYSTEM_PATHS;
  const cacheRoots = options.cacheRoots ?? defaultCacheRoots(env);
  const usePlaywrightPath = options.usePlaywrightPath ?? true;

  for (const path of [env.CHROME_PATH, ...(options.extraPaths ?? []), ...systemPaths]) {
    if (isRunnable(path)) return path;
  }
  for (const root of cacheRoots) {
    const found = scanForChrome(root);
    if (found) return found;
  }
  if (usePlaywrightPath) {
    try {
      const path = chromium.executablePath();
      if (isRunnable(path)) return path;
    } catch {
      // Playwright's own cache is empty or unreadable.
    }
  }
  return null;
}
