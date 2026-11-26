#!/usr/bin/env node
/* Lector — playback.test.js
 * Stdlib-only checks for js/playback.js (read-aloud) loaded in a vm sandbox:
 *   1. sentence segmentation: abbreviations, decimals, Spanish ¿¡, newlines
 *   2. language detection: ES/EN stopwords, Cyrillic, kana, ambiguous
 *   3. queue building from a fake reader pane (title + paragraphs, order)
 *   4. voice resolution by language prefix / voiceURI, clampRate snapping
 *   5. utterance state machine: onend advances, late onend ignored,
 *      next/prev clamp, stop() resets, rate change re-speaks current sentence
 *   6. qwen engine: request shaping, blob playback, prefetch, cache reuse,
 *      in-place rate change, server-down recovery and /health probing
 *
 * Run: node tests/playback.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const PLAYBACK = path.join(ROOT, 'js', 'playback.js');
const TAGS = path.join(ROOT, 'js', 'tags.js');

let failures = 0;
function ok(msg) { console.log('ok   ' + msg); }
function fail(msg) { failures++; console.error('FAIL: ' + msg); }
function assert(cond, msg) { if (cond) ok(msg); else fail(msg); }
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) ok(msg);
  else fail(msg + `\n       expected ${e}\n       actual   ${a}`);
}

/* -------------------------------------------------------------------- */
/* sandbox                                                              */

function makeHarness(opts) {
  opts = opts || {};
  const timers = [];
  const spoken = [];
  const synth = {
    paused: false,
    speaking: false,
    voices: opts.voices || [],
    getVoices() { return this.voices; },
    speak(u) { spoken.push(u); this.speaking = true; },
    cancel() { this.speaking = false; this.paused = false; },
    pause() { if (!opts.pauseWorks) return; this.paused = true; },
    resume() { this.paused = false; },
    addEventListener() {}
  };
  const document = {
    getElementById() { return null; },
    querySelectorAll() { return []; },
    createElement() { return { classList: { add() {}, remove() {}, toggle() {} } }; }
  };
  /* ---- local TTS server stubs (engine 'qwen') ---- */
  const requests = [];
  const audioEls = [];
  const blobUrls = [];

  function FakeAudio() {
    this.src = '';
    this.playbackRate = 1;
    this.paused = true;
    this.playCount = 0;
    this.onended = null;
    this.onerror = null;
    audioEls.push(this);
  }
  FakeAudio.prototype.play = function () { this.playCount++; this.paused = false; return Promise.resolve(); };
  FakeAudio.prototype.pause = function () { this.paused = true; };
  FakeAudio.prototype.removeAttribute = function (name) { if (name === 'src') this.src = ''; };

  function FakeAbort() { this.aborted = false; this.signal = { aborted: false }; }
  FakeAbort.prototype.abort = function () { this.aborted = true; this.signal.aborted = true; };

  function healthBody() {
    return Object.assign({
      ok: true, loading: false, model: 'Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice', device: 'mps',
      sample_rate: 24000, speakers: ['Vivian', 'Ryan'], languages: ['Chinese', 'English', 'Spanish'],
      supports_instruct: false
    }, opts.health || {});
  }

  function respond(req) {
    if (opts.fetchHandler) return opts.fetchHandler(req);
    if (/\/health$/.test(req.url)) {
      const body = healthBody();
      return { ok: !!body.ok, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) };
    }
    return {
      ok: true,
      json: () => Promise.resolve({}),
      text: () => Promise.resolve(''),
      blob: () => Promise.resolve({ type: 'audio/wav' })
    };
  }

  const win = {
    speechSynthesis: opts.noSynth ? undefined : synth,
    setTimeout(fn) { timers.push(fn); return timers.length; },
    clearTimeout() {},
    console: { log() {}, error() {}, warn() {} },
    Audio: FakeAudio,
    AbortController: FakeAbort,
    URL: {
      createObjectURL(blob) { const u = 'blob:test/' + blobUrls.length; blobUrls.push(blob); return u; },
      revokeObjectURL() {}
    },
    fetch(url, init) {
      const req = { url: String(url), method: (init && init.method) || 'GET' };
      if (init && init.body) req.body = JSON.parse(init.body);
      req.signal = init && init.signal;
      requests.push(req);
      if (opts.fetchReject) return Promise.reject(new Error(opts.fetchReject));
      return Promise.resolve(respond(req));
    }
  };
  const ctx = {
    window: win,
    document,
    console: win.console,
    setTimeout: win.setTimeout,
    clearTimeout: win.clearTimeout,
    SpeechSynthesisUtterance: function (text) { this.text = text; },
    Math, JSON, Object, Array, String, Number, Date, RegExp, parseFloat, isNaN
  };
  ctx.window.L = {};
  vm.createContext(ctx);
  /* real stopword lists so detection is exercised against the shipped data */
  vm.runInContext(fs.readFileSync(TAGS, 'utf8'), ctx);
  /* modules reference the bare global `L` (browser global), so mirror it */
  vm.runInContext('var L = window.L;', ctx);
  ctx.window.L.settings = {
    value: { playback: Object.assign({ lang: 'auto', voiceURI: '', rate: 1, readTitle: true, highlight: false }, opts.playback || {}) },
    get() { return this.value; },
    save(patch) { Object.assign(this.value.playback, patch.playback || patch); }
  };
  vm.runInContext(fs.readFileSync(PLAYBACK, 'utf8'), ctx);
  return {
    L: ctx.window.L,
    pb: ctx.window.L.playback,
    synth,
    spoken,
    requests,
    audioEls,
    blobUrls,
    flush() { const t = timers.splice(0, timers.length); t.forEach(fn => fn()); },
    pending() { return timers.length; }
  };
}

/* fake reader pane: querySelectorAll supports the two selectors playback uses */
function fakePane(title, paragraphs) {
  const ps = paragraphs.map(text => ({ textContent: text, nodeType: 1 }));
  const titleEl = title ? { textContent: title, nodeType: 1 } : null;
  return {
    querySelector(sel) {
      if (sel === '.reader-title') return titleEl;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.reader-title') return titleEl ? [titleEl] : [];
      if (sel === 'p[data-hl-section]') return ps;
      return [];
    }
  };
}

/* -------------------------------------------------------------------- */
/* 1. sentence segmentation                                             */

{
  const { pb } = makeHarness();
  const i = pb._internals();

  eq(i.splitSentences('One. Two! Three?'), ['One.', 'Two!', 'Three?'], 'splits simple English sentences');
  eq(i.splitSentences('The U.S. economy grew. Dr. Smith agreed.').length, 2,
    'keeps U.S. / Dr. abbreviations inside a sentence');
  eq(i.splitSentences('Pi is 3.14 exactly. Really?'), ['Pi is 3.14 exactly.', 'Really?'],
    'does not split decimals');
  eq(i.splitSentences('¿Cómo estás? ¡Muy bien! Gracias.'), ['¿Cómo estás?', '¡Muy bien!', 'Gracias.'],
    'splits Spanish questions/exclamations');
  eq(i.splitSentences('First line\nSecond line'), ['First line', 'Second line'],
    'treats newlines as boundaries');
  eq(i.splitSentences('Meet at 5 pm. Sharp'), ['Meet at 5 pm. Sharp'],
    'merges a short unpunctuated leftover into the previous sentence');
  eq(i.splitSentences('Short one. Two!'), ['Short one.', 'Two!'],
    'short but terminated sentences stay separate');
  eq(i.splitSentences('   '), [], 'empty text yields no sentences');

  const ranges = i.splitRanges('Alpha. Beta.');
  eq(ranges.map(r => [r.start, r.end]), [[0, 6], [7, 12]], 'ranges carry offsets into the raw text');
}

/* -------------------------------------------------------------------- */
/* 2. language detection                                                */

{
  const { pb } = makeHarness();
  eq(pb.detectLang('The government said on Monday that the new law will take effect next year for all citizens.'),
    'en', 'detects English');
  eq(pb.detectLang('El gobierno dijo el lunes que la nueva ley entrará en vigencia el año próximo para todos los ciudadanos.'),
    'es', 'detects Spanish');
  eq(pb.detectLang('Правительство сообщило в понедельник, что новый закон вступит в силу в следующем году.'),
    'ru', 'detects Russian by script');
  eq(pb.detectLang('政府は月曜日に、新しい法律が来年発効すると発表した。ひらがなも多い。'),
    'ja', 'detects Japanese by script');
  eq(pb.detectLang('Hi.'), null, 'too short to detect');
  eq(pb.detectLang(''), null, 'empty text returns null');
}

/* -------------------------------------------------------------------- */
/* 3. queue building                                                    */

{
  const { pb } = makeHarness();
  const i = pb._internals();
  const pane = fakePane('Big headline', ['First sentence. Second one.', 'Third.']);
  const q = i.buildQueue(pane, {});
  eq(q.map(it => it.text), ['Big headline', 'First sentence.', 'Second one.', 'Third.'],
    'queue = title then paragraph sentences in order');
  const noTitle = i.buildQueue(pane, { readTitle: false });
  eq(noTitle.map(it => it.text), ['First sentence.', 'Second one.', 'Third.'],
    'readTitle:false drops the headline');
  eq(i.buildQueue(fakePane(null, []), {}), [], 'empty pane yields an empty queue');
}

/* -------------------------------------------------------------------- */
/* 4. voice resolution + rate clamping                                  */

{
  const { pb } = makeHarness();
  const i = pb._internals();
  const voices = [
    { name: 'Samantha', lang: 'en-US', voiceURI: 'v-en' },
    { name: 'Mónica', lang: 'es-ES', voiceURI: 'v-es' },
    { name: 'Milena', lang: 'ru-RU', voiceURI: 'v-ru' }
  ];
  eq(i.resolveVoice('es', voices, '').name, 'Mónica', 'picks a voice by language prefix');
  eq(i.resolveVoice('en', voices, 'v-ru').name, 'Milena', 'explicit voiceURI wins over language');
  eq(i.resolveVoice('ja', voices, ''), null, 'no voice for an uninstalled language');
  eq(i.resolveVoice('es', voices, 'gone').name, 'Mónica',
    'stale voiceURI falls back to the language match');

  eq(i.clampRate(0.4), 0.5, 'rate 0.4 snaps to 0.5');
  eq(i.clampRate(7), 3, 'rate 7 snaps to 3');
  eq(i.clampRate('abc'), 1, 'non-numeric rate falls back to 1');
  eq(i.clampRate(1.9), 2, 'rate 1.9 snaps to 2');
}

/* -------------------------------------------------------------------- */
/* 5. utterance state machine                                           */

{
  const h = makeHarness({ playback: { lang: 'en', highlight: false } });
  h.pb.bind(fakePane('Headline', ['First sentence here. Second sentence here.']), { id: 'a1' });
  assert(h.pb.state().total === 3, 'bind builds a 3-item queue (title + 2 sentences)');
  assert(h.pb.state().status === 'idle', 'status starts idle');
  assert(h.pb.state().lang === 'auto' ? true : typeof h.pb.state().lang === 'string',
    'resolved language is reported');

  h.pb.play(0);
  h.flush();
  assert(h.spoken.length === 1, 'play(0) speaks the first utterance');
  assert(h.pb.state().status === 'playing', 'status is playing');
  assert(h.spoken[0].rate === 1, 'utterance rate comes from settings');

  const first = h.spoken[0];
  first.onend();
  h.flush();
  assert(h.spoken.length === 2, 'onend advances to the next sentence');
  assert(h.pb.state().idx === 1, 'index advanced');

  first.onend(); /* late, cancelled utterance */
  h.flush();
  assert(h.spoken.length === 2 && h.pb.state().idx === 1, 'late onend from a superseded utterance is ignored');

  h.pb.next();
  h.flush();
  assert(h.pb.state().idx === 2, 'next() moves forward one sentence');

  h.pb.next();
  assert(h.pb.state().status === 'idle', 'next() past the last sentence stops');

  h.pb.prev();
  h.flush();
  assert(h.pb.state().idx === 1, 'prev() from the end moves back one sentence');

  h.pb.play(2);
  h.flush();
  h.spoken[h.spoken.length - 1].onend(); /* last item finishes */
  h.flush();
  assert(h.pb.state().status === 'idle' && h.pb.state().idx === 0,
    'finishing the last sentence resets to the first');

  h.pb.play(2);
  h.flush();
  h.pb.setRate(2);
  h.flush();
  assert(h.spoken[h.spoken.length - 1].rate === 2, 'rate change re-speaks the current sentence at the new rate');
  assert(h.pb.state().status === 'playing', 'rate change keeps playing');

  const idxBefore = h.pb.state().idx;
  h.pb.stop();
  assert(h.pb.state().status === 'idle', 'stop() resets to idle');
  assert(h.pb.state().idx === idxBefore, 'stop() keeps the sentence position');

  /* error path: a cancelled utterance must not stop playback */
  h.pb.play(0);
  h.flush();
  const u = h.spoken[h.spoken.length - 1];
  u.onerror({ error: 'canceled' });
  assert(h.pb.state().status === 'playing', 'canceled/interrupted errors are ignored');
  u.onerror({ error: 'synthesis-failed' });
  assert(h.pb.state().status === 'idle', 'real speech errors stop playback');
}

/* -------------------------------------------------------------------- */
/* 5b. re-render with identical text keeps audio running                 */

{
  const h = makeHarness({ playback: { lang: 'en', highlight: false } });
  const pane = fakePane('Headline', ['First sentence here. Second sentence here.']);
  h.pb.bind(pane, { id: 'same' });
  h.pb.play(0);
  h.flush();
  const spokenBefore = h.spoken.length;
  h.pb.bind(fakePane('Headline', ['First sentence here. Second sentence here.']), { id: 'same' });
  assert(h.pb.state().status === 'playing', 'identical re-render keeps playing');
  assert(h.spoken.length === spokenBefore, 'identical re-render does not restart speech');
  h.pb.bind(fakePane('Headline', ['Different text entirely here.']), { id: 'same' });
  assert(h.pb.state().status === 'idle', 'different text resets playback');
  assert(h.pb.state().total === 2, 'different text rebuilds the queue');
}

/* -------------------------------------------------------------------- */
/* 6. pause fallback (platforms where pause() is a no-op)                */

{
  const h = makeHarness({ playback: { lang: 'en', highlight: false } });
  h.pb.bind(fakePane(null, ['One sentence here. Two sentence here.']), { id: 'a2' });
  h.pb.play(0);
  h.flush();
  h.pb.pause();
  assert(h.pb.state().status === 'paused', 'pause() sets paused state');
  h.flush(); /* probe fires: synth.paused is still false */
  const before = h.spoken.length;
  h.pb.resume();
  h.flush();
  assert(h.spoken.length === before + 1, 'resume after an ignored pause re-speaks the sentence');
  assert(h.pb.state().idx === 0, 'restart resumes at the current sentence');
}

/* -------------------------------------------------------------------- */
/* 7. no speechSynthesis support                                        */

{
  const h = makeHarness({ noSynth: true });
  h.pb.bind(fakePane(null, ['Some text here.']), { id: 'a3' });
  const st = h.pb.state();
  assert(st.supported === false, 'unsupported browsers report supported:false');
  h.pb.play(0);
  h.flush();
  assert(st.total === 1 && h.spoken.length === 0, 'play() is a no-op without speech synthesis');
}

/* -------------------------------------------------------------------- */
/* 8. qwen engine: local Qwen3-TTS server                               */

const tick = () => new Promise(r => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 4); i++) await tick(); }

async function qwenChecks() {
  const i0 = makeHarness().pb._internals();
  eq(i0.qwenLangName('es'), 'Spanish', 'maps article language es -> Spanish');
  eq(i0.qwenLangName(null), 'English', 'unknown language falls back to English');
  eq(i0.qwenLangName('ja'), 'Japanese', 'maps ja -> Japanese');

  /* request shaping + blob playback */
  {
    const h = makeHarness({
      playback: { engine: 'qwen', lang: 'es', rate: 2, qwenSpeaker: 'Ryan', qwenUrl: 'http://tts.local:9999/' }
    });
    h.pb.bind(fakePane('Titular', ['Una frase. Otra frase.']), { id: 'q1' });
    h.pb.play(0);
    await settle();
    const post = h.requests.filter(r => r.method === 'POST');
    assert(post.length >= 1 && post[0].body.text === 'Titular',
      'qwen: the first synthesis request is the first sentence');
    eq(post[0].url, 'http://tts.local:9999/synthesize', 'qwen: trailing slash is stripped from the base url');
    eq(post[0].body.text, 'Titular', 'qwen: sends the sentence text');
    eq(post[0].body.language, 'Spanish', 'qwen: sends the mapped language');
    eq(post[0].body.speaker, 'Ryan', 'qwen: sends the configured speaker');
    assert(post[0].body.instruct === undefined, 'qwen: instruct omitted when the setting is empty');
    const el = h.audioEls[0];
    assert(!!el && el.src === 'blob:test/0', 'qwen: audio element plays the returned blob url');
    assert(el.playbackRate === 2, 'qwen: playbackRate follows the speed setting');
    assert(h.pb.state().engine === 'qwen', 'qwen: state() reports the engine');
    assert(h.pb.state().status === 'playing', 'qwen: status is playing after synthesis');

    /* prefetch of the following two sentences */
    const posts = h.requests.filter(r => r.method === 'POST');
    assert(posts.length === 3, 'qwen: prefetches the next two sentences');
    eq(posts.map(r => r.body.text), ['Titular', 'Una frase.', 'Otra frase.'], 'qwen: prefetch order follows the queue');

    /* onended advances to the next sentence without a new request */
    const before = h.requests.length;
    el.onended();
    await settle();
    assert(h.pb.state().idx === 1, 'qwen: onended advances to the next sentence');
    assert(h.requests.length === before, 'qwen: prefetched sentence needs no new request');

    /* rate change is applied in place (no refetch, no restart) */
    const posts2 = h.requests.filter(r => r.method === 'POST').length;
    h.pb.setRate(3);
    await settle();
    assert(h.audioEls[0].playbackRate === 3, 'qwen: rate change updates playbackRate');
    assert(h.requests.filter(r => r.method === 'POST').length === posts2, 'qwen: rate change does not refetch');

    h.pb.stop();
    assert(h.pb.state().status === 'idle', 'qwen: stop() returns to idle');
    assert(h.audioEls[0].src === '', 'qwen: stop() detaches the audio source');
  }

  /* cache reuse on replay */
  {
    const h = makeHarness({ playback: { engine: 'qwen', lang: 'en' } });
    h.pb.bind(fakePane(null, ['One sentence only here.']), { id: 'q2' });
    h.pb.play(0);
    await settle();
    const first = h.requests.filter(r => r.method === 'POST').length;
    h.pb.stop();
    h.pb.play(0);
    await settle();
    assert(h.requests.filter(r => r.method === 'POST').length === first,
      'qwen: replaying a sentence reuses the cached wav');
  }

  /* /health probing fills the speaker list */
  {
    const h = makeHarness({ playback: { engine: 'qwen' } });
    h.pb.refreshServer();
    await settle();
    const st = h.pb.state();
    assert(st.serverStatus === 'ok', 'qwen: refreshServer marks the server ok');
    eq(st.speakers, ['Vivian', 'Ryan'], 'qwen: speaker list comes from /health');
    assert(st.serverDevice === 'mps', 'qwen: device is reported');
  }

  /* model still loading -> 'loading', not 'down' */
  {
    const h = makeHarness({
      playback: { engine: 'qwen' },
      fetchHandler(req) {
        if (/\/health$/.test(req.url)) {
          const body = { ok: false, loading: true };
          return { ok: false, json: () => Promise.resolve(body), text: () => Promise.resolve('') };
        }
        return { ok: true, json: () => Promise.resolve({}), text: () => Promise.resolve('') };
      }
    });
    h.pb.refreshServer();
    await settle();
    assert(h.pb.state().serverStatus === 'loading', 'qwen: health 503 + loading -> serverStatus loading');
  }

  /* server down: playback stops cleanly and the state reports why */
  {
    const h = makeHarness({ playback: { engine: 'qwen' }, fetchReject: 'connect ECONNREFUSED' });
    h.pb.bind(fakePane(null, ['Some sentence to read.'], ), { id: 'q3' });
    h.pb.play(0);
    await settle();
    const st = h.pb.state();
    assert(st.status === 'idle', 'qwen: unreachable server leaves playback idle');
    assert(st.serverStatus === 'down', 'qwen: unreachable server is reported as down');
    assert(/ECONNREFUSED/.test(st.serverError), 'qwen: the network error reaches the UI');
    assert(h.pb.state().total === 1, 'qwen: the queue survives a failed synthesis');
  }

  /* a 400 from the server surfaces the JSON error message */
  {
    const h = makeHarness({
      playback: { engine: 'qwen' },
      fetchHandler(req) {
        if (/\/synthesize$/.test(req.url)) {
          return {
            ok: false, status: 400,
            json: () => Promise.resolve({ error: 'unsupported speaker' }),
            text: () => Promise.resolve('{"error":"unsupported speaker"}')
          };
        }
        const body = { ok: true, model: 'm', device: 'cpu', speakers: ['A'], languages: ['English'], supports_instruct: false };
        return { ok: true, json: () => Promise.resolve(body), text: () => Promise.resolve('') };
      }
    });
    h.pb.refreshServer();      /* probe first: bind() would probe again and clear the error */
    await settle();
    h.pb.bind(fakePane(null, ['A sentence.']), { id: 'q4' });
    h.pb.play(0);
    await settle();
    assert(/unsupported speaker/.test(h.pb.state().serverError), 'qwen: server error message is surfaced');
  }
}

/* -------------------------------------------------------------------- */

qwenChecks().then(summary, err => {
  fail('qwen checks threw: ' + ((err && err.stack) || err));
  summary();
});

function summary() {
  console.log('');
  if (failures) {
    console.error(`${failures} failure(s).`);
    process.exit(1);
  }
  console.log('All playback checks passed.');
}
