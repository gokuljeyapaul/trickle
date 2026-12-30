// The build: one page, everything inlined, no external reference of any kind.
//
// src/page.html is the page as a person would read it; this script replaces
// its one stylesheet link and its one script tag with the real contents, and
// drops the vendored Mozilla PDF reader in unchanged, between markers that
// name its version and its licence. The file that ships is index.html at the
// repository root — the same file the tests read.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SRC = join(ROOT, 'src');
const OUT = join(ROOT, 'index.html');
const PDFJS = join(ROOT, 'node_modules', 'pdfjs-dist');
const READER_SLOT = '<!--TRICKLE_PDFJS-->';

const read = (name) => readFileSync(join(SRC, name), 'utf8');

// A missing piece is a plain sentence, not a stack trace: a fresh clone may
// run the build before `npm ci`, and a person reading the terminal should be
// told what to do instead of being shown Node's internals.
function stop(message) {
  process.stderr.write(`build: ${message}\n`);
  process.exit(1);
}

function inline(template, marker, replacement) {
  if (!template.includes(marker)) {
    throw new Error(`build: src/page.html no longer contains ${JSON.stringify(marker)}`);
  }
  // A function, so that dollar sequences in the inlined text (the reader's
  // code has plenty) are not taken as replacement patterns.
  return template.replace(marker, () => replacement);
}

// A closing script tag inside our own JavaScript would end the inline script
// early, so keep it from ever appearing.
function scriptSafe(code) {
  return code.replace(/<\/script/gi, '<\\/script');
}

// The vendored reader, byte for byte as it installs from pdfjs-dist. Nothing
// in these files may be touched: the tests compare the inlined bytes with
// node_modules, so this reads exactly what is there and writes it unchanged.
function vendoredReader() {
  const files = ['package.json', 'build/pdf.mjs', 'build/pdf.worker.mjs', 'LICENSE'];
  if (!files.every((name) => existsSync(join(PDFJS, name)))) {
    stop('the Mozilla PDF reader is not installed yet. Run `npm ci` first, then `npm run build`.');
  }
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(join(PDFJS, 'package.json'), 'utf8'));
  } catch (error) {
    stop(`the installed PDF reader cannot be read (${error.message}). Run \`npm ci\` again.`);
  }
  if (typeof pkg.version !== 'string' || !pkg.version.trim()) {
    stop('the installed PDF reader has no version, so it cannot be named in the page. Run `npm ci` again.');
  }
  const version = pkg.version;
  const main = readFileSync(join(PDFJS, 'build', 'pdf.mjs'), 'utf8');
  const worker = readFileSync(join(PDFJS, 'build', 'pdf.worker.mjs'), 'utf8');
  const licence = readFileSync(join(PDFJS, 'LICENSE'), 'utf8').replace(/\r\n/g, '\n');
  return { version, main, worker, licence };
}

// One block of the reader: a begin marker, a script element whose contents
// are the installed file unchanged, and an end marker. Both markers name the
// reader, the file's role and its licence; only the begin marker names the
// version, so any drift in any one of them is visible on its own.
//
// The script element is inert (type="text/plain"): the bytes stay exactly the
// installed bytes, and the page runs one copy of them on the main thread when
// a statement is added (src/app.js). That copy is the same code plus one line
// that hands its exports to the page; the reader never starts a worker and
// never evaluates script.
function readerBlock(reader, role, fileName) {
  const label = role === 'main' ? `main file build/${fileName}` : `worker file build/${fileName}`;
  const begin = `<!-- pdf.js ${reader.version} ${label}, Apache-2.0 — begins here -->`;
  const end = `<!-- pdf.js ${label}, Apache-2.0 — ends here -->`;
  const id = role === 'main' ? 'trickle-reader-main' : 'trickle-reader-worker';
  const code = role === 'main' ? reader.main : reader.worker;
  return `${begin}\n<script type="text/plain" id="${id}">\n${code}\n</script>\n${end}`;
}

// The reader's licence travels inside the file, verbatim, in a comment of its
// own (not inside the reader blocks, so those stay byte-identical).
function licenceComment(licence) {
  return `<!--\nThe full licence text of the inlined reader, exactly as it ships with the\npackage (Apache License, Version 2.0), follows:\n\n${licence}\n-->`;
}

const template = read('page.html');
const css = read('style.css');
const readerJs = read('reader.js').replace(/^export\s+function\s+/gm, 'function ');
// The joining and filtering step sits between the reader and the page: same
// plain ES module in the source, the same functions inside the built file.
const joinJs = read('join.js').replace(/^export\s+function\s+/gm, 'function ');
// The classification step (what repeats, what is only unsure, what is
// ordinary shopping) sits next, as the same plain ES module.
const recurrenceJs = read('recurrence.js').replace(/^export\s+function\s+/gm, 'function ');
const js = `${readerJs}\n${joinJs}\n${recurrenceJs}\n${read('app.js')}`;

const withStyle = inline(
  template,
  '<link rel="stylesheet" href="style.css">',
  `<style>\n${css.trimEnd()}\n</style>`,
);
const withScript = inline(
  withStyle,
  '<script type="module" src="app.js"></script>',
  `<script type="module">\n${scriptSafe(js.trimEnd())}\n</script>`,
);

// Trickle's own page — everything the reader's bytes are not — may not name
// a web address or reference an external file. Checked before the vendored
// reader goes in, because the reader's licence and its XML names are text.
if (/<link[^>]+href=/i.test(withScript) || /<script[^>]+src=/i.test(withScript)) {
  throw new Error('build: index.html would still reference an external file');
}
if (/\b(?:https?|wss?):\/\//i.test(withScript)) {
  throw new Error('build: index.html would still contain a network address');
}

const reader = vendoredReader();
const blocks = [
  readerBlock(reader, 'main', 'pdf.mjs'),
  readerBlock(reader, 'worker', 'pdf.worker.mjs'),
  licenceComment(reader.licence),
].join('\n');

const page = inline(withScript, READER_SLOT, blocks);

writeFileSync(OUT, page, 'utf8');
process.stdout.write(
  `wrote index.html (${page.length} bytes; reader ${reader.version} inlined unchanged)\n`,
);
