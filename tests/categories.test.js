#!/usr/bin/env node
/* Lector — categories.test.js
 * Stdlib-only tests for the per-source RSS category whitelist:
 *   1. extractCategories: RSS text nodes, Atom term/label, trim, ci-dedupe
 *   2. applyCategoryFilter: pass-through, whitelist keep/drop, uncategorized drop
 *   3. sourceForm: categories field hides for non-rss types, submit serializes
 *      includeCategories, discovery button merges fetched categories
 *
 * Run: node tests/categories.test.js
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
/* Minimal fake DOM — same shape as tagmanager.test.js.                  */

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
    set textContent(v) { this.children = [textNode(v)]; },
    get textContent() { return text(this); }
  };
}

function textNode(s) {
  return { nodeType: 3, textContent: String(s), parentNode: null };
}

function text(node) {
  if (node.nodeType === 3) return node.textContent;
  return (node.children || []).map(text).join('');
}

function findAll(node, pred) {
  const out = [];
  (function walk(n) {
    if (n.nodeType !== 1) return;
    if (pred(n)) out.push(n);
    (n.children || []).forEach(walk);
  })(node);
  return out;
}

const toastEl = makeEl('div');

global.window = global;
global.document = {
  createElement: makeEl,
  createTextNode: textNode,
  getElementById(id) { return id === 'toast' ? toastEl : null; },
  addEventListener() {}, removeEventListener() {},
  body: makeEl('body')
};
global.localStorage = {
  getItem() { return null; }, setItem() {}, removeItem() {}
};
/* fetcher.js only touches these inside functions the test never reaches */
global.DOMParser = function () {
  return { parseFromString() { throw new Error('DOMParser not available in tests'); } };
};
global.fetch = () => Promise.reject(new Error('fetch not available in tests'));

/* -------------------------------------------------------------------- */
/* Load the app modules under test.                                      */

const ROOT = path.join(__dirname, '..');
['js/util.js', 'js/strings.js', 'js/settings.js', 'js/fetcher.js', 'js/sources.js'].forEach(f => {
  (0, eval)(fs.readFileSync(path.join(ROOT, f), 'utf8'));
});
const L = global.L;

function flush() {
  return new Promise(r => setImmediate(r)).then(() => new Promise(r => setImmediate(r)));
}

/* -------------------------------------------------------------------- */
/* Fake feed-item nodes for extractCategories                            */

function fakeCategoryEl(opts) {
  return {
    getAttribute(k) { return opts.attrs && k in opts.attrs ? opts.attrs[k] : null; },
    textContent: opts.text || ''
  };
}

function fakeItem(categoryEls) {
  return {
    getElementsByTagName(name) { return name === 'category' ? categoryEls : []; }
  };
}

(async () => {
  /* 1. extractCategories */

  const rssItem = fakeItem([
    fakeCategoryEl({ text: ' Politics ' }),
    fakeCategoryEl({ text: 'Economy' }),
    fakeCategoryEl({ text: 'politics' }),   // ci-duplicate
    fakeCategoryEl({ text: '   ' })          // blank
  ]);
  let cats = L.fetcher.extractCategories(rssItem);
  assert(cats.join(',') === 'Politics,Economy',
    `RSS text nodes: trimmed, ci-deduped, first casing kept (got ${cats.join(',')})`);

  const atomEntry = fakeItem([
    fakeCategoryEl({ attrs: { term: 'tech' } }),
    fakeCategoryEl({ attrs: { term: null, label: 'Science' } }),
    fakeCategoryEl({ attrs: { term: 'TECH' } })
  ]);
  cats = L.fetcher.extractCategories(atomEntry);
  assert(cats.join(',') === 'tech,Science',
    `Atom: term preferred, label fallback, ci-dedupe (got ${cats.join(',')})`);

  assert(L.fetcher.extractCategories(fakeItem([])).length === 0,
    'no category elements gives an empty list');

  /* 2. applyCategoryFilter */

  const articles = [
    { link: 'a', categories: ['Politics', 'Economy'] },
    { link: 'b', categories: ['sports'] },
    { link: 'c', categories: [] },
    { link: 'd' }
  ];
  const filter = L.fetcher.applyCategoryFilter;

  let out = filter(articles, { includeCategories: [] });
  assert(out.length === 4, 'empty whitelist keeps everything');
  out = filter(articles, {});
  assert(out.length === 4, 'missing includeCategories keeps everything');

  out = filter(articles, { includeCategories: ['politics'] });
  assert(out.length === 1 && out[0].link === 'a',
    `whitelist matches case-insensitively (got ${out.map(a => a.link).join(',')})`);

  out = filter(articles, { includeCategories: ['Sports', 'economy'] });
  assert(out.map(a => a.link).join(',') === 'a,b',
    `any selected category is enough to keep an item (got ${out.map(a => a.link).join(',')})`);

  out = filter(articles, { includeCategories: ['nomatch'] });
  assert(out.length === 0, 'uncategorized and non-matching items drop when whitelist active');

  /* 3. sourceForm integration */

  function catField(form) {
    return findAll(form, n => (n.className || '').indexOf('field-full') !== -1)
      .filter(n => findAll(n, c => (c.className || '') === 'category-picker').length)[0];
  }
  function catCheckboxes(form) {
    const list = findAll(form, n => n.className === 'category-list')[0];
    return findAll(list, n => n.tagName === 'INPUT');
  }

  let submitted = null;
  let form = L.sourcesUI.sourceForm(
    { id: 'x1', name: 'Src', type: 'rss', url: 'https://example.com/feed',
      includeCategories: ['Politics'] },
    out => { submitted = out; },
    () => {}
  );

  assert(!!catField(form), 'rss source form renders the categories field');

  /* fake-DOM selects have no default value; real DOM derives it from the
     selected option. Set it explicitly before visibility checks. */
  const typeSel = findAll(form, n => n.tagName === 'SELECT')[0];
  typeSel.value = 'rss';
  typeSel.dispatch('change');
  assert(catField(form).style.display !== 'none', 'categories field visible for rss type');

  let boxes = catCheckboxes(form);
  assert(boxes.length === 1 && boxes[0].checked,
    'saved selection seeds the list checked even before discovery');

  /* type switch hides the field */
  typeSel.value = 'youtube';
  typeSel.dispatch('change');
  assert(catField(form).style.display === 'none', 'categories field hides for youtube type');
  typeSel.value = 'rss';
  typeSel.dispatch('change');

  /* discovery merges fetched categories, keeps stale selection listed */
  let discoverArg = null;
  L.fetcher.discoverCategories = src => {
    discoverArg = src;
    return Promise.resolve(['Economy', 'politics']);
  };
  const loadBtn = findAll(form, n =>
    n.tagName === 'BUTTON' && text(n) === L.t('settings.load_categories_button'))[0];
  assert(!!loadBtn, 'load-categories button renders');
  loadBtn.dispatch('click');
  await flush();

  assert(discoverArg && discoverArg.url === 'https://example.com/feed' && discoverArg.type === 'rss',
    'discovery uses the current form url as an rss source');
  boxes = catCheckboxes(form);
  let labels = boxes.map(b => text(b.parentNode));
  assert(labels.join(',') === 'Economy,Politics',
    `discovery ci-merges into the known list, sorted ascending (got ${labels.join(',')})`);
  assert(!boxes[0].checked && boxes[1].checked,
    'previous selection stays checked; new categories start unchecked');

  /* sort toggle reverses display order */
  const sortBtn = findAll(form, n => n.className === 'category-sort')[0];
  assert(!!sortBtn && text(sortBtn) === L.t('settings.category_sort_asc'),
    'sort button renders showing ascending order');
  sortBtn.dispatch('click');
  labels = catCheckboxes(form).map(b => text(b.parentNode));
  assert(labels.join(',') === 'Politics,Economy',
    `sort toggle reverses the list (got ${labels.join(',')})`);
  assert(text(sortBtn) === L.t('settings.category_sort_desc'),
    'sort button label flips to descending');
  sortBtn.dispatch('click');

  /* search filters case-insensitively, clearing restores */
  const searchIn = findAll(form, n => n.className === 'category-search')[0];
  assert(!!searchIn, 'category search input renders');
  searchIn.value = 'POLI';
  searchIn.dispatch('input');
  labels = catCheckboxes(form).map(b => text(b.parentNode));
  assert(labels.join(',') === 'Politics',
    `search filters the list case-insensitively (got ${labels.join(',')})`);
  searchIn.value = '';
  searchIn.dispatch('input');
  assert(catCheckboxes(form).length === 2, 'clearing the search restores the full list');

  /* check Economy, submit, assert serialization */
  boxes = catCheckboxes(form);
  const economy = boxes.filter(b => text(b.parentNode) === 'Economy')[0];
  economy.checked = true;
  economy.dispatch('change');
  form.dispatch('submit');
  assert(!!submitted, 'form submits');
  assert(submitted && submitted.includeCategories.slice().sort().join(',') === 'Economy,Politics',
    `submit serializes includeCategories (got ${submitted && submitted.includeCategories.join(',')})`);

  /* selection survives a filtered re-render */
  searchIn.value = 'econ';
  searchIn.dispatch('input');
  searchIn.value = '';
  searchIn.dispatch('input');
  assert(catCheckboxes(form).filter(b => b.checked).length === 2,
    'checked state survives search re-renders');

  /* uncheck all → empty whitelist */
  submitted = null;
  boxes = catCheckboxes(form);
  boxes.forEach(b => { b.checked = false; b.dispatch('change'); });
  form.dispatch('submit');
  assert(submitted && submitted.includeCategories.length === 0,
    'unchecking everything serializes an empty whitelist');

  /* empty url guard */
  form = L.sourcesUI.sourceForm(null, () => {}, () => {});
  const loadBtn2 = findAll(form, n =>
    n.tagName === 'BUTTON' && text(n) === L.t('settings.load_categories_button'))[0];
  discoverArg = null;
  loadBtn2.dispatch('click');
  await flush();
  assert(discoverArg === null, 'load with empty url does not fetch');

  /* ------------------------------------------------------------------ */
  if (failures) {
    console.error(`\n${failures} failure(s).`);
    process.exit(1);
  }
  console.log('\nAll category checks passed.');
  process.exit(0);
})().catch(e => {
  fail('unhandled error: ' + (e && e.stack || e));
  process.exit(1);
});
