/* Lector — store.js : IndexedDB persistence layer.
   DB 'lector' v1: store 'articles' (keyPath 'id', index 'titleHash'),
   store 'events' (autoIncrement). All methods async (Promises). */
window.L = window.L || {};

(function () {
  'use strict';

  var DB_NAME = 'lector';
  var DB_VERSION = 1;
  var db = null;
  var initPromise = null;

  function titleHashOf(title) {
    return L.util.hashStr(String(title == null ? '' : title).toLowerCase().trim());
  }

  function openDb() {
    if (initPromise) return initPromise;
    initPromise = new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function (e) {
        var d = e.target.result;
        if (!d.objectStoreNames.contains('articles')) {
          var st = d.createObjectStore('articles', { keyPath: 'id' });
          st.createIndex('titleHash', 'titleHash', { unique: false });
        }
        if (!d.objectStoreNames.contains('events')) {
          d.createObjectStore('events', { autoIncrement: true });
        }
      };
      req.onsuccess = function () {
        db = req.result;
        db.onversionchange = function () { db.close(); db = null; initPromise = null; };
        resolve(db);
      };
      req.onerror = function () { initPromise = null; reject(req.error); };
      req.onblocked = function () { /* another tab holds an old version; onsuccess will fire later */ };
    });
    return initPromise;
  }

  function tx(storeName, mode) {
    return openDb().then(function (d) {
      var t = d.transaction(storeName, mode || 'readonly');
      return t.objectStore(storeName);
    });
  }

  function reqP(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  var store = {
    /** Open (or create) the database. Safe to call repeatedly. */
    init: function () { return openDb().then(function () { return true; }); },

    /**
     * Add articles, skipping duplicates by id OR by normalized-title hash.
     * Ensures each stored record carries titleHash. Returns {added, dupes}.
     */
    addArticles: function (arr) {
      arr = Array.isArray(arr) ? arr : [];
      if (!arr.length) return Promise.resolve({ added: 0, dupes: 0 });
      return openDb().then(function (d) {
        return new Promise(function (resolve, reject) {
          var t = d.transaction('articles', 'readwrite');
          var os = t.objectStore('articles');
          var idx = os.index('titleHash');
          var added = 0, dupes = 0;
          var seenIds = {}, seenTitleHashes = {}; // dedupe within the incoming batch too
          var pending = arr.length;
          var failed = false;

          t.onerror = function () { if (!failed) { failed = true; reject(t.error); } };
          t.onabort = function () { if (!failed) { failed = true; reject(t.error || new Error('transaction aborted')); } };
          t.oncomplete = function () { if (!failed) resolve({ added: added, dupes: dupes }); };

          function done() { pending--; }

          arr.forEach(function (a) {
            if (!a || !a.id) { dupes++; done(); return; }
            var th = a.titleHash || titleHashOf(a.title);
            if (seenIds[a.id] || (th && seenTitleHashes[th])) { dupes++; done(); return; }
            seenIds[a.id] = true;
            if (th) seenTitleHashes[th] = true;

            var getById = os.get(a.id);
            getById.onsuccess = function () {
              if (getById.result) { dupes++; done(); return; }
              var getByTitle = idx.get(th);
              getByTitle.onsuccess = function () {
                if (getByTitle.result) { dupes++; done(); return; }
                var rec = {};
                for (var k in a) if (Object.prototype.hasOwnProperty.call(a, k)) rec[k] = a[k];
                rec.titleHash = th;
                if (!Array.isArray(rec.tags)) rec.tags = rec.tags ? [].concat(rec.tags) : [];
                if (typeof rec.read !== 'boolean') rec.read = false;
                if (!('readAt' in rec)) rec.readAt = null;
                var put = os.put(rec);
                put.onsuccess = function () { added++; done(); };
              };
            };
          });
        });
      });
    },

    /** All articles, sorted by published desc (nulls last, fetchedAt as tiebreak). */
    allArticles: function () {
      return tx('articles').then(function (os) { return reqP(os.getAll()); }).then(function (all) {
        all = all || [];
        all.sort(function (a, b) {
          var ta = a.published ? Date.parse(a.published) : NaN;
          var tb = b.published ? Date.parse(b.published) : NaN;
          var va = isNaN(ta) ? -Infinity : ta;
          var vb = isNaN(tb) ? -Infinity : tb;
          if (vb !== va) return vb - va;
          var fa = a.fetchedAt ? Date.parse(a.fetchedAt) : 0;
          var fb = b.fetchedAt ? Date.parse(b.fetchedAt) : 0;
          return (fb || 0) - (fa || 0);
        });
        return all;
      });
    },

    getArticle: function (id) {
      return tx('articles').then(function (os) { return reqP(os.get(id)); });
    },

    updateArticle: function (a) {
      if (!a || !a.id) return Promise.reject(new Error('updateArticle: article with id required'));
      if (!a.titleHash) a.titleHash = titleHashOf(a.title);
      return tx('articles', 'readwrite').then(function (os) { return reqP(os.put(a)); }).then(function () { return a; });
    },

    deleteArticle: function (id) {
      return tx('articles', 'readwrite').then(function (os) { return reqP(os.delete(id)); }).then(function () { return true; });
    },

    deleteArticles: function (ids) {
      if (!ids || !ids.length) return Promise.resolve(0);
      return tx('articles', 'readwrite').then(function (os) {
        return Promise.all(ids.map(function (id) { return reqP(os.delete(id)); }));
      }).then(function () { return ids.length; });
    },

    clearArticles: function () {
      return tx('articles', 'readwrite').then(function (os) { return reqP(os.clear()); }).then(function () { return true; });
    },

    /** Append a metrics/read event. */
    addEvent: function (ev) {
      ev = ev || {};
      var rec = {
        type: ev.type || 'unknown',
        articleId: ev.articleId != null ? ev.articleId : null,
        sourceId: ev.sourceId != null ? ev.sourceId : null,
        tags: Array.isArray(ev.tags) ? ev.tags : [],
        location: ev.location != null ? ev.location : null,
        ts: ev.ts || new Date().toISOString()
      };
      return tx('events', 'readwrite').then(function (os) { return reqP(os.add(rec)); }).then(function () { return rec; });
    },

    allEvents: function () {
      return tx('events').then(function (os) { return reqP(os.getAll()); }).then(function (all) { return all || []; });
    },

    clearEvents: function () {
      return tx('events', 'readwrite').then(function (os) { return reqP(os.clear()); }).then(function () { return true; });
    },

    /** Clear all events + reset read status on all articles. */
    resetMetrics: function () {
      var self = this;
      return self.clearEvents().then(function () {
        return self.allArticles().then(function (articles) {
          return Promise.all(articles.map(function (a) {
            a.read = false;
            a.readAt = null;
            return self.updateArticle(a);
          }));
        });
      });
    },

    count: function () {
      return tx('articles').then(function (os) { return reqP(os.count()); });
    },

    /**
     * Pre-load all known article ids + titleHashes for O(1) dedup checks
     * during a refresh (mirrors potrero's known_hashes preload).
     */
    knownArticleKeys: function () {
      return tx('articles').then(function (os) { return reqP(os.getAll()); }).then(function (all) {
        var ids = Object.create(null), titleHashes = Object.create(null);
        (all || []).forEach(function (a) {
          if (a && a.id) ids[a.id] = true;
          if (a && a.titleHash) titleHashes[a.titleHash] = true;
        });
        return { ids: ids, titleHashes: titleHashes };
      });
    },

    titleHashOf: titleHashOf
  };

  L.store = store;
})();
