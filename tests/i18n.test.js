#!/usr/bin/env node
/* Lector — i18n.test.js
 * Stdlib-only static checks for js/strings.js and its usage across the app:
 *   1. every key defined in the stringtable is referenced somewhere (no dead entries)
 *   2. no duplicate keys or duplicate values within a locale table
 *   3. no hardcoded user-facing strings outside L.t()/data-i18n* in the app's JS/HTML
 *
 * Run: node tests/i18n.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const JS_DIR = path.join(ROOT, 'js');
const STRINGS_FILE = path.join(JS_DIR, 'strings.js');
const INDEX_HTML = path.join(ROOT, 'index.html');

let failures = 0;
function fail(msg) {
  failures++;
  console.error('FAIL: ' + msg);
}
function ok(msg) {
  console.log('ok   ' + msg);
}

/* -------------------------------------------------------------------- */
/* Gather source files (every app JS file except strings.js itself, and
 * index.html) — these are what we scan for key usage and hardcoded text. */

const jsFiles = fs.readdirSync(JS_DIR)
  .filter(f => f.endsWith('.js') && f !== 'strings.js')
  .map(f => path.join(JS_DIR, f));

const allSourceFiles = jsFiles.concat([INDEX_HTML]);
const sources = allSourceFiles.map(f => ({ file: f, text: fs.readFileSync(f, 'utf8') }));
const stringsSrc = fs.readFileSync(STRINGS_FILE, 'utf8');

/* -------------------------------------------------------------------- */
/* 1. Parse js/strings.js — extract every 'key': 'value' entry as it
 * appears in SOURCE TEXT (not via require(), so duplicate keys are
 * visible instead of silently overwritten by the JS object literal). */

const ENTRY_RE = /^[ \t]*'([^']+)':[ \t]*'((?:\\.|[^'\\])*)',?[ \t]*$/gm;
const entries = []; // { key, value, line }
let m;
const lines = stringsSrc.split('\n');
for (let i = 0; i < lines.length; i++) {
  ENTRY_RE.lastIndex = 0;
  const mm = ENTRY_RE.exec(lines[i]);
  if (mm) entries.push({ key: mm[1], value: mm[2], line: i + 1 });
}

if (entries.length === 0) {
  fail('no stringtable entries parsed from js/strings.js — regex or file layout changed');
}

/* -------------------------------------------------------------------- */
/* 2a. Duplicate keys */

const byKey = new Map();
entries.forEach(e => {
  if (!byKey.has(e.key)) byKey.set(e.key, []);
  byKey.get(e.key).push(e.line);
});
const dupeKeys = [...byKey.entries()].filter(([, lns]) => lns.length > 1);
if (dupeKeys.length) {
  dupeKeys.forEach(([key, lns]) => fail(`duplicate key '${key}' in js/strings.js at lines ${lns.join(', ')}`));
} else {
  ok(`no duplicate keys (${entries.length} entries)`);
}

/* 2b. Duplicate values (same English text under two different keys —
 * should be consolidated to one key so translators don't retranslate it
 * twice). Short/structural values are exempt since collisions there are
 * expected and harmless. */

const VALUE_EXEMPT = new Set(['', '—']); // structural placeholders only — real duplicates must be consolidated
const byValue = new Map();
entries.forEach(e => {
  if (VALUE_EXEMPT.has(e.value)) return;
  if (!byValue.has(e.value)) byValue.set(e.value, []);
  byValue.get(e.value).push(e.key);
});
const dupeValues = [...byValue.entries()].filter(([, keys]) => keys.length > 1);
if (dupeValues.length) {
  dupeValues.forEach(([value, keys]) => fail(`duplicate value "${value}" used by keys: ${keys.join(', ')} — consolidate to one key`));
} else {
  ok('no duplicate values');
}

/* -------------------------------------------------------------------- */
/* 3. Unused keys — every key must be referenced somewhere as L.t('key'
 * or in a data-i18n* attribute. */

const usedKeys = new Set();
const USAGE_RES = [
  /data-i18n(?:-title|-placeholder|-aria-label)?=["']([^"']+)["']/g,
  // any quoted dotted snake_case token inside an L.t(...) call — covers both
  // direct calls (L.t('key', ...)) and ternary key selection
  // (L.t(cond ? 'key.a' : 'key.b', ...))
  /L\.t\(([\s\S]*?)\)/g
];
sources.forEach(({ text }) => {
  // data-i18n* attrs: direct capture
  let re = USAGE_RES[0];
  re.lastIndex = 0;
  let mm;
  while ((mm = re.exec(text))) usedKeys.add(mm[1]);

  // L.t(...) calls: extract every dotted-key-shaped string literal from the call args
  re = USAGE_RES[1];
  re.lastIndex = 0;
  while ((mm = re.exec(text))) {
    const args = mm[1];
    const keyRe = /['"]([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)['"]/g;
    let km;
    while ((km = keyRe.exec(args))) usedKeys.add(km[1]);
  }
});

const unused = entries.filter(e => !usedKeys.has(e.key));
if (unused.length) {
  unused.forEach(e => fail(`unused stringtable key '${e.key}' (js/strings.js:${e.line})`));
} else {
  ok('every stringtable key is referenced somewhere');
}

/* Reverse check: every L.t()/data-i18n key used in code must exist in
 * the table, otherwise L.t() silently falls back to returning the raw
 * key at runtime. */

const definedKeys = new Set(entries.map(e => e.key));
const missing = [...usedKeys].filter(k => !definedKeys.has(k));
if (missing.length) {
  missing.forEach(k => fail(`key '${k}' is used in code but missing from js/strings.js`));
} else {
  ok('every key referenced in code exists in js/strings.js');
}

/* -------------------------------------------------------------------- */
/* 4. Hardcoded user-facing strings — heuristic scan of js/*.js (not
 * index.html, which is markup) for string literals passed to DOM-writing
 * APIs or dialogs without going through L.t(). */

/* Lines/patterns that are allowed to hold a literal without L.t():
 *  - console.log/warn/error/debug and L.log.add(...) — developer-only
 *  - the L.t(...) call itself and js/strings.js (excluded from this scan already)
 *  - single-char / icon-only / non-alphabetic literals (glyphs, separators)
 *  - values that are clearly not language text: URLs, CSS colors, regexes,
 *    file extensions, HTML tag names used as util.el() first arg */
const HARDCODE_PATTERNS = [
  { re: /\.textContent\s*=\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g, label: '.textContent =' },
  { re: /\.title\s*=\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g, label: '.title =' },
  { re: /\.placeholder\s*=\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g, label: '.placeholder =' },
  { re: /\bsetAttribute\(\s*['"](?:title|placeholder|aria-label)['"]\s*,\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g, label: 'setAttribute(title/placeholder/aria-label, ...)' },
  { re: /\b(?:alert|confirm|prompt)\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g, label: 'alert/confirm/prompt(...)' },
  { re: /\.toast\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g, label: '.toast(...)' },
  { re: /\b(?:title|placeholder|'aria-label'|"aria-label")\s*:\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g, label: 'el() attrs {title:/placeholder:/aria-label:}' }
];

function looksLikeUiText(s) {
  if (!s) return false;
  if (/^\$\{/.test(s)) return false;              // pure interpolation, handled elsewhere
  if (/https?:\/\//.test(s)) return false;         // URL
  if (/^#[0-9a-f]{3,8}$/i.test(s)) return false;    // hex color
  if (/^[a-z0-9_.\/-]+$/i.test(s) && !/\s/.test(s) && s === s.toLowerCase() && s.length < 20) return false; // identifier/slug-like token
  if (/^[^A-Za-z]*$/.test(s)) return false;         // no letters at all (icons/symbols/punctuation)
  if (/\{[a-zA-Z_]+\}/.test(s)) return true;        // has an {var} token -> definitely a UI template
  return /\s/.test(s) || /^[A-Z]/.test(s);          // multi-word, or a capitalized single word
}

const hardcoded = [];
jsFiles.forEach(file => {
  const text = fs.readFileSync(file, 'utf8');
  const fileLines = text.split('\n');
  fileLines.forEach((line, idx) => {
    if (/^\s*(\/\/|\*)/.test(line)) return;                 // comment line
    if (/console\.(log|warn|error|debug)\(/.test(line)) return;
    if (/L\.log\.add\(/.test(line)) return;
    if (/L\.t\(/.test(line)) return;                          // already localized on this line
    HARDCODE_PATTERNS.forEach(({ re, label }) => {
      re.lastIndex = 0;
      let mm;
      while ((mm = re.exec(line))) {
        const value = mm[2];
        if (looksLikeUiText(value)) {
          hardcoded.push({ file: path.relative(ROOT, file), line: idx + 1, label, value });
        }
      }
    });
  });
});

if (hardcoded.length) {
  hardcoded.forEach(h => fail(`hardcoded string in ${h.file}:${h.line} via ${h.label} -> "${h.value}"`));
} else {
  ok('no hardcoded user-facing strings found outside L.t()/data-i18n*');
}

/* -------------------------------------------------------------------- */

console.log('');
if (failures) {
  console.error(`${failures} failure(s).`);
  process.exit(1);
} else {
  console.log('All i18n checks passed.');
  process.exit(0);
}
