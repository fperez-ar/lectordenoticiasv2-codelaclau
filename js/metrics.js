/* Lector — metrics.js : reading metrics dashboard (pure DOM/CSS bars) */
window.L = window.L || {};

L.metrics = (function () {
  'use strict';

  function byId(id) { return document.getElementById(id); }

  /* ---------- small builders ---------- */

  function tile(label, value) {
    var el = L.util.el;
    return el('div', { class: 'stat-tile' }, [
      el('div', { class: 'stat-value' }, String(value)),
      el('div', { class: 'stat-label' }, label)
    ]);
  }

  function barRow(label, count, max) {
    var el = L.util.el;
    var pct = max > 0 ? Math.max(2, Math.round((count / max) * 100)) : 0;
    var bar = el('div', { class: 'bar' });
    bar.style.width = pct + '%';
    return el('div', { class: 'bar-row' }, [
      el('span', { class: 'bar-label', title: label }, label),
      el('div', { class: 'bar-track' }, [bar]),
      el('span', { class: 'bar-count' }, String(count))
    ]);
  }

  function chartBlock(title, rows) {
    var el = L.util.el;
    var kids = [el('h3', { class: 'metrics-subhead' }, title)];
    if (!rows.length) {
      kids.push(el('p', { class: 'metrics-empty' }, L.t('metrics.no_data_yet')));
    } else {
      kids.push(el('div', { class: 'bar-rows' }, rows));
    }
    return el('div', { class: 'metrics-block' }, kids);
  }

  function topN(counts, n) {
    return Object.keys(counts)
      .sort(function (a, b) { return counts[b] - counts[a] || a.localeCompare(b); })
      .slice(0, n);
  }

  function dayKey(d) {
    return d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }

  /* ---------- render ---------- */

  function render() {
    var container = byId('metrics-container');
    if (!container) return;

    Promise.all([L.store.allEvents(), L.store.allArticles()]).then(function (res) {
      var events = res[0] || [];
      var articles = res[1] || [];
      var el = L.util.el;
      container.innerHTML = '';

      var s = L.settings.get();
      if (s && !s.trackMetrics) {
        container.appendChild(el('p', { class: 'metrics-note' },
          L.t('metrics.tracking_off_note')));
      }

      var readEvents = events.filter(function (e) { return e.type === 'read'; });
      var totalRead = articles.filter(function (a) { return a.read; }).length;
      var readPct = articles.length ? Math.round((totalRead / articles.length) * 100) : 0;

      // summary tiles
      container.appendChild(el('div', { class: 'stat-tiles' }, [
        tile(L.t('metrics.articles_archived'), articles.length),
        tile(L.t('metrics.articles_read'), totalRead),
        tile(L.t('metrics.read_pct'), readPct + '%'),
        tile(L.t('metrics.events_recorded'), events.length)
      ]));

      // reads per day, last 14 days
      var perDay = {};
      var days = [];
      var now = new Date();
      for (var i = 13; i >= 0; i--) {
        var d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
        var k = dayKey(d);
        days.push(k);
        perDay[k] = 0;
      }
      readEvents.forEach(function (e) {
        var t = new Date(e.ts || 0);
        if (isNaN(t.getTime())) return;
        var k = dayKey(t);
        if (k in perDay) perDay[k]++;
      });
      var maxDay = Math.max.apply(null, days.map(function (k) { return perDay[k]; }).concat([1]));
      container.appendChild(chartBlock(L.t('metrics.reads_per_day_heading'),
        days.map(function (k) { return barRow(k.slice(5), perDay[k], maxDay); })));

      // top tags read
      var tagCounts = {};
      readEvents.forEach(function (e) {
        (e.tags || []).forEach(function (t) { tagCounts[t] = (tagCounts[t] || 0) + 1; });
      });
      var tagTop = topN(tagCounts, 10);
      var tagMax = tagTop.length ? tagCounts[tagTop[0]] : 0;
      container.appendChild(chartBlock(L.t('metrics.top_tags_read_heading'),
        tagTop.map(function (t) { return barRow(t, tagCounts[t], tagMax); })));

      // top sources (by read events; article sourceName lookup)
      var srcNames = {};
      articles.forEach(function (a) { if (a.sourceId) srcNames[a.sourceId] = a.sourceName || a.sourceId; });
      var srcCounts = {};
      readEvents.forEach(function (e) {
        if (!e.sourceId) return;
        srcCounts[e.sourceId] = (srcCounts[e.sourceId] || 0) + 1;
      });
      var srcTop = topN(srcCounts, 10);
      var srcMax = srcTop.length ? srcCounts[srcTop[0]] : 0;
      container.appendChild(chartBlock(L.t('metrics.top_sources_read_heading'),
        srcTop.map(function (id) { return barRow(srcNames[id] || id, srcCounts[id], srcMax); })));

      // top locations
      var locCounts = {};
      readEvents.forEach(function (e) {
        if (!e.location) return;
        locCounts[e.location] = (locCounts[e.location] || 0) + 1;
      });
      var locTop = topN(locCounts, 10);
      var locMax = locTop.length ? locCounts[locTop[0]] : 0;
      container.appendChild(chartBlock(L.t('metrics.top_locations_read_heading'),
        locTop.map(function (loc) { return barRow(loc, locCounts[loc], locMax); })));

      // generic event-type table (extendable)
      var byType = {};
      events.forEach(function (e) {
        var t = e.type || 'unknown';
        if (!byType[t]) byType[t] = { count: 0, last: null };
        byType[t].count++;
        var ts = Date.parse(e.ts || '');
        if (!isNaN(ts) && (!byType[t].last || ts > byType[t].last)) byType[t].last = ts;
      });
      var typeKeys = Object.keys(byType).sort();
      var tableWrap = el('div', { class: 'metrics-block' }, [
        el('h3', { class: 'metrics-subhead' }, L.t('metrics.all_events_by_type_heading'))
      ]);
      if (!typeKeys.length) {
        tableWrap.appendChild(el('p', { class: 'metrics-empty' }, L.t('metrics.no_events_recorded_yet')));
      } else {
        var table = el('table', { class: 'metrics-table' }, [
          el('thead', {}, [el('tr', {}, [
            el('th', {}, L.t('metrics.event_type_column')),
            el('th', {}, L.t('metrics.count_column')),
            el('th', {}, L.t('metrics.last_column'))
          ])]),
          el('tbody', {}, typeKeys.map(function (t) {
            return el('tr', {}, [
              el('td', {}, t),
              el('td', {}, String(byType[t].count)),
              el('td', {}, byType[t].last ? L.util.fmtDate(new Date(byType[t].last).toISOString()) : L.t('metrics.no_last_date'))
            ]);
          }))
        ]);
        tableWrap.appendChild(el('div', { class: 'table-scroll' }, [table]));
      }
      container.appendChild(tableWrap);
    }).catch(function (e) {
      console.error('metrics: render failed', e);
    });
  }

  function resetAndRerender() {
    if (!confirm(L.t('metrics.reset_confirm'))) return;
    L.store.resetMetrics().then(function () {
      render();
    }).catch(function (e) {
      console.error('metrics: reset failed', e);
    });
  }

  function init() {
    L.bus.on('section-changed', function (name) {
      if (name === 'metrics') render();
    });
    var btn = byId('btn-reset-metrics');
    if (btn) btn.addEventListener('click', resetAndRerender);
  }

  return { init: init, render: render };
})();
