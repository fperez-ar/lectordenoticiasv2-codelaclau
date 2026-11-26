#!/usr/bin/env node
/* Lector — views.test.js
 * Tests for overflow button, tag modal, and group multiselect.
 * Run: node tests/views.test.js
 */
'use strict';

let failures = 0;
function fail(msg) { failures++; console.error('FAIL: ' + msg); }
function ok(msg) { console.log('ok   ' + msg); }
function assert(cond, msg) { if (cond) ok(msg); else fail(msg); }

/* -------------------------------------------------------------------- */
/* Minimal fake DOM                                                      */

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
      _classes: [],
      add() { for (let i = 0; i < arguments.length; i++) { if (!this._classes.includes(arguments[i])) this._classes.push(arguments[i]); } },
      remove(v) { this._classes = this._classes.filter(c => c !== v); },
      toggle(v, force) {
        const has = this._classes.includes(v);
        if (typeof force === 'boolean') { if (force && !has) this._classes.push(v); else if (!force && has) this.remove(v); }
        else { has ? this.remove(v) : this.add(v); }
      },
      contains(v) { return this._classes.includes(v); }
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
    querySelector(sel) {
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        for (const c of this.children) if (c.className && c.className.split(' ').includes(cls)) return c;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        for (const c of this.children) if (c.className && c.className.split(' ').includes(cls)) out.push(c);
      }
      return out;
    },
    closest() { return null; },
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

function text(node) {
  if (node.nodeType === 3) return node.textContent;
  return (node.children || []).map(text).join('');
}

function findAll(node, pred) {
  const out = [];
  (function walk(n) {
    if (!n || n.nodeType !== 1) return;
    if (pred(n)) out.push(n);
    (n.children || []).forEach(walk);
  })(node);
  return out;
}

const newsContainer = makeEl('div');
newsContainer.setAttribute('id', 'news-container');

const archiveContainer = makeEl('div');
archiveContainer.setAttribute('id', 'archive-container');

const archiveCount = makeEl('div');
archiveCount.setAttribute('id', 'archive-count');

const btnArchiveDelete = makeEl('button');
btnArchiveDelete.setAttribute('id', 'btn-archive-delete');

const btnArchiveDeleteCancel = makeEl('button');
btnArchiveDeleteCancel.setAttribute('id', 'btn-archive-delete-cancel');
btnArchiveDeleteCancel.hidden = true;

global.window = global;
global.document = {
  createElement: makeEl,
  createTextNode: textNode,
  createDocumentFragment() { return makeEl('fragment'); },
  _listeners: {},
  addEventListener(ev, fn) { (this._listeners[ev] = this._listeners[ev] || []).push(fn); },
  removeEventListener(ev, fn) {
    var arr = this._listeners[ev]; if (arr) { var i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); }
  },
  dispatchEvent(ev) { (this._listeners[ev.type || ev] || []).slice().forEach(function (fn) { fn(ev); }); },
  getElementById(id) {
    if (id === 'news-container') return newsContainer;
    if (id === 'archive-container') return archiveContainer;
    if (id === 'archive-count') return archiveCount;
    if (id === 'btn-archive-delete') return btnArchiveDelete;
    if (id === 'btn-archive-delete-cancel') return btnArchiveDeleteCancel;
    if (id === 'toast') return makeEl('div');
    if (id === 'filter-groups') return null;
    if (id === 'filter-tag') return makeEl('div');
    if (id === 'filter-source') return null;
    if (id === 'filter-unread') return null;
    if (id === 'archive-search') return null;
    if (id === 'archive-source') return null;
    if (id === 'archive-from') return null;
    if (id === 'archive-to') return null;
    if (id === 'news-count') return makeEl('div');
    return null;
  },
  querySelectorAll() { return []; },
  body: makeEl('body')
};
global.localStorage = { getItem() { return null; }, setItem() {}, removeItem() {} };
global.DOMParser = function () {};
global.DOMParser.prototype.parseFromString = function (html) {
  var doc = makeEl('doc');
  doc.body = makeEl('body');
  doc.body.textContent = String(html).replace(/<[^>]*>/g, '');
  return doc;
};

/* -------------------------------------------------------------------- */
/* Load modules                                                          */

global.L = {};

const fs = require('fs');
const path = require('path');
function loadScript(filename) {
  const src = fs.readFileSync(path.join(__dirname, '..', filename), 'utf8');
  const wrapped = '(function(){' + src + '})()';
  eval(wrapped);
}
loadScript('js/util.js');
loadScript('js/strings.js');

L.settings = {
  get() { return { sources: [], sourceGroups: [], showImages: true, paperTags: [], view: 'list', tagRules: [], gazetteer: [], maxTags: 6 }; }
};

L.store = {
  _articles: [],
  allArticles() { return Promise.resolve(this._articles.slice()); },
  updateArticle(a) { return Promise.resolve(a); },
  deleteArticle(id) { this._articles = this._articles.filter(a => a.id !== id); return Promise.resolve(true); },
  deleteArticles(ids) { this._articles = this._articles.filter(a => !ids.includes(a.id)); return Promise.resolve(ids.length); },
  addEvent() { return Promise.resolve(true); }
};

L.bus = {
  _handlers: {},
  on(ev, fn) { (this._handlers[ev] = this._handlers[ev] || []).push(fn); },
  emit(ev, data) { (this._handlers[ev] || []).forEach(fn => fn(data)); }
};

loadScript('js/views.js');

// Set up DOM mocks needed by init()
var filterTagMock = makeEl('div');
filterTagMock.setAttribute('id', 'filter-tag');
var ftBtn = makeEl('button'); ftBtn.className = 'multiselect-btn';
var ftMenu = makeEl('div'); ftMenu.className = 'multiselect-menu'; ftMenu.hidden = true;
filterTagMock.appendChild(ftBtn);
filterTagMock.appendChild(ftMenu);

var filterGroupsMock = makeEl('div');
filterGroupsMock.setAttribute('id', 'filter-groups');
filterGroupsMock.className = 'multiselect';
var fgBtn = makeEl('button'); fgBtn.className = 'multiselect-btn';
var fgMenu = makeEl('div'); fgMenu.className = 'multiselect-menu'; fgMenu.hidden = true;
filterGroupsMock.appendChild(fgBtn);
filterGroupsMock.appendChild(fgMenu);

var origGetById = global.document.getElementById;
global.document.getElementById = function (id) {
  if (id === 'filter-tag') return filterTagMock;
  if (id === 'filter-groups') return filterGroupsMock;
  return origGetById.call(global.document, id);
};

// Init views to register bus handlers
L.views.init();

/* -------------------------------------------------------------------- */
/* Helpers                                                               */

function makeTestArticle(id, title, tags) {
  return {
    id: id || 't1', title: title || 'Test Article',
    summary: 'Summary text.', content: '', sourceId: 's1', sourceName: 'Source A',
    tags: tags || [], published: '2025-01-10T10:00:00Z', read: false
  };
}

function allCards(root) {
  return findAll(root, n => n.tagName === 'ARTICLE');
}

function overflowBtn(card) {
  return findAll(card, n => n.className && n.className.split(' ').includes('card-overflow'))[0] || null;
}

function overflowMenu(card) {
  return findAll(card, n => n.className && n.className.split(' ').includes('card-overflow-menu'))[0] || null;
}

function setupGroupFilterMock() {
  const newRoot = makeEl('div');
  newRoot.setAttribute('id', 'filter-groups');
  newRoot.className = 'multiselect';
  newRoot.hidden = false;
  const btn = makeEl('button');
  btn.className = 'multiselect-btn';
  const menu = makeEl('div');
  menu.className = 'multiselect-menu';
  menu.hidden = true;
  newRoot.appendChild(btn);
  newRoot.appendChild(menu);
  return newRoot;
}

function seedAndRender(articles) {
  newsContainer.innerHTML = '';
  L.store._articles = articles;
  // reload() calls .then() — use sync thenable so renderNews runs immediately
  var origAll = L.store.allArticles;
  L.store.allArticles = function () {
    return { then: function (fn) { fn(articles); return { then: function () {} }; } };
  };
  L.bus.emit('articles-changed');
  L.store.allArticles = origAll;
}

/* ==================================================================== */
/* Tests                                                                 */
/* ==================================================================== */

// --- 1. Card overflow button -----------------------------------------------

console.log('\n=== Card overflow button ===');

(function testOverflowExists() {
  seedAndRender([makeTestArticle('c1', 'Card One', ['tag1'])]);

  const cards = allCards(newsContainer);
  assert(cards.length >= 1, 'news renders at least one card');

  const card = cards[0];
  const btn = overflowBtn(card);
  assert(btn !== null, 'overflow button (⋮) exists on card');
  assert(btn.textContent.includes('⋮'), 'overflow button shows ⋮ character');

  const menu = overflowMenu(card);
  assert(menu !== null, 'overflow menu exists on card');
  assert(menu.hidden === true, 'overflow menu is hidden by default');
})();

(function testOverflowMenuItems() {
  seedAndRender([makeTestArticle('ov1', 'Overflow Test', ['tag1'])]);

  const card = allCards(newsContainer)[0];
  const menu = overflowMenu(card);
  const items = findAll(menu, n => n.className && n.className.split(' ').includes('card-overflow-item'));

  assert(items.length === 2, 'overflow menu has 2 items');
  const labels = items.map(i => i.textContent);
  assert(labels.some(l => l.includes('Tag')), 'first item is Tag…');
  assert(labels.some(l => l.includes('Delete')), 'second item is Delete');
})();

(function testOverflowClickToggles() {
  seedAndRender([makeTestArticle('ov2', 'Toggle Test')]);

  const card = allCards(newsContainer)[0];
  const btn = overflowBtn(card);
  const menu = overflowMenu(card);

  assert(menu.hidden === true, 'menu hidden before click');
  btn.click();
  assert(menu.hidden === false, 'menu visible after overflow click');
  btn.click();
  assert(menu.hidden === true, 'menu hidden after second click');
})();

(function testDeleteViaOverflow() {
  let deleted = null;
  const origDelete = L.store.deleteArticle;
  L.store.deleteArticle = function (id) { deleted = id; return Promise.resolve(true); };

  seedAndRender([makeTestArticle('del1', 'Delete Me')]);

  const card = allCards(newsContainer)[0];
  const menu = overflowMenu(card);
  const delItem = findAll(menu, n => n.className && n.className.split(' ').includes('card-overflow-delete'))[0];

  const origConfirm = global.window.confirm;
  global.window.confirm = function () { return true; };

  assert(delItem !== null, 'delete item exists in menu');
  delItem.click();
  assert(deleted === 'del1', 'deleteArticle called with correct id');

  global.window.confirm = origConfirm;
  L.store.deleteArticle = origDelete;
})();

// --- 2. Tag modal ----------------------------------------------------------

console.log('\n=== Tag modal ===');

(function testTagModalOpens() {
  seedAndRender([
    makeTestArticle('tm1', 'Modal Test', ['politics']),
    { id: 'tm2', title: 'Other', summary: '', content: '', sourceId: 's2', sourceName: 'SrcB', tags: ['sports', 'tech'], published: '2025-01-09T10:00:00Z', read: false }
  ]);

  const card = allCards(newsContainer)[0];
  const menu = overflowMenu(card);
  const tagItem = findAll(menu, n => n.className && n.className.split(' ').includes('card-overflow-item'))[0];

  const modalsBefore = findAll(global.document.body, n => n.className && n.className.split(' ').includes('tag-modal-overlay'));
  assert(modalsBefore.length === 0, 'no tag modal before triggering');

  tagItem.click();

  const modalsAfter = findAll(global.document.body, n => n.className && n.className.split(' ').includes('tag-modal-overlay'));
  assert(modalsAfter.length === 1, 'tag modal overlay added to body');

  const modal = findAll(modalsAfter[0], n => n.className && n.className.split(' ').includes('tag-modal'))[0];
  assert(modal !== null, 'tag modal exists inside overlay');

  const searchInput = findAll(modal, n => n.className && n.className.split(' ').includes('tag-modal-search'))[0];
  assert(searchInput !== null, 'search input in tag modal');

  const newInput = findAll(modal, n => n.className && n.className.split(' ').includes('tag-modal-new'))[0];
  assert(newInput !== null, 'new tag input in tag modal');

  const items = findAll(modal, n => n.className && n.className.split(' ').includes('multiselect-item'));
  assert(items.length >= 3, 'all archive tags shown (politics, sports, tech)');

  modalsAfter[0].remove();
})();

// --- 3. Group multiselect --------------------------------------------------

console.log('\n=== Group multiselect ===');

(function testGroupMenuEmpty() {
  const origGet = L.settings.get;
  L.settings.get = function () { return { sources: [], sourceGroups: [], showImages: true }; };

  const filterRoot = setupGroupFilterMock();
  const origGetById = global.document.getElementById;
  global.document.getElementById = function (id) {
    if (id === 'filter-groups') return filterRoot;
    return origGetById.call(global.document, id);
  };

  L.views.setGroupFilter([]);
  assert(filterRoot.hidden === true, 'filter hidden when no groups exist');

  L.settings.get = origGet;
  global.document.getElementById = origGetById;
})();

(function testGroupMenuWithData() {
  const origGet = L.settings.get;
  L.settings.get = function () {
    return {
      sources: [{ id: 's1', groupId: 'g1' }, { id: 's2', groupId: 'g2' }, { id: 's3' }],
      sourceGroups: [
        { id: 'g1', name: 'News', color: '#ff0000' },
        { id: 'g2', name: 'Sports', color: '#0000ff' }
      ],
      showImages: true
    };
  };

  const filterRoot = setupGroupFilterMock();
  const btn = filterRoot.children.find(c => c.className === 'multiselect-btn');
  const menu = filterRoot.children.find(c => c.className === 'multiselect-menu');

  const origGetById = global.document.getElementById;
  global.document.getElementById = function (id) {
    if (id === 'filter-groups') return filterRoot;
    return origGetById.call(global.document, id);
  };

  L.views.setGroupFilter([]);

  assert(btn.textContent === 'All groups', 'button shows "All groups" when none selected');
  assert(filterRoot.hidden === false, 'filter visible when groups exist');

  const search = findAll(menu, n => n.className && n.className.split(' ').includes('multiselect-search'))[0];
  assert(search !== null, 'search input in group menu');

  const items = findAll(menu, n => n.className && n.className.split(' ').includes('multiselect-item'));
  assert(items.length === 3, 'menu has 3 items: News, Sports, Ungrouped');

  L.views.setGroupFilter(['g1']);
  assert(btn.textContent.includes('News'), 'button shows "News" when g1 selected');

  L.views.setGroupFilter(['g1', 'g2']);
  assert(btn.textContent.includes('News') && btn.textContent.includes('Sports'), 'button shows both group names');

  L.views.setGroupFilter([]);
  L.settings.get = origGet;
  global.document.getElementById = origGetById;
})();

console.log('\n=== Paper view front page ===');

(function testPaperRankingAndHeroSlots() {
  const origGet = L.settings.get;
  L.settings.get = function () {
    return {
      sources: [], sourceGroups: [], showImages: true, view: 'paper',
      tagRules: [], gazetteer: [], maxTags: 6,
      frontPage: {
        leadCount: 2,
        sourceDefault: 1,
        tagDefault: 1,
        sourceWeights: { s1: 1, s2: 2 },
        tagWeights: { 'política': 5, 'deporte': 2 }
      }
    };
  };

  L.views.setView('paper');
  seedAndRender([
    { id: 'p3', title: 'Low', summary: '', content: '', sourceId: 's1', sourceName: 'S1', tags: ['otro'], published: '2025-01-12T10:00:00Z', read: false },
    { id: 'p1', title: 'High', summary: '', content: '', sourceId: 's1', sourceName: 'S1', tags: ['política'], published: '2025-01-10T10:00:00Z', read: false },
    { id: 'p2', title: 'Mid', summary: '', content: '', sourceId: 's2', sourceName: 'S2', tags: ['deporte'], published: '2025-01-12T10:00:00Z', read: false }
  ]);

  const cards = allCards(newsContainer);
  assert(cards.length === 3, 'paper view renders all scored articles');
  assert(cards[0].textContent.includes('High'), 'highest score takes first card');
  assert(cards[1].textContent.includes('Mid'), 'second-highest score takes second card');
  assert(cards[2].textContent.includes('Low'), 'lowest score takes last card');
  assert(cards[0].classList._classes.includes('paper-main'), 'first card is paper-main hero');
  assert(cards[1].classList._classes.includes('paper-secondary'), 'second card is paper-secondary hero');
  assert(!cards[2].classList._classes.includes('paper-main') && !cards[2].classList._classes.includes('paper-secondary'), 'third card is not a hero slot');

  L.views.setView('list');
  L.settings.get = origGet;
})();

(function testPaperZeroWeightExcludes() {
  const origGet = L.settings.get;
  L.settings.get = function () {
    return {
      sources: [], sourceGroups: [], showImages: true, view: 'paper',
      tagRules: [], gazetteer: [], maxTags: 6,
      frontPage: {
        leadCount: 3,
        sourceDefault: 1,
        tagDefault: 1,
        sourceWeights: {},
        tagWeights: { 'opinión': 0 }
      }
    };
  };

  L.views.setView('paper');
  seedAndRender([
    { id: 'x1', title: 'Opinion Piece', summary: '', content: '', sourceId: 's1', sourceName: 'S1', tags: ['opinión'], published: '2025-01-12T10:00:00Z', read: false },
    { id: 'x2', title: 'Real News', summary: '', content: '', sourceId: 's2', sourceName: 'S2', tags: ['news'], published: '2025-01-10T10:00:00Z', read: false }
  ]);

  const cards = allCards(newsContainer);
  assert(cards.length === 1, 'weight-0 article excluded from paper view');
  assert(cards[0].textContent.includes('Real News'), 'non-excluded article still rendered');

  L.views.setView('list');
  L.settings.get = origGet;
})();

console.log('\n=== Archive delete multi-select mode ===');

function resetDeleteState() {
  // Exit delete mode if active — click cancel if visible
  if (!btnArchiveDeleteCancel.hidden) {
    btnArchiveDeleteCancel.click();
  }
  archiveContainer.innerHTML = '';
  btnArchiveDelete.textContent = 'Delete…';
  btnArchiveDelete.classList._classes = [];
  btnArchiveDeleteCancel.hidden = true;
}

function seedArchiveAndRender(articles) {
  archiveContainer.innerHTML = '';
  L.store._articles = articles;
  var origAll = L.store.allArticles;
  L.store.allArticles = function () {
    return { then: function (fn) { fn(articles); return { then: function () {} }; } };
  };
  L.bus.emit('articles-changed');
  L.store.allArticles = origAll;
}

(function testEnterDeleteMode() {
  resetDeleteState();
  seedArchiveAndRender([makeTestArticle('d1', 'Delete Test')]);

  assert(btnArchiveDeleteCancel.hidden === true, 'cancel button hidden initially');
  assert(!btnArchiveDelete.classList._classes.includes('btn-danger'), 'delete button not danger initially');

  btnArchiveDelete.click();

  assert(btnArchiveDelete.textContent.includes('Delete selected'), 'button text changes to Delete selected');
  assert(btnArchiveDelete.classList._classes.includes('btn-danger'), 'delete button gets danger class');
  assert(btnArchiveDeleteCancel.hidden === false, 'cancel button shown in delete mode');

  resetDeleteState();
})();

(function testCancelExitsDeleteMode() {
  resetDeleteState();
  seedArchiveAndRender([makeTestArticle('d2', 'Cancel Test')]);

  btnArchiveDelete.click();
  assert(btnArchiveDeleteCancel.hidden === false, 'cancel visible in mode');

  btnArchiveDeleteCancel.click();

  assert(btnArchiveDelete.textContent === 'Delete…', 'button text reverts after cancel');
  assert(!btnArchiveDelete.classList._classes.includes('btn-danger'), 'danger class removed');
  assert(btnArchiveDeleteCancel.hidden === true, 'cancel button hidden after exit');

  resetDeleteState();
})();

(function testEscapeExitsDeleteMode() {
  resetDeleteState();
  seedArchiveAndRender([makeTestArticle('d3', 'Escape Test')]);

  btnArchiveDelete.click();
  assert(!btnArchiveDeleteCancel.hidden, 'in delete mode');

  global.document.dispatchEvent({ type: 'keydown', key: 'Escape' });

  assert(btnArchiveDelete.textContent === 'Delete…', 'escape exits delete mode');
  assert(btnArchiveDeleteCancel.hidden === true, 'cancel hidden after escape');

  resetDeleteState();
})();

(function testEscapeDoesNothingOutsideDeleteMode() {
  resetDeleteState();
  seedArchiveAndRender([makeTestArticle('d4', 'Normal Mode')]);

  btnArchiveDelete.textContent = 'Delete…';
  btnArchiveDelete.classList._classes = [];
  btnArchiveDeleteCancel.hidden = true;

  global.document.dispatchEvent({ type: 'keydown', key: 'Escape' });

  assert(btnArchiveDelete.textContent === 'Delete…', 'escape in normal mode does nothing');
  assert(btnArchiveDeleteCancel.hidden === true, 'cancel still hidden');

  resetDeleteState();
})();

(function testCardSelectionToggle() {
  resetDeleteState();
  seedArchiveAndRender([
    makeTestArticle('s1', 'Select One', ['a']),
    makeTestArticle('s2', 'Select Two', ['b'])
  ]);

  btnArchiveDelete.click();

  var cards = allCards(archiveContainer);
  assert(cards.length === 2, 'two cards rendered in archive');

  // Click first card
  cards[0].click();
  assert(cards[0].classList._classes.includes('selected-for-delete'), 'card 1 gets selected-for-delete');
  assert(!cards[1].classList._classes.includes('selected-for-delete'), 'card 2 not selected');

  // Click second card
  cards[1].click();
  assert(cards[0].classList._classes.includes('selected-for-delete'), 'card 1 still selected');
  assert(cards[1].classList._classes.includes('selected-for-delete'), 'card 2 now selected');

  // Click first again to deselect
  cards[0].click();
  assert(!cards[0].classList._classes.includes('selected-for-delete'), 'card 1 deselected');
  assert(cards[1].classList._classes.includes('selected-for-delete'), 'card 2 still selected');

  resetDeleteState();
})();

(function testButtonCountUpdates() {
  resetDeleteState();
  seedArchiveAndRender([
    makeTestArticle('c1', 'Count One'),
    makeTestArticle('c2', 'Count Two'),
    makeTestArticle('c3', 'Count Three')
  ]);

  btnArchiveDelete.click();
  assert(btnArchiveDelete.textContent.includes('(0)'), 'initial count is 0');

  var cards = allCards(archiveContainer);
  cards[0].click();
  assert(btnArchiveDelete.textContent.includes('(1)'), 'count updates to 1');

  cards[1].click();
  cards[2].click();
  assert(btnArchiveDelete.textContent.includes('(3)'), 'count updates to 3');

  cards[0].click();
  assert(btnArchiveDelete.textContent.includes('(2)'), 'count goes back to 2 after deselect');

  resetDeleteState();
})();

(function testNoOverflowMenuInDeleteMode() {
  resetDeleteState();
  seedArchiveAndRender([makeTestArticle('no1', 'No Overflow', ['tag1'])]);

  btnArchiveDelete.click();

  var cards = allCards(archiveContainer);
  assert(cards.length === 1, 'card rendered');

  var btn = overflowBtn(cards[0]);
  assert(btn === null, 'no overflow button in delete mode');

  resetDeleteState();
})();

(function testOverflowMenuReturnsAfterExit() {
  resetDeleteState();
  seedArchiveAndRender([makeTestArticle('no2', 'Overflow Returns', ['tag1'])]);

  btnArchiveDelete.click();
  var cards = allCards(archiveContainer);
  assert(overflowBtn(cards[0]) === null, 'no overflow in delete mode');

  btnArchiveDeleteCancel.click();

  // Re-render triggered by exitDeleteMode → renderArchive
  cards = allCards(archiveContainer);
  var btn = overflowBtn(cards[0]);
  assert(btn !== null, 'overflow button returns after exiting delete mode');

  resetDeleteState();
})();

(function testDeleteSelectedEmptyShowsAlert() {
  resetDeleteState();
  seedArchiveAndRender([makeTestArticle('e1', 'Empty Select')]);

  var alerted = null;
  var origAlert = global.window.alert;
  global.window.alert = function (msg) { alerted = msg; };

  btnArchiveDelete.click(); // enter mode
  btnArchiveDelete.click(); // try delete with 0 selected

  assert(alerted !== null, 'alert shown for empty selection');
  assert(alerted.includes('No articles'), 'alert message about no articles');

  global.window.alert = origAlert;
  resetDeleteState();
})();

(function testDeleteSelectedConfirmCancel() {
  resetDeleteState();
  seedArchiveAndRender([makeTestArticle('conf1', 'Confirm Cancel')]);

  btnArchiveDelete.click();
  var cards = allCards(archiveContainer);
  cards[0].click(); // select it

  var origConfirm = global.window.confirm;
  global.window.confirm = function () { return false; }; // user cancels

  var deletedIds = null;
  var origDeleteArticles = L.store.deleteArticles;
  L.store.deleteArticles = function (ids) { deletedIds = ids; return Promise.resolve(0); };

  btnArchiveDelete.click(); // try delete

  assert(deletedIds === null, 'deleteArticles not called when confirm cancelled');
  // Should still be in delete mode since we didn't exit
  assert(!btnArchiveDeleteCancel.hidden, 'still in delete mode after cancelled confirm');

  global.window.confirm = origConfirm;
  L.store.deleteArticles = origDeleteArticles;
  resetDeleteState();
})();

(function testDeleteSelectedConfirmOk() {
  resetDeleteState();
  seedArchiveAndRender([
    makeTestArticle('ok1', 'Delete Ok 1'),
    makeTestArticle('ok2', 'Delete Ok 2'),
    makeTestArticle('ok3', 'Keep Me')
  ]);

  btnArchiveDelete.click();
  var cards = allCards(archiveContainer);
  cards[0].click();
  cards[1].click();

  var origConfirm = global.window.confirm;
  global.window.confirm = function () { return true; };

  var deletedIds = null;
  var origDeleteArticles = L.store.deleteArticles;
  L.store.deleteArticles = function (ids) { deletedIds = ids; return Promise.resolve(ids.length); };

  btnArchiveDelete.click();

  assert(deletedIds !== null, 'deleteArticles called');
  assert(deletedIds.length === 2, 'two ids passed to deleteArticles');
  assert(deletedIds.includes('ok1') && deletedIds.includes('ok2'), 'correct ids deleted');
  assert(!deletedIds.includes('ok3'), 'unselected article not deleted');

  global.window.confirm = origConfirm;
  L.store.deleteArticles = origDeleteArticles;
  resetDeleteState();
})();

console.log('\n' + (failures ? failures + ' test(s) FAILED' : 'All tests passed.'));
process.exit(failures ? 1 : 0);
