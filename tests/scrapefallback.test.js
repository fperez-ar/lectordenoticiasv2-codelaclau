#!/usr/bin/env node
/* Lector — scrapefallback.test.js
 * Stdlib-only tests for the RSS → scrape fallback plumbing (Phase 1):
 *   1. sourceSiteUrl / sourceBaseUrl derivation per source type
 *   2. canScrape gating (needs both a selector and an HTML page)
 *   3. settings migration backfills siteUrl on feed sources with selectors
 *   4. applyFilters: exclude-url/-title lists, self-link drop, per-source cap
 *
 * Run: node tests/scrapefallback.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log('ok   ' + msg);
  else { failures++; console.error('FAIL: ' + msg); }
}

/* Minimal globals — none of the tested functions touch the DOM. */
let stored = null;
const writes = [];
global.window = global;
global.document = {
  createElement() { throw new Error('document not available in tests'); },
  getElementById() { return null; },
  addEventListener() {}, removeEventListener() {}
};
global.localStorage = {
  getItem() { return stored; },
  setItem(k, v) { writes.push(v); stored = v; },
  removeItem() { stored = null; }
};
global.DOMParser = function () {
  return { parseFromString() { throw new Error('DOMParser not available in tests'); } };
};
global.fetch = () => Promise.reject(new Error('fetch not available in tests'));

const ROOT = path.join(__dirname, '..');
['js/util.js', 'js/strings.js', 'js/settings.js', 'js/fetcher.js'].forEach(f => {
  (0, eval)(fs.readFileSync(path.join(ROOT, f), 'utf8'));
});
const L = global.L;
const F = L.fetcher;

/* 1. siteUrl / baseUrl derivation */
assert(F.sourceSiteUrl({ type: 'scrape', url: 'https://e.com/sec' }) === 'https://e.com/sec',
  'scrape source: siteUrl defaults to url');
assert(F.sourceSiteUrl({ type: 'rss', url: 'https://e.com/feed.xml' }) === '',
  'rss source: no siteUrl means no page to scrape');
assert(F.sourceSiteUrl({ type: 'rss', url: 'https://e.com/feed.xml', siteUrl: 'https://e.com/sec' })
  === 'https://e.com/sec', 'rss source: explicit siteUrl wins');
assert(F.sourceBaseUrl({ type: 'rss', url: 'https://e.com/feed.xml', siteUrl: 'https://e.com/sec' })
  === 'https://e.com/sec', 'baseUrl defaults to the scraped page url');
assert(F.sourceBaseUrl({ type: 'rss', url: 'https://e.com/feed.xml', siteUrl: 'https://e.com/sec', baseUrl: 'https://cdn.e.com' })
  === 'https://cdn.e.com', 'explicit baseUrl wins');

/* 2. canScrape gating */
const sel = { item: 'article' };
assert(F.canScrape({ type: 'scrape', url: 'https://e.com/sec', scrape: sel }) === true,
  'canScrape: scrape source with selector');
assert(F.canScrape({ type: 'youtube', url: 'https://youtube.com/c/x' }) === false,
  'canScrape: youtube source has no scrape page');
assert(F.canScrape({ type: 'rss', url: 'https://e.com/feed.xml', scrape: sel }) === false,
  'canScrape: feed source without siteUrl is not scrapeable');
assert(F.canScrape({ type: 'rss', url: 'https://e.com/feed.xml', siteUrl: 'https://e.com', scrape: sel }) === true,
  'canScrape: feed source with siteUrl');
assert(F.canScrape({ type: 'rss', url: 'https://e.com/feed.xml', siteUrl: 'https://e.com', scrape: {} }) === true,
  'canScrape: selectors optional — heuristics handle unconfigured sources');

/* 3. settings migration backfills siteUrl */
stored = JSON.stringify({
  sources: [
    { id: 'a', type: 'rss', url: 'https://e.com/rss/feed.xml', scrape: { item: 'article' } },
    { id: 'b', type: 'rss', url: 'https://f.com/rss', scrape: {} },
    { id: 'c', type: 'rss', url: 'not a url', scrape: { item: 'article' } }
  ]
});
const cfg = L.settings.get();
const by = id => cfg.sources.filter(s => s.id === id)[0];
assert(by('a').siteUrl === 'https://e.com', 'migration: siteUrl backfilled from feed url origin');
assert(!by('b').siteUrl, 'migration: no backfill without an item selector');
assert(!by('c').siteUrl, 'migration: unparseable url leaves siteUrl unset');
assert(writes.length > 0, 'migration: persisted back to localStorage');

/* 4. applyFilters — one pass shared by the feed, scrape and youtube paths */
const src = {
  name: 'T', type: 'rss', url: 'https://e.com/feed.xml', siteUrl: 'https://e.com/sec',
  excludeUrl: '/deportes/|/horoscopo/',
  excludeTitle: ['^Vivo:', 'publinota']
};
const A = (title, link) => ({ title: title, link: link });
let kept = F.applyFilters([
  A('Nota buena', 'https://e.com/politica/1'),
  A('Nota de cancha', 'https://e.com/deportes/2'),
  A('Nota de astros', 'https://e.com/horoscopo/3'),
  A('Vivo: minuto a minuto', 'https://e.com/politica/4'),
  A('Una PUBLINOTA cualquiera', 'https://e.com/politica/5'),
  A('Portada', 'https://e.com/sec'),
  A('Home', 'https://www.e.com/')
], src);
assert(kept.length === 1 && kept[0].link === 'https://e.com/politica/1',
  'applyFilters: url patterns, title patterns and self-links all dropped');

assert(F.applyFilters([A('Nota', 'https://e.com/a')], { name: 'T', url: 'https://e.com/feed.xml' }).length === 1,
  'applyFilters: no patterns configured means no filtering');
assert(F.applyFilters([A('Nota', 'https://e.com/a')],
  { name: 'T', url: 'https://e.com/f.xml', excludeUrl: '[' }).length === 1,
  'applyFilters: invalid regexp is ignored, not fatal');
assert(F.applyFilters([A('Nota', 'https://e.com/a'), A('Otra', 'https://e.com/b')],
  { name: 'T', url: 'https://e.com/f.xml', maxArticles: 1 }).length === 1,
  'applyFilters: per-source maxArticles caps the list');
const list = [];
for (let i = 0; i < 80; i++) list.push(A('Nota ' + i, 'https://e.com/n/' + i));
assert(F.applyFilters(list, { name: 'T', url: 'https://e.com/f.xml' }).length === 60,
  'applyFilters: falls back to the global maxArticlesPerSource cap');

process.exit(failures ? 1 : 0);
