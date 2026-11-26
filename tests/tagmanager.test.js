#!/usr/bin/env node
/* Lector — tagmanager.test.js
 * Stdlib-only behavioural tests for the settings > tags tag-manager table
 * (js/settings.js renderTagManager), run against a minimal fake DOM:
 *   1. table renders one row per tag with quantity and top source columns
 *   2. default sort is by name ascending; headers toggle sort key/direction
 *   3. per-row ✕ deletes the tag from every article and re-renders
 *   4. search box filters rows by tag name or source without a re-render
 *   5. single-use bulk delete button appears only when single-use tags exist
 *   6. empty archive shows the "no tags" hint instead of a table
 *
 * Run: node tests/tagmanager.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

let failures = 0;
function fail(msg) {
  failures++;
  console.error('FAIL: ' + msg);
}
function ok(msg) {
  console.log('ok   ' + msg);
}
function assert(cond, msg) {
  if (cond) ok(msg); else fail(msg);
}

/* -------------------------------------------------------------------- */
/* Minimal fake DOM — just enough for L.util.el and renderTagManager.    */

function makeEl(tag) {
  return {
    nodeType: 1,
    tagName: String(tag).toUpperCase(),
    children: [],
    attributes: {},
    dataset: {},
    style: {},
    listeners: {},
    className: '',
    parentNode: null,
    disabled: false,
    hidden: false,
    open: false,
    _value: '',
    /* real DOM input.value always stringifies */
    get value() { return this._value; },
    set value(v) { this._value = String(v); },
    checked: false,
    selected: false,
    classList: {
      add() {}, remove() {}, toggle() {}, contains() { return false; }
    },
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; },
    removeAttribute(k) { delete this.attributes[k]; },
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
    removeEventListener(ev, fn) {
      const arr = this.listeners[ev] || [];
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    dispatch(ev) {
      (this.listeners[ev] || []).slice().forEach(fn => fn({
        target: this, currentTarget: this,
        stopPropagation() {}, preventDefault() {}
      }));
    },
    appendChild(c) {
      if (c.parentNode) c.parentNode.removeChild(c);
      c.parentNode = this;
      this.children.push(c);
      return c;
    },
    removeChild(c) {
      const i = this.children.indexOf(c);
      if (i >= 0) this.children.splice(i, 1);
      c.parentNode = null;
      return c;
    },
    remove() { if (this.parentNode) this.parentNode.removeChild(this); },
    focus() {}, select() {}, click() { this.dispatch('click'); },
    get firstChild() { return this.children[0] || null; },
    get innerHTML() { return ''; },
    set innerHTML(v) {
      if (v !== '') throw new Error('fake DOM only supports innerHTML = ""');
      this.children.slice().forEach(c => { if (c.parentNode) c.parentNode = null; });
      this.children = [];
    },
    set textContent(v) { this.children = [textNode(v)]; },
    get textContent() { return text(this); }
  };
}

function textNode(s) {
  return { nodeType: 3, textContent: String(s), parentNode: null };
}

/** Concatenated text of a node's subtree. */
function text(node) {
  if (node.nodeType === 3) return node.textContent;
  return (node.children || []).map(text).join('');
}

/** All descendant elements matching pred, in document order. */
function findAll(node, pred) {
  const out = [];
  (function walk(n) {
    if (n.nodeType !== 1) return;
    if (pred(n)) out.push(n);
    (n.children || []).forEach(walk);
  })(node);
  return out;
}

const container = makeEl('div');
const toastEl = makeEl('div');

global.window = global;
global.document = {
  createElement: makeEl,
  createTextNode: textNode,
  getElementById(id) {
    if (id === 'settings-container') return container;
    if (id === 'toast') return toastEl;
    return null;
  },
  addEventListener() {}, removeEventListener() {},
  body: makeEl('body')
};
global.localStorage = {
  getItem() { return null; }, setItem() {}, removeItem() {}
};

/* -------------------------------------------------------------------- */
/* Load the app modules under test (browser globals, no module system).  */

const ROOT = path.join(__dirname, '..');
['js/util.js', 'js/strings.js', 'js/settings.js'].forEach(f => {
  (0, eval)(fs.readFileSync(path.join(ROOT, f), 'utf8'));
});
const L = global.L;

/* Fixture archive. allArticles hands out the live objects, matching the
 * real store closely enough for deleteTagsEverywhere's in-place mutation. */
let ARTICLES;
const updated = [];
function resetArticles() {
  updated.length = 0;
  ARTICLES = [
    { id: 'a1', sourceName: 'Alpha', sourceId: 'src-alpha', tags: ['news', 'sports'] },
    { id: 'a2', sourceName: 'Alpha', sourceId: 'src-alpha', tags: ['news'] },
    { id: 'a3', sourceId: 'src-beta', tags: ['news', 'solo'] }
  ];
}
L.store = {
  allArticles: () => Promise.resolve(ARTICLES),
  updateArticle: a => { updated.push(a.id); return Promise.resolve(a); }
};

function flush() {
  return new Promise(r => setImmediate(r)).then(() => new Promise(r => setImmediate(r)));
}

/* -------------------------------------------------------------------- */
/* Render helpers                                                        */

async function renderTagsTab() {
  L.settingsUI.render();
  const tab = findAll(container, n => n.getAttribute('role') === 'tab')
    .filter(n => text(n) === L.t('common.all_tags'))[0];
  if (!tab) throw new Error('tags tab button not found');
  tab.dispatch('click');
  await flush();
}

function getTable() {
  return findAll(container, n => n.className === 'tag-manager-table')[0] || null;
}

function getRows(table) {
  const tbody = findAll(table, n => n.tagName === 'TBODY')[0];
  return findAll(tbody, n => n.tagName === 'TR').map(tr => {
    const tds = findAll(tr, n => n.tagName === 'TD');
    return {
      tr,
      name: text(tds[0]).trim(),
      quantity: text(tds[1]).trim(),
      source: text(tds[2]).trim(),
      deleteBtn: findAll(tds[3], n => n.tagName === 'BUTTON')[0]
    };
  });
}

function getHeaderButton(table, label) {
  return findAll(table, n => n.tagName === 'TH')
    .map(th => findAll(th, n => n.tagName === 'BUTTON')[0])
    .filter(Boolean)
    .filter(b => text(b).indexOf(label) === 0)[0];
}

async function clickHeader(label) {
  const btn = getHeaderButton(getTable(), label);
  if (!btn) throw new Error('header button not found: ' + label);
  btn.dispatch('click');
  await flush();
}

/* -------------------------------------------------------------------- */
/* 1. columns + aggregation */

(async () => {
  resetArticles();
  await renderTagsTab();

  let table = getTable();
  assert(!!table, 'tag manager renders a table');
  let rows = getRows(table);

  assert(rows.length === 3, `one row per tag (got ${rows.length})`);
  assert(rows.map(r => r.name).join(',') === 'news,solo,sports',
    `default sort is name ascending (got ${rows.map(r => r.name).join(',')})`);

  const news = rows[0];
  assert(news.quantity === '3', `news quantity is 3 (got "${news.quantity}")`);
  assert(news.source === 'Alpha (2)',
    `news most-used source is "Alpha (2)" (got "${news.source}")`);

  const solo = rows.filter(r => r.name === 'solo')[0];
  assert(solo.source === 'src-beta (1)',
    `source falls back to sourceId when sourceName is missing (got "${solo.source}")`);

  const nameHeader = getHeaderButton(table, L.t('common.name'));
  assert(text(nameHeader).indexOf('▲') !== -1, 'active sort column shows an arrow');

  /* 2. sorting */

  await clickHeader(L.t('common.name'));
  rows = getRows(getTable());
  assert(rows.map(r => r.name).join(',') === 'sports,solo,news',
    `clicking active name header reverses order (got ${rows.map(r => r.name).join(',')})`);

  await clickHeader(L.t('settings.tagmanager_col_quantity'));
  rows = getRows(getTable());
  assert(rows[0].name === 'news' && rows[0].quantity === '3',
    'quantity header sorts by count descending first');
  assert(rows.slice(1).map(r => r.name).join(',') === 'solo,sports',
    `count ties break by name (got ${rows.slice(1).map(r => r.name).join(',')})`);

  await clickHeader(L.t('settings.tagmanager_col_quantity'));
  rows = getRows(getTable());
  assert(rows[2].name === 'news',
    'clicking quantity header again flips to ascending');

  await clickHeader(L.t('settings.tagmanager_col_most_used'));
  rows = getRows(getTable());
  assert(rows.map(r => r.name).join(',') === 'news,sports,solo',
    `most-used header sorts by source name (got ${rows.map(r => r.name).join(',')})`);

  /* 3. search filter */

  function getSearchInput() {
    return findAll(container, n => n.className === 'tag-search')[0];
  }
  function visibleNames() {
    return getRows(getTable()).filter(r => !r.tr.hidden).map(r => r.name).sort().join(',');
  }
  async function search(q) {
    const input = getSearchInput();
    input.value = q;
    input.dispatch('input');
    await flush();
  }

  assert(!!getSearchInput(), 'search input renders');
  await search('spo');
  assert(visibleNames() === 'sports', `search filters by tag name (got ${visibleNames()})`);
  await search('ALPHA');
  assert(visibleNames() === 'news,sports',
    `search matches top source, case-insensitive (got ${visibleNames()})`);

  await clickHeader(L.t('common.name'));
  assert(getSearchInput().value === 'ALPHA', 'search text survives a re-render');
  assert(visibleNames() === 'news,sports', 'filter reapplied after re-render');

  await search('');
  assert(visibleNames() === 'news,solo,sports', 'clearing the search shows all rows');

  /* 4. per-row delete */

  const sports = getRows(getTable()).filter(r => r.name === 'sports')[0];
  sports.deleteBtn.dispatch('click');
  await flush();

  assert(updated.join(',') === 'a1', `delete updates only articles carrying the tag (got ${updated.join(',')})`);
  assert(ARTICLES[0].tags.indexOf('sports') === -1, 'tag removed from the article');
  rows = getRows(getTable());
  assert(rows.length === 2 && rows.every(r => r.name !== 'sports'),
    'deleted tag disappears from the re-rendered table');

  /* 5. threshold bulk delete */

  function getThresholdInput() {
    return findAll(container, n => n.className === 'tag-threshold')[0];
  }
  function getBulkButton(count) {
    return findAll(container, n =>
      n.tagName === 'BUTTON' &&
      text(n) === L.t('settings.tagmanager_delete_below_button', { count }))[0];
  }
  async function setThreshold(v) {
    const input = getThresholdInput();
    input.value = String(v);
    input.dispatch('change');
    await flush();
  }

  assert(!!getThresholdInput() && getThresholdInput().value === '2',
    'threshold input renders with default 2');
  assert(!!getBulkButton(1),
    'bulk button counts tags below the default threshold (solo only)');

  await setThreshold(4);
  assert(!!getBulkButton(2), 'raising the threshold to 4 counts both remaining tags');
  assert(getThresholdInput().value === '4', 'threshold value survives the re-render');

  await setThreshold(2);
  getBulkButton(1).dispatch('click');
  await flush();
  rows = getRows(getTable());
  assert(rows.length === 1 && rows[0].name === 'news',
    'bulk delete removes every tag used less than the threshold');
  assert(!!getBulkButton(0) && getBulkButton(0).disabled,
    'bulk button disabled when no tags fall below the threshold');

  /* 6. empty archive */

  ARTICLES = [];
  await renderTagsTab();
  assert(!getTable(), 'no table rendered for an empty archive');
  const hint = findAll(container, n => text(n) === L.t('settings.tagmanager_no_tags'));
  assert(hint.length > 0, 'empty archive shows the no-tags hint');

  /* ------------------------------------------------------------------ */
  if (failures) {
    console.error(`\n${failures} failure(s).`);
    process.exit(1);
  }
  console.log('\nAll tag manager checks passed.');
  process.exit(0);
})().catch(e => {
  fail('unhandled error: ' + (e && e.stack || e));
  process.exit(1);
});
