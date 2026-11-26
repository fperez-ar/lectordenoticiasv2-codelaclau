/* Lector — playback.js : read-aloud of the reader panel. Two interchangeable
   engines behind one state machine:
     browser — Web Speech API, free OS voices, nothing leaves the page (default)
     qwen    — a local Qwen3-TTS server (tts/), neural voice, audio fetched as
               WAV per sentence from http://127.0.0.1:8094
   Sentences come from the rendered `#reader-text` pane; the head button
   starts/stops, the floating miniplayer handles prev/pause/next and speed. */
window.L = window.L || {};

(function () {
  'use strict';

  var RATES = [0.5, 1, 2, 3];
  var LANGS = ['en', 'es', 'ru', 'ja'];
  var ENGINES = ['browser', 'qwen'];
  var QWEN_URL = 'http://127.0.0.1:8094';
  var QWEN_CACHE = 40;       // synthesized sentences kept as blob URLs
  var QWEN_LANGS = { en: 'English', es: 'Spanish', ru: 'Russian', ja: 'Japanese' };
  var MIN_FRAGMENT = 8;      // shorter trailing fragments merge into the previous sentence
  var SPEAK_DELAY = 30;      // Chromium drops an utterance queued right after cancel()
  var PAUSE_PROBE = 300;     // platforms whose pause() is a no-op: fall back to restart-at-sentence

  /* Abbreviations whose dot must not end a sentence (dot masked before split). */
  var ABBREV = [
    'dr', 'dra', 'sr', 'sra', 'srta', 'mr', 'mrs', 'ms', 'prof', 'lic', 'ing',
    'etc', 'vs', 'fig', 'figs', 'pág', 'pag', 'núm', 'num', 'art', 'cap',
    'av', 'ee', 'uu', 'st', 'jr', 'inc', 'ltd', 'co', 'dept', 'est', 'gov',
    'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
    'aprox', 'approx', 'tel', 'vol', 'ed', 'op', 'cf', 'al', 'ej'
  ];
  var ABBREV_RE = new RegExp('\\b(' + ABBREV.join('|') + ')\\.', 'gi');
  var MASK = '\u0001';

  var synth = (typeof window !== 'undefined' && window.speechSynthesis) || null;

  var queue = [];            // [{ node, start, end, text }]
  var idx = 0;
  var status = 'idle';       // idle | playing | paused
  var voices = [];
  var lang = null;           // resolved language of the current queue
  var currentUtter = null;
  var seq = 0;               // invalidates pending timers / late events
  var needsRestart = false;  // pause fallback path
  var paneVisible = true;
  var sentenceMark = null;
  var pauseProbe = null;
  var boundArticleId = null;
  var queueSig = '';         // sentence fingerprint: identical text keeps audio running
  var appliedRate = null;    // rate of the utterance in flight
  var loggedOnce = false;
  var mini = null;
  var ui = {};

  /* local TTS server (engine 'qwen') */
  var qwen = {
    status: 'unknown',       // unknown | loading | ok | down
    model: '', device: '', sampleRate: 0,
    speakers: [], languages: [], supportsInstruct: false,
    error: '', toasted: false
  };
  var audioEl = null;
  var audioCtrl = [];        // in-flight synthesis requests of the current playback
  var audioCache = new Map();    // cache key -> blob URL (LRU)
  var audioInflight = new Map(); // cache key -> Promise<blob URL>

  function cfg() {
    var p = (L.settings && L.settings.get && L.settings.get().playback) || {};
    return {
      lang: p.lang || 'auto',
      voiceURI: p.voiceURI || '',
      rate: clampRate(p.rate),
      readTitle: p.readTitle !== false,
      highlight: p.highlight !== false,
      engine: ENGINES.indexOf(p.engine) >= 0 ? p.engine : 'browser',
      qwenUrl: String(p.qwenUrl || QWEN_URL).replace(/\/+$/, ''),
      qwenSpeaker: p.qwenSpeaker || '',
      qwenInstruct: p.qwenInstruct || ''
    };
  }

  function useServer() {
    return cfg().engine === 'qwen';
  }

  function clampRate(r) {
    var n = parseFloat(r);
    if (isNaN(n)) return 1;
    var best = RATES[0], bestDiff = Math.abs(n - RATES[0]);
    for (var i = 1; i < RATES.length; i++) {
      var d = Math.abs(n - RATES[i]);
      if (d < bestDiff) { best = RATES[i]; bestDiff = d; }
    }
    return best;
  }

  /* ---------------- sentence segmentation (offset preserving) ---------------- */

  function maskDots(text) {
    var t = text;
    t = t.replace(/(\d)\.(\d)/g, '$1' + MASK + '$2');            // decimals
    t = t.replace(/\b(?:[A-ZÁÉÍÓÚÜÑ]\.){2,}/g, function (m) {     // acronyms "U.S.", "E.E.U.U."
      return m.split('.').join(MASK);
    });
    t = t.replace(/\b([A-Za-zÁÉÍÓÚÜÑáéíóúüñ])\.(?=\s|$)/g, '$1' + MASK); // initials "J. R."
    t = t.replace(ABBREV_RE, '$1' + MASK);
    return t;
  }

  function unmask(text) {
    return text.split(MASK).join('.');
  }

  /** Split raw text into [{start, end, text}] with offsets into `raw`. */
  function splitRanges(raw) {
    var src = String(raw == null ? '' : raw);
    if (!src.trim()) return [];
    var masked = maskDots(src);
    var re = /[^.!?\u2026\n]+[.!?\u2026]+["'\u201d\u2019)\]]*|[^.!?\u2026\n]+(?=\n|$)/g;
    var out = [];
    var m;
    while ((m = re.exec(masked))) {
      if (!m[0].length) { re.lastIndex++; continue; }
      var s = m.index, e = m.index + m[0].length;
      while (s < e && /\s/.test(masked.charAt(s))) s++;
      while (e > s && /\s/.test(masked.charAt(e - 1))) e--;
      if (e > s) out.push({ start: s, end: e, text: unmask(src.slice(s, e)) });
    }
    if (!out.length) {
      var t = src.trim();
      if (t) out.push({ start: src.indexOf(t), end: src.indexOf(t) + t.length, text: t });
    }
    var merged = [];
    for (var i = 0; i < out.length; i++) {
      var seg = out[i];
      var prev = merged[merged.length - 1];
      /* a short leftover with no terminal punctuation is a fragment, not a
         sentence (initials, "Inc", stray words) — glue it to the previous */
      var isFragment = seg.text.length < MIN_FRAGMENT && !/[.!?\u2026]["'\u201d\u2019)\]]*$/.test(seg.text);
      if (prev && isFragment) {
        prev.end = seg.end;
        prev.text = unmask(src.slice(prev.start, prev.end)).trim();
      } else {
        merged.push(seg);
      }
    }
    return merged;
  }

  function splitSentences(text) {
    return splitRanges(text).map(function (s) { return s.text; });
  }

  /* ---------------- language detection ---------------- */

  function detectLang(text) {
    var t = String(text == null ? '' : text);
    if (!t.trim()) return null;
    var letters = (t.match(/[A-Za-z\u00C0-\u024F\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF]/g) || []).length;
    if (!letters) return null;
    var kana = (t.match(/[\u3040-\u30FF]/g) || []).length;
    var han = (t.match(/[\u4E00-\u9FFF]/g) || []).length;
    var cyr = (t.match(/[\u0400-\u04FF]/g) || []).length;
    if (kana * 20 >= letters || han * 3 >= letters) return 'ja';
    if (cyr * 3 >= letters) return 'ru';

    var words = t.toLowerCase().match(/[a-z\u00E0-\u00F6\u00F8-\u00FF']+/g) || [];
    if (words.length < 4) return null;
    var lists = (L.tags && L.tags._stoplists) || { es: [], en: [] };
    function score(list) {
      var set = Object.create(null);
      for (var i = 0; i < list.length; i++) set[list[i]] = true;
      var hits = 0;
      for (var j = 0; j < words.length; j++) if (set[words[j]] === true) hits++;
      return hits;
    }
    var es = score(lists.es || []);
    var en = score(lists.en || []);
    if (es === en) return null;
    if (Math.max(es, en) / words.length < 0.06) return null;
    return es > en ? 'es' : 'en';
  }

  /* ---------------- queue ---------------- */

  function buildQueue(pane, opts) {
    var o = opts || {};
    var items = [];
    if (!pane || !pane.querySelectorAll) return items;
    var titleEl = o.readTitle === false ? null : pane.querySelector('.reader-title');
    if (titleEl) {
      var title = (titleEl.textContent || '').replace(/\s+/g, ' ').trim();
      if (title) items.push({ node: titleEl, start: 0, end: (titleEl.textContent || '').length, text: title });
    }
    var ps = pane.querySelectorAll('p[data-hl-section]');
    for (var i = 0; i < ps.length; i++) {
      var p = ps[i];
      var raw = p.textContent || '';
      var ranges = splitRanges(raw);
      for (var j = 0; j < ranges.length; j++) {
        items.push({ node: p, start: ranges[j].start, end: ranges[j].end, text: ranges[j].text });
      }
    }
    return items;
  }

  /* ---------------- voice resolution ---------------- */

  function resolveVoice(wantLang, list, voiceURI) {
    list = list || [];
    if (voiceURI) {
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].voiceURI === voiceURI) return list[i];
      }
    }
    if (!wantLang) return null;
    var prefix = String(wantLang).toLowerCase();
    for (var j = 0; j < list.length; j++) {
      var vl = String((list[j] && list[j].lang) || '').toLowerCase();
      if (vl.indexOf(prefix) === 0) return list[j];
    }
    return null;
  }

  /* ---------------- speaking ---------------- */

  /* ---------------- Qwen3-TTS local server (engine 'qwen') ---------------- */

  /** Map an article language code to a Qwen3-TTS language name. */
  function qwenLangName(l) {
    return QWEN_LANGS[l] || 'English';
  }

  function fetchImpl() {
    if (typeof window !== 'undefined' && typeof window.fetch === 'function') return window.fetch;
    if (typeof fetch === 'function') return fetch;
    return null;
  }

  function urlApi() {
    if (typeof window !== 'undefined' && window.URL) return window.URL;
    if (typeof URL !== 'undefined') return URL;
    return null;
  }

  function newAbort() {
    if (typeof AbortController === 'function') return new AbortController();
    if (typeof window !== 'undefined' && typeof window.AbortController === 'function') {
      return new window.AbortController();
    }
    return null;
  }

  function ensureAudio() {
    if (audioEl) return audioEl;
    if (typeof window !== 'undefined' && typeof window.Audio === 'function') {
      audioEl = new window.Audio();
      audioEl.preload = 'auto';
      return audioEl;
    }
    if (typeof document !== 'undefined' && document.createElement) {
      audioEl = document.createElement('audio');
      return audioEl;
    }
    return null;
  }

  /** Probe the local server; `cb(status)` runs after the state settles. */
  function refreshServer(cb) {
    var fetch = fetchImpl();
    var done = function () { render(); if (cb) cb(qwen.status); };
    if (!fetch) {
      qwen.status = 'down';
      qwen.error = 'fetch unavailable';
      done();
      return;
    }
    if (qwen.status !== 'ok') qwen.status = 'loading';
    render();
    var res;
    try {
      res = fetch(cfg().qwenUrl + '/health', { cache: 'no-store' });
    } catch (e) {
      qwen.status = 'down';
      qwen.error = (e && e.message) || 'request failed';
      done();
      return;
    }
    Promise.resolve(res).then(function (r) {
      return r.json().then(function (j) { return { ok: r.ok, body: j || {} }; });
    }).then(function (out) {
      var j = out.body;
      if (out.ok && j.ok) {
        qwen.status = 'ok';
        qwen.error = '';
        qwen.model = j.model || '';
        qwen.device = j.device || '';
        qwen.sampleRate = j.sample_rate || 0;
        qwen.speakers = j.speakers || [];
        qwen.languages = j.languages || [];
        qwen.supportsInstruct = !!j.supports_instruct;
      } else {
        qwen.status = j.loading ? 'loading' : 'down';
        qwen.error = j.error || (j.loading ? 'model is loading' : 'server is not ready');
      }
      done();
    }, function (e) {
      qwen.status = 'down';
      qwen.error = (e && e.message) || 'server unreachable';
      done();
    });
  }

  function stopAudio() {
    for (var i = 0; i < audioCtrl.length; i++) {
      try { audioCtrl[i].abort(); } catch (e) {  }
    }
    audioCtrl = [];
    if (!audioEl) return;
    try { audioEl.pause(); } catch (e) {  }
    audioEl.onended = null;
    audioEl.onerror = null;
    audioEl.removeAttribute('src');
  }

  function trimCache() {
    var api = urlApi();
    while (audioCache.size > QWEN_CACHE) {
      var first = audioCache.keys().next().value;
      var url = audioCache.get(first);
      audioCache.delete(first);
      if (api && api.revokeObjectURL && url) {
        try { api.revokeObjectURL(url); } catch (e) {  }
      }
    }
  }

  function cacheKey(text) {
    var c = cfg();
    return [c.qwenUrl, c.qwenSpeaker, qwenLangName(lang), c.qwenInstruct, text].join('\u0001');
  }

  /** Resolve a sentence to a playable blob URL (cache -> in-flight -> POST).
   * `track` keeps the request abortable: only the sentence we are waiting on is
   * cancelled by stop()/next, because a cancelled synthesis is wasted work for
   * the server (and shows up there as a broken pipe). Prefetches run to
   * completion and just warm the cache. */
  function audioFor(text, track) {
    var key = cacheKey(text);
    if (audioCache.has(key)) {
      var hit = audioCache.get(key);
      audioCache.delete(key);
      audioCache.set(key, hit);
      return Promise.resolve(hit);
    }
    if (audioInflight.has(key)) return audioInflight.get(key);

    var fetch = fetchImpl();
    var api = urlApi();
    if (!fetch) return Promise.reject(new Error('fetch unavailable'));
    if (!api || !api.createObjectURL) return Promise.reject(new Error('blob URLs unavailable'));

    var body = { text: text, language: qwenLangName(lang), speaker: cfg().qwenSpeaker };
    if (cfg().qwenInstruct && qwen.supportsInstruct) body.instruct = cfg().qwenInstruct;

    var ctrl = track ? newAbort() : null;
    if (ctrl) audioCtrl.push(ctrl);
    function untrack() {
      if (!ctrl) return;
      var at = audioCtrl.indexOf(ctrl);
      if (at >= 0) audioCtrl.splice(at, 1);
      ctrl = null;
    }
    var p = fetch(cfg().qwenUrl + '/synthesize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (r) {
      if (!r.ok) {
        return r.text().then(function (t) {
          var msg = String(t || '').slice(0, 200);
          try { msg = JSON.parse(t).error || msg; } catch (e) {  }
          throw new Error('TTS ' + r.status + ': ' + msg);
        });
      }
      return r.blob();
    }).then(function (blob) {
      untrack();
      var url = api.createObjectURL(blob);
      audioCache.set(key, url);
      trimCache();
      audioInflight.delete(key);
      return url;
    }, function (e) {
      untrack();
      audioInflight.delete(key);
      throw e;
    });
    audioInflight.set(key, p);
    return p;
  }

  function prefetch(j) {
    if (j < 0 || j >= queue.length) return;
    if (!useServer() || !fetchImpl()) return;
    audioFor(queue[j].text).then(function () {  }, function () {  });
  }

  function speakQwen(i) {
    if (i < 0) i = 0;
    if (i >= queue.length) { stop(); return; }
    idx = i;
    needsRestart = false;
    status = 'playing';
    render();
    highlightCurrent();
    var my = ++seq;
    stopAudio();
    var item = queue[idx];
    if (!item) return;
    audioFor(item.text, true).then(function (url) {
      if (my !== seq || status !== 'playing') return;
      var el = ensureAudio();
      if (!el) { qwenFail(my, new Error('no audio element')); return; }
      el.onended = function () {
        if (my !== seq || status !== 'playing') return;
        if (idx + 1 < queue.length) speakIdx(idx + 1);
        else {
          stop();
          idx = 0;
          render();
        }
      };
      el.onerror = function () { qwenFail(my, new Error('audio playback failed')); };
      el.src = url;
      el.playbackRate = cfg().rate;
      try { el.preservesPitch = true; } catch (e) {  }
      appliedRate = cfg().rate;
      var started = el.play && el.play();
      if (started && started.catch) started.catch(function (e) { qwenFail(my, e); });
      prefetch(idx + 1);
      prefetch(idx + 2);
    }, function (e) {
      qwenFail(my, e);
    });
  }

  function qwenFail(my, e) {
    if (my !== seq) return;
    if (e && e.name === 'AbortError') return;
    var msg = (e && e.message) || 'synthesis failed';
    if (L.log) L.log.add('warn', 'playback: qwen synthesis failed', msg);
    qwen.status = 'down';
    qwen.error = msg;
    if (!qwen.toasted && L.util && L.util.toast) {
      qwen.toasted = true;
      L.util.toast(L.t('playback.qwen_unreachable', { message: msg }));
    }
    stop();
  }

  function speakIdx(i) {
    if (useServer()) { speakQwen(i); return; }
    if (!synth || !queue.length) return;
    if (i < 0) i = 0;
    if (i >= queue.length) { stop(); return; }
    idx = i;
    needsRestart = false;
    status = 'playing';
    render();
    highlightCurrent();
    var my = ++seq;
    if (synth.cancel) synth.cancel();
    if (pauseProbe) { clearTimeout(pauseProbe); pauseProbe = null; }
    currentUtter = null;
    setTimeout(function () {
      if (my !== seq || status !== 'playing') return;
      var item = queue[idx];
      if (!item) return;
      var u = new SpeechSynthesisUtterance(item.text);
      var conf = cfg();
      var v = resolveVoice(lang, voices, conf.voiceURI);
      if (v) {
        u.voice = v;
        u.lang = v.lang || lang || '';
      } else if (lang) {
        u.lang = lang;
      }
      u.rate = conf.rate;
      appliedRate = conf.rate;
      u.pitch = 1;
      currentUtter = u;
      u.onend = function () {
        if (currentUtter !== u || status !== 'playing') return;
        currentUtter = null;
        if (idx + 1 < queue.length) speakIdx(idx + 1);
        else {                       // finished: reset so play starts over
          stop();
          idx = 0;
          render();
        }
      };
      u.onerror = function (ev) {
        if (currentUtter !== u) return;
        var err = (ev && ev.error) || 'error';
        if (err === 'interrupted' || err === 'canceled') return;
        currentUtter = null;
        if (L.log) L.log.add('warn', 'playback: speech error', err);
        stop();
      };
      try {
        synth.speak(u);
      } catch (e) {
        if (L.log) L.log.add('warn', 'playback: speak() failed', e && e.message);
        stop();
      }
    }, SPEAK_DELAY);
  }

  function play(fromIdx) {
    if (!queue.length) return;
    if (status === 'paused') { resume(); return; }
    var i = typeof fromIdx === 'number' ? fromIdx : idx;
    if (i < 0 || i >= queue.length) i = 0;
    speakIdx(i);
  }

  function pause() {
    if (status !== 'playing') return;
    if (useServer()) {
      status = 'paused';
      render();
      if (audioEl) { try { audioEl.pause(); } catch (e) {  } }
      return;
    }
    if (!synth) return;
    status = 'paused';
    render();
    if (synth.pause) synth.pause();
    pauseProbe = setTimeout(function () {
      pauseProbe = null;
      if (synth.paused) return;
      // platform ignored pause(): stop the utterance, restart it on resume
      needsRestart = true;
      seq++;
      currentUtter = null;
      if (synth.cancel) synth.cancel();
    }, PAUSE_PROBE);
  }

  function resume() {
    if (status !== 'paused') return;
    if (useServer()) {
      status = 'playing';
      render();
      if (audioEl) {
        var p = audioEl.play && audioEl.play();
        if (p && p.catch) p.catch(function () {  });
      } else speakQwen(idx);
      return;
    }
    if (!needsRestart && synth && synth.paused && synth.resume) {
      status = 'playing';
      render();
      synth.resume();
      return;
    }
    speakIdx(idx);
  }

  function stop() {
    seq++;
    if (pauseProbe) { clearTimeout(pauseProbe); pauseProbe = null; }
    currentUtter = null;
    stopAudio();
    if (synth && synth.cancel) {
      try { synth.cancel(); } catch (e) { /* nothing to cancel */ }
    }
    status = 'idle';
    needsRestart = false;
    highlightClear();
    render();
  }

  function next() {
    if (!queue.length) return;
    if (status === 'idle') { speakIdx(Math.min(idx, queue.length - 1)); return; }
    if (idx + 1 < queue.length) speakIdx(idx + 1);
    else stop();
  }

  function prev() {
    if (!queue.length) return;
    speakIdx(Math.max(0, idx - 1));
  }

  function toggle() {
    if (status === 'playing') pause();
    else if (status === 'paused') resume();
    else play(idx);
  }

  function setRate(r) {
    var v = clampRate(r);
    if (L.settings && L.settings.save) L.settings.save({ playback: { rate: v } });
    if (ui.rate) ui.rate.value = String(v);
    if (status !== 'playing') { render(); return; }
    if (useServer()) {
      /* a loaded WAV can be resampled in place: no refetch, no restart */
      if (audioEl) { try { audioEl.playbackRate = v; } catch (e) {  } }
      appliedRate = v;
      render();
      return;
    }
    speakIdx(idx);
  }

  /* ---------------- reading highlight ---------------- */

  function highlightClear() {
    if (sentenceMark && sentenceMark.parentNode) {
      var parent = sentenceMark.parentNode;
      while (sentenceMark.firstChild) parent.insertBefore(sentenceMark.firstChild, sentenceMark);
      parent.removeChild(sentenceMark);
      if (parent.normalize) parent.normalize();
    }
    sentenceMark = null;
    if (typeof document === 'undefined' || !document.querySelectorAll) return;
    var marked = document.querySelectorAll('#reader-text .reader-speaking');
    for (var i = 0; i < marked.length; i++) marked[i].classList.remove('reader-speaking');
  }

  function highlightCurrent() {
    highlightClear();
    var item = queue[idx];
    if (!item || !item.node) return;
    var conf = cfg();
    var para = item.node;
    var p = para.closest && para.closest('p[data-hl-section]');
    if (!conf.highlight) {
      if (p) scrollIntoViewIfNeeded(p);
      return;
    }
    if (p && p.classList) p.classList.add('reader-speaking');
    if (typeof document === 'undefined' || !document.createRange || !L.util) return;
    var root = para;
    if (!root || !root.nodeType) return;
    var total = (root.textContent || '').length;
    var start = Math.max(0, Math.min(item.start, total));
    var end = Math.max(start, Math.min(item.end, total));
    if (end <= start) return;
    try {
      var s = L.util.charOffset(root, start);
      var e = L.util.charOffset(root, end);
      var range = document.createRange();
      range.setStart(s.node, s.offset);
      range.setEnd(e.node, e.offset);
      var mark = document.createElement('mark');
      mark.className = 'reader-sentence';
      mark.appendChild(range.extractContents());
      range.insertNode(mark);
      sentenceMark = mark;
      scrollIntoViewIfNeeded(mark);
    } catch (err) {
      if (L.log) L.log.add('warn', 'playback: cannot mark sentence', err && err.message);
    }
  }

  function scrollIntoViewIfNeeded(el) {
    if (!el || !el.getBoundingClientRect || !el.scrollIntoView) return;
    var pane = document.getElementById('reader-text');
    if (!pane) return;
    var pr = pane.getBoundingClientRect();
    var mr = el.getBoundingClientRect();
    if (mr.top < pr.top + 8 || mr.bottom > pr.bottom - 16) {
      try { el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) { el.scrollIntoView(); }
    }
  }

  /* ---------------- queue binding ---------------- */

  function bind(pane, article) {
    if (useServer() && qwen.status === 'unknown') refreshServer();
    var fresh = buildQueue(pane, { readTitle: cfg().readTitle });
    var sig = fresh.map(function (it) { return it.text; }).join('\u0000');
    var sameArticle = !!(article && boundArticleId && article.id === boundArticleId);
    var conf = cfg();
    var forced = conf.lang && conf.lang !== 'auto' ? conf.lang : null;
    var detected = forced || detectLang(fresh.map(function (it) { return it.text; }).join(' '));
    var nextLang = detected || voiceLangFallback();

    /* a settings change re-renders the pane with the same text: swap the
       nodes but keep speaking (rate / voice / highlight changes land live) */
    if (sameArticle && sig && sig === queueSig) {
      queue = fresh;
      lang = nextLang;
      idx = Math.min(idx, queue.length - 1);
      if (status === 'playing') {
        if (conf.rate !== appliedRate) speakIdx(idx);   // speed changed in Settings
        else highlightCurrent();
      }
      render();
      return;
    }

    stop();
    var prevIdx = idx;
    boundArticleId = article ? article.id : null;
    queue = fresh;
    queueSig = sig;
    lang = nextLang;
    idx = sameArticle ? Math.max(0, Math.min(prevIdx, queue.length - 1)) : 0;
    render();
  }

  function voiceLangFallback() {
    if (useServer()) return 'en';
    var v = resolveVoice(null, voices, cfg().voiceURI) || voices[0];
    var l = v && v.lang ? String(v.lang).toLowerCase().slice(0, 2) : '';
    return LANGS.indexOf(l) >= 0 ? l : null;
  }

  /* ---------------- UI ---------------- */

  function state() {
    var v = resolveVoice(lang, voices, cfg().voiceURI);
    var server = useServer();
    return {
      status: status,
      idx: idx,
      total: queue.length,
      lang: lang,
      rate: cfg().rate,
      engine: server ? 'qwen' : 'browser',
      hasVoice: server ? !!qwen.speakers.length : !!v,
      voiceName: server ? (cfg().qwenSpeaker || qwen.speakers[0] || null) : (v ? v.name : null),
      supported: server ? true : !!synth,
      serverStatus: qwen.status,
      serverError: qwen.error,
      serverModel: qwen.model,
      serverDevice: qwen.device,
      speakers: qwen.speakers.slice(),
      supportsInstruct: qwen.supportsInstruct
    };
  }

  function refreshVoices() {
    if (!synth || !synth.getVoices) return;
    var list = synth.getVoices();
    if (!list || !list.length) return;
    voices = list;
    render();
  }

  function btn(attrs, label) {
    return L.util.el('button', attrs, label);
  }

  function buildMini() {
    var panel = document.getElementById('reader');
    if (!panel) return;
    mini = L.util.el('div', {
      id: 'reader-mini', class: 'hidden',
      role: 'group', 'aria-label': L.t('playback.group_label')
    });
    ui.prev = btn({ class: 'mini-btn', type: 'button', title: L.t('playback.mini_prev_title'), 'aria-label': L.t('playback.mini_prev_title'), onclick: prev }, '\u23ee');
    ui.toggle = btn({ class: 'mini-btn mini-toggle', type: 'button', onclick: toggle }, '\u25b6');
    ui.next = btn({ class: 'mini-btn', type: 'button', title: L.t('playback.mini_next_title'), 'aria-label': L.t('playback.mini_next_title'), onclick: next }, '\u23ed');
    ui.rate = L.util.el('select', {
      class: 'mini-rate', id: 'mini-rate', title: L.t('playback.mini_rate_title'),
      'aria-label': L.t('playback.mini_rate_title'),
      onchange: function (e) { setRate(e.target.value); }
    }, RATES.map(function (r) {
      return L.util.el('option', { value: String(r) }, r + '\u00d7');
    }));
    ui.count = L.util.el('span', { class: 'mini-count' }, '');
    mini.appendChild(ui.prev);
    mini.appendChild(ui.toggle);
    mini.appendChild(ui.next);
    mini.appendChild(ui.rate);
    mini.appendChild(ui.count);
    panel.appendChild(mini);
  }

  function headButton() {
    return document.getElementById('reader-play');
  }

  function render() {
    if (typeof document === 'undefined') return;
    var head = headButton();
    var total = queue.length;
    var conf = cfg();
    var server = useServer();
    var empty = server ? !total : (!synth || !total);
    if (head) {
      head.disabled = empty;
      head.classList.toggle('playing', status === 'playing');
      head.textContent = status === 'playing' ? '\u23f8' : (status === 'paused' ? '\u25b6' : '\u25b6');
      var title = empty ? L.t('playback.head_disabled_title')
        : (status === 'playing' ? L.t('playback.head_stop_title') : L.t('playback.head_play_title'));
      head.setAttribute('title', title);
      head.setAttribute('aria-label', title);
    }
    if (!mini) return;
    mini.classList.toggle('hidden', !paneVisible || !total);
    if (ui.toggle) {
      ui.toggle.textContent = status === 'playing' ? '\u23f8' : '\u25b6';
      var tt = status === 'playing' ? L.t('playback.mini_pause_title') : L.t('playback.mini_resume_title');
      ui.toggle.title = tt;
      ui.toggle.setAttribute('aria-label', tt);
    }
    if (ui.rate) ui.rate.value = String(conf.rate);
    if (ui.count) {
      var i = total ? idx + 1 : 0;
      ui.count.textContent = L.t('playback.mini_progress', { i: i, n: total });
      ui.count.setAttribute('aria-label', L.t('playback.mini_progress_aria', { i: i, n: total }));
    }
    var textPane = document.getElementById('reader-text');
    if (textPane) textPane.classList.toggle('reading', status !== 'idle');
    if (server) {
      if (!mini) return;
      var offline = qwen.status === 'down';
      mini.classList.toggle('no-voice', offline);
      mini.setAttribute('title', offline ? L.t('playback.qwen_offline_hint') : '');
      return;
    }
    var v = resolveVoice(lang, voices, conf.voiceURI);
    if (mini) mini.classList.toggle('no-voice', !v && LANGS.indexOf(lang) >= 0);
    if (mini) {
      mini.setAttribute('title', v || !lang ? '' : L.t('playback.no_voice_for_lang', { lang: lang }));
    }
  }

  function setPaneVisible(v) {
    paneVisible = !!v;
    render();
  }

  /* ---------------- init ---------------- */

  function init() {
    if (typeof document === 'undefined') return;
    buildMini();
    if (!synth) {
      if (!loggedOnce && L.log) {
        loggedOnce = true;
        L.log.add('info', 'playback: speechSynthesis unavailable in this browser');
      }
    } else {
      refreshVoices();
      if (synth.addEventListener) synth.addEventListener('voiceschanged', refreshVoices);
      else synth.onvoiceschanged = refreshVoices;
      [0, 250, 1000].forEach(function (t) { setTimeout(refreshVoices, t); });
    }
    if (useServer()) refreshServer();
    render();
  }

  L.playback = {
    init: init,
    bind: bind,
    setPaneVisible: setPaneVisible,
    toggle: toggle,
    play: play,
    pause: pause,
    resume: resume,
    stop: stop,
    next: next,
    prev: prev,
    setRate: setRate,
    state: state,
    detectLang: detectLang,
    splitSentences: splitSentences,
    refreshServer: refreshServer,
    _internals: function () {
      return {
        splitSentences: splitSentences,
        splitRanges: splitRanges,
        detectLang: detectLang,
        buildQueue: buildQueue,
        resolveVoice: resolveVoice,
        clampRate: clampRate,
        qwenLangName: qwenLangName
      };
    }
  };
})();
