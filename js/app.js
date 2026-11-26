/* Lector — app.js : boot + top-level glue */
window.L = window.L || {};

L.app = (function () {
  'use strict';

  function byId(id) { return document.getElementById(id); }

  /* ---------- navigation ---------- */

  var currentSection = 'news';
  var rendered = { news: true }; // lazily rendered sections

  function showSection(name) {
    currentSection = name;
    document.querySelectorAll('#main-nav .nav-btn').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-section') === name);
    });
    document.querySelectorAll('main .section').forEach(function (sec) {
      sec.classList.toggle('active', sec.id === 'section-' + name);
    });
    // lazy render per section
    if (name === 'archive') L.views.renderArchive();
    else if (name === 'metrics') L.metrics.render();
    else if (name === 'sources' && L.sourcesUI && L.sourcesUI.render) L.sourcesUI.render();
    else if (name === 'settings' && L.settingsUI && L.settingsUI.render) L.settingsUI.render();
    // map draws itself via 'section-changed'
    L.bus.emit('section-changed', name);
    rendered[name] = true;
    if (('#' + name) !== location.hash) {
      try { history.replaceState(null, '', name === 'news' ? '#' : '#' + name); } catch (e) { /* file:// */ }
    }
  }

  function wireNav() {
    document.querySelectorAll('#main-nav .nav-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        showSection(b.getAttribute('data-section'));
      });
    });
  }

  /* ---------- refresh ---------- */

  /* Re-entrancy guard. Kept in JS rather than read off #btn-refresh.disabled:
   * scheduled runs (js/schedule.js) have no button to consult, and fetchAll
   * shares one knownArticleKeys snapshot per run, so overlapping runs double-fetch. */
  var fetching = false;

  function isFetching() { return fetching; }

  /** Fetch enabled sources (optionally narrowed by filterFn) with masthead
   *  status + summary toast. Shared by the masthead menu, the per-group Fetch
   *  buttons in the Sources section and L.schedule.
   *  opts.quiet — only toast when something new arrived or a source failed. */
  function runFetch(filterFn, opts) {
    var quiet = !!(opts && opts.quiet);
    var btn = byId('btn-refresh');
    var status = byId('fetch-status');
    if (fetching) return Promise.resolve();
    fetching = true;
    if (btn) btn.disabled = true;
    closeFetchMenu();
    if (status) status.textContent = L.t('app.fetching');
    return Promise.resolve(L.fetcher.fetchAll(function (msg) {
      if (status) status.textContent = msg || '';
    }, filterFn)).then(function (result) {
      var msg = L.t('app.fetch_complete');
      var errs = 0;
      var added = 0;
      if (result && typeof result === 'object') {
        var parts = [];
        added = result.added || 0;
        if ('added' in result) parts.push(L.t('app.n_new', { n: result.added }));
        if ('dupes' in result) parts.push(L.t('app.n_dupes', { n: result.dupes }));
        errs = (result.errors && result.errors.length) || 0;
        if (errs) parts.push(errs === 1 ? L.t('app.n_source_error_one') : L.t('app.n_source_errors', { n: errs }));
        if (parts.length) msg = L.t('app.fetched_summary', { parts: parts.join(', ') });
        /* fetchAll pushes plain '<name>: <message>' strings */
        if (errs) msg += ' — ' + result.errors.map(String).slice(0, 3).join('; ');
      }
      if (!quiet || added > 0 || errs > 0) L.util.toast(msg);
    }).catch(function (e) {
      console.error('fetchAll failed', e);
      L.util.toast(L.t('app.fetch_failed', { error: (e && e.message ? e.message : e) }));
    }).then(function () {
      fetching = false;
      if (btn) btn.disabled = false;
      if (status) status.textContent = '';
    });
  }

  function closeFetchMenu() {
    var btn = byId('btn-refresh');
    var menu = byId('fetch-menu');
    if (menu) menu.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  function renderFetchMenu(menu) {
    var el = L.util.el;
    menu.innerHTML = '';
    menu.appendChild(el('button', {
      type: 'button', class: 'multiselect-item fetch-menu-item',
      onclick: function () { runFetch(null); }
    }, L.t('masthead.fetch_all_item')));
    var groups = L.settings.get().sourceGroups || [];
    groups.forEach(function (g) {
      menu.appendChild(el('button', {
        type: 'button', class: 'multiselect-item fetch-menu-item',
        onclick: function () {
          runFetch(function (s) { return s.groupId === g.id; });
        }
      }, [
        el('span', { class: 'group-dot', style: { background: g.color || '' } }),
        document.createTextNode(' ' + g.name)
      ]));
    });
  }

  function wireRefresh() {
    var btn = byId('btn-refresh');
    var menu = byId('fetch-menu');
    if (!btn) return;
    if (!menu) {
      // no dropdown markup — plain fetch-all button
      btn.addEventListener('click', function () { runFetch(null); });
      return;
    }
    btn.addEventListener('click', function () {
      if (btn.disabled) return;
      if (menu.hidden) {
        renderFetchMenu(menu);
        menu.hidden = false;
        btn.setAttribute('aria-expanded', 'true');
      } else {
        closeFetchMenu();
      }
    });
    btn.addEventListener('mouseenter', function () {
      if (btn.disabled || !menu.hidden) return;
      renderFetchMenu(menu);
      menu.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
    });
    document.addEventListener('click', function (ev) {
      if (!menu.hidden && !menu.contains(ev.target) && ev.target !== btn && !btn.contains(ev.target)) {
        closeFetchMenu();
      }
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && !menu.hidden) {
        closeFetchMenu();
        btn.focus();
      }
    });
  }

  /* ---------- import / export ---------- */

  function wireImportExport() {
    var exp = byId('btn-export');
    if (exp) exp.addEventListener('click', function () {
      Promise.resolve(L.importer.exportArchive()).catch(function (e) {
        console.error('export failed', e);
        L.util.toast(L.t('app.export_failed', { error: (e && e.message ? e.message : e) }));
      });
    });

    var impBtn = byId('btn-import');
    var fileInput = byId('import-file');
    if (impBtn && fileInput) {
      impBtn.addEventListener('click', function () { fileInput.click(); });
      fileInput.addEventListener('change', function () {
        if (!fileInput.files || !fileInput.files.length) return;
        L.util.toast(L.t('app.importing_n_files', { n: fileInput.files.length }));
        Promise.resolve(L.importer.importFiles(fileInput.files)).then(function (res) {
          res = res || {};
          var msg = L.t('app.imported_summary', { added: res.added || 0, dupes: res.dupes || 0 });
          if (res.errors && res.errors.length) {
            msg += ', ' + L.t('app.n_errors', { n: res.errors.length });
          }
          L.util.toast(msg);
        }).catch(function (e) {
          console.error('import failed', e);
          L.util.toast(L.t('app.import_failed', { error: (e && e.message ? e.message : e) }));
        }).then(function () {
          fileInput.value = '';
        });
      });
    }
  }

  /* ---------- view switch ---------- */

  function wireViewSwitch() {
    document.querySelectorAll('.view-switch button').forEach(function (b) {
      b.addEventListener('click', function () {
        var v = b.getAttribute('data-view');
        L.views.setView(v);
        L.settings.save({ view: v });
      });
    });
  }

  /* ---------- feature toggles ---------- */

  function applyFeatures() {
    var s = L.settings.get() || {};
    var f = s.features || {};

    function toggleNav(section, on) {
      var b = document.querySelector('#main-nav .nav-btn[data-section="' + section + '"]');
      if (b) b.hidden = !on;
      if (!on && currentSection === section) showSection('news');
    }
    toggleNav('map', f.map !== false);
    toggleNav('metrics', f.metrics !== false);

    var stackBtn = document.querySelector('.view-switch button[data-view="stack"]');
    if (stackBtn) stackBtn.hidden = f.stackView === false;
    if (f.stackView === false && s.view === 'stack') {
      L.views.setView('list');
      L.settings.save({ view: 'list' });
    }
  }

  /* ---------- boot ---------- */

  function boot() {
    L.store.init().then(function () {
      if (L.settingsUI && L.settingsUI.init) L.settingsUI.init();
      L.views.init();
      L.reader.init();
      L.graph.init();
      L.metrics.init();

      wireNav();
      wireRefresh();
      wireImportExport();
      wireViewSwitch();
      applyFeatures();

      L.bus.on('settings-changed', applyFeatures);

      if (L.schedule && L.schedule.init) L.schedule.init();

      L.views.renderNews();

      var hash = (location.hash || '').replace('#', '');
      if (['archive', 'map', 'metrics', 'sources', 'settings'].indexOf(hash) !== -1) showSection(hash);
      window.addEventListener('hashchange', function () {
        var h = (location.hash || '').replace('#', '') || 'news';
        if (h !== currentSection && document.getElementById('section-' + h)) showSection(h);
      });
    }).catch(function (e) {
      console.error('Lector boot failed', e);
      if (L.util && L.util.toast) L.util.toast(L.t('app.startup_error', { error: (e && e.message ? e.message : e) }));
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    if (L.applyI18n) L.applyI18n(document);
    boot();
  });

  return { showSection: showSection, runFetch: runFetch, isFetching: isFetching };
})();
