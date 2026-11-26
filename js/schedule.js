/* Lector — schedule.js : L.schedule (in-page scheduled auto-fetch per source group).
 *
 * Config lives in settings.schedule (global default) with an optional per-group
 * override on each settings.sourceGroups entry ({...group, schedule}); the
 * Ungrouped pseudo-group stores its override at settings.schedule.ungrouped.
 * An absent override means "inherit the global block"; an override with
 * everyMin === 0 means "explicitly off for this group".
 *
 * Last-run timestamps live in their own localStorage key rather than in
 * settings: they churn on every run and must not travel through the settings
 * export/import round-trip. Same idea as fetcher.js's 'lector-feed-state'.
 *
 * No modules, file:// safe. Attaches to window.L.
 */
window.L = window.L || {};

(function () {
  'use strict';

  var UNGROUPED = '__ungrouped__';
  var STATE_KEY = 'lector-schedule-state';
  var TICK_MS = 60000;      // one timer for everything; wall clock decides, not tick count
  var BOOT_DELAY_MS = 10000; // let the first render settle before any catch-up fetch
  var MINUTE_MS = 60000;
  var ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

  /* ---------------------------------------------------------------- */
  /* run state                                                         */
  /* ---------------------------------------------------------------- */

  var state = null; // { key: lastRunISO }

  function loadState() {
    if (state) return state;
    try {
      var v = JSON.parse(localStorage.getItem(STATE_KEY));
      state = (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
    } catch (e) { state = {}; }
    return state;
  }

  function markRun(key, iso) {
    var st = loadState();
    st[key] = iso || new Date().toISOString();
    try { localStorage.setItem(STATE_KEY, JSON.stringify(st)); } catch (e) { /* quota */ }
    L.bus.emit('schedule-changed', key);
  }

  /* ---------------------------------------------------------------- */
  /* pure helpers (exported; tests drive them with an injected `now`)   */
  /* ---------------------------------------------------------------- */

  /** 'HH:MM' -> minutes since local midnight, or null when unset/invalid. */
  function parseHM(s) {
    var m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(s || '').trim());
    if (!m) return null;
    return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  }

  function parseDate(iso) {
    if (!iso) return null;
    var d = new Date(iso);
    return isNaN(d.getTime()) ? null : d;
  }

  function normDays(days) {
    if (!Array.isArray(days)) return ALL_DAYS.slice();
    var out = days.map(function (d) { return parseInt(d, 10); })
      .filter(function (d) { return d >= 0 && d <= 6; });
    return out.length ? out : ALL_DAYS.slice();
  }

  /** Coerce a raw schedule block into a usable cfg, or null when it is off. */
  function normCfg(raw) {
    if (!raw) return null;
    var every = parseInt(raw.everyMin, 10);
    if (!every || every <= 0) return null;
    return {
      everyMin: every,
      activeFrom: raw.activeFrom || '',
      activeTo: raw.activeTo || '',
      days: normDays(raw.days)
    };
  }

  /** The raw override block for a target key, or undefined when it inherits. */
  function overrideFor(settings, key) {
    var sch = settings.schedule || {};
    if (key === UNGROUPED) return sch.ungrouped;
    var g = (settings.sourceGroups || []).filter(function (x) { return x && x.id === key; })[0];
    return g ? g.schedule : undefined;
  }

  function hasOverride(settings, key) {
    var ov = overrideFor(settings, key);
    return !!ov && ov.everyMin !== undefined && ov.everyMin !== null && ov.everyMin !== '';
  }

  /**
   * Resolved schedule for a target, or null when nothing should run:
   * master switch off, no interval inherited, or an override set to 0.
   */
  function effectiveCfg(settings, key) {
    settings = settings || {};
    var sch = settings.schedule || {};
    if (!sch.enabled) return null;
    return normCfg(hasOverride(settings, key) ? overrideFor(settings, key) : sch);
  }

  /** Is `now` inside the cfg's weekday mask and active-hours window? */
  function inWindow(cfg, now) {
    if (!cfg) return false;
    var from = parseHM(cfg.activeFrom);
    var to = parseHM(cfg.activeTo);
    var today = cfg.days.indexOf(now.getDay()) !== -1;
    if (from === null || to === null || from === to) return today; // no window: day mask only
    var mins = now.getHours() * 60 + now.getMinutes();
    if (from < to) return today && mins >= from && mins < to;
    /* wraps midnight — the window belongs to the day it opened on, so the
     * early-morning tail is governed by yesterday's day-mask bit. */
    if (mins >= from) return today;
    var prev = (now.getDay() + 6) % 7;
    return mins < to && cfg.days.indexOf(prev) !== -1;
  }

  /** First instant at or after `now` when the cfg's window is open again. */
  function nextWindowOpen(cfg, now) {
    if (!cfg) return null;
    var from = parseHM(cfg.activeFrom);
    var to = parseHM(cfg.activeTo);
    var i, d;
    if (from === null || to === null || from === to) {
      for (i = 0; i <= 7; i++) {
        d = new Date(now.getTime());
        d.setDate(d.getDate() + i);
        if (cfg.days.indexOf(d.getDay()) === -1) continue;
        if (i === 0) return new Date(now.getTime());
        d.setHours(0, 0, 0, 0);
        return d;
      }
      return null;
    }
    for (i = 0; i <= 7; i++) {
      d = new Date(now.getTime());
      d.setDate(d.getDate() + i);
      d.setHours(0, 0, 0, 0);
      d.setMinutes(from);
      if (cfg.days.indexOf(d.getDay()) === -1) continue;
      if (d.getTime() > now.getTime()) return d;
    }
    return null;
  }

  /**
   * When this target should next fetch. A lastRun far in the past collapses to
   * "now" (one catch-up run, not one per missed slot) and a due time landing in
   * quiet hours is pushed to the next window opening.
   */
  function nextRunAt(cfg, lastRunISO, now) {
    if (!cfg) return null;
    now = now || new Date();
    var last = parseDate(lastRunISO);
    var due = last ? new Date(last.getTime() + cfg.everyMin * MINUTE_MS) : new Date(now.getTime());
    var anchor = due.getTime() < now.getTime() ? new Date(now.getTime()) : due;
    if (inWindow(cfg, anchor)) return anchor;
    return nextWindowOpen(cfg, anchor);
  }

  /** Every schedulable target key: one per group, plus the ungrouped bucket. */
  function targetKeys(settings) {
    return (settings.sourceGroups || []).map(function (g) { return g.id; }).concat([UNGROUPED]);
  }

  function filterForKey(key) {
    return key === UNGROUPED
      ? function (s) { return !s.groupId; }
      : function (s) { return s.groupId === key; };
  }

  /** Does this target have anything to fetch? Empty groups must not churn lastRun. */
  function hasEnabledSources(settings, key) {
    var keep = filterForKey(key);
    return (settings.sources || []).some(function (s) {
      return s && s.enabled !== false && keep(s);
    });
  }

  /** Targets due at `now`, oldest-due first. */
  function dueTargets(settings, st, now) {
    settings = settings || {};
    st = st || {};
    now = now || new Date();
    var out = [];
    targetKeys(settings).forEach(function (key) {
      var cfg = effectiveCfg(settings, key);
      if (!cfg) return;
      if (!hasEnabledSources(settings, key)) return;
      var next = nextRunAt(cfg, st[key], now);
      if (!next || next.getTime() > now.getTime()) return;
      out.push({ key: key, cfg: cfg, next: next, last: st[key] || null });
    });
    /* Overdue targets all collapse to next === now, so lastRun is what actually
     * orders them: never-run first, then the longest-neglected. */
    out.sort(function (a, b) {
      var d = a.next.getTime() - b.next.getTime();
      if (d) return d;
      var la = parseDate(a.last), lb = parseDate(b.last);
      if (!la && !lb) return 0;
      if (!la) return -1;
      if (!lb) return 1;
      return la.getTime() - lb.getTime();
    });
    return out;
  }

  /* ---------------------------------------------------------------- */
  /* runtime                                                           */
  /* ---------------------------------------------------------------- */

  var timer = null;
  var running = false; // our own serialization on top of L.app.isFetching()

  function labelFor(settings, key) {
    if (key === UNGROUPED) return L.t('sources.ungrouped');
    var g = (settings.sourceGroups || []).filter(function (x) { return x && x.id === key; })[0];
    return g ? g.name : key;
  }

  /** Run due targets one at a time — fetchAll is sequential and not reentrant. */
  function drain(queue, settings) {
    if (!queue.length) { running = false; return Promise.resolve(); }
    var t = queue.shift();
    var name = labelFor(settings, t.key);
    L.log.add('info', 'scheduled fetch: ' + name, { everyMin: t.cfg.everyMin, last: t.last });
    return Promise.resolve(L.app.runFetch(filterForKey(t.key), { quiet: true }))
      .catch(function (e) {
        L.log.add('error', 'scheduled fetch failed: ' + name, e && e.message ? e.message : String(e));
      })
      .then(function () {
        markRun(t.key);
        return drain(queue, settings);
      });
  }

  /** One scheduler beat. Safe to call by hand; `now` is for tests. */
  function tick(now) {
    if (running) return Promise.resolve();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.resolve();
    if (L.app && L.app.isFetching && L.app.isFetching()) return Promise.resolve();
    var settings = L.settings.get();
    var queue = dueTargets(settings, loadState(), now || new Date());
    if (!queue.length) return Promise.resolve();
    running = true;
    return drain(queue, settings);
  }

  /** Next scheduled run for a target, or null when it is not scheduled. */
  function nextRunFor(key) {
    var settings = L.settings.get();
    var cfg = effectiveCfg(settings, key);
    if (!cfg) return null;
    if (!hasEnabledSources(settings, key)) return null;
    return nextRunAt(cfg, loadState()[key], new Date());
  }

  function lastRunFor(key) { return loadState()[key] || null; }

  function init() {
    if (timer) return;
    timer = setInterval(function () { tick(); }, TICK_MS);
    setTimeout(function () { tick(); }, BOOT_DELAY_MS);
  }

  L.schedule = {
    init: init,
    tick: tick,
    nextRunFor: nextRunFor,
    lastRunFor: lastRunFor,
    UNGROUPED: UNGROUPED,
    /* pure helpers — exported for tests and for the settings/sources UI */
    parseHM: parseHM,
    normCfg: normCfg,
    normDays: normDays,
    hasOverride: hasOverride,
    effectiveCfg: effectiveCfg,
    inWindow: inWindow,
    nextWindowOpen: nextWindowOpen,
    nextRunAt: nextRunAt,
    dueTargets: dueTargets,
    targetKeys: targetKeys,
    filterForKey: filterForKey,
    hasEnabledSources: hasEnabledSources
  };
})();
