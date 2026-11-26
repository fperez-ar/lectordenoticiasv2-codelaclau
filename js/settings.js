/* Lector — settings.js : L.settings (localStorage-backed config) + L.settingsUI (settings section UI). */
window.L = window.L || {};

(function () {
  'use strict';

  var LS_KEY = 'lector-settings';

  /* ---------------------------------------------------------------- */
  /* L.settings                                                        */
  /* ---------------------------------------------------------------- */

  var DEFAULTS = {
    proxy: '/proxy?url={url}',
    proxyFallback: 'https://corsproxy.io/?url={url}',
    view: 'list',
    showImages: true,
    frontPage: {
      leadCount: 3,
      sourceDefault: 1,
      tagDefault: 1,
      sourceWeights: {},
      tagWeights: {}
    },
    maxTags: 6,
    tagColors: {},
    autoTags: true,
    autoLocation: true,
    autoFullText: true,
    archiveOnFetch: true,
    trackMetrics: true,
    // Cap on articles taken from one scraped page (per-source override: maxArticles).
    maxArticlesPerSource: 60,
    transcripts: true,
    readerFontFamily: 'serif',
    readerFontSize: 1.05,
    readerWidth: null,
    features: { stackView: true, map: true, metrics: true },
    /* Read-aloud. engine 'browser' = Web Speech voices, 'qwen' = local Qwen3-TTS
     * server (tts/). lang 'auto' = detect per article; rate is one
     * of 0.5 / 1 / 2 / 3; voiceURI '' = first browser voice matching the language. */
    playback: {
      lang: 'auto', voiceURI: '', rate: 1, readTitle: true, highlight: true,
      engine: 'browser', qwenUrl: 'http://127.0.0.1:8094', qwenSpeaker: '', qwenInstruct: ''
    },
    /* Scheduled auto-fetch. Per-group overrides live on each sourceGroups entry
     * as {...group, schedule}; `ungrouped` is the override for the Ungrouped
     * pseudo-group. everyMin 0 = off, null/absent override = inherit these. */
    schedule: {
      enabled: false,
      everyMin: 0,
      activeFrom: '',
      activeTo: '',
      days: [0, 1, 2, 3, 4, 5, 6],
      ungrouped: { everyMin: null }
    },
    sourceGroups: [],
    sources: [
      {
        id: 'src-lanacion',
        name: 'La Nación',
        enabled: true,
        type: 'rss',
        url: 'https://www.lanacion.com.ar/arc/outboundfeeds/rss/?outputType=xml',
        channelId: '',
        scrape: {
          item: 'article',
          title: 'h2', link: 'a', linkAttr: 'href',
          summary: 'p', date: 'time', dateAttr: 'datetime',
          image: 'img', imageAttr: 'src',
          content: ''
        },
        defaultTags: [],
        location: null
      },
      {
        id: 'src-eldiariosl',
        name: 'El Diario de la República',
        enabled: true,
        type: 'scrape',
        url: 'https://www.eldiariodelarepublica.com/seccion/san-luis',
        channelId: '',
        scrape: {
          item: 'article.card',
          title: 'h2', link: 'a', linkAttr: 'href',
          summary: 'p.excerpt', date: 'time', dateAttr: 'datetime',
          image: 'img', imageAttr: 'src',
          content: ''
        },
        defaultTags: ['san luis'],
        location: 'San Luis'
      },
      {
        id: 'src-youtube-example',
        name: 'YouTube channel (example)',
        enabled: false,
        type: 'youtube',
        url: 'https://www.youtube.com/@example',
        channelId: 'UCxxxxxxxxxxxxxxxxxxxxxx',
        scrape: {
          item: '', title: '', link: '', linkAttr: 'href',
          summary: '', date: '', dateAttr: 'datetime',
          image: '', imageAttr: 'src', content: ''
        },
        defaultTags: ['video'],
        location: null
      }
    ],
    tagRules: [
      { match: 'inflación', tag: 'economía' },
      { match: 'dólar', tag: 'economía' },
      { match: 'elecciones', tag: 'política' },
      { match: 'congreso', tag: 'política' },
      { match: 'fútbol', tag: 'deportes' },
      { match: 'selección', tag: 'deportes' },
      { match: 'clima', tag: 'clima' },
      { match: 'tormenta', tag: 'clima' }
    ],
    gazetteer: [
      { name: 'Argentina', aliases: ['argentino', 'argentina', 'casa rosada'] },
      { name: 'Buenos Aires', aliases: ['caba', 'porteño', 'porteña', 'la plata', 'conurbano'] },
      { name: 'Córdoba', aliases: ['cordobés', 'cordobesa', 'villa carlos paz', 'río cuarto'] },
      { name: 'Mendoza', aliases: ['mendocino', 'mendocina', 'san rafael'] },
      { name: 'Estados Unidos', aliases: ['eeuu', 'ee.uu.', 'washington', 'united states', 'usa'] },
      { name: 'China', aliases: ['beijing', 'pekín', 'shanghai'] },
      { name: 'Europa', aliases: ['unión europea', 'bruselas', 'eurozona'] },
      { name: 'Brasil', aliases: ['brasilia', 'são paulo', 'san pablo', 'río de janeiro'] }
    ]
  };

  function isPlainObject(v) {
    return v && typeof v === 'object' && !Array.isArray(v);
  }

  function deepMerge(base, patch) {
    var out = {};
    var k;
    for (k in base) if (Object.prototype.hasOwnProperty.call(base, k)) {
      out[k] = isPlainObject(base[k]) ? deepMerge(base[k], {}) : clone(base[k]);
    }
    for (k in patch) if (Object.prototype.hasOwnProperty.call(patch, k)) {
      var pv = patch[k];
      if (isPlainObject(pv) && isPlainObject(out[k])) out[k] = deepMerge(out[k], pv);
      else out[k] = clone(pv);
    }
    return out;
  }

  function clone(v) {
    if (Array.isArray(v)) return v.map(clone);
    if (isPlainObject(v)) return deepMerge(v, {});
    return v;
  }

  function migratePaperTags(obj) {
    if (!isPlainObject(obj) || !Array.isArray(obj.paperTags) || !obj.paperTags.length) return false;
    if (!isPlainObject(obj.frontPage)) obj.frontPage = {};
    if (!isPlainObject(obj.frontPage.tagWeights)) obj.frontPage.tagWeights = {};
    obj.paperTags.forEach(function (t, i) {
      var tag = String(t).toLowerCase();
      if (tag && obj.frontPage.tagWeights[tag] === undefined) {
        obj.frontPage.tagWeights[tag] = Math.max(1, 10 - i);
      }
    });
    delete obj.paperTags;
    return true;
  }

  var cached = null;

  function load() {
    var stored = {};
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (raw) stored = JSON.parse(raw) || {};
    } catch (e) { stored = {}; }
    // Migrate old default proxies to the local /proxy passthrough (serve.py).
    var dirty = false;
    if (stored.proxy === 'https://api.allorigins.win/raw?url={url}' ||
        stored.proxy === 'https://corsproxy.io/?url={url}') {
      stored.proxy = DEFAULTS.proxy;
      dirty = true;
    }
    if (stored.proxyFallback === 'https://api.allorigins.win/raw?url={url}') {
      stored.proxyFallback = DEFAULTS.proxyFallback;
      dirty = true;
    }
    // YouTube feeds send no CORS headers, so a direct fetch always fails —
    // proxyMode 'none' on a youtube source can never work; reset to global proxy.
    if (Array.isArray(stored.sources)) {
      for (var i = 0; i < stored.sources.length; i++) {
        var s = stored.sources[i];
        if (s && s.type === 'youtube' && s.proxyMode === 'none') {
          s.proxyMode = '';
          dirty = true;
        }
        // Scrape fallback needs an HTML page; a feed url is not one. Backfill
        // siteUrl with the site origin for feed sources that carry selectors.
        if (s && s.type === 'rss' && !s.siteUrl && s.scrape && s.scrape.item && s.url) {
          try {
            s.siteUrl = new URL(s.url).origin;
            dirty = true;
          } catch (e3) { /* leave unset — fallback stays disabled */ }
        }
      }
    }
    if (migratePaperTags(stored)) dirty = true;

    if (dirty) {
      try { localStorage.setItem(LS_KEY, JSON.stringify(stored)); } catch (e2) { /* ignore */ }
    }
    cached = deepMerge(DEFAULTS, stored);
    return cached;
  }

  L.settings = {
    DEFAULTS: DEFAULTS,
    /** Exposed for L.sourcesUI (sources.js), which shares the form helpers. */
    deepMerge: deepMerge,
    /** Cached settings object (deep-merged over DEFAULTS). */
    get: function () {
      if (!cached) load();
      return cached;
    },
    /** Deep-merge patch into settings, persist, emit 'settings-changed'. */
    save: function (patch) {
      if (!cached) load();
      cached = deepMerge(cached, patch || {});
      try {
        localStorage.setItem(LS_KEY, JSON.stringify(cached));
      } catch (e) {
        if (L.util && L.util.toast) L.util.toast(L.t('settings.error_persist_failed', { message: e.message }));
      }
      L.bus.emit('settings-changed', cached);
      return cached;
    },
    /** Replace ALL settings with obj (merged over DEFAULTS), persist, emit. */
    replace: function (obj) {
      var incoming = isPlainObject(obj) ? obj : {};
      migratePaperTags(incoming);
      cached = deepMerge(DEFAULTS, incoming);
      try {
        localStorage.setItem(LS_KEY, JSON.stringify(cached));
      } catch (e) {
        if (L.util && L.util.toast) L.util.toast(L.t('settings.error_persist_failed', { message: e.message }));
      }
      L.bus.emit('settings-changed', cached);
      return cached;
    }
  };

  /* ---------------------------------------------------------------- */
  /* L.settingsUI                                                      */
  /* ---------------------------------------------------------------- */

  var elh = function () { return L.util.el.apply(null, arguments); };

  function field(labelText, input, hint) {
    var kids = [elh('span', { class: 'field-label' }, labelText), input];
    if (hint) kids.push(elh('span', { class: 'field-hint' }, hint));
    return elh('label', { class: 'field' }, kids);
  }

  function checkboxRow(labelText, checked, onchange, hint) {
    var input = elh('input', { type: 'checkbox', checked: !!checked, onchange: function (e) { onchange(e.target.checked); } });
    var kids = [input, elh('span', null, labelText)];
    if (hint) kids.push(elh('span', { class: 'field-hint' }, hint));
    return elh('label', { class: 'chk settings-chk' }, kids);
  }

  function sectionCard(title, children) {
    return elh('div', { class: 'settings-card' }, [elh('h2', null, title)].concat(children));
  }

  /* ---- tag rules ---- */

  function renderTagRules(container) {
    var cfg = L.settings.get();
    var rows = elh('div', { class: 'rule-rows' });

    function saveRules(rules) {
      L.settings.save({ tagRules: rules });
    }

    cfg.tagRules.forEach(function (rule, i) {
      var matchIn = elh('input', {
        type: 'text', value: rule.match, placeholder: L.t('settings.tagrule_match_placeholder'),
        onchange: function (e) {
          var v = e.target.value.trim();
          try { new RegExp(v, 'i'); }
          catch (err) { L.util.toast(L.t('settings.toast_invalid_regexp_plain_text', { pattern: v })); }
          var rules = clone(L.settings.get().tagRules);
          rules[i].match = v;
          saveRules(rules);
        }
      });
      var tagIn = elh('input', {
        type: 'text', value: rule.tag, placeholder: L.t('settings.tagrule_tag_placeholder'),
        onchange: function (e) {
          var rules = clone(L.settings.get().tagRules);
          rules[i].tag = e.target.value.trim().toLowerCase();
          saveRules(rules);
        }
      });
      rows.appendChild(elh('div', { class: 'rule-row' }, [
        matchIn, elh('span', { class: 'rule-arrow' }, '→'), tagIn,
        elh('button', {
          type: 'button', class: 'btn-danger-ghost', title: L.t('settings.tagrule_remove_title'),
          onclick: function () {
            var rules = clone(L.settings.get().tagRules);
            rules.splice(i, 1);
            saveRules(rules);
            L.settingsUI.render();
          }
        }, '✕')
      ]));
    });

    var addBtn = elh('button', {
      type: 'button', class: 'add-btn',
      onclick: function () {
        var rules = clone(L.settings.get().tagRules);
        rules.push({ match: '', tag: '' });
        saveRules(rules);
        L.settingsUI.render();
      }
    }, L.t('settings.tagrule_add_button'));

    container.appendChild(sectionCard(L.t('settings.tagrules_title'), [
      elh('p', { class: 'hint' }, L.t('settings.tagrules_hint')),
      rows, addBtn
    ]));
  }

  /* ---- tag manager ---- */

  var tagManagerOpen = false;
  var tagSortKey = 'name';
  var tagSortDir = 1;
  var tagSearch = '';
  var tagDeleteBelow = 2;

  function renderTagManager(container) {
    var listWrap = elh('div', { class: 'tag-manager-list' },
      [elh('p', { class: 'hint' }, L.t('settings.tagmanager_loading'))]);

    var rowEls = [];

    /* Filters visible rows in place — no re-render, so the input keeps focus. */
    function applyTagFilter() {
      var q = tagSearch.trim().toLowerCase();
      rowEls.forEach(function (tr) {
        tr.hidden = !!q && tr.dataset.filter.indexOf(q) === -1;
      });
    }

    var searchIn = elh('input', {
      type: 'search', class: 'tag-search', value: tagSearch,
      placeholder: L.t('settings.tagmanager_search_placeholder'),
      oninput: function (e) {
        tagSearch = e.target.value;
        applyTagFilter();
      }
    });

    var actionsRow = elh('div', { class: 'row-actions' }, [searchIn]);

    var details = elh('details', {
      class: 'settings-card',
      open: tagManagerOpen,
      ontoggle: function (e) { tagManagerOpen = e.target.open; }
    }, [
      elh('summary', null, elh('h2', null, L.t('settings.tagmanager_title'))),
      elh('p', { class: 'hint' }, L.t('settings.tagmanager_hint_normal')),
      actionsRow,
      listWrap
    ]);
    container.appendChild(details);

    L.store.allArticles().then(function (articles) {
      var counts = Object.create(null);
      var perSource = Object.create(null);
      articles.forEach(function (a) {
        var src = a.sourceName || a.sourceId || '';
        (Array.isArray(a.tags) ? a.tags : []).forEach(function (t) {
          counts[t] = (counts[t] || 0) + 1;
          if (!src) return;
          var srcs = perSource[t] || (perSource[t] = Object.create(null));
          srcs[src] = (srcs[src] || 0) + 1;
        });
      });
      var names = Object.keys(counts);

      while (listWrap.firstChild) listWrap.removeChild(listWrap.firstChild);
      if (!names.length) {
        listWrap.appendChild(elh('p', { class: 'hint' }, L.t('settings.tagmanager_no_tags')));
        return;
      }

      var below = names.filter(function (n) { return counts[n] <= tagDeleteBelow; });

      var thresholdIn = elh('input', {
        type: 'number', min: '0', class: 'tag-threshold', value: tagDeleteBelow,
        title: L.t('settings.tagmanager_threshold_title'),
        onchange: function (e) {
          var n = parseInt(e.target.value, 10);
          if (isNaN(n) || n < 1) n = 1;
          e.target.value = n;
          tagDeleteBelow = n;
          L.settingsUI.render();
        }
      });

      actionsRow.appendChild(elh('button', {
        type: 'button', class: 'btn-danger-ghost',
        disabled: !below.length,
        onclick: function (e) {
          var btn = e.currentTarget;
          btn.disabled = true;
          deleteTagsEverywhere(below).then(function (n) {
            L.bus.emit('articles-changed');
            L.util.toast(L.t('settings.toast_tags_below_removed', { count: below.length, articles: n }));
            L.settingsUI.render();
          }).catch(function (err) {
            btn.disabled = false;
            L.util.toast(L.t('settings.error_delete_tags_failed', { message: err.message }));
          });
        }
      }, L.t('settings.tagmanager_delete_below_button', { count: below.length })));
      actionsRow.appendChild(thresholdIn);

      var rows = names.map(function (name) {
        var srcs = perSource[name] || {};
        var top = '', topN = 0;
        Object.keys(srcs).forEach(function (s) {
          if (srcs[s] > topN) { top = s; topN = srcs[s]; }
        });
        return { name: name, count: counts[name], source: top, sourceCount: topN };
      });

      rows.sort(function (a, b) {
        var d;
        if (tagSortKey === 'count') d = a.count - b.count;
        else if (tagSortKey === 'source') d = a.source.localeCompare(b.source);
        else d = a.name.localeCompare(b.name);
        return d ? d * tagSortDir : a.name.localeCompare(b.name);
      });

      function sortableTh(key, label) {
        var arrow = tagSortKey === key ? (tagSortDir === 1 ? ' ▲' : ' ▼') : '';
        return elh('th', null, elh('button', {
          type: 'button', class: 'tag-sort-btn',
          onclick: function () {
            if (tagSortKey === key) tagSortDir = -tagSortDir;
            else { tagSortKey = key; tagSortDir = key === 'count' ? -1 : 1; }
            L.settingsUI.render();
          }
        }, label + arrow));
      }

      var tbody = elh('tbody');
      rows.forEach(function (r) {
        var chip = elh('button', {
          type: 'button', class: 'chip tag-manager-chip',
          title: L.t('settings.edit_tag_label'),
          onclick: function () { openTagEditor(r.name, r.count); }
        }, r.name);
        L.util.applyTagColor(chip, r.name);

        var delBtn = elh('button', {
          type: 'button', class: 'btn-danger-ghost',
          title: L.t('settings.tagmanager_delete_tag_title'),
          onclick: function (e) {
            var btn = e.currentTarget;
            btn.disabled = true; // guard against double-click firing two deletes
            deleteTagEverywhere(r.name).then(function (n) {
              L.bus.emit('articles-changed');
              L.util.toast(L.t('settings.toast_tag_removed', { name: r.name, count: n }));
              L.settingsUI.render();
            }).catch(function (err) {
              btn.disabled = false;
              L.util.toast(L.t('settings.error_delete_tag_failed', { message: err.message }));
            });
          }
        }, '✕');

        var tr = elh('tr', {
          dataset: { filter: (r.name + ' ' + r.source).toLowerCase() }
        }, [
          elh('td', null, chip),
          elh('td', { class: 'tag-col-num' }, String(r.count)),
          elh('td', null, r.source
            ? L.t('settings.tagmanager_most_used_value', { source: r.source, count: r.sourceCount })
            : '—'),
          elh('td', { class: 'tag-col-actions' }, delBtn)
        ]);
        rowEls.push(tr);
        tbody.appendChild(tr);
      });

      listWrap.appendChild(elh('table', { class: 'tag-manager-table' }, [
        elh('thead', null, elh('tr', null, [
          sortableTh('name', L.t('common.name')),
          sortableTh('count', L.t('settings.tagmanager_col_quantity')),
          sortableTh('source', L.t('settings.tagmanager_col_most_used')),
          elh('th', { class: 'tag-col-actions' })
        ])),
        tbody
      ]));
      applyTagFilter();
    }).catch(function (e) {
      while (listWrap.firstChild) listWrap.removeChild(listWrap.firstChild);
      listWrap.appendChild(elh('p', { class: 'hint' }, L.t('settings.error_load_tags_failed', { message: e.message })));
    });
  }

  /* ---- tag editor popup ---- */

  function renameTagEverywhere(oldName, newName) {
    return L.store.allArticles().then(function (articles) {
      var touched = articles.filter(function (a) {
        return Array.isArray(a.tags) && a.tags.indexOf(oldName) !== -1;
      });
      return Promise.all(touched.map(function (a) {
        var out = [], seen = Object.create(null);
        a.tags.forEach(function (t) {
          var v = t === oldName ? newName : t;
          if (!seen[v]) { seen[v] = true; out.push(v); }
        });
        a.tags = out;
        return L.store.updateArticle(a);
      })).then(function () { return touched.length; });
    });
  }

  function openTagEditor(name, count) {
    var cfg = L.settings.get();
    var curColor = (cfg.tagColors || {})[name] || '';
    var hasColor = /^#[0-9a-f]{6}$/i.test(curColor);

    var nameIn = elh('input', { type: 'text', value: name, maxlength: '40' });
    var colorIn = elh('input', {
      type: 'color', value: hasColor ? curColor : '#e0e0e0',
      oninput: function () { hasColor = true; }
    });
    var clearBtn = elh('button', {
      type: 'button', class: 'btn-danger-ghost',
      onclick: function () { hasColor = false; colorIn.value = '#e0e0e0'; }
    }, L.t('settings.tageditor_no_color_button'));

    var overlay = elh('div', {
      class: 'tag-editor-overlay',
      onclick: function (e) { if (e.target === overlay) closeEditor(); }
    });
    function closeEditor() {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.stopPropagation(); closeEditor(); }
    }

    function save() {
      var newName = String(nameIn.value || '').toLowerCase().trim();
      if (!newName) { L.util.toast(L.t('settings.error_tag_name_empty')); return; }
      var renamed = newName !== name;

      var colorPatch = {};
      if (renamed) colorPatch[name] = null;
      colorPatch[newName] = hasColor ? colorIn.value : null;

      var done = renamed
        ? renameTagEverywhere(name, newName)
        : Promise.resolve(0);
      done.then(function (n) {
        // Keep tag rules pointing at the renamed tag.
        if (renamed) {
          var rules = clone(L.settings.get().tagRules);
          var rulesTouched = false;
          rules.forEach(function (r) {
            if (r && r.tag === name) { r.tag = newName; rulesTouched = true; }
          });
          if (rulesTouched) L.settings.save({ tagRules: rules });
        }
        L.settings.save({ tagColors: colorPatch });
        if (renamed) L.bus.emit('articles-changed');
        L.util.toast(renamed
          ? L.t('settings.toast_tag_renamed', { newName: newName, count: n })
          : L.t('settings.toast_tag_updated', { name: name }));
        closeEditor();
        L.settingsUI.render();
      }).catch(function (err) {
        L.util.toast(L.t('settings.error_update_tag_failed', { message: err.message }));
      });
    }

    nameIn.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') save();
    });

    overlay.appendChild(elh('div', { class: 'tag-editor' }, [
      elh('h3', null, L.t('settings.edit_tag_label')),
      elh('p', { class: 'hint' }, L.t('settings.tageditor_hint', { count: count })),
      field(L.t('common.name'), nameIn),
      elh('label', { class: 'field' }, [
        elh('span', { class: 'field-label' }, L.t('settings.tageditor_background_color_label')),
        elh('div', { class: 'row-actions' }, [colorIn, clearBtn])
      ]),
      elh('div', { class: 'row-actions tag-editor-actions' }, [
        elh('button', { type: 'button', onclick: closeEditor }, L.t('settings.cancel_button')),
        elh('button', { type: 'button', class: 'btn-primary', onclick: save }, L.t('settings.save_button'))
      ])
    ]));
    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKey);
    nameIn.focus();
    nameIn.select();
  }

  function deleteTagsEverywhere(tagList) {
    var set = Object.create(null);
    tagList.forEach(function (t) { set[t] = true; });
    return L.store.allArticles().then(function (articles) {
      var touched = articles.filter(function (a) {
        return Array.isArray(a.tags) && a.tags.some(function (t) { return set[t]; });
      });
      return Promise.all(touched.map(function (a) {
        a.tags = a.tags.filter(function (t) { return !set[t]; });
        return L.store.updateArticle(a);
      })).then(function () { return touched.length; });
    });
  }

  function deleteTagEverywhere(tag) {
    return deleteTagsEverywhere([tag]);
  }

  /* ---- gazetteer ---- */

  function renderGazetteer(container) {
    var cfg = L.settings.get();
    var rows = elh('div', { class: 'rule-rows' });

    function saveGaz(gaz) { L.settings.save({ gazetteer: gaz }); }

    cfg.gazetteer.forEach(function (entry, i) {
      var nameIn = elh('input', {
        type: 'text', value: entry.name, placeholder: L.t('settings.gazetteer_place_name_placeholder'),
        onchange: function (e) {
          var gaz = clone(L.settings.get().gazetteer);
          gaz[i].name = e.target.value.trim();
          saveGaz(gaz);
        }
      });
      var aliasIn = elh('input', {
        type: 'text', value: (entry.aliases || []).join(', '), placeholder: L.t('settings.gazetteer_aliases_placeholder'),
        onchange: function (e) {
          var gaz = clone(L.settings.get().gazetteer);
          gaz[i].aliases = e.target.value.split(',').map(function (a) { return a.trim().toLowerCase(); }).filter(Boolean);
          saveGaz(gaz);
        }
      });
      rows.appendChild(elh('div', { class: 'rule-row gaz-row' }, [
        nameIn, aliasIn,
        elh('button', {
          type: 'button', class: 'btn-danger-ghost', title: L.t('settings.gazetteer_remove_place_title'),
          onclick: function () {
            var gaz = clone(L.settings.get().gazetteer);
            gaz.splice(i, 1);
            saveGaz(gaz);
            L.settingsUI.render();
          }
        }, '✕')
      ]));
    });

    var addBtn = elh('button', {
      type: 'button', class: 'add-btn',
      onclick: function () {
        var gaz = clone(L.settings.get().gazetteer);
        gaz.push({ name: '', aliases: [] });
        saveGaz(gaz);
        L.settingsUI.render();
      }
    }, L.t('settings.gazetteer_add_button'));

    container.appendChild(sectionCard(L.t('settings.gazetteer_title'), [
      elh('p', { class: 'hint' }, L.t('settings.gazetteer_hint')),
      rows, addBtn
    ]));
  }

  /* ---- general + danger ---- */

  function renderGeneral(container) {
    var cfg = L.settings.get();

    var proxyIn = elh('input', {
      type: 'text', value: cfg.proxy, class: 'wide',
      onchange: function (e) { L.settings.save({ proxy: e.target.value.trim() }); }
    });

    var proxyFallbackIn = elh('input', {
      type: 'text', value: cfg.proxyFallback || '', class: 'wide',
      placeholder: L.t('settings.proxy_fallback_placeholder'),
      onchange: function (e) { L.settings.save({ proxyFallback: e.target.value.trim() }); }
    });

    var viewSel = elh('select', {
      onchange: function (e) { L.settings.save({ view: e.target.value }); }
    }, ['list', 'grid', 'stack', 'paper'].map(function (v) {
      return elh('option', { value: v, selected: cfg.view === v }, v);
    }));

    var maxTagsIn = elh('input', {
      type: 'number', min: '0', max: '20', value: cfg.maxTags,
      onchange: function (e) {
        var n = parseInt(e.target.value, 10);
        if (isNaN(n) || n < 0) n = 0;
        if (n > 20) n = 20;
        e.target.value = n;
        L.settings.save({ maxTags: n });
      }
    });

    container.appendChild(sectionCard(L.t('settings.general_title'), [
      field(L.t('settings.general_proxy_label'), proxyIn, L.t('settings.general_proxy_hint')),
      field(L.t('settings.general_proxy_fallback_label'), proxyFallbackIn, L.t('settings.general_proxy_fallback_hint')),
      elh('div', { class: 'form-grid' }, [
        field(L.t('settings.general_default_view_label'), viewSel),
        field(L.t('settings.general_max_tags_label'), maxTagsIn)
      ]),
      elh('div', { class: 'toggle-grid' }, [
        checkboxRow(L.t('settings.general_toggle_auto_tags'), cfg.autoTags, function (v) { L.settings.save({ autoTags: v }); }),
        checkboxRow(L.t('settings.general_toggle_auto_location'), cfg.autoLocation, function (v) { L.settings.save({ autoLocation: v }); }),
        checkboxRow(L.t('settings.general_toggle_archive_on_fetch'), cfg.archiveOnFetch, function (v) { L.settings.save({ archiveOnFetch: v }); }),
        checkboxRow(L.t('settings.general_toggle_track_metrics'), cfg.trackMetrics, function (v) { L.settings.save({ trackMetrics: v }); }),
        checkboxRow(L.t('settings.general_toggle_transcripts'), cfg.transcripts, function (v) { L.settings.save({ transcripts: v }); }),
        checkboxRow(L.t('settings.general_toggle_show_images'), cfg.showImages, function (v) { L.settings.save({ showImages: v }); L.bus.emit('articles-changed'); }),
        checkboxRow(L.t('settings.general_toggle_auto_full_text'), cfg.autoFullText, function (v) { L.settings.save({ autoFullText: v }); }),
        checkboxRow(L.t('settings.general_toggle_feature_stack_view'), cfg.features.stackView, function (v) { L.settings.save({ features: { stackView: v } }); }),
        checkboxRow(L.t('settings.general_toggle_feature_map'), cfg.features.map, function (v) { L.settings.save({ features: { map: v } }); }),
        checkboxRow(L.t('settings.general_toggle_feature_metrics'), cfg.features.metrics, function (v) { L.settings.save({ features: { metrics: v } }); })
      ])
    ]));

    renderBackup(container);
  }

  function renderFrontPage(container) {
    var cfg = L.settings.get();
    var fp = cfg.frontPage || {};

    function fpGet() { return L.settings.get().frontPage || {}; }
    function save(patch) { L.settings.save({ frontPage: L.settings.deepMerge(fpGet(), patch) }); }

    function weightInput(current, onchange) {
      return elh('input', {
        type: 'number', min: '0', max: '10', step: '0.1',
        class: 'weight-input', value: current,
        title: L.t('settings.front_page_weight_hint'),
        onchange: function (e) {
          var n = parseFloat(e.target.value);
          if (isNaN(n)) n = 1;
          if (n < 0) n = 0;
          if (n > 10) n = 10;
          e.target.value = n;
          onchange(n);
        }
      });
    }

    function resetBtn(kind, key) {
      return elh('button', {
        type: 'button', class: 'btn-danger-ghost',
        title: L.t('settings.front_page_reset_title'),
        onclick: function () {
          var full = clone(L.settings.get());
          var f = full.frontPage || {};
          if (f[kind] && f[kind][key] !== undefined) delete f[kind][key];
          L.settings.replace(full);
          L.settingsUI.render();
        }
      }, '↺');
    }

    var sourceDefault = fp.sourceDefault !== undefined ? fp.sourceDefault : 1;
    var tagDefault = fp.tagDefault !== undefined ? fp.tagDefault : 1;

    var leadIn = elh('input', {
      type: 'number', min: '0', max: '10', step: '1',
      value: fp.leadCount !== undefined ? fp.leadCount : 3,
      onchange: function (e) {
        var n = parseInt(e.target.value, 10);
        if (isNaN(n) || n < 0) n = 0;
        if (n > 10) n = 10;
        e.target.value = n;
        save({ leadCount: n });
      }
    });

    var sourceDefaultIn = weightInput(sourceDefault, function (n) {
      save({ sourceDefault: n }); L.settingsUI.render();
    });
    var tagDefaultIn = weightInput(tagDefault, function (n) {
      save({ tagDefault: n }); L.settingsUI.render();
    });

    container.appendChild(sectionCard(L.t('settings.front_page_title'), [
      elh('p', { class: 'hint' }, L.t('settings.front_page_hint')),
      elh('div', { class: 'form-grid' }, [
        field(L.t('settings.front_page_lead_count_label'), leadIn, L.t('settings.front_page_lead_count_hint')),
        field(L.t('settings.front_page_source_default_label'), sourceDefaultIn),
        field(L.t('settings.front_page_tag_default_label'), tagDefaultIn)
      ])
    ]));

    var srcRows = elh('tbody');
    (cfg.sources || []).forEach(function (src) {
      var weights = fp.sourceWeights || {};
      var own = weights[src.id];
      var val = own !== undefined ? own : sourceDefault;
      var inp = weightInput(val, function (n) {
        var f = clone(fpGet());
        f.sourceWeights = f.sourceWeights || {};
        f.sourceWeights[src.id] = n;
        L.settings.save({ frontPage: f });
      });
      srcRows.appendChild(elh('tr', null, [
        elh('td', null, src.name || L.t('settings.source_unnamed')),
        elh('td', { class: 'tag-col-num' }, inp),
        elh('td', { class: 'tag-col-actions' }, own !== undefined ? resetBtn('sourceWeights', src.id) : elh('span', null, '—'))
      ]));
    });

    container.appendChild(elh('details', { class: 'settings-card', open: true }, [
      elh('summary', null, elh('h2', null, L.t('settings.front_page_sources_title'))),
      elh('table', { class: 'tag-manager-table front-page-table' }, [
        elh('thead', null, elh('tr', null, [
          elh('th', null, L.t('common.name')),
          elh('th', { class: 'tag-col-num' }, L.t('settings.front_page_col_weight')),
          elh('th', { class: 'tag-col-actions' })
        ])),
        srcRows
      ])
    ]));

    var tagAddIn = elh('input', {
      type: 'text', class: 'tag-search',
      placeholder: L.t('settings.front_page_add_tag_placeholder')
    });
    var tagAddBtn = elh('button', { type: 'button', class: 'add-btn' }, L.t('settings.front_page_add_tag_button'));
    tagAddBtn.addEventListener('click', function () {
      var t = tagAddIn.value.trim().toLowerCase();
      if (!t) return;
      var f = clone(fpGet());
      f.tagWeights = f.tagWeights || {};
      if (f.tagWeights[t] === undefined) f.tagWeights[t] = f.tagDefault !== undefined ? f.tagDefault : 1;
      L.settings.save({ frontPage: f });
      L.settingsUI.render();
    });
    tagAddIn.addEventListener('keydown', function (e) { if (e.key === 'Enter') tagAddBtn.click(); });

    var tagWrap = elh('div', { class: 'tag-manager-list' },
      [elh('p', { class: 'hint' }, L.t('settings.tagmanager_loading'))]);

    container.appendChild(elh('details', { class: 'settings-card', open: true }, [
      elh('summary', null, elh('h2', null, L.t('settings.front_page_tags_title'))),
      elh('div', { class: 'row-actions' }, [tagAddIn, tagAddBtn]),
      tagWrap
    ]));

    L.store.allArticles().then(function (articles) {
      var set = Object.create(null);
      (articles || []).forEach(function (a) {
        (a.tags || []).forEach(function (t) { if (t) set[String(t).toLowerCase()] = true; });
      });
      var cur = fpGet();
      Object.keys(cur.tagWeights || {}).forEach(function (t) { set[t] = true; });
      var tags = Object.keys(set).sort(function (a, b) { return a.localeCompare(b); });

      while (tagWrap.firstChild) tagWrap.removeChild(tagWrap.firstChild);
      if (!tags.length) {
        tagWrap.appendChild(elh('p', { class: 'hint' }, L.t('settings.front_page_no_tags')));
        return;
      }
      var tbody = elh('tbody');
      var tagDefaultCur = cur.tagDefault !== undefined ? cur.tagDefault : 1;
      tags.forEach(function (tag) {
        var weights = cur.tagWeights || {};
        var own = weights[tag];
        var val = own !== undefined ? own : tagDefaultCur;
        var inp = weightInput(val, function (n) {
          var f = clone(fpGet());
          f.tagWeights = f.tagWeights || {};
          f.tagWeights[tag] = n;
          L.settings.save({ frontPage: f });
        });
        var chip = elh('span', { class: 'chip tag-manager-chip' }, tag);
        L.util.applyTagColor(chip, tag);
        tbody.appendChild(elh('tr', null, [
          elh('td', null, chip),
          elh('td', { class: 'tag-col-num' }, inp),
          elh('td', { class: 'tag-col-actions' }, own !== undefined ? resetBtn('tagWeights', tag) : elh('span', null, '—'))
        ]));
      });
      tagWrap.appendChild(elh('table', { class: 'tag-manager-table front-page-table' }, [
        elh('thead', null, elh('tr', null, [
          elh('th', null, L.t('common.name')),
          elh('th', { class: 'tag-col-num' }, L.t('settings.front_page_col_weight')),
          elh('th', { class: 'tag-col-actions' })
        ])),
        tbody
      ]));
    }).catch(function (e) {
      while (tagWrap.firstChild) tagWrap.removeChild(tagWrap.firstChild);
      tagWrap.appendChild(elh('p', { class: 'hint' }, L.t('settings.error_load_tags_failed', { message: e.message })));
    });
  }

  /* ---- settings backup (export / import) ---- */

  function looksLikeSettings(obj) {
    if (!isPlainObject(obj)) return false;
    return ['sources', 'sourceGroups', 'tagRules', 'gazetteer', 'proxy', 'tagColors'].some(function (k) {
      return Object.prototype.hasOwnProperty.call(obj, k);
    });
  }

  function importSettingsFile(file) {
    file.text().then(function (txt) {
      var data;
      try { data = JSON.parse(txt); }
      catch (e) { L.util.toast(L.t('settings.error_import_invalid_json', { name: file.name })); return; }

      var incoming = null;
      if (isPlainObject(data) &&
          (data.format === 'lector-settings' || data.format === 'lector-archive') &&
          isPlainObject(data.settings)) {
        incoming = data.settings; // archive exports embed settings too
      } else if (looksLikeSettings(data)) {
        incoming = data; // raw settings object (e.g. hand-edited export)
      }
      if (!incoming) {
        L.util.toast(L.t('settings.error_import_unrecognized_format', { name: file.name }));
        return;
      }
      var nSources = Array.isArray(incoming.sources) ? incoming.sources.length : 0;
      if (!confirm(L.t('settings.confirm_import_settings', { name: file.name, count: nSources }))) return;
      L.settings.replace(incoming);
      L.settingsUI.render();
      L.util.toast(L.t('settings.toast_settings_imported', { count: nSources }));
    }).catch(function (err) {
      L.util.toast(L.t('settings.error_read_file_failed', { message: (err && err.message ? err.message : String(err)) }));
    });
  }

  function renderBackup(container) {
    var fileIn = elh('input', {
      type: 'file', accept: '.json,application/json', style: { display: 'none' },
      onchange: function (e) {
        var f = e.target.files && e.target.files[0];
        if (f) importSettingsFile(f);
        e.target.value = '';
      }
    });
    container.appendChild(sectionCard(L.t('settings.backup_title'), [
      elh('p', { class: 'hint' },
        L.t('settings.backup_hint')),
      elh('div', { class: 'row-actions' }, [
        elh('button', {
          type: 'button',
          onclick: function () {
            var payload = {
              format: 'lector-settings',
              version: 1,
              exportedAt: new Date().toISOString(),
              settings: L.settings.get()
            };
            L.util.download(
              'lector-settings-' + new Date().toISOString().slice(0, 10) + '.json',
              JSON.stringify(payload, null, 2), 'application/json');
            L.util.toast(L.t('settings.toast_settings_exported'));
          }
        }, L.t('settings.backup_export_button')),
        elh('button', {
          type: 'button',
          onclick: function () { fileIn.click(); }
        }, L.t('settings.backup_import_button')),
        fileIn
      ])
    ]));
  }

  /* ---- text (reader font) ---- */

  var FONT_FAMILIES = [
    { id: 'serif', label: L.t('settings.font_family_serif'), stack: 'var(--serif)' },
    { id: 'sans', label: L.t('settings.font_family_sans'), stack: 'var(--sans)' }
  ];

  function renderText(container) {
    var cfg = L.settings.get();

    var fontSel = elh('select', {
      onchange: function (e) { L.settings.save({ readerFontFamily: e.target.value }); }
    }, FONT_FAMILIES.map(function (f) {
      return elh('option', { value: f.id, selected: cfg.readerFontFamily === f.id }, f.label);
    }));

    var sizeIn = elh('input', {
      type: 'number', min: '0.8', max: '1.8', step: '0.05', value: cfg.readerFontSize,
      onchange: function (e) {
        var n = parseFloat(e.target.value);
        if (isNaN(n)) n = DEFAULTS.readerFontSize;
        if (n < 0.8) n = 0.8;
        if (n > 1.8) n = 1.8;
        e.target.value = n;
        L.settings.save({ readerFontSize: n });
      }
    });

    container.appendChild(sectionCard(L.t('common.text'), [
      elh('p', { class: 'hint' }, L.t('settings.text_hint')),
      elh('div', { class: 'form-grid' }, [
        field(L.t('settings.text_font_label'), fontSel),
        field(L.t('settings.text_font_size_label'), sizeIn)
      ])
    ]));
  }

  /* ---- playback (read aloud) ---- */

  var PLAYBACK_LANGS = ['en', 'es', 'ru', 'ja'];
  var PLAYBACK_RATES = [0.5, 1, 2, 3];
  var PLAYBACK_LANG_LABELS = {
    en: L.t('playback.lang_en'),
    es: L.t('playback.lang_es'),
    ru: L.t('playback.lang_ru'),
    ja: L.t('playback.lang_ja')
  };

  function renderPlayback(container) {
    var cfg = L.settings.get();
    var pb = cfg.playback || {};
    var engine = pb.engine === 'qwen' ? 'qwen' : 'browser';
    var synth = window.speechSynthesis;
    var voices = synth && synth.getVoices ? (synth.getVoices() || []) : [];
    var st = (L.playback && L.playback.state) ? L.playback.state() : {};

    function save(patch) {
      L.settings.save({ playback: patch });
      L.settingsUI.render();
    }

    var engineSel = elh('select', {
      onchange: function (e) {
        save({ engine: e.target.value });
        if (e.target.value === 'qwen' && L.playback && L.playback.refreshServer) {
          L.playback.refreshServer(function () { L.settingsUI.render(); });
        }
      }
    }, [
      elh('option', { value: 'browser', selected: engine === 'browser' }, L.t('playback.engine_browser')),
      elh('option', { value: 'qwen', selected: engine === 'qwen' }, L.t('playback.engine_qwen'))
    ]);

    var voiceSel = elh('select', {
      onchange: function (e) { save({ voiceURI: e.target.value }); }
    }, [elh('option', { value: '', selected: !pb.voiceURI }, L.t('playback.voice_auto'))].concat(
      voices.map(function (v) {
        return elh('option', { value: v.voiceURI, selected: pb.voiceURI === v.voiceURI },
          v.name + ' (' + v.lang + ')');
      })
    ));

    var langSel = elh('select', {
      onchange: function (e) { save({ lang: e.target.value }); }
    }, [elh('option', { value: 'auto', selected: !pb.lang || pb.lang === 'auto' }, L.t('playback.lang_auto'))].concat(
      PLAYBACK_LANGS.map(function (l) {
        return elh('option', { value: l, selected: pb.lang === l }, PLAYBACK_LANG_LABELS[l]);
      })
    ));

    var rateSel = elh('select', {
      onchange: function (e) { save({ rate: parseFloat(e.target.value) }); }
    }, PLAYBACK_RATES.map(function (r) {
      return elh('option', { value: String(r), selected: (pb.rate || 1) === r }, r + '\u00d7');
    }));

    var fields = [field(L.t('playback.engine_label'), engineSel)];
    var hints;

    if (engine === 'qwen') {
      var speakers = (st.speakers || []).map(function (id) { return { id: id, name: id }; });
      var speakerSel = elh('select', {
        onchange: function (e) { save({ qwenSpeaker: e.target.value }); }
      }, [elh('option', { value: '', selected: !pb.qwenSpeaker }, L.t('playback.qwen_speaker_auto'))].concat(
        speakers.map(function (s) {
          return elh('option', { value: s.id, selected: pb.qwenSpeaker === s.id }, s.name);
        })
      ));
      var urlIn = elh('input', {
        type: 'text', value: pb.qwenUrl || 'http://127.0.0.1:8094', spellcheck: 'false',
        onchange: function (e) {
          L.settings.save({ playback: { qwenUrl: e.target.value.trim() } });
          if (L.playback && L.playback.refreshServer) {
            L.playback.refreshServer(function () { L.settingsUI.render(); });
          }
        }
      });
      fields.push(field(L.t('playback.qwen_url_label'), urlIn));
      fields.push(field(L.t('playback.qwen_speaker_label'), speakerSel));
      if (st.supportsInstruct) {
        var instructIn = elh('input', {
          type: 'text', value: pb.qwenInstruct || '',
          onchange: function (e) { save({ qwenInstruct: e.target.value.trim() }); }
        });
        fields.push(field(L.t('playback.qwen_instruct_label'), instructIn, L.t('playback.qwen_instruct_hint')));
      }
      fields.push(field(L.t('playback.lang_label'), langSel));
      fields.push(field(L.t('playback.rate_label'), rateSel));

      var statusText;
      if (st.serverStatus === 'ok') {
        statusText = L.t('playback.qwen_status_ok', { model: st.serverModel || '?', device: st.serverDevice || '?' });
      } else if (st.serverStatus === 'loading') {
        statusText = L.t('playback.qwen_status_loading');
      } else if (st.serverStatus === 'down') {
        statusText = L.t('playback.qwen_status_down', { message: st.serverError || '?' });
      } else {
        statusText = L.t('playback.qwen_status_unknown');
      }
      var refreshBtn = elh('button', {
        type: 'button', class: 'btn',
        onclick: function () {
          if (L.playback && L.playback.refreshServer) {
            L.playback.refreshServer(function () { L.settingsUI.render(); });
          }
        }
      }, L.t('playback.qwen_refresh'));

      hints = [
        elh('p', { class: 'hint' }, L.t('playback.qwen_hint')),
        elh('p', { class: 'hint' }, L.t('playback.qwen_setup_hint')),
        elh('p', { class: 'hint' }, L.t('playback.qwen_status_label') + ': ' + statusText),
        elh('p', { class: 'hint' }, refreshBtn)
      ];
    } else {
      fields.push(field(L.t('playback.voice_label'), voiceSel));
      fields.push(field(L.t('playback.lang_label'), langSel));
      fields.push(field(L.t('playback.rate_label'), rateSel));

      hints = [elh('p', { class: 'hint' }, L.t('playback.hint'))];
      if (!synth) hints.push(elh('p', { class: 'hint' }, L.t('playback.unsupported')));
      else if (!voices.length) hints.push(elh('p', { class: 'hint' }, L.t('playback.voices_missing')));
      else hints.push(elh('p', { class: 'hint' }, L.t('playback.fallback_voice_hint')));

      /* Chromium fills the voice list asynchronously: re-render once it lands */
      if (synth && !voices.length && synth.addEventListener) {
        var once = function () {
          synth.removeEventListener('voiceschanged', once);
          if (L.settingsUI && L.settingsUI.render) L.settingsUI.render();
        };
        synth.addEventListener('voiceschanged', once);
      }
    }

    container.appendChild(sectionCard(L.t('playback.tab'), hints.concat([
      elh('div', { class: 'form-grid' }, fields),
      elh('div', { class: 'toggle-grid' }, [
        checkboxRow(L.t('playback.read_title_label'), pb.readTitle !== false, function (v) {
          save({ readTitle: v });
        }),
        checkboxRow(L.t('playback.highlight_label'), pb.highlight !== false, function (v) {
          save({ highlight: v });
        })
      ])
    ])));
  }

  /* ---- log ---- */

  function renderLog(container) {
    var entries = L.log ? L.log.entries().slice().reverse() : [];
    var rows = entries.map(function (e) {
      return elh('div', { class: 'log-row log-' + e.level }, [
        elh('span', { class: 'log-time' }, L.util.fmtDate(e.t)),
        elh('span', { class: 'log-level' }, e.level),
        elh('span', { class: 'log-msg' }, e.msg + (e.detail ? ' — ' + e.detail : ''))
      ]);
    });
    container.appendChild(sectionCard(L.t('settings.log_title'), [
      elh('p', { class: 'hint' }, L.t('settings.log_hint')),
      elh('div', { class: 'row-actions' }, [
        elh('button', {
          type: 'button',
          onclick: function () { L.log.clear(); L.settingsUI.render(); }
        }, L.t('settings.log_clear_button')),
        elh('button', {
          type: 'button',
          onclick: function () {
            L.util.download('lector-log.json', JSON.stringify(L.log.entries(), null, 2), 'application/json');
          }
        }, L.t('settings.log_export_button'))
      ]),
      rows.length ? elh('div', { class: 'log-list' }, rows) : elh('p', { class: 'hint' }, L.t('settings.log_no_entries'))
    ]));
  }

  function renderDanger(container) {
    container.appendChild(sectionCard(L.t('settings.danger_title'), [
      elh('p', { class: 'hint' }, L.t('settings.danger_hint')),
      elh('button', {
        type: 'button', class: 'btn-danger',
        onclick: function () {
          if (!confirm(L.t('settings.confirm_clear_archive'))) return;
          L.store.clearArticles().then(function () {
            L.bus.emit('articles-changed');
            L.util.toast(L.t('settings.toast_archive_cleared'));
          }).catch(function (e) {
            L.util.toast(L.t('settings.error_clear_archive_failed', { message: e.message }));
          });
        }
      }, L.t('settings.danger_clear_archive_button'))
    ]));
  }

  /* ---- schedule ---- */

  var INTERVALS = [5, 15, 30, 60, 120, 240, 720, 1440];

  function intervalLabel(min) {
    if (!min) return L.t('schedule.every_off');
    if (min < 60) return L.t('schedule.every_minutes', { n: min });
    if (min === 60) return L.t('schedule.every_hour_one');
    return L.t('schedule.every_hours', { n: Math.round(min / 60) });
  }

  function dayLabels() {
    return [
      L.t('schedule.day_sun'), L.t('schedule.day_mon'), L.t('schedule.day_tue'),
      L.t('schedule.day_wed'), L.t('schedule.day_thu'), L.t('schedule.day_fri'),
      L.t('schedule.day_sat')
    ];
  }

  /**
   * Interval / window / weekday inputs over a raw schedule block.
   * `allowInherit` adds an "use default" option that reads back as everyMin null
   * (null rather than a deleted key: L.settings.save deep-merges and never prunes).
   * `readSchedule()` returns the edited block (not `value` — that name collides
   * with the DOM property on form elements); `onLive` fires on every change so
   * the global tab can persist immediately.
   */
  function scheduleFields(raw, allowInherit, onLive) {
    raw = raw || {};
    var current = (raw.everyMin === null || raw.everyMin === undefined || raw.everyMin === '')
      ? (allowInherit ? '' : 0)
      : parseInt(raw.everyMin, 10) || 0;

    var opts = [];
    if (allowInherit) opts.push(elh('option', { value: '', selected: current === '' }, L.t('schedule.every_inherit')));
    opts.push(elh('option', { value: '0', selected: current === 0 }, L.t('schedule.every_off')));
    INTERVALS.forEach(function (m) {
      opts.push(elh('option', { value: String(m), selected: current === m }, intervalLabel(m)));
    });
    var everySel = elh('select', { onchange: fire }, opts);

    var fromIn = elh('input', { type: 'time', value: raw.activeFrom || '', onchange: fire });
    var toIn = elh('input', { type: 'time', value: raw.activeTo || '', onchange: fire });

    var days = L.schedule.normDays(raw.days);
    var dayBoxes = dayLabels().map(function (label, i) {
      return elh('label', { class: 'chk schedule-day' }, [
        elh('input', {
          type: 'checkbox', checked: days.indexOf(i) !== -1,
          'data-day': String(i), onchange: fire
        }),
        elh('span', null, label)
      ]);
    });

    function value() {
      var chosen = [];
      dayBoxes.forEach(function (box, i) {
        if (box.querySelector('input').checked) chosen.push(i);
      });
      return {
        everyMin: everySel.value === '' ? null : parseInt(everySel.value, 10),
        activeFrom: fromIn.value || '',
        activeTo: toIn.value || '',
        days: chosen
      };
    }

    function fire() { if (onLive) onLive(value()); }

    var wrap = elh('div', { class: 'schedule-fields' }, [
      elh('div', { class: 'form-grid' }, [
        field(L.t('schedule.every_label'), everySel),
        field(L.t('schedule.active_from_label'), fromIn),
        field(L.t('schedule.active_to_label'), toIn)
      ]),
      elh('label', { class: 'field' }, [
        elh('span', { class: 'field-label' }, L.t('schedule.days_label')),
        elh('div', { class: 'schedule-days' }, dayBoxes),
        elh('span', { class: 'field-hint' }, L.t('schedule.window_hint'))
      ])
    ]);
    wrap.readSchedule = value;
    return wrap;
  }

  /** One row of the per-group summary table. */
  function scheduleRow(cfg, key, name) {
    var eff = L.schedule.effectiveCfg(cfg, key);
    var inherits = !L.schedule.hasOverride(cfg, key);
    var last = L.schedule.lastRunFor(key);
    var next = L.schedule.nextRunFor(key);
    var intervalText = eff
      ? intervalLabel(eff.everyMin) + (inherits ? ' · ' + L.t('schedule.inherited_suffix') : '')
      : (cfg.schedule && cfg.schedule.enabled ? L.t('schedule.every_off') : L.t('schedule.master_off'));
    return elh('tr', null, [
      elh('td', null, name),
      elh('td', null, intervalText),
      elh('td', null, last ? L.util.relTime(last) : L.t('schedule.never')),
      elh('td', null, next ? L.util.relTime(next.toISOString()) : '—')
    ]);
  }

  function renderSchedule(container) {
    var cfg = L.settings.get();
    var sch = cfg.schedule || {};

    var fields = scheduleFields(sch, false, function (v) {
      L.settings.save({ schedule: v });
      L.settingsUI.render();
    });

    var groups = (cfg.sourceGroups || []).map(function (g) {
      return scheduleRow(cfg, g.id, g.name);
    });
    groups.push(scheduleRow(cfg, L.schedule.UNGROUPED, L.t('sources.ungrouped')));

    container.appendChild(sectionCard(L.t('schedule.title'), [
      elh('p', { class: 'hint' }, L.t('schedule.hint')),
      elh('div', { class: 'toggle-grid' }, [
        checkboxRow(L.t('schedule.enabled_label'), sch.enabled, function (v) {
          L.settings.save({ schedule: { enabled: v } });
          L.settingsUI.render();
        })
      ]),
      fields,
      elh('table', { class: 'schedule-table' }, [
        elh('thead', null, elh('tr', null, [
          elh('th', null, L.t('schedule.table_group')),
          elh('th', null, L.t('schedule.table_interval')),
          elh('th', null, L.t('schedule.table_last')),
          elh('th', null, L.t('schedule.table_next'))
        ])),
        elh('tbody', null, groups)
      ]),
      elh('p', { class: 'hint' }, L.t('schedule.per_group_hint'))
    ]));
  }

  /* ---- tabs ---- */

  var TABS = [
    { id: 'general', label: L.t('settings.general_title'), render: renderGeneral },
    { id: 'frontpage', label: L.t('settings.front_page_title'), render: renderFrontPage },
    { id: 'text', label: L.t('common.text'), render: renderText },
    { id: 'playback', label: L.t('playback.tab'), render: renderPlayback },
    { id: 'schedule', label: L.t('schedule.tab'), render: renderSchedule },
    { id: 'tags', label: L.t('common.all_tags'), render: function (c) { renderTagManager(c); renderTagRules(c); } },
    { id: 'gazetteer', label: L.t('settings.tab_gazetteer'), render: renderGazetteer },
    { id: 'log', label: L.t('settings.tab_log'), render: renderLog },
    { id: 'danger', label: L.t('settings.danger_title'), render: renderDanger }
  ];
  var activeTab = 'general';

  L.settingsUI = {
    /* reused by the group editor in sources.js for per-group overrides */
    scheduleFields: scheduleFields,
    intervalLabel: intervalLabel,
    init: function () {
      L.settingsUI.render();
    },
    render: function () {
      var container = document.getElementById('settings-container');
      if (!container) return;
      /* preserve focus target is not needed; full re-render is fine for row editors */
      container.innerHTML = '';
      container.appendChild(elh('div', { class: 'settings-tabs', role: 'tablist' }, TABS.map(function (t) {
        return elh('button', {
          type: 'button', role: 'tab',
          class: t.id === activeTab ? 'active' : '',
          'aria-selected': t.id === activeTab ? 'true' : 'false',
          onclick: function () { activeTab = t.id; L.settingsUI.render(); }
        }, t.label);
      })));
      var tab = TABS.filter(function (t) { return t.id === activeTab; })[0] || TABS[0];
      tab.render(container);
    }
  };
})();
