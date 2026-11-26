/* Lector — importer.js
 * L.importer: archive export + multi-format import (lector archive,
 * potrero snapshots, generic article arrays; .db rejected with guidance).
 * Plain JS, no modules. Attaches to window.L.
 */
(function () {
  'use strict';
  window.L = window.L || {};

  function util() { return window.L.util; }

  function slug(s) {
    var out = String(s || '').toLowerCase();
    if (out.normalize) out = out.normalize('NFD').replace(/[̀-ͯ]/g, '');
    return out.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  }

  function toIso(v) {
    if (!v) return null;
    var d = new Date(v);
    if (isNaN(d.getTime())) return null;
    return d.toISOString();
  }

  // Potrero generated_at format: "2026-07-14 01:44:38"
  function parseGeneratedAt(s) {
    if (!s) return null;
    var m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2})[:-](\d{2})[:-](\d{2})/);
    if (m) {
      var d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
      if (!isNaN(d.getTime())) return d.toISOString();
    }
    return toIso(s);
  }

  function stripHtmlSafe(s) {
    if (!s) return '';
    var u = util();
    if (u && typeof u.stripHtml === 'function') return u.stripHtml(String(s));
    return String(s).replace(/<[^>]*>/g, ' ').trim();
  }

  // Normalize a raw mapped record into the full native article shape.
  function normalizeArticle(raw, settings) {
    var u = util();
    var link = raw.link || '';
    var a = {
      id: raw.id || u.hashStr(u.normUrl(link)),
      sourceId: raw.sourceId || 'import',
      sourceName: raw.sourceName || 'Imported',
      title: raw.title || '',
      link: link,
      summary: stripHtmlSafe(raw.summary || ''),
      content: typeof raw.content === 'string' ? stripHtmlSafe(raw.content) : '',
      image: raw.image || '',
      published: raw.published || null,
      fetchedAt: raw.fetchedAt || new Date().toISOString(),
      tags: [],
      location: raw.location || null,
      read: raw.read === true,
      readAt: raw.readAt || null
    };
    if (raw.videoId !== undefined) a.videoId = raw.videoId;
    if (raw.transcript !== undefined) a.transcript = raw.transcript;

    // Tags: keep provided, lowercase, unique.
    var seen = Object.create(null);
    var provided = Array.isArray(raw.tags) ? raw.tags : [];
    for (var i = 0; i < provided.length; i++) {
      var t = String(provided[i]).toLowerCase().trim();
      if (t && !seen[t]) { seen[t] = true; a.tags.push(t); }
    }

    // Enrich if missing and toggles on.
    try {
      if (!a.tags.length && settings.autoTags && window.L.tags) {
        var gen = window.L.tags.generate(a, settings) || [];
        for (var g = 0; g < gen.length; g++) {
          var gt = String(gen[g]).toLowerCase().trim();
          if (gt && !seen[gt]) { seen[gt] = true; a.tags.push(gt); }
        }
      }
    } catch (e) { /* best effort */ }
    try {
      if (!a.location && settings.autoLocation && window.L.tags) {
        a.location = window.L.tags.detectLocation(a, settings);
      }
    } catch (e) { /* best effort */ }
    return a;
  }

  // ---------------------------------------------------------------
  // Format detection + mapping
  // ---------------------------------------------------------------
  function isPotreroSnapshot(data) {
    return data && typeof data === 'object' && !Array.isArray(data) &&
      typeof data.generated_at !== 'undefined' && Array.isArray(data.results);
  }

  function isLectorArchive(data) {
    return data && typeof data === 'object' && !Array.isArray(data) &&
      data.format === 'lector-archive' && Array.isArray(data.articles);
  }

  function isGenericArray(data) {
    if (!Array.isArray(data) || !data.length) return false;
    var probe = data[0];
    return probe && typeof probe === 'object' &&
      typeof probe.title !== 'undefined' &&
      (typeof probe.url !== 'undefined' || typeof probe.link !== 'undefined');
  }

  function mapPotrero(data, settings) {
    var articles = [];
    var fallbackDate = parseGeneratedAt(data.generated_at);
    var results = data.results || [];
    for (var r = 0; r < results.length; r++) {
      var src = results[r];
      if (!src || !Array.isArray(src.articles)) continue;
      var sourceName = src.name || 'Potrero';
      var sourceId = 'potrero:' + slug(sourceName);
      for (var i = 0; i < src.articles.length; i++) {
        var p = src.articles[i];
        if (!p || !p.url || !p.title) continue;
        articles.push(normalizeArticle({
          title: p.title,
          link: p.url,
          summary: p.description || '',
          content: '',
          image: p.image || '',
          published: toIso(p.published_at) || fallbackDate,
          sourceName: sourceName,
          sourceId: sourceId
        }, settings));
      }
    }
    return articles;
  }

  function mapLectorArchive(data, settings) {
    var u = util();
    var articles = [];
    for (var i = 0; i < data.articles.length; i++) {
      var a = data.articles[i];
      if (!a || !a.title || !a.link) continue;
      if (!a.id) a.id = u.hashStr(u.normUrl(a.link));
      articles.push(normalizeArticle(a, settings));
    }
    return articles;
  }

  function mapGeneric(arr, settings) {
    var articles = [];
    for (var i = 0; i < arr.length; i++) {
      var r = arr[i];
      if (!r || typeof r !== 'object') continue;
      var link = r.url || r.link || '';
      var title = r.title || '';
      if (!link || !title) continue;
      var sourceName = r.source_name || r.sourceName || r.source || 'Imported';
      articles.push(normalizeArticle({
        title: title,
        link: link,
        summary: r.description || r.summary || '',
        content: r.body || r.content || '',
        image: r.image || r.thumbnail || '',
        published: toIso(r.published_at || r.published || r.date || r.pubDate),
        tags: Array.isArray(r.tags) ? r.tags : [],
        location: r.location || null,
        sourceName: sourceName,
        sourceId: r.sourceId || 'import:' + slug(sourceName),
        fetchedAt: toIso(r.fetched_at || r.fetchedAt) || undefined,
        read: r.read === true,
        readAt: r.readAt || null
      }, settings));
    }
    return articles;
  }

  // ---------------------------------------------------------------
  // exportArchive()
  // ---------------------------------------------------------------
  function exportArchive() {
    var u = util();
    var settings = window.L.settings ? window.L.settings.get() : {};
    return window.L.store.allArticles().then(function (articles) {
      var payload = {
        format: 'lector-archive',
        version: 1,
        exportedAt: new Date().toISOString(),
        settings: settings,
        articles: articles
      };
      var name = 'lector-archive-' + new Date().toISOString().slice(0, 10) + '.json';
      u.download(name, JSON.stringify(payload, null, 2), 'application/json');
      u.toast(window.L.t('importer.export_success', { n: articles.length }));
      return payload;
    });
  }

  // ---------------------------------------------------------------
  // importFiles(FileList) -> Promise<{added, dupes, errors[]}>
  // ---------------------------------------------------------------
  function importOne(file, settings) {
    var name = (file && file.name ? file.name : '').toLowerCase();
    if (/\.(db|sqlite|sqlite3)$/.test(name)) {
      return Promise.resolve({ articles: null, error: window.L.t('importer.sqlite_db_error', { filename: file.name }) });
    }
    return file.text().then(function (txt) {
      var data;
      try {
        data = JSON.parse(txt);
      } catch (e) {
        // Try JSONL: one JSON object per line.
        var lines = txt.split(/\r?\n/).filter(function (l) { return l.trim(); });
        var objs = [];
        try {
          for (var i = 0; i < lines.length; i++) objs.push(JSON.parse(lines[i]));
        } catch (e2) {
          return { articles: null, error: window.L.t('importer.invalid_json', { filename: file.name }) };
        }
        data = objs;
      }
      if (isPotreroSnapshot(data)) return { articles: mapPotrero(data, settings) };
      if (isLectorArchive(data)) return { articles: mapLectorArchive(data, settings) };
      if (isGenericArray(data)) return { articles: mapGeneric(data, settings) };
      if (Array.isArray(data) && !data.length) return { articles: [] };
      return { articles: null, error: window.L.t('importer.unrecognized_format', { filename: file.name }) };
    }).catch(function (err) {
      return { articles: null, error: window.L.t('importer.read_error', { filename: file.name, message: (err && err.message ? err.message : String(err)) }) };
    });
  }

  function importFiles(fileList) {
    var u = util();
    var settings = window.L.settings ? window.L.settings.get() : {};
    var files = Array.prototype.slice.call(fileList || []);
    var totals = { added: 0, dupes: 0, errors: [] };
    if (!files.length) {
      u.toast(window.L.t('importer.no_files_selected'));
      return Promise.resolve(totals);
    }
    var chain = Promise.resolve();
    files.forEach(function (file) {
      chain = chain.then(function () {
        return importOne(file, settings).then(function (res) {
          if (res.error) {
            totals.errors.push(res.error);
            return;
          }
          if (!res.articles || !res.articles.length) return;
          return window.L.store.addArticles(res.articles).then(function (r) {
            if (r) {
              totals.added += r.added || 0;
              totals.dupes += r.dupes || 0;
            }
          });
        });
      });
    });
    return chain.then(function () {
      if (totals.added > 0 && window.L.bus) window.L.bus.emit('articles-changed');
      var msg = window.L.t('importer.import_summary', { added: totals.added, dupes: totals.dupes });
      if (totals.errors.length) {
        msg += ' ' + window.L.t(totals.errors.length > 1 ? 'importer.error_summary_many' : 'importer.error_summary_one',
          { n: totals.errors.length, first: totals.errors[0] });
      }
      u.toast(msg);
      return totals;
    });
  }

  window.L.importer = {
    exportArchive: exportArchive,
    importFiles: importFiles
  };
})();
