#!/usr/bin/env node
/* Lector — scrapeauto.test.js
 * Tests for the heuristic article-extraction chain (Phase 2), mirroring the
 * fixtures in potrero-noticias/tests/test_scraper.py:
 *   1. custom selectors win, heuristics top up
 *   2. JSON-LD (ItemList + @graph), <article>, link-wrapped headings,
 *      aria-label links, bare headings, /20xx/ href pattern
 *   3. dedupe by url, homepage self-links dropped, maxArticles cap,
 *      scrape.exclude selectors removed before extraction
 *
 * Run: node tests/scrapeauto.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const minidom = require('./minidom.js');

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log('ok   ' + msg);
  else { failures++; console.error('FAIL: ' + msg); }
}

global.window = global;
global.document = { getElementById() { return null; }, addEventListener() {}, removeEventListener() {} };
global.localStorage = { getItem() { return null; }, setItem() {}, removeItem() {} };
global.DOMParser = minidom.DOMParser;
global.fetch = () => Promise.reject(new Error('fetch not available in tests'));

const ROOT = path.join(__dirname, '..');
['js/util.js', 'js/strings.js', 'js/settings.js', 'js/fetcher.js'].forEach(f => {
  (0, eval)(fs.readFileSync(path.join(ROOT, f), 'utf8'));
});
const extract = global.L.fetcher.extractArticlesAuto;

const BASE = 'https://example.com/seccion';
function run(html, cfg, max) {
  return extract(new minidom.DOMParser().parseFromString(html), BASE, cfg || {}, max || 60);
}
function titles(list) { return list.map(a => a.title); }
function links(list) { return list.map(a => a.link); }

/* 1. custom selectors first, heuristics top up */
{
  const html = `
    <div class="grid">
      <div class="card"><h3><a href="/nota/uno">Primera nota de la seccion</a></h3><p>Bajada uno</p></div>
    </div>
    <article><h2><a href="/nota/dos">Segunda nota de la seccion</a></h2><p>Bajada dos</p></article>`;
  const out = run(html, { item: '.card', title: 'h3', link: 'a', summary: 'p' });
  assert(out.length === 2, 'custom + heuristic: both items found');
  assert(out[0].title === 'Primera nota de la seccion', 'custom selectors run first');
  assert(out[0].summary === 'Bajada uno', 'custom summary selector applied');
  assert(out[0].link === 'https://example.com/nota/uno', 'relative link resolved against base');
  assert(out[1].title === 'Segunda nota de la seccion', '<article> strategy tops up');
}

/* 2a. JSON-LD ItemList */
{
  const html = `<script type="application/ld+json">${JSON.stringify({
    '@type': 'ItemList',
    itemListElement: [
      { item: { '@type': 'NewsArticle', headline: 'Nota estructurada', url: 'https://example.com/ld/1',
        description: 'Resumen', image: { url: 'https://example.com/i.jpg' }, datePublished: '2026-08-01T10:00:00Z' } }
    ]
  })}</script>`;
  const out = run(html);
  assert(out.length === 1 && out[0].title === 'Nota estructurada', 'JSON-LD ItemList extracted');
  assert(out[0].image === 'https://example.com/i.jpg', 'JSON-LD image object unwrapped');
  assert(out[0].published === '2026-08-01T10:00:00.000Z', 'JSON-LD datePublished parsed to ISO');
}

/* 2b. JSON-LD @graph */
{
  const html = `<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'WebSite', name: 'Ignorado' },
      { '@type': 'NewsArticle', headline: 'Nota en graph', url: '/graph/1' }
    ]
  })}</script>`;
  const out = run(html);
  assert(out.length === 1 && out[0].link === 'https://example.com/graph/1', 'JSON-LD @graph walked');
}

/* 2c. malformed JSON-LD is skipped, not fatal */
{
  const out = run('<script type="application/ld+json">{not json</script><article><h2><a href="/x/1">Nota con json roto</a></h2></article>');
  assert(out.length === 1 && out[0].title === 'Nota con json roto', 'malformed JSON-LD ignored');
}

/* 2d. link-wrapping-heading (BBC style) */
{
  const out = run('<a href="/bbc/1"><h3>Titular envuelto en el enlace</h3><p>Bajada</p><img src="/i.png"></a>');
  assert(out.length === 1 && out[0].title === 'Titular envuelto en el enlace', 'link-wrapping heading extracted');
  assert(out[0].summary === 'Bajada' && out[0].image === '/i.png', 'summary and image picked up');
}

/* 2e. aria-label links (Guardian style) */
{
  const out = run('<a href="/g/1" aria-label="Titular en el aria label"></a><a href="/g/2" aria-label="corto"></a>');
  assert(out.length === 1 && out[0].title === 'Titular en el aria label', 'aria-label link extracted, short label skipped');
}

/* 2f. bare headings */
{
  const out = run('<div><h2><a href="/h/1">Titular suelto en un h2</a></h2><p>Bajada cercana</p></div>');
  assert(out.length === 1 && out[0].title === 'Titular suelto en un h2', 'bare heading extracted');
  assert(out[0].summary === 'Bajada cercana', 'sibling <p> used as summary');
}

/* 2g. /20xx/ href pattern */
{
  const out = run('<a href="/2026/08/24/una-nota-con-fecha-en-la-url">Nota con fecha en la url</a>');
  assert(out.length === 1 && out[0].link === 'https://example.com/2026/08/24/una-nota-con-fecha-en-la-url',
    'date-path href pattern extracted');
}

/* 3a. dedupe + homepage self-links + non-http hrefs */
{
  const html = `
    <article><h2><a href="/dup">Una nota duplicada en la pagina</a></h2></article>
    <a href="/dup"><h3>Una nota duplicada en la pagina</h3></a>
    <a href="/"><h3>Volver a la portada del sitio</h3></a>
    <a href="https://example.com/seccion"><h3>La seccion misma repetida aca</h3></a>
    <a href="javascript:void(0)"><h3>Un enlace que no lleva a ningun lado</h3></a>`;
  const out = run(html);
  assert(out.length === 1, 'duplicates, homepage, section self-link and javascript: all dropped');
  assert(out[0].link === 'https://example.com/dup', 'the real article survives');
}

/* 3b. maxArticles cap */
{
  let html = '';
  for (let i = 0; i < 10; i++) html += `<article><h2><a href="/n/${i}">Nota numero ${i} de la lista</a></h2></article>`;
  assert(run(html).length === 10, 'no cap below the limit');
  assert(run(html, {}, 3).length === 3, 'maxArticles caps the result');
}

/* 3c. scrape.exclude removes noise before extraction */
{
  const html = `
    <aside class="mas-leidas"><article><h2><a href="/x/1">Nota de la barra lateral</a></h2></article></aside>
    <article><h2><a href="/x/2">Nota del cuerpo principal</a></h2></article>`;
  const out = run(html, { exclude: ['.mas-leidas'] });
  assert(titles(out).length === 1 && out[0].title === 'Nota del cuerpo principal', 'scrape.exclude drops matching subtree');
  assert(links(run(html)).length === 2, 'without exclude both are kept');
}

/* 3d. a bad custom selector degrades to heuristics instead of throwing */
{
  const out = run('<article><h2><a href="/y/1">Nota pese al selector roto</a></h2></article>', { item: 'a[[[' });
  assert(out.length === 1 && out[0].title === 'Nota pese al selector roto', 'invalid item selector falls through');
}

process.exit(failures ? 1 : 0);
