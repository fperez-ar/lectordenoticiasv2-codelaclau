/* Lector — tests/minidom.js
 * Tiny dependency-free HTML parser + CSS-subset query engine, enough to run
 * js/fetcher.js's scrape strategies under plain node.
 *
 * Supported selectors: tag, .class, #id, [attr], [attr="value"], compound
 * (a.card[href]), descendant combinator (h2 a), and comma-separated groups.
 */
'use strict';

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style']);

class Node {
  constructor(tag) {
    this.nodeType = tag === '#text' ? 3 : 1;
    this.tagName = tag === '#text' ? undefined : tag.toUpperCase();
    this.attributes = {};
    this.childNodes = [];
    this.parentNode = null;
    this.data = '';
  }
  get children() { return this.childNodes.filter(n => n.nodeType === 1); }
  getAttribute(name) {
    const v = this.attributes[String(name).toLowerCase()];
    return v === undefined ? null : v;
  }
  get textContent() {
    if (this.nodeType === 3) return this.data;
    return this.childNodes.map(n => n.textContent).join('');
  }
  appendChild(n) { n.parentNode = this; this.childNodes.push(n); return n; }
  removeChild(n) {
    const i = this.childNodes.indexOf(n);
    if (i >= 0) { this.childNodes.splice(i, 1); n.parentNode = null; }
    return n;
  }
  querySelectorAll(selector) { return queryAll(this, selector); }
  querySelector(selector) { return queryAll(this, selector)[0] || null; }
}

/* ---------------- parser ---------------- */

const ATTR_RE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s">]+)))?/g;

function parseAttrs(raw) {
  const out = {};
  let m;
  ATTR_RE.lastIndex = 0;
  while ((m = ATTR_RE.exec(raw))) {
    out[m[1].toLowerCase()] = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : (m[4] || ''));
  }
  return out;
}

function parseHtml(html) {
  const root = new Node('html');
  let cur = root;
  let i = 0;
  const src = String(html);
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt === -1) { addText(cur, src.slice(i)); break; }
    if (lt > i) addText(cur, src.slice(i, lt));
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt);
      i = end === -1 ? src.length : end + 3;
      continue;
    }
    if (src.startsWith('<!', lt)) {
      const end = src.indexOf('>', lt);
      i = end === -1 ? src.length : end + 1;
      continue;
    }
    const gt = src.indexOf('>', lt);
    if (gt === -1) { addText(cur, src.slice(lt)); break; }
    const inner = src.slice(lt + 1, gt).trim();
    i = gt + 1;
    if (inner.startsWith('/')) {
      const name = inner.slice(1).trim().toLowerCase();
      let node = cur;
      while (node !== root && node.tagName.toLowerCase() !== name) node = node.parentNode;
      if (node !== root) cur = node.parentNode || root;
      continue;
    }
    const sp = inner.search(/[\s/]/);
    const name = (sp === -1 ? inner : inner.slice(0, sp)).toLowerCase();
    if (!name) continue;
    const el = new Node(name);
    el.attributes = parseAttrs(sp === -1 ? '' : inner.slice(sp));
    cur.appendChild(el);
    if (VOID.has(name) || inner.endsWith('/')) continue;
    if (RAW.has(name)) {
      const close = src.toLowerCase().indexOf('</' + name, i);
      const end = close === -1 ? src.length : close;
      addText(el, src.slice(i, end));
      i = close === -1 ? src.length : src.indexOf('>', close) + 1;
      continue;
    }
    cur = el;
  }
  return root;
}

function addText(parent, text) {
  if (!text) return;
  const n = new Node('#text');
  n.data = text;
  parent.appendChild(n);
}

/* ---------------- selector engine ---------------- */

const COMPOUND_RE = /^([a-zA-Z][\w-]*)?((?:[.#][\w-]+|\[[^\]]+\])*)$/;

function parseCompound(part) {
  const m = COMPOUND_RE.exec(part.trim());
  if (!m) throw new Error('minidom: unsupported selector part "' + part + '"');
  const spec = { tag: m[1] ? m[1].toUpperCase() : null, classes: [], id: null, attrs: [] };
  const rest = m[2] || '';
  const re = /\.([\w-]+)|#([\w-]+)|\[([^\]]+)\]/g;
  let t;
  while ((t = re.exec(rest))) {
    if (t[1]) spec.classes.push(t[1]);
    else if (t[2]) spec.id = t[2];
    else {
      const am = /^\s*([\w-]+)\s*(?:([~|^$*]?=)\s*"?([^"\]]*)"?\s*)?$/.exec(t[3]);
      if (!am) throw new Error('minidom: unsupported attribute selector "' + t[3] + '"');
      spec.attrs.push({ name: am[1].toLowerCase(), op: am[2] || null, value: am[3] });
    }
  }
  return spec;
}

function matchesCompound(el, spec) {
  if (el.nodeType !== 1) return false;
  if (spec.tag && el.tagName !== spec.tag) return false;
  if (spec.id && el.getAttribute('id') !== spec.id) return false;
  if (spec.classes.length) {
    const cls = (el.getAttribute('class') || '').split(/\s+/);
    if (!spec.classes.every(c => cls.indexOf(c) !== -1)) return false;
  }
  return spec.attrs.every(a => {
    const v = el.getAttribute(a.name);
    if (v === null) return false;
    if (!a.op) return true;
    if (a.op === '=') return v === a.value;
    if (a.op === '*=') return v.indexOf(a.value) !== -1;
    if (a.op === '^=') return v.startsWith(a.value);
    if (a.op === '$=') return v.endsWith(a.value);
    if (a.op === '~=') return v.split(/\s+/).indexOf(a.value) !== -1;
    throw new Error('minidom: unsupported operator ' + a.op);
  });
}

function descendants(root, out) {
  root.childNodes.forEach(n => {
    if (n.nodeType !== 1) return;
    out.push(n);
    descendants(n, out);
  });
  return out;
}

function queryAll(root, selector) {
  const all = descendants(root, []);
  const seen = new Set();
  const out = [];
  String(selector).split(',').forEach(group => {
    const parts = group.trim().split(/\s+/).filter(Boolean).map(parseCompound);
    if (!parts.length) return;
    all.forEach(el => {
      if (seen.has(el)) return;
      // Match the rightmost compound, then walk ancestors for the rest.
      if (!matchesCompound(el, parts[parts.length - 1])) return;
      let node = el.parentNode;
      for (let i = parts.length - 2; i >= 0; i--) {
        let found = null;
        while (node) {
          if (matchesCompound(node, parts[i])) { found = node; break; }
          node = node.parentNode;
        }
        if (!found) return;
        node = found.parentNode;
      }
      seen.add(el);
      out.push(el);
    });
  });
  // Document order.
  const order = new Map(all.map((el, idx) => [el, idx]));
  return out.sort((a, b) => order.get(a) - order.get(b));
}

/* DOMParser shim: only 'text/html' is supported. */
function DOMParser() {}
DOMParser.prototype.parseFromString = function (html) {
  const root = parseHtml(html);
  root.body = root;
  return root;
};

module.exports = { DOMParser, parseHtml, Node };
