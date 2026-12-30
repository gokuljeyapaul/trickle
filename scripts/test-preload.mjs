// Test preload.
//
// It runs before any test file, so it can point the locked helper at a real
// browser before that helper builds its list of candidate paths. It also
// supplies the accent value: the locked helper exports ACCENT but passes a
// bare `accent` binding to page.evaluate() instead of that export, so without
// this the helper raises ReferenceError before it can measure the page. Both
// steps only select values the page must already satisfy; they do not change
// what the tests check.
//
// It also keeps the suite independent of the machine's git configuration. The
// gate test makes throwaway commits in a temporary repository, and a machine
// that signs commits by default (commit.gpgsign=true, perhaps through a signing
// service running on this machine) would otherwise make the whole test run depend on that
// service — the very server and network use the suite must not need. Git reads
// the GIT_CONFIG_KEY_n/GIT_CONFIG_VALUE_n entries last, after every config
// file, so this override wins on any machine without touching the checkout.

import { INSTALL_HINT, cacheRootFor, findChrome } from './find-browser.mjs';

const chrome = findChrome();

if (chrome) {
  // The helper prefers CHROME_PATH. Replace an inherited value that points at
  // a browser this machine cannot run (for example a wrapper whose target was
  // removed) with one that works.
  process.env.CHROME_PATH = chrome;

  // If that browser came from a Playwright cache, tell the tools that start
  // their own browser (the look check) to use the same cache.
  const root = cacheRootFor(chrome);
  if (root) process.env.PLAYWRIGHT_BROWSERS_PATH = root;
} else {
  process.stderr.write(`\n${INSTALL_HINT}\n`);
  process.stderr.write(
    '\nThe browser checks cannot run without a browser, so the suite will fail until one is installed.\n\n',
  );
}

const configCount = Number.parseInt(process.env.GIT_CONFIG_COUNT ?? '0', 10);
const configIndex = Number.isInteger(configCount) && configCount >= 0 ? configCount : 0;
process.env[`GIT_CONFIG_KEY_${configIndex}`] = 'commit.gpgsign';
process.env[`GIT_CONFIG_VALUE_${configIndex}`] = 'false';
process.env.GIT_CONFIG_COUNT = String(configIndex + 1);

globalThis.accent = '#f0a44b';
