/* Lector — fetcher.js
 * L.fetcher: proxy fetch, RSS/Atom parsing, scrape mode, YouTube feeds + transcripts.
 * Plain JS, no modules. Attaches to window.L.
 */
(function () {
  'use strict';
  window.L = window.L || {};

  // Public CORS proxies can take 15-25s on big pages (e.g. allorigins on
  // YouTube channel pages), so leave generous headroom.
  var FETCH_TIMEOUT_MS = 35000;

  function logError(context, detail) {
    try {
      console.error('[Lector fetcher] ' + context, detail !== undefined ? detail : '');
    } catch (e) { /* console unavailable */ }
    if (window.L.log) L.log.add('error', context, detail);
  }

  function logWarn(context, detail) {
    try {
      console.warn('[Lector fetcher] ' + context, detail !== undefined ? detail : '');
    } catch (e) { /* console unavailable */ }
    if (window.L.log) L.log.add('warn', context, detail);
  }

  function logInfo(context, detail) {
    if (window.L.log) L.log.add('info', context, detail);
  }

  // ---------------------------------------------------------------
  // proxyFetch(url, source?) -> Promise<text>
  // Per-source proxyMode: '' (global default) | 'none' | 'google' | 'custom'.
  // 'google' rewrites the feed URL in fetchSource, not here.
  // ---------------------------------------------------------------
  function buildProxiedUrl(url, source) {
    var mode = source && source.proxyMode ? String(source.proxyMode) : '';
    if (mode === 'none') return url;
    var proxy;
    if (mode === 'custom' && source.proxyUrl) {
      proxy = String(source.proxyUrl);
    } else {
      var settings = window.L.settings ? window.L.settings.get() : {};
      proxy = settings && settings.proxy ? String(settings.proxy) : '';
    }
    if (!proxy) return url;
    var encoded = encodeURIComponent(url);
    if (proxy.indexOf('{url}') !== -1) {
      return proxy.split('{url}').join(encoded);
    }
    return proxy + encoded;
  }

  function fetchAttempt(url, target, init) {
    // Hint the local proxy toward the right Accept header (feed vs page);
    // harmless no-op against public fallback proxies that ignore extra params.
    if (init && init.kind && /^\/proxy\?/.test(target)) {
      target += '&kind=' + encodeURIComponent(init.kind);
    }
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = null;
    var opts = { method: (init && init.method) || 'GET' };
    if (init && init.body !== undefined) opts.body = init.body;
    if (init && init.headers) opts.headers = init.headers;
    if (controller) {
      opts.signal = controller.signal;
      timer = setTimeout(function () { controller.abort(); }, FETCH_TIMEOUT_MS);
    }
    var viaProxy = target !== url;
    return fetch(target, opts)
      .then(function (res) {
        if (timer) clearTimeout(timer);
        if (init && init.meta) {
          init.meta.etag = res.headers.get('etag') || init.meta.etag || '';
          init.meta.lastModified = res.headers.get('last-modified') || init.meta.lastModified || '';
        }
        if (res.status === 304 && init && init.allowNotModified) {
          if (init.meta) init.meta.notModified = true;
          return '';
        }
        if (!res.ok) {
          var suffix = viaProxy ? ' (via proxy — proxy itself may be down)' : '';
          logError('HTTP ' + res.status + ' fetching ' + url + suffix, { proxiedUrl: target, status: res.status });
          var httpErrMsg = viaProxy
            ? L.t('fetcher.error_http_status_via_proxy', { status: res.status, url: url })
            : L.t('fetcher.error_http_status', { status: res.status, url: url });
          var httpErr = new Error(httpErrMsg);
          httpErr.status = res.status;
          throw httpErr;
        }
        return res.text();
      })
      .catch(function (err) {
        if (timer) clearTimeout(timer);
        if (err && err.name === 'AbortError') {
          logError('Timeout after ' + FETCH_TIMEOUT_MS + 'ms fetching ' + url, { proxiedUrl: target });
          throw new Error(L.t('fetcher.error_timeout', { url: url }));
        }
        if (err && err instanceof TypeError) {
          // Network / CORS failure — the browser hides details, so log what we know.
          logError('Network or CORS error fetching ' + url + (viaProxy ? '' : ' (no proxy configured — likely CORS)'), { proxiedUrl: target, error: String(err) });
        }
        throw err;
      });
  }

  function proxyFetch(url, source, init) {
    var target = buildProxiedUrl(url, source);
    return fetchAttempt(url, target, init).catch(function (err) {
      // Retry once through the fallback proxy (settings.proxyFallback) when the
      // primary proxy itself looks broken: 5xx or network error on a proxied
      // request. 403/429 also retry — those often mean the target blocks or
      // throttles the primary proxy's IPs; other 4xx would just repeat.
      var settings = window.L.settings ? window.L.settings.get() : {};
      var fallback = settings && settings.proxyFallback ? String(settings.proxyFallback) : '';
      var viaProxy = target !== url;
      var status = err && err.status;
      // 413 = proxy's own body-size limit (e.g. corsproxy on YouTube pages).
      var retryable = viaProxy && (status === undefined || status >= 500 || status === 403 || status === 413 || status === 429);
      if (!fallback || !retryable) throw err;
      var encoded = encodeURIComponent(url);
      var fallbackTarget = fallback.indexOf('{url}') !== -1
        ? fallback.split('{url}').join(encoded)
        : fallback + encoded;
      if (fallbackTarget === target) throw err;
      logWarn('Retrying ' + url + ' through fallback proxy', { fallbackProxy: fallback });
      // Public fallback proxies are flaky (intermittent 5xx) — give the
      // fallback itself one more shot before giving up.
      return fetchAttempt(url, fallbackTarget, init).catch(function (err2) {
        var s2 = err2 && err2.status;
        if (s2 !== undefined && s2 < 500) throw err2;
        logWarn('Fallback proxy failed once (' + (err2 && err2.message) + '), retrying');
        return fetchAttempt(url, fallbackTarget, init);
      });
    });
  }

  // ---------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------
  function text(node) {
    return node && node.textContent ? node.textContent.trim() : '';
  }

  function firstTag(parent, names) {
    for (var i = 0; i < names.length; i++) {
      var els = parent.getElementsByTagName(names[i]);
      if (els && els.length) return els[0];
    }
    return null;
  }

  // getElementsByTagName with a namespaced fallback (e.g. "content:encoded",
  // "media:thumbnail", "yt:videoId").
  function nsTag(parent, prefixedName, nsUri, localName) {
    var els = parent.getElementsByTagName(prefixedName);
    if (els && els.length) return els[0];
    if (parent.getElementsByTagNameNS) {
      try {
        els = parent.getElementsByTagNameNS(nsUri, localName);
        if (els && els.length) return els[0];
      } catch (e) { /* ignore */ }
    }
    return null;
  }

  var NS_CONTENT = 'http://purl.org/rss/1.0/modules/content/';
  var NS_MEDIA = 'http://search.yahoo.com/mrss/';
  var NS_YT = 'http://www.youtube.com/xml/schemas/2015';
  var NS_ATOM = 'http://www.w3.org/2005/Atom';

  function toIso(dateStr) {
    if (!dateStr) return null;
    var d = new Date(dateStr);
    if (isNaN(d.getTime())) return null;
    return d.toISOString();
  }

  function resolveUrl(href, base) {
    if (!href) return '';
    try {
      return new URL(href, base).href;
    } catch (e) {
      return href;
    }
  }

  function stripHtmlSafe(s) {
    if (!s) return '';
    if (window.L.util && typeof window.L.util.stripHtml === 'function') {
      return window.L.util.stripHtml(String(s));
    }
    var doc = new DOMParser().parseFromString(String(s), 'text/html');
    return (doc.body && doc.body.textContent ? doc.body.textContent : '').trim();
  }

  function makeArticle(source, fields) {
    var util = window.L.util;
    var link = fields.link || '';
    var id = util.hashStr(util.normUrl(link));
    var tags = [];
    var seen = Object.create(null);
    var dts = Array.isArray(source.defaultTags) ? source.defaultTags : [];
    for (var i = 0; i < dts.length; i++) {
      var t = String(dts[i]).toLowerCase().trim();
      if (t && !seen[t]) { seen[t] = true; tags.push(t); }
    }
    var a = {
      id: id,
      sourceId: source.id,
      sourceName: source.name,
      title: fields.title || '',
      link: link,
      summary: fields.summary || '',
      content: fields.content || '',
      image: fields.image || '',
      published: fields.published || null,
      fetchedAt: new Date().toISOString(),
      tags: tags,
      location: source.location || null,
      read: false,
      readAt: null
    };
    if (fields.videoId !== undefined) a.videoId = fields.videoId;
    if (fields.transcript !== undefined) a.transcript = fields.transcript;
    if (fields.categories && fields.categories.length) a.categories = fields.categories;
    return a;
  }

  // excludeUrl / excludeTitle accept a single (possibly pipe-separated) regexp
  // string or a list of them. Returns a list of compiled regexps.
  function compilePatterns(value, label, source) {
    var raw = Array.isArray(value) ? value : (value ? [value] : []);
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      var pattern = String(raw[i] || '').trim();
      if (!pattern) continue;
      try {
        out.push(new RegExp(pattern, 'i'));
      } catch (e) {
        logWarn('Invalid ' + label + ' regexp "' + pattern + '" on ' + (source.name || source.url) + ' — ignoring', e && e.message);
      }
    }
    return out;
  }

  function dropMatching(articles, regexps, field, source, label) {
    if (!regexps.length || !articles.length) return articles;
    var kept = articles.filter(function (a) {
      var v = (a && a[field]) || '';
      for (var i = 0; i < regexps.length; i++) {
        if (regexps[i].test(v)) return false;
      }
      return true;
    });
    if (kept.length !== articles.length) {
      logWarn(label + ' dropped ' + (articles.length - kept.length) + ' article(s) from ' + (source.name || source.url));
    }
    return kept;
  }

  // Single filter pass shared by the feed, scrape and YouTube paths:
  // exclude-url, exclude-title, source self-links, per-source cap.
  function applyFilters(articles, source) {
    if (!articles || !articles.length || !source) return articles || [];
    var out = articles;
    out = dropMatching(out, compilePatterns(source.excludeUrl, 'excludeUrl', source), 'link', source, 'excludeUrl');
    out = dropMatching(out, compilePatterns(source.excludeTitle, 'excludeTitle', source), 'title', source, 'excludeTitle');

    var base = sourceSiteUrl(source) || source.url || '';
    if (base) {
      var kept = out.filter(function (a) { return !isHomepage(a.link || '', base); });
      if (kept.length !== out.length) {
        logWarn('Dropped ' + (out.length - kept.length) + ' self-link(s) from ' + (source.name || source.url));
      }
      out = kept;
    }

    var max = maxArticlesFor(source);
    if (out.length > max) {
      logInfo('Capped ' + (source.name || source.url) + ' at ' + max + ' article(s) (had ' + out.length + ')');
      out = out.slice(0, max);
    }
    return out;
  }

  // Whitelist filter: when the source selects categories, keep only articles
  // carrying at least one of them (case-insensitive). Uncategorized articles
  // are dropped. Empty/missing selection = no filtering.
  function applyCategoryFilter(articles, source) {
    var wanted = source && Array.isArray(source.includeCategories) ? source.includeCategories : [];
    if (!wanted.length || !articles || !articles.length) return articles;
    var set = Object.create(null);
    for (var i = 0; i < wanted.length; i++) {
      var w = String(wanted[i]).toLowerCase().trim();
      if (w) set[w] = true;
    }
    var kept = articles.filter(function (a) {
      var cats = a && Array.isArray(a.categories) ? a.categories : [];
      for (var j = 0; j < cats.length; j++) {
        if (set[String(cats[j]).toLowerCase().trim()]) return true;
      }
      return false;
    });
    if (kept.length !== articles.length) {
      logWarn('Category filter dropped ' + (articles.length - kept.length) + ' article(s) from ' + (source.name || source.url));
    }
    return kept;
  }

  // ---------------------------------------------------------------
  // RSS / Atom parsing
  // ---------------------------------------------------------------
  function parseFeed(xmlText, source) {
    var doc = new DOMParser().parseFromString(xmlText, 'text/xml');
    if (doc.getElementsByTagName('parsererror').length) {
      var snippet = String(xmlText || '').slice(0, 200);
      var looksHtml = /^\s*(<!doctype html|<html)/i.test(xmlText || '');
      logError('XML parse error for ' + source.url + (looksHtml ? ' — response is HTML, proxy likely returned an error page' : ''), { responseStart: snippet });
      throw new Error(looksHtml
        ? L.t('fetcher.error_xml_parse_html', { url: source.url })
        : L.t('fetcher.error_xml_parse', { url: source.url }));
    }
    var articles = [];
    var items = doc.getElementsByTagName('item'); // RSS 2.0
    var i;
    if (items.length) {
      for (i = 0; i < items.length; i++) {
        articles.push(parseRssItem(items[i], source));
      }
      return articles;
    }
    // Atom entries.
    var entries = doc.getElementsByTagName('entry');
    if (!entries.length && doc.getElementsByTagNameNS) {
      entries = doc.getElementsByTagNameNS(NS_ATOM, 'entry');
    }
    for (i = 0; i < entries.length; i++) {
      articles.push(parseAtomEntry(entries[i], source));
    }
    return articles;
  }

  function extractImage(item) {
    // enclosure
    var enc = item.getElementsByTagName('enclosure');
    for (var i = 0; i < enc.length; i++) {
      var type = enc[i].getAttribute('type') || '';
      var u = enc[i].getAttribute('url') || '';
      if (u && (type.indexOf('image') === 0 || /\.(jpe?g|png|gif|webp)(\?|$)/i.test(u))) return u;
    }
    // media:content / media:thumbnail
    var media = nsTag(item, 'media:content', NS_MEDIA, 'content');
    if (media) {
      var mu = media.getAttribute('url') || '';
      var mt = media.getAttribute('type') || media.getAttribute('medium') || '';
      if (mu && (!mt || mt.indexOf('image') !== -1 || /\.(jpe?g|png|gif|webp)(\?|$)/i.test(mu))) return mu;
    }
    var thumb = nsTag(item, 'media:thumbnail', NS_MEDIA, 'thumbnail');
    if (thumb) {
      var tu = thumb.getAttribute('url') || '';
      if (tu) return tu;
    }
    return '';
  }

  // Distinct categories on an item/entry: RSS <category> text nodes, Atom
  // <category term="..."> (label as fallback). Trimmed, deduped
  // case-insensitively keeping the first-seen casing.
  function extractCategories(node) {
    var els = node.getElementsByTagName('category');
    var out = [];
    var seen = Object.create(null);
    for (var i = 0; i < els.length; i++) {
      var val = els[i].getAttribute && els[i].getAttribute('term');
      if (!val && els[i].getAttribute) val = els[i].getAttribute('label');
      if (!val) val = els[i].textContent || '';
      val = String(val).trim();
      if (!val) continue;
      var key = val.toLowerCase();
      if (seen[key]) continue;
      seen[key] = true;
      out.push(val);
    }
    return out;
  }

  function parseRssItem(item, source) {
    var title = text(firstTag(item, ['title']));
    var link = text(firstTag(item, ['link']));
    if (!link) {
      var guid = firstTag(item, ['guid']);
      if (guid && /^https?:\/\//i.test(text(guid))) link = text(guid);
    }
    var descNode = firstTag(item, ['description', 'summary']);
    var contentNode = nsTag(item, 'content:encoded', NS_CONTENT, 'encoded');
    var summary = stripHtmlSafe(text(descNode));
    var content = contentNode ? stripHtmlSafe(text(contentNode)) : '';
    var dateNode = firstTag(item, ['pubDate', 'published', 'updated', 'date', 'dc:date']);
    return makeArticle(source, {
      title: title,
      link: resolveUrl(link, source.url),
      summary: summary,
      content: content,
      image: extractImage(item),
      published: toIso(text(dateNode)),
      categories: extractCategories(item)
    });
  }

  function atomLink(entry) {
    var links = entry.getElementsByTagName('link');
    if (!links.length && entry.getElementsByTagNameNS) {
      links = entry.getElementsByTagNameNS(NS_ATOM, 'link');
    }
    var first = '';
    for (var i = 0; i < links.length; i++) {
      var rel = links[i].getAttribute('rel');
      var href = links[i].getAttribute('href') || '';
      if (!href) continue;
      if (!first) first = href;
      if (rel === 'alternate') return href;
    }
    return first;
  }

  function parseAtomEntry(entry, source) {
    var title = text(firstTag(entry, ['title']));
    var link = atomLink(entry);
    var summaryNode = firstTag(entry, ['summary']);
    var contentNode = firstTag(entry, ['content']);
    var mediaDesc = nsTag(entry, 'media:description', NS_MEDIA, 'description');
    var summary = stripHtmlSafe(text(summaryNode)) || stripHtmlSafe(text(mediaDesc));
    var content = stripHtmlSafe(text(contentNode));
    var dateNode = firstTag(entry, ['published', 'updated']);
    var fields = {
      title: title,
      link: resolveUrl(link, source.url),
      summary: summary,
      content: content,
      image: extractImage(entry),
      published: toIso(text(dateNode)),
      categories: extractCategories(entry)
    };
    var vid = nsTag(entry, 'yt:videoId', NS_YT, 'videoId');
    if (vid) fields.videoId = text(vid);
    return makeArticle(source, fields);
  }

  // ---------------------------------------------------------------
  // Scrape mode
  // ---------------------------------------------------------------
  function pick(root, locator, attr, baseUrl) {
    if (!locator) return '';
    var node;
    if (locator === ':self') {
      node = root;
    } else {
      try {
        node = root.querySelector(locator);
      } catch (e) {
        return '';
      }
    }
    if (!node) return '';
    if (attr) {
      var v = node.getAttribute(attr) || '';
      if (attr === 'href' || attr === 'src') return resolveUrl(v, baseUrl);
      return v.trim();
    }
    return (node.textContent || '').trim();
  }

  // Per-source manual content selectors: cfg.contentList (array, preferred) or
  // legacy cfg.content (single string) as a one-element list. Returns null if
  // no selectors are configured.
  function scrapeContentSelectors(cfg) {
    if (!cfg) return null;
    if (Array.isArray(cfg.contentList) && cfg.contentList.length) return cfg.contentList;
    if (cfg.content) return [cfg.content];
    return null;
  }

  // The page to scrape. For type 'scrape' the source url IS that page; for a
  // feed source the feed url is not HTML, so a distinct siteUrl is required.
  function sourceSiteUrl(source) {
    if (!source) return '';
    var site = (source.siteUrl || '').trim();
    if (site) return site;
    return source.type === 'scrape' ? (source.url || '') : '';
  }

  // Base for resolving relative links found while scraping.
  function sourceBaseUrl(source) {
    if (!source) return '';
    return (source.baseUrl || '').trim() || sourceSiteUrl(source) || source.url || '';
  }

  // A scrape fallback is usable as soon as there is an HTML page to point it
  // at — the heuristic chain needs no per-source selectors.
  function canScrape(source) {
    return !!sourceSiteUrl(source);
  }

  // ---------------------------------------------------------------
  // Heuristic article extraction (ported from potrero-noticias'
  // scraper.extract_articles). Each strategy returns raw candidates
  // {title, link, summary, image, published}; the chain runs them in order,
  // topping up until maxArticles, deduping by url and dropping self-links.
  // ---------------------------------------------------------------
  var SCRAPE_MAX_ARTICLES = 60;
  var MIN_HEURISTIC_TITLE = 15;
  var SUMMARY_MAX = 350;

  function cleanText(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  }

  function qsa(root, selector) {
    if (!root || !selector) return [];
    try {
      return Array.prototype.slice.call(root.querySelectorAll(selector));
    } catch (e) {
      return [];
    }
  }

  function qs(root, selector) {
    var list = qsa(root, selector);
    return list.length ? list[0] : null;
  }

  function attr(el, name) {
    return el && el.getAttribute ? (el.getAttribute(name) || '') : '';
  }

  function imgSrc(el) {
    if (!el) return '';
    return attr(el, 'src') || attr(el, 'data-src') || attr(el, 'data-lazy-src') || '';
  }

  // Absolute url, or '' for anchors that don't lead anywhere (#, javascript:, …).
  function normalizeLink(href, base) {
    var h = String(href || '').trim();
    if (!h || h.charAt(0) === '#') return '';
    if (/^(javascript|mailto|tel):/i.test(h)) return '';
    var abs = resolveUrl(h, base);
    return /^https?:/i.test(abs) ? abs : '';
  }

  function candidate(title, link, extra) {
    var t = cleanText(title);
    if (!t || !link) return null;
    var c = { title: t, link: link, summary: '', image: '', published: null };
    if (extra) {
      if (extra.summary) c.summary = cleanText(extra.summary).slice(0, SUMMARY_MAX);
      if (extra.image) c.image = extra.image;
      if (extra.published) c.published = toIso(extra.published);
    }
    return c;
  }

  // Strategy 0 — per-source field selectors (the pre-existing scrape config).
  function fromCustomSelectors(doc, base, cfg) {
    if (!cfg || !cfg.item) return [];
    var nodes;
    try {
      nodes = doc.querySelectorAll(cfg.item);
    } catch (e) {
      logWarn('Bad scrape item selector "' + cfg.item + '" — skipping custom selectors', e && e.message);
      return [];
    }
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var title = pick(n, cfg.title || 'h2', null, base);
      var link = pick(n, cfg.link || 'a', cfg.linkAttr || 'href', base);
      if (!title || !link) continue;
      var dateRaw = cfg.date ? pick(n, cfg.date, cfg.dateAttr || null, base) : '';
      if (cfg.date && !dateRaw && cfg.dateAttr) dateRaw = pick(n, cfg.date, null, base);
      var c = candidate(title, normalizeLink(link, base), {
        summary: pick(n, cfg.summary, null, base),
        image: cfg.image ? pick(n, cfg.image, cfg.imageAttr || 'src', base) : '',
        published: dateRaw
      });
      if (c) out.push(c);
    }
    return out;
  }

  var JSONLD_TYPES = ['NewsArticle', 'Article', 'ReportageNewsArticle', 'WebPage', 'ListItem'];

  function jsonLdItems(data) {
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== 'object') return [];
    var t = data['@type'] || '';
    if (t === 'ItemList') {
      return (data.itemListElement || []).map(function (el) {
        return (el && el.item) ? el.item : el;
      });
    }
    if (JSONLD_TYPES.indexOf(t) !== -1) return [data];
    if (Array.isArray(data['@graph'])) return data['@graph'];
    return data.itemListElement || [data];
  }

  function fromJsonLd(doc, base) {
    var out = [];
    qsa(doc, 'script[type="application/ld+json"]').forEach(function (script) {
      var data;
      try {
        data = JSON.parse(script.textContent || '');
      } catch (e) {
        return;
      }
      jsonLdItems(data).forEach(function (item) {
        if (!item || typeof item !== 'object') return;
        if (item.item && typeof item.item === 'object') item = item.item;
        if (JSONLD_TYPES.indexOf(item['@type']) === -1) return;
        var link = item.url || '';
        if (!link && item.mainEntityOfPage && typeof item.mainEntityOfPage === 'object') {
          link = item.mainEntityOfPage['@id'] || '';
        }
        var image = '';
        if (item.image && typeof item.image === 'object') image = item.image.url || '';
        else if (typeof item.image === 'string') image = item.image;
        var c = candidate(item.headline || item.name || '', normalizeLink(link, base), {
          summary: item.description || '',
          image: image,
          published: item.datePublished || item.dateModified || ''
        });
        if (c) out.push(c);
      });
    });
    return out;
  }

  function fromArticleElements(doc, base) {
    var out = [];
    qsa(doc, 'article').forEach(function (el) {
      var heading = qs(el, 'h1, h2, h3, h4');
      if (!heading) return;
      var link = qs(heading, 'a') || qs(el, 'a');
      if (!link) return;
      var time = qs(el, 'time[datetime]');
      var c = candidate(heading.textContent, normalizeLink(attr(link, 'href'), base), {
        summary: (qs(el, 'p') || {}).textContent || '',
        image: imgSrc(qs(el, 'img')),
        published: time ? attr(time, 'datetime') : ''
      });
      if (c) out.push(c);
    });
    return out;
  }

  // BBC-style: <a> wrapping a heading (+ optional <p>).
  function fromLinksWithHeadings(doc, base) {
    var out = [];
    qsa(doc, 'a[href]').forEach(function (a) {
      var heading = qs(a, 'h1, h2, h3, h4');
      if (!heading) return;
      var title = cleanText(heading.textContent);
      if (title.length < MIN_HEURISTIC_TITLE) return;
      var c = candidate(title, normalizeLink(attr(a, 'href'), base), {
        summary: (qs(a, 'p') || {}).textContent || '',
        image: imgSrc(qs(a, 'img'))
      });
      if (c) out.push(c);
    });
    return out;
  }

  // Guardian-style: <a aria-label="headline">.
  function fromAriaLabelLinks(doc, base) {
    var out = [];
    qsa(doc, 'a[href][aria-label]').forEach(function (a) {
      var title = cleanText(attr(a, 'aria-label'));
      if (title.length < MIN_HEURISTIC_TITLE) return;
      var c = candidate(title, normalizeLink(attr(a, 'href'), base), { image: imgSrc(qs(a, 'img')) });
      if (c) out.push(c);
    });
    return out;
  }

  function fromHeadings(doc, base) {
    var out = [];
    qsa(doc, 'h2 a[href], h3 a[href], h4 a[href]').forEach(function (a) {
      var heading = a.parentNode;
      while (heading && !/^H[234]$/.test(heading.tagName || '')) heading = heading.parentNode;
      if (!heading) return;
      var title = cleanText(heading.textContent);
      if (title.length < MIN_HEURISTIC_TITLE) return;
      var container = heading.parentNode;
      var c = candidate(title, normalizeLink(attr(a, 'href'), base), {
        summary: container ? ((qs(container, 'p') || {}).textContent || '') : ''
      });
      if (c) out.push(c);
    });
    return out;
  }

  // Pagina12-style: date-bearing hrefs, link text as the title.
  function fromHrefPattern(doc, base, pattern) {
    var out = [];
    qsa(doc, 'a[href]').forEach(function (a) {
      var href = attr(a, 'href');
      if (href.indexOf(pattern) === -1) return;
      var link = normalizeLink(href, base);
      if (!link) return;
      // Alt text of nested images would otherwise pollute the title.
      var text = cleanText(a.textContent);
      qsa(a, 'img').forEach(function (img) {
        var alt = cleanText(attr(img, 'alt'));
        if (alt) text = cleanText(text.split(alt).join(' '));
      });
      if (text.length < MIN_HEURISTIC_TITLE) return;
      var c = candidate(text.slice(0, 200), link);
      if (c) out.push(c);
    });
    return out;
  }

  function normForCompare(u) {
    return String(u || '').replace(/\/+$/, '').replace('://www.', '://').toLowerCase();
  }

  function isHomepage(url, base) {
    var n = normForCompare(url);
    if (!n) return true;
    if (n === normForCompare(base)) return true;
    try {
      if (n === normForCompare(new URL(base).origin)) return true;
    } catch (e) { /* base not absolute */ }
    return false;
  }

  function maxArticlesFor(source) {
    var n = source && source.maxArticles;
    if (!n) {
      var settings = window.L.settings ? window.L.settings.get() : null;
      n = settings && settings.maxArticlesPerSource;
    }
    n = parseInt(n, 10);
    return n > 0 ? n : SCRAPE_MAX_ARTICLES;
  }

  // Remove elements the source marks as noise before any strategy runs.
  function applyExcludeSelectors(doc, cfg) {
    var list = cfg && cfg.exclude;
    if (!Array.isArray(list) || !list.length) return;
    list.forEach(function (sel) {
      qsa(doc, sel).forEach(function (el) {
        if (el.parentNode) el.parentNode.removeChild(el);
      });
    });
  }

  function extractArticlesAuto(doc, base, cfg, max) {
    applyExcludeSelectors(doc, cfg);
    var limit = max > 0 ? max : SCRAPE_MAX_ARTICLES;
    var util = window.L.util;
    var seen = {};
    var result = [];

    function add(list) {
      for (var i = 0; i < list.length && result.length < limit; i++) {
        var c = list[i];
        if (!c || !c.link) continue;
        if (isHomepage(c.link, base)) continue;
        var key = util && util.normUrl ? util.normUrl(c.link) : c.link;
        if (seen[key]) continue;
        seen[key] = true;
        result.push(c);
      }
    }

    var strategies = [
      function () { return fromCustomSelectors(doc, base, cfg); },
      function () { return fromJsonLd(doc, base); },
      function () { return fromArticleElements(doc, base); },
      function () { return fromLinksWithHeadings(doc, base); },
      function () { return fromAriaLabelLinks(doc, base); },
      function () { return fromHeadings(doc, base); },
      function () { return fromHrefPattern(doc, base, '/20'); }
    ];
    for (var i = 0; i < strategies.length && result.length < limit; i++) {
      add(strategies[i]());
    }
    return result;
  }

  function scrapeSource(source) {
    var cfg = source.scrape || {};
    var pageUrl = sourceSiteUrl(source);
    if (!pageUrl) {
      return Promise.reject(new Error(L.t('fetcher.error_no_scrape_url', { source: source.name || source.url })));
    }
    var base = sourceBaseUrl(source);
    return proxyFetch(pageUrl, source).then(function (html) {
      var doc = new DOMParser().parseFromString(html, 'text/html');
      var candidates = extractArticlesAuto(doc, base, cfg, maxArticlesFor(source));
      if (!candidates.length) {
        logWarn('Scrape of ' + pageUrl + ' found no articles', { item: cfg.item || '(heuristics only)' });
      }
      var articles = candidates.map(function (c) {
        return makeArticle(source, {
          title: c.title,
          link: c.link,
          summary: c.summary,
          content: '',
          image: c.image,
          published: c.published
        });
      });
      articles = applyFilters(articles, source);
      // Optional: scrape full article pages for content.
      var selectors = scrapeContentSelectors(cfg);
      if (selectors && articles.length) {
        return runPool(articles, function (a) {
          return proxyFetch(a.link, source).then(function (pageHtml) {
            var body = extractBody(pageHtml, selectors, cfg.contentMode);
            if (body) a.content = body;
            else logWarn('Content selectors matched nothing on ' + a.link, { selectors: selectors });
          }).catch(function (err) {
            logWarn('Failed to fetch article page ' + a.link + ' for content scrape', err && err.message);
          });
        }, ENRICH_POOL_SIZE).then(function () { return articles; });
      }
      return articles;
    });
  }

  // ---------------------------------------------------------------
  // YouTube
  // ---------------------------------------------------------------
  function youtubeFeedUrl(source) {
    if (source.channelId) {
      return 'https://www.youtube.com/feeds/videos.xml?channel_id=' + encodeURIComponent(source.channelId);
    }
    var url = source.url || '';
    if (/feeds\/videos\.xml/i.test(url)) return url;
    // Try to extract a channel id from the url (UC... pattern).
    var m = url.match(/(UC[0-9A-Za-z_-]{22})/);
    if (m) {
      return 'https://www.youtube.com/feeds/videos.xml?channel_id=' + m[1];
    }
    // Fall back to the url as-is (may already be a feed url of another form).
    return url;
  }

  function jsonUnescape(s) {
    try {
      return JSON.parse('"' + s.replace(/"/g, '\\"') + '"');
    } catch (e) {
      return s.replace(/\\u0026/g, '&').replace(/\\\//g, '/').replace(/\\"/g, '"');
    }
  }

  function parseJson3Transcript(txt) {
    var data = JSON.parse(txt);
    if (!data || !Array.isArray(data.events)) return '';
    var parts = [];
    for (var i = 0; i < data.events.length; i++) {
      var ev = data.events[i];
      if (!ev || !Array.isArray(ev.segs)) continue;
      var line = '';
      for (var j = 0; j < ev.segs.length; j++) {
        line += ev.segs[j] && ev.segs[j].utf8 ? ev.segs[j].utf8 : '';
      }
      line = line.replace(/\n/g, ' ').trim();
      if (line) parts.push(line);
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  function parseXmlTranscript(txt) {
    var doc = new DOMParser().parseFromString(txt, 'text/xml');
    // Legacy timedtext uses <text>; srv3 (returned by innertube caption urls
    // even when fmt=json3 is requested) uses <p>.
    var texts = doc.getElementsByTagName('text');
    if (!texts.length) texts = doc.getElementsByTagName('p');
    var parts = [];
    for (var i = 0; i < texts.length; i++) {
      var t = texts[i].textContent || '';
      // Feed text is often HTML-escaped once more.
      t = t.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
      // Rolling auto-captions repeat the previous line in each cue.
      if (t && t !== parts[parts.length - 1]) parts.push(t);
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  function fetchCaptionText(baseUrl, source) {
    return proxyFetch(baseUrl + '&fmt=json3', source)
      .then(function (txt) {
        try {
          var out = parseJson3Transcript(txt);
          if (out) return out;
        } catch (e) { /* not json3 — try xml on the same body */ }
        var out2 = parseXmlTranscript(txt);
        if (out2) return out2;
        return proxyFetch(baseUrl, source).then(parseXmlTranscript);
      })
      .catch(function () {
        return proxyFetch(baseUrl, source).then(parseXmlTranscript);
      });
  }

  function pickCaptionTrack(tracks) {
    if (!Array.isArray(tracks) || !tracks.length) return null;
    function find(lang, auto) {
      for (var i = 0; i < tracks.length; i++) {
        var t = tracks[i];
        if (!t || !t.baseUrl) continue;
        var code = String(t.languageCode || '').toLowerCase();
        var isAuto = t.kind === 'asr';
        if (code.indexOf(lang) === 0 && isAuto === auto) return t;
      }
      return null;
    }
    return find('es', false) || find('en', false) || find('es', true) || find('en', true) || tracks[0];
  }

  // Caption urls scraped from watch-page HTML now return an empty 200 without
  // a POT (proof-of-origin) token. The innertube player API with an ANDROID
  // client context still hands out urls that work without one, so try that
  // first and keep the watch-page scrape as fallback.
  function fetchTranscriptInnertube(videoId, source) {
    var playerUrl = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';
    var body = JSON.stringify({
      context: { client: { clientName: 'ANDROID', clientVersion: '20.10.38', androidSdkVersion: 34, hl: 'en' } },
      videoId: videoId
    });
    return proxyFetch(playerUrl, source, {
      method: 'POST',
      body: body,
      headers: { 'Content-Type': 'application/json' }
    }).then(function (txt) {
      var data = JSON.parse(txt);
      var tracks = data && data.captions && data.captions.playerCaptionsTracklistRenderer
        ? data.captions.playerCaptionsTracklistRenderer.captionTracks : null;
      var track = pickCaptionTrack(tracks);
      if (!track) return undefined;
      return fetchCaptionText(track.baseUrl, source);
    });
  }

  function fetchTranscriptWatchPage(videoId, source) {
    var watchUrl = 'https://www.youtube.com/watch?v=' + encodeURIComponent(videoId);
    return proxyFetch(watchUrl, source).then(function (html) {
      var m = html.match(/"captionTracks"\s*:\s*\[\s*\{[^\]]*?"baseUrl"\s*:\s*"([^"]+)"/);
      if (!m) return undefined;
      return fetchCaptionText(jsonUnescape(m[1]), source);
    });
  }

  function fetchTranscript(videoId, source) {
    return fetchTranscriptInnertube(videoId, source)
      .catch(function (err) {
        logWarn('Innertube transcript failed for video ' + videoId + ', falling back to watch-page scrape', err && err.message);
        return undefined;
      })
      .then(function (t) {
        if (t) return t;
        return fetchTranscriptWatchPage(videoId, source);
      })
      .then(function (t) {
        if (!t) logWarn('No transcript available for video ' + videoId);
        return t || undefined;
      })
      .catch(function (err) {
        logWarn('Transcript fetch failed for video ' + videoId, err && err.message);
        return undefined;
      });
  }

  // ---- ytInitialData channel-page fallback --------------------------
  // YouTube's RSS endpoint 404s intermittently (2026-wide breakage), so when
  // the feed fails we scrape the channel's /videos page and parse the embedded
  // ytInitialData JSON instead.

  function youtubeChannelVideosUrl(source) {
    // Prefer the handle/channel path from source.url — stored channelIds can
    // go stale, while handles redirect to the current channel.
    var url = source.url || '';
    var m = url.match(/youtube\.com\/(@[^/?#]+|channel\/UC[0-9A-Za-z_-]{22}|c\/[^/?#]+|user\/[^/?#]+)/i);
    if (m) return 'https://www.youtube.com/' + m[1] + '/videos';
    if (source.channelId) {
      return 'https://www.youtube.com/channel/' + encodeURIComponent(source.channelId) + '/videos';
    }
    return null;
  }

  // Extract the ytInitialData object literal via balanced-brace scan
  // (regex can't handle nested braces inside JSON strings).
  function extractYtInitialData(html) {
    var anchor = html.indexOf('ytInitialData');
    while (anchor !== -1) {
      var start = html.indexOf('{', anchor);
      if (start === -1) return null;
      var depth = 0, inStr = false, esc = false;
      for (var i = start; i < html.length; i++) {
        var c = html.charAt(i);
        if (esc) { esc = false; continue; }
        if (c === '\\') { esc = true; continue; }
        if (inStr) { if (c === '"') inStr = false; continue; }
        if (c === '"') { inStr = true; continue; }
        if (c === '{') depth++;
        else if (c === '}') {
          depth--;
          if (depth === 0) {
            try {
              return JSON.parse(html.slice(start, i + 1));
            } catch (e) {
              break; // malformed candidate — try the next ytInitialData mention
            }
          }
        }
      }
      anchor = html.indexOf('ytInitialData', anchor + 13);
    }
    return null;
  }

  // "3 weeks ago" / "Streamed 2 days ago" -> approximate ISO date.
  var REL_UNITS = { second: 1e3, minute: 6e4, hour: 36e5, day: 864e5, week: 6048e5, month: 26298e5, year: 315576e5 };
  function parseRelativeTime(s) {
    if (!s) return null;
    var m = String(s).match(/(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago/i);
    if (!m) return null;
    var ms = parseInt(m[1], 10) * REL_UNITS[m[2].toLowerCase()];
    return new Date(Date.now() - ms).toISOString();
  }

  // Channel pages embed videos as either the classic videoRenderer or the
  // newer lockupViewModel — collect both, normalized to one shape.
  function collectChannelVideos(node, out) {
    if (!node || typeof node !== 'object' || out.length >= 60) return;
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) collectChannelVideos(node[i], out);
      return;
    }
    for (var k in node) {
      if (!Object.prototype.hasOwnProperty.call(node, k)) continue;
      var v = node[k];
      if (k === 'videoRenderer' && v && v.videoId) {
        out.push(normalizeVideoRenderer(v));
      } else if (k === 'lockupViewModel' && v && v.contentId &&
        (!v.contentType || v.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO')) {
        out.push(normalizeLockup(v));
      } else {
        collectChannelVideos(v, out);
      }
    }
  }

  function runsText(o) {
    if (!o) return '';
    if (o.simpleText) return o.simpleText;
    if (Array.isArray(o.runs)) {
      return o.runs.map(function (r) { return r && r.text ? r.text : ''; }).join('');
    }
    return '';
  }

  function lastSourceUrl(image) {
    var srcs = image && Array.isArray(image.sources) ? image.sources : [];
    return srcs.length ? (srcs[srcs.length - 1].url || '') : '';
  }

  function normalizeVideoRenderer(v) {
    var thumbs = v.thumbnail && Array.isArray(v.thumbnail.thumbnails) ? v.thumbnail.thumbnails : [];
    return {
      videoId: v.videoId,
      title: runsText(v.title),
      summary: runsText(v.descriptionSnippet),
      image: thumbs.length ? (thumbs[thumbs.length - 1].url || '') : '',
      publishedText: runsText(v.publishedTimeText)
    };
  }

  function normalizeLockup(v) {
    var md = (v.metadata && v.metadata.lockupMetadataViewModel) || {};
    var publishedText = '';
    var rows = md.metadata && md.metadata.contentMetadataViewModel &&
      md.metadata.contentMetadataViewModel.metadataRows;
    if (Array.isArray(rows)) {
      for (var i = 0; i < rows.length && !publishedText; i++) {
        var parts = rows[i] && rows[i].metadataParts;
        if (!Array.isArray(parts)) continue;
        for (var j = 0; j < parts.length; j++) {
          var t = parts[j] && parts[j].text && parts[j].text.content;
          if (t && /\bago\b/i.test(t)) { publishedText = t; break; }
        }
      }
    }
    return {
      videoId: v.contentId,
      title: (md.title && md.title.content) || '',
      summary: '',
      image: lastSourceUrl(v.contentImage && v.contentImage.thumbnailViewModel && v.contentImage.thumbnailViewModel.image),
      publishedText: publishedText
    };
  }

  function scrapeYoutubeChannel(source) {
    var pageUrl = youtubeChannelVideosUrl(source);
    if (!pageUrl) {
      return Promise.reject(new Error(L.t('fetcher.error_no_channel_url', { source: source.name || source.url })));
    }
    return proxyFetch(pageUrl, source).then(function (html) {
      var data = extractYtInitialData(html);
      if (!data) throw new Error(L.t('fetcher.error_no_ytinitialdata', { url: pageUrl }));
      var videos = [];
      collectChannelVideos(data, videos);
      if (!videos.length) throw new Error(L.t('fetcher.error_ytinitialdata_no_videos', { url: pageUrl }));
      var articles = [];
      for (var i = 0; i < videos.length; i++) {
        var v = videos[i];
        articles.push(makeArticle(source, {
          title: v.title,
          link: 'https://www.youtube.com/watch?v=' + v.videoId,
          summary: v.summary,
          content: '',
          image: v.image,
          published: parseRelativeTime(v.publishedText),
          videoId: v.videoId
        }));
      }
      logInfo('ytInitialData fallback: ' + articles.length + ' video(s) from ' + pageUrl);
      return applyFilters(articles, source);
    });
  }

  function fetchYoutube(source) {
    var feedUrl = youtubeFeedUrl(source);
    var feedSource = {};
    for (var k in source) feedSource[k] = source[k];
    feedSource.url = feedUrl;
    return proxyFetch(feedUrl, source)
      .then(function (xml) {
        return applyFilters(parseFeed(xml, feedSource), source);
      })
      .catch(function (err) {
        logWarn('YouTube feed failed for ' + (source.name || source.url) + ' (' + (err && err.message) + '), falling back to channel-page scrape');
        return scrapeYoutubeChannel(source);
      })
      .then(function (articles) {
        var settings = window.L.settings ? window.L.settings.get() : {};
        if (!settings || !settings.transcripts) return articles;
        // Best-effort transcripts, sequential; failures silent.
        var chain = Promise.resolve();
        articles.forEach(function (a) {
          if (!a.videoId) return;
          chain = chain.then(function () {
            return fetchTranscript(a.videoId, source).then(function (t) {
              if (t) a.transcript = t;
            });
          });
        });
        return chain.then(function () { return articles; });
      });
  }

  // Google News RSS mirror of the source's site — bypasses CDNs that block
  // CORS proxies (the mirror itself is still fetched through the proxy).
  function googleNewsUrl(source) {
    var host;
    try {
      host = new URL(source.url).hostname.replace(/^www\./, '');
    } catch (e) {
      return null;
    }
    // gl/ceid required — without them Google answers 302, which some proxies don't follow.
    return 'https://news.google.com/rss/search?q=' + encodeURIComponent('site:' + host) + '&hl=es-419&gl=AR&ceid=AR:es-419';
  }

  // Per-feed ETag/Last-Modified, so an unchanged feed short-circuits with a
  // 304 instead of being re-fetched and re-parsed on every refresh.
  var FEED_STATE_KEY = 'lector-feed-state';
  function loadFeedState() {
    try { return JSON.parse(localStorage.getItem(FEED_STATE_KEY) || '{}'); } catch (e) { return {}; }
  }
  function saveFeedState(state) {
    try { localStorage.setItem(FEED_STATE_KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
  }

  // Fetch a source's feed XML, honoring the Google News mirror rewrite and
  // per-source proxy mode. Shared by fetchSource and discoverCategories.
  // useCache (default true) sends conditional-GET headers from the last
  // successful fetch and resolves to `null` on a 304 (nothing changed);
  // pass false to force a fresh fetch (e.g. the manual "load categories" UI
  // action, where the caller expects an answer right now).
  function fetchFeedXml(source, useCache) {
    var feedUrl = source.url;
    if (source.proxyMode === 'google') {
      var mirror = googleNewsUrl(source);
      if (mirror) {
        feedUrl = mirror;
        logInfo('Using Google News mirror for ' + (source.name || source.url), { mirror: mirror });
      } else {
        logWarn('Cannot build Google News mirror for ' + (source.name || source.url) + ' — invalid source URL, fetching directly');
      }
    }
    var proxySource = source.proxyMode === 'google' ? null : source;
    if (useCache === false) {
      return proxyFetch(feedUrl, proxySource, { kind: 'feed' });
    }
    var state = loadFeedState();
    var cached = state[feedUrl];
    var headers = {};
    if (cached) {
      if (cached.etag) headers['If-None-Match'] = cached.etag;
      if (cached.lastModified) headers['If-Modified-Since'] = cached.lastModified;
    }
    var meta = {};
    return proxyFetch(feedUrl, proxySource, { kind: 'feed', headers: headers, meta: meta, allowNotModified: true })
      .then(function (xml) {
        if (meta.etag || meta.lastModified) {
          saveFeedState((function () {
            var s = loadFeedState();
            s[feedUrl] = { etag: meta.etag || '', lastModified: meta.lastModified || '' };
            return s;
          })());
        }
        return meta.notModified ? null : xml;
      });
  }

  // Fetch the feed once and list its distinct categories (sorted, deduped
  // case-insensitively). No store writes, no filters.
  function discoverCategories(source) {
    return fetchFeedXml(source, false).then(function (xml) {
      var articles = parseFeed(xml, source);
      var seen = Object.create(null);
      var out = [];
      for (var i = 0; i < articles.length; i++) {
        var cats = articles[i].categories || [];
        for (var j = 0; j < cats.length; j++) {
          var key = cats[j].toLowerCase();
          if (seen[key]) continue;
          seen[key] = true;
          out.push(cats[j]);
        }
      }
      out.sort(function (a, b) { return a.toLowerCase() < b.toLowerCase() ? -1 : 1; });
      return out;
    });
  }

  // ---------------------------------------------------------------
  // Full-article body extraction (potrero-style): try per-source CSS
  // selectors, fall back to (or lead with, per contentMode) a generic
  // container-chain heuristic. Only <p> text is kept — no captions,
  // related-links, or promo blocks pulled in from a matched container.
  // ---------------------------------------------------------------
  var AUTO_EXTRACT_PARAGRAPH_MIN = 30;
  var AUTO_EXTRACT_MAX_LEN = 20000;
  var AUTO_EXTRACT_GENERIC_SELECTORS = [
    'article', '[role="main"]', '#main-content',
    '[class*="article-body"]', '[class*="article-content"]',
    '[class*="entry-content"]', '[class*="post-content"]'
  ];
  var AUTO_EXTRACT_REMOVE = 'nav, aside, footer, script, style, form, header, noscript';

  function paragraphsText(root) {
    if (!root) return '';
    var ps = root.getElementsByTagName('p');
    var parts = [];
    for (var i = 0; i < ps.length; i++) {
      var t = ps[i].textContent.trim();
      if (t.length > AUTO_EXTRACT_PARAGRAPH_MIN) parts.push(t);
    }
    return parts.join('\n\n');
  }

  function extractBodyGeneric(doc) {
    var container = null;
    for (var i = 0; i < AUTO_EXTRACT_GENERIC_SELECTORS.length && !container; i++) {
      try { container = doc.querySelector(AUTO_EXTRACT_GENERIC_SELECTORS[i]); } catch (e) { container = null; }
    }
    if (!container) container = doc.body;
    return paragraphsText(container);
  }

  function extractBodyBySelectors(doc, selectors) {
    for (var i = 0; i < selectors.length; i++) {
      var container;
      try { container = doc.querySelector(selectors[i]); } catch (e) { continue; }
      if (!container) continue;
      var t = paragraphsText(container);
      if (t) return t;
    }
    return '';
  }

  // extractBody(html, selectorList?, mode?) -> string|null
  // mode 'primary' (default): selectors first, generic fallback if empty.
  // mode 'fallback': generic first, selectors only if generic yields nothing.
  function extractBody(html, selectorList, mode) {
    if (!html) return null;
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var toRemove = doc.querySelectorAll(AUTO_EXTRACT_REMOVE);
    for (var i = 0; i < toRemove.length; i++) toRemove[i].remove();

    var text;
    if (selectorList && selectorList.length) {
      if (mode === 'fallback') {
        text = extractBodyGeneric(doc);
        if (!text) text = extractBodyBySelectors(doc, selectorList);
      } else {
        text = extractBodyBySelectors(doc, selectorList);
        if (!text) text = extractBodyGeneric(doc);
      }
    } else {
      text = extractBodyGeneric(doc);
    }
    if (!text) return null;
    return text.length > AUTO_EXTRACT_MAX_LEN ? text.slice(0, AUTO_EXTRACT_MAX_LEN) : text;
  }

  // ---------------------------------------------------------------
  // Metadata fallbacks read from the article page: description, image,
  // and published date (JSON-LD -> meta tags -> <time> -> date-in-URL).
  // ---------------------------------------------------------------
  function metaContent(doc, selector) {
    var el;
    try { el = doc.querySelector(selector); } catch (e) { return ''; }
    return el ? String(el.getAttribute('content') || '').trim() : '';
  }

  function extractDescription(doc) {
    var og = metaContent(doc, 'meta[property="og:description"]');
    if (og) return og.slice(0, 350);
    var meta = metaContent(doc, 'meta[name="description"]');
    if (meta) return meta.slice(0, 350);
    var ps = doc.getElementsByTagName('p');
    for (var i = 0; i < ps.length; i++) {
      var t = ps[i].textContent.trim();
      if (t.length > 60) return t.slice(0, 350);
    }
    return '';
  }

  function extractImageMeta(doc) {
    return metaContent(doc, 'meta[property="og:image"]') ||
      metaContent(doc, 'meta[name="twitter:image"]') || '';
  }

  function extractJsonLdDate(doc) {
    var scripts;
    try { scripts = doc.querySelectorAll('script[type="application/ld+json"]'); } catch (e) { return null; }
    for (var i = 0; i < scripts.length; i++) {
      var data;
      try { data = JSON.parse(scripts[i].textContent); } catch (e) { continue; }
      var items = Array.isArray(data) ? data.slice() : [data];
      for (var j = 0; j < items.length; j++) {
        var it = items[j];
        if (!it || typeof it !== 'object') continue;
        if (Array.isArray(it['@graph'])) items = items.concat(it['@graph']);
        if (it.datePublished || it.dateModified) return it.datePublished || it.dateModified;
      }
    }
    return null;
  }

  function dateFromUrl(url) {
    var m = String(url || '').match(/\/(20\d{2})\/(\d{2})\/(\d{2})(\/|-)/);
    if (!m) return null;
    return toIso(m[1] + '-' + m[2] + '-' + m[3] + 'T00:00:00Z');
  }

  var PUBLISHED_META_SELECTORS = [
    'meta[property="article:published_time"]',
    'meta[name="pubdate"]',
    'meta[name="publishdate"]',
    'meta[name="DC.date.issued"]',
    'meta[itemprop="datePublished"]'
  ];

  function extractPublishedAt(doc, url) {
    var jsonLd = extractJsonLdDate(doc);
    var iso = toIso(jsonLd);
    if (iso) return iso;
    for (var i = 0; i < PUBLISHED_META_SELECTORS.length; i++) {
      iso = toIso(metaContent(doc, PUBLISHED_META_SELECTORS[i]));
      if (iso) return iso;
    }
    var timeEl;
    try { timeEl = doc.querySelector('time[datetime]'); } catch (e) { timeEl = null; }
    if (timeEl) {
      iso = toIso(timeEl.getAttribute('datetime'));
      if (iso) return iso;
    }
    return dateFromUrl(url);
  }

  // ---------------------------------------------------------------
  // Bounded-concurrency pool: run `worker` over `items`, at most `size` in
  // flight at once. A worker rejection is swallowed (caller already handles
  // its own try/catch per item) so one failure never blocks the rest.
  // ---------------------------------------------------------------
  function runPool(items, worker, size) {
    return new Promise(function (resolve) {
      if (!items || !items.length) { resolve([]); return; }
      var results = new Array(items.length);
      var idx = 0, active = 0, done = 0;
      function launch() {
        while (active < size && idx < items.length) {
          (function (i) {
            active++;
            Promise.resolve().then(function () { return worker(items[i], i); })
              .then(function (r) { results[i] = r; })
              .catch(function () { results[i] = null; })
              .then(function () {
                active--; done++;
                if (done === items.length) resolve(results);
                else launch();
              });
          })(idx);
          idx++;
        }
      }
      launch();
    });
  }

  // ---------------------------------------------------------------
  // fetchSource(source, knownKeys?) -> Promise<article[]>
  // knownKeys: {ids, titleHashes} preloaded from the store (see
  // L.store.knownArticleKeys) so enrichment never re-fetches an article
  // page that's already stored — the store dedup happens after enrichment
  // in fetchAll, so without this every refresh would re-fetch every
  // still-current article's page.
  // ---------------------------------------------------------------
  var ENRICH_POOL_SIZE = 5;

  function enrichFullText(articles, source, knownKeys) {
    if (!articles || !articles.length) return Promise.resolve(articles);
    var effective = source.autoFullText !== undefined
      ? source.autoFullText
      : (L.settings && L.settings.get().autoFullText);
    if (!effective) return Promise.resolve(articles);

    var cfg = source.scrape || {};
    var selectors = scrapeContentSelectors(cfg);

    var todo = articles.filter(function (a) {
      if (!a || a.content || a.fullTextAttempted || !a.link) return false;
      if (knownKeys) {
        var th = a.titleHash || (window.L.store && window.L.store.titleHashOf(a.title));
        if (knownKeys.ids[a.id] || (th && knownKeys.titleHashes[th])) return false;
      }
      return true;
    });
    if (!todo.length) return Promise.resolve(articles);

    return runPool(todo, function (a) {
      return proxyFetch(a.link, source).then(function (html) {
        var doc = new DOMParser().parseFromString(html, 'text/html');
        var extracted = extractBody(html, selectors, cfg.contentMode);
        if (extracted && extracted.length > (a.summary || '').length) {
          a.content = extracted;
        }
        if (!a.summary) {
          var desc = extractDescription(doc);
          if (desc) a.summary = desc;
        }
        if (!a.image) {
          var img = extractImageMeta(doc);
          if (img) a.image = img;
        }
        var publishedAt = extractPublishedAt(doc, a.link);
        if (publishedAt) a.published = publishedAt;
        a.fullTextAttempted = true;
      }).catch(function (err) {
        logWarn('Auto full-text fetch failed for ' + a.link, err && err.message);
        // Leave fullTextAttempted unset: a transient failure (timeout, 5xx)
        // should be retried on the next refresh, not blocked forever.
      });
    }, ENRICH_POOL_SIZE).then(function () { return articles; });
  }

  function fetchSource(source, knownKeys) {
    if (!source || !source.type) {
      return Promise.reject(new Error(L.t('fetcher.error_invalid_source')));
    }

    var articlesPromise;
    if (source.type === 'youtube') {
      articlesPromise = fetchYoutube(source);
    } else if (source.type === 'scrape') {
      articlesPromise = scrapeSource(source);
    } else {
      articlesPromise = fetchFeedXml(source)
        .then(function (xml) {
          if (xml === null) {
            logInfo('Feed ' + source.url + ' not modified since last fetch — skipping parse');
            return [];
          }
          var articles = parseFeed(xml, source);
          if ((!articles || !articles.length) && canScrape(source)) {
            logWarn('Feed ' + source.url + ' returned 0 items, falling back to scrape mode');
            return scrapeSource(source);
          }
          if (!articles || !articles.length) {
            logWarn('Feed ' + source.url + ' parsed OK but contained 0 items');
          }
          return applyFilters(applyCategoryFilter(articles, source), source);
        })
        .catch(function (err) {
          if (canScrape(source)) {
            logWarn('Feed fetch failed for ' + source.url + ' (' + (err && err.message) + '), falling back to scrape mode');
            return scrapeSource(source);
          }
          throw err;
        });
    }

    return articlesPromise.then(function (articles) {
      return enrichFullText(articles, source, knownKeys);
    });
  }

  // ---------------------------------------------------------------
  // fetchAll(progressCb, sourceFilterFn?) -> Promise<{added, dupes, errors}>
  // sourceFilterFn optionally narrows the enabled sources (e.g. one group).
  // ---------------------------------------------------------------
  function fetchAll(progressCb, sourceFilterFn) {
    var progress = typeof progressCb === 'function' ? progressCb : function () {};
    var settings = window.L.settings ? window.L.settings.get() : {};
    var sources = (settings && Array.isArray(settings.sources)) ? settings.sources : [];
    var enabled = sources.filter(function (s) { return s && s.enabled !== false; });
    if (typeof sourceFilterFn === 'function') enabled = enabled.filter(sourceFilterFn);

    var totals = { added: 0, dupes: 0, errors: [] };
    if (!enabled.length) {
      logWarn('fetchAll called with no enabled sources (' + sources.length + ' total configured)');
    }

    logInfo('Fetch run started: ' + enabled.length + ' source(s)');
    // Preload known ids/titleHashes once per run so enrichFullText can skip
    // re-fetching article pages the store already has (see fetchSource).
    var knownKeysPromise = window.L.store
      ? window.L.store.knownArticleKeys().catch(function () { return null; })
      : Promise.resolve(null);

    var chain = knownKeysPromise.then(function (knownKeys) {
      var sourceChain = Promise.resolve();
      enabled.forEach(function (source, idx) {
        sourceChain = sourceChain.then(function () {
          progress(L.t('fetcher.status_fetching_source', { source: source.name || source.url, index: idx + 1, total: enabled.length }));
          logInfo('Fetching ' + (source.name || source.url), { url: source.url, type: source.type || 'rss' });
          return fetchSource(source, knownKeys)
            .then(function (articles) {
              articles = articles || [];
              // Enrich: tags + location.
              for (var i = 0; i < articles.length; i++) {
                var a = articles[i];
                if (settings.autoTags && window.L.tags) {
                  try {
                    var gen = window.L.tags.generate(a, settings) || [];
                    var seen = Object.create(null);
                    var merged = [];
                    var all = (a.tags || []).concat(gen);
                    for (var t = 0; t < all.length; t++) {
                      var tag = String(all[t]).toLowerCase().trim();
                      if (tag && !seen[tag]) { seen[tag] = true; merged.push(tag); }
                    }
                    a.tags = merged;
                  } catch (e) { /* keep defaults */ }
                }
                if (settings.autoLocation && !a.location && window.L.tags) {
                  try {
                    a.location = window.L.tags.detectLocation(a, settings);
                  } catch (e) { /* stays null */ }
                }
              }
              return window.L.store.addArticles(articles);
            })
            .then(function (res) {
              if (res) {
                totals.added += res.added || 0;
                totals.dupes += res.dupes || 0;
                logInfo((source.name || source.url) + ': ' + (res.added || 0) + ' new, ' + (res.dupes || 0) + ' duplicates');
              }
            })
            .catch(function (err) {
              var msg = (source.name || source.url) + ': ' + (err && err.message ? err.message : String(err));
              totals.errors.push(msg);
              logError('Source failed — ' + msg, { source: source.url, type: source.type || 'rss', error: err });
              progress(L.t('fetcher.status_error', { message: msg }));
            });
        });
      });
      return sourceChain;
    });

    return chain.then(function () {
      if (totals.errors.length) {
        logError('fetchAll finished with ' + totals.errors.length + '/' + enabled.length + ' sources failing', totals.errors);
      }
      progress(totals.errors.length
        ? L.t('fetcher.status_done_errors', { added: totals.added, dupes: totals.dupes, errors: totals.errors.length })
        : L.t('fetcher.status_done', { added: totals.added, dupes: totals.dupes }));
      logInfo('Fetch run done: ' + totals.added + ' new, ' + totals.dupes + ' duplicates, ' + totals.errors.length + ' error(s)');
      if (window.L.bus) window.L.bus.emit('articles-changed');
      return totals;
    });
  }

  window.L.fetcher = {
    proxyFetch: proxyFetch,
    fetchSource: fetchSource,
    fetchAll: fetchAll,
    discoverCategories: discoverCategories,
    extractCategories: extractCategories,
    applyCategoryFilter: applyCategoryFilter,
    applyFilters: applyFilters,
    extractBody: extractBody,
    extractDescription: extractDescription,
    extractImageMeta: extractImageMeta,
    extractPublishedAt: extractPublishedAt,
    extractArticlesAuto: extractArticlesAuto,
    sourceSiteUrl: sourceSiteUrl,
    sourceBaseUrl: sourceBaseUrl,
    canScrape: canScrape
  };
})();
