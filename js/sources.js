/* Lector — sources.js : L.sourcesUI (top-level Sources section).
 * Source CRUD (moved out of settings.js) + source groups {id, name, color}.
 * Plain JS, no modules. Attaches to window.L.
 */
window.L = window.L || {};

(function () {
  'use strict';

  var elh = function () { return L.util.el.apply(null, arguments); };

  function field(labelText, input, hint, extraClass) {
    var kids = [elh('span', { class: 'field-label' }, labelText), input];
    if (hint) kids.push(elh('span', { class: 'field-hint' }, hint));
    return elh('label', { class: extraClass ? 'field ' + extraClass : 'field' }, kids);
  }

  function clone(v) { return JSON.parse(JSON.stringify(v)); }

  /**
   * Token editor for a '|'-separated regexp list. Enter, '|' or blur commits
   * the typed text as a token; ✕ removes; clicking a token loads it back for
   * editing. value() returns tokens (plus any pending text) joined with '|'.
   */
  function tokenField(initialValue, placeholder) {
    var tokens = String(initialValue || '').split('|')
      .map(function (t) { return t.trim(); }).filter(Boolean);

    var input = elh('input', { type: 'text', class: 'token-input', placeholder: placeholder || '' });
    var wrap = elh('div', {
      class: 'token-field',
      onclick: function (e) { if (e.target === wrap) input.focus(); }
    });

    function render() {
      while (wrap.firstChild) wrap.removeChild(wrap.firstChild);
      tokens.forEach(function (tok, i) {
        wrap.appendChild(elh('span', { class: 'chip token-chip' }, [
          /* mousedown (not click) so the input's blur-commit can't re-render
             and destroy this button before the click lands */
          elh('button', {
            type: 'button', class: 'chip-label', title: L.t('settings.tokenfield_edit_token_title'),
            onmousedown: function (e) {
              e.preventDefault();
              if (!commit()) return;
              tokens.splice(i, 1);
              input.value = tok;
              render();
              input.focus();
            }
          }, tok),
          elh('button', {
            type: 'button', class: 'chip-remove', title: L.t('settings.tokenfield_remove_token_title'),
            onmousedown: function (e) {
              e.preventDefault();
              tokens.splice(i, 1);
              render();
            }
          }, '✕')
        ]));
      });
      wrap.appendChild(input);
    }

    function commit() {
      var parts = input.value.split('|')
        .map(function (t) { return t.trim(); }).filter(Boolean);
      if (!parts.length) { input.value = ''; return true; }
      for (var i = 0; i < parts.length; i++) {
        try { new RegExp(parts[i]); }
        catch (err) { L.util.toast(L.t('settings.error_invalid_regexp_token', { pattern: parts[i], message: err.message })); return false; }
      }
      parts.forEach(function (p) { tokens.push(p); });
      input.value = '';
      render();
      return true;
    }

    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === '|') {
        if (e.key === 'Enter' && !input.value.trim()) return; // empty Enter submits the form
        e.preventDefault();
        commit();
      } else if (e.key === 'Backspace' && !input.value && tokens.length) {
        input.value = tokens.pop();
        render();
        input.focus();
      }
    });
    input.addEventListener('blur', commit);
    /* '|' can only appear via paste (typing it is intercepted above) — split right away */
    input.addEventListener('input', function () {
      if (input.value.indexOf('|') !== -1) commit();
    });

    render();
    return {
      el: wrap,
      value: function () {
        var all = tokens.slice();
        var pending = input.value.trim();
        if (pending) all.push(pending);
        return all.join('|');
      }
    };
  }

  /* ---- sources ---- */

  function blankSource() {
    return {
      id: L.util.uid(),
      name: '', enabled: true, type: 'rss', url: '', siteUrl: '', baseUrl: '',
      channelId: '', excludeUrl: '', excludeTitle: '',
      proxyMode: '', proxyUrl: '',
      // All selectors optional — the fetcher's heuristic chain handles
      // unconfigured sources; selectors only override/precede it.
      scrape: {
        item: '', title: '', link: '', linkAttr: '',
        summary: '', date: '', dateAttr: '',
        image: '', imageAttr: '', content: '',
        exclude: [], contentList: [], contentMode: 'primary'
      },
      defaultTags: [], location: null, groupId: null,
      autoFullText: undefined,
      includeCategories: []
    };
  }

  function sourceForm(source, onSubmit, onCancel) {
    var s = L.settings.deepMerge(blankSource(), source || {});
    if (!source) s.id = L.util.uid(); else s.id = source.id;

    var nameIn = elh('input', { type: 'text', value: s.name, required: true, placeholder: L.t('settings.source_name_placeholder') });
    var typeSel = elh('select', null, ['rss', 'scrape', 'youtube'].map(function (t) {
      return elh('option', { value: t, selected: s.type === t }, t);
    }));
    var urlIn = elh('input', { type: 'url', value: s.url, placeholder: L.t('settings.source_url_placeholder') });
    var siteUrlIn = elh('input', { type: 'url', value: s.siteUrl || '', placeholder: L.t('settings.source_site_url_placeholder') });
    var baseUrlIn = elh('input', { type: 'url', value: s.baseUrl || '', placeholder: L.t('settings.source_base_url_placeholder') });
    var channelIn = elh('input', { type: 'text', value: s.channelId || '', placeholder: L.t('settings.source_channel_id_placeholder') });
    var excludeIn = tokenField(s.excludeUrl || '', L.t('settings.source_exclude_url_placeholder'));
    var excludeTitleIn = tokenField(
      Array.isArray(s.excludeTitle) ? s.excludeTitle.join('|') : (s.excludeTitle || ''),
      L.t('settings.source_exclude_title_placeholder'));
    var tagsIn = elh('input', { type: 'text', value: (s.defaultTags || []).join(', '), placeholder: L.t('settings.source_tags_placeholder') });
    var locIn = elh('input', { type: 'text', value: s.location || '', placeholder: L.t('settings.source_location_placeholder') });
    var enabledIn = elh('input', { type: 'checkbox', checked: s.enabled !== false });
    var autoFullTextIn = elh('input', { type: 'checkbox', checked: s.autoFullText !== false });

    var sc = s.scrape || {};
    var scrapeInputs = {};
    var scrapeFields = [
      ['item', L.t('settings.scrape_field_item_label'), L.t('settings.scrape_field_item_hint')],
      ['title', L.t('settings.scrape_field_title_label'), L.t('settings.scrape_field_title_hint')],
      ['link', L.t('settings.scrape_field_link_label'), L.t('settings.scrape_field_link_hint')],
      ['linkAttr', L.t('settings.scrape_field_linkattr_label'), L.t('settings.scrape_field_linkattr_hint')],
      ['summary', L.t('settings.scrape_field_summary_label'), L.t('settings.scrape_field_summary_hint')],
      ['date', L.t('settings.scrape_field_date_label'), L.t('settings.scrape_field_date_hint')],
      ['dateAttr', L.t('settings.scrape_field_dateattr_label'), L.t('settings.scrape_field_dateattr_hint')],
      ['image', L.t('settings.scrape_field_image_label'), L.t('settings.scrape_field_image_hint')],
      ['imageAttr', L.t('settings.scrape_field_imageattr_label'), L.t('settings.scrape_field_imageattr_hint')],
      ['content', L.t('settings.scrape_field_content_label'), L.t('settings.scrape_field_content_hint')]
    ];
    var scrapeGrid = elh('div', { class: 'scrape-grid' }, scrapeFields.map(function (f) {
      var input = elh('input', { type: 'text', value: sc[f[0]] != null ? sc[f[0]] : '', placeholder: f[2] });
      scrapeInputs[f[0]] = input;
      return field(f[1], input);
    }));

    var excludeSelIn = elh('textarea', {
      rows: 2, class: 'wide',
      placeholder: L.t('settings.scrape_field_content_list_placeholder')
    }, (Array.isArray(sc.exclude) ? sc.exclude : []).join('\n'));
    var excludeSelField = field(L.t('settings.scrape_field_exclude_selectors_label'), excludeSelIn,
      L.t('settings.scrape_field_exclude_selectors_hint'), 'field-full');

    var contentListIn = elh('textarea', {
      rows: 3, class: 'wide',
      placeholder: L.t('settings.scrape_field_content_list_placeholder')
    }, (Array.isArray(sc.contentList) ? sc.contentList : []).join('\n'));
    var contentModeSel = elh('select', null, [
      ['primary', L.t('settings.scrape_field_content_mode_primary')],
      ['fallback', L.t('settings.scrape_field_content_mode_fallback')]
    ].map(function (m) {
      return elh('option', { value: m[0], selected: (sc.contentMode || 'primary') === m[0] }, m[1]);
    }));
    var contentListField = field(L.t('settings.scrape_field_content_list_label'), contentListIn,
      L.t('settings.scrape_field_content_list_hint'), 'field-full');
    var contentModeField = field(L.t('settings.scrape_field_content_mode_label'), contentModeSel);

    var urlField = field(L.t('settings.source_url_field_label'), urlIn);
    var siteUrlField = field(L.t('settings.source_site_url_field_label'), siteUrlIn,
      L.t('settings.source_site_url_field_hint'), 'field-full');
    var baseUrlField = field(L.t('settings.source_base_url_field_label'), baseUrlIn,
      L.t('settings.source_base_url_field_hint'), 'field-full');
    var channelField = field(L.t('settings.source_channel_field_label'), channelIn, L.t('settings.source_channel_field_hint'));

    var PROXY_MODES = [
      ['', L.t('settings.proxy_mode_default')],
      ['none', L.t('settings.proxy_mode_none')],
      ['google', L.t('settings.proxy_mode_google')],
      ['custom', L.t('settings.custom_proxy_url_label')]
    ];
    var proxyModeSel = elh('select', null, PROXY_MODES.map(function (m) {
      return elh('option', { value: m[0], selected: (s.proxyMode || '') === m[0] }, m[1]);
    }));
    var proxyUrlIn = elh('input', {
      type: 'text', value: s.proxyUrl || '', class: 'wide',
      placeholder: L.t('settings.source_custom_proxy_url_placeholder')
    });
    var proxyUrlField = field(L.t('settings.custom_proxy_url_label'), proxyUrlIn, L.t('settings.proxy_url_hint'));
    var proxyBlock = elh('details', { class: 'proxy-block', open: !!(s.proxyMode) }, [
      elh('summary', null, L.t('settings.source_proxy_summary')),
      field(L.t('settings.source_proxy_fetch_through_label'), proxyModeSel,
        L.t('settings.source_proxy_fetch_through_hint')),
      proxyUrlField
    ]);

    function syncProxyVisibility() {
      proxyUrlField.style.display = proxyModeSel.value === 'custom' ? '' : 'none';
    }
    proxyModeSel.addEventListener('change', syncProxyVisibility);
    syncProxyVisibility();
    var scrapeBlock = elh('details', { class: 'scrape-block' }, [
      elh('summary', null, L.t('settings.source_scrape_legend')),
      scrapeGrid,
      excludeSelField,
      contentListField,
      contentModeField
    ]);

    /* Category whitelist: known list seeds from the saved selection so
       categories that vanished from the feed stay visible and checked. */
    var selectedCats = (s.includeCategories || []).slice();
    var knownCats = selectedCats.slice();
    var catSortAsc = true;
    var catList = elh('div', { class: 'category-list' });
    var catStatus = elh('span', { class: 'field-hint' }, '');
    var loadCatsBtn = elh('button', { type: 'button' }, L.t('settings.load_categories_button'));
    var catSearchIn = elh('input', {
      type: 'search', class: 'category-search',
      placeholder: L.t('settings.category_search_placeholder'),
      oninput: function () { renderCats(); }
    });
    var catSortBtn = elh('button', {
      type: 'button', class: 'category-sort', title: L.t('settings.category_sort_title'),
      onclick: function () { catSortAsc = !catSortAsc; renderCats(); }
    }, L.t('settings.category_sort_asc'));
    var catControls = elh('div', { class: 'category-controls' }, [catSearchIn, catSortBtn]);

    function catSelected(cat) {
      return selectedCats.some(function (c) { return c.toLowerCase() === cat.toLowerCase(); });
    }
    function renderCats() {
      while (catList.firstChild) catList.removeChild(catList.firstChild);
      catControls.style.display = knownCats.length ? '' : 'none';
      catSortBtn.textContent = catSortAsc
        ? L.t('settings.category_sort_asc') : L.t('settings.category_sort_desc');
      var q = catSearchIn.value.trim().toLowerCase();
      knownCats
        .filter(function (cat) { return !q || cat.toLowerCase().indexOf(q) !== -1; })
        .sort(function (a, b) {
          var cmp = a.toLowerCase() < b.toLowerCase() ? -1 : 1;
          return catSortAsc ? cmp : -cmp;
        })
        .forEach(function (cat) {
          var cb = elh('input', {
            type: 'checkbox', checked: catSelected(cat),
            onchange: function () {
              selectedCats = selectedCats.filter(function (c) { return c.toLowerCase() !== cat.toLowerCase(); });
              if (cb.checked) selectedCats.push(cat);
            }
          });
          catList.appendChild(elh('label', { class: 'chk category-item' }, [cb, elh('span', null, cat)]));
        });
    }
    renderCats();

    loadCatsBtn.addEventListener('click', function () {
      var url = urlIn.value.trim();
      if (!url) { L.util.toast(L.t('settings.error_load_categories_url_required')); return; }
      loadCatsBtn.disabled = true;
      loadCatsBtn.textContent = L.t('settings.load_categories_loading');
      catStatus.textContent = '';
      L.fetcher.discoverCategories({
        type: 'rss', name: nameIn.value.trim(), url: url,
        proxyMode: proxyModeSel.value, proxyUrl: proxyUrlIn.value.trim()
      }).then(function (cats) {
        cats.forEach(function (cat) {
          if (!knownCats.some(function (c) { return c.toLowerCase() === cat.toLowerCase(); })) knownCats.push(cat);
        });
        if (!knownCats.length) catStatus.textContent = L.t('settings.load_categories_none');
        renderCats();
      }).catch(function (err) {
        L.util.toast(L.t('settings.error_load_categories_failed', { message: err && err.message ? err.message : String(err) }));
      }).then(function () {
        loadCatsBtn.disabled = false;
        loadCatsBtn.textContent = L.t('settings.load_categories_button');
      });
    });

    var categoriesField = field(L.t('settings.source_field_categories'),
      elh('div', { class: 'category-picker' }, [loadCatsBtn, catControls, catList, catStatus]),
      L.t('settings.source_field_categories_hint'), 'field-full');

    function syncVisibility() {
      var t = typeSel.value;
      channelField.style.display = t === 'youtube' ? '' : 'none';
      // For type 'scrape' the url IS the page, so siteUrl is redundant.
      siteUrlField.style.display = t === 'rss' ? '' : 'none';
      baseUrlField.style.display = t === 'youtube' ? 'none' : '';
      scrapeBlock.style.display = t === 'youtube' ? 'none' : '';
      categoriesField.style.display = t === 'rss' ? '' : 'none';
    }
    typeSel.addEventListener('change', syncVisibility);
    syncVisibility();

    var form = elh('form', {
      class: 'source-form',
      onsubmit: function (e) {
        e.preventDefault();
        if (!nameIn.value.trim()) { L.util.toast(L.t('settings.error_source_name_required')); return; }
        var excludeUrl = excludeIn.value();
        var excludeTitle = excludeTitleIn.value();
        var badPattern = null;
        [excludeUrl, excludeTitle].forEach(function (p) {
          if (!p || badPattern) return;
          try { new RegExp(p); } catch (err) { badPattern = err.message; }
        });
        if (badPattern) {
          L.util.toast(L.t('settings.error_invalid_exclude_regexp', { message: badPattern }));
          return;
        }
        var out = {
          id: s.id,
          name: nameIn.value.trim(),
          enabled: !!enabledIn.checked,
          type: typeSel.value,
          url: urlIn.value.trim(),
          siteUrl: typeSel.value === 'rss' ? siteUrlIn.value.trim() : '',
          baseUrl: baseUrlIn.value.trim(),
          channelId: channelIn.value.trim(),
          excludeUrl: excludeUrl,
          excludeTitle: excludeTitle,
          proxyMode: proxyModeSel.value,
          proxyUrl: proxyUrlIn.value.trim(),
          scrape: {},
          defaultTags: tagsIn.value.split(',').map(function (t) { return t.trim().toLowerCase(); }).filter(Boolean),
          location: locIn.value.trim() || null,
          groupId: s.groupId || null,
          autoFullText: autoFullTextIn.checked ? undefined : false,
          includeCategories: selectedCats.slice()
        };
        Object.keys(scrapeInputs).forEach(function (k) { out.scrape[k] = scrapeInputs[k].value.trim(); });
        out.scrape.exclude = excludeSelIn.value.split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
        out.scrape.contentList = contentListIn.value.split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
        out.scrape.contentMode = contentModeSel.value;
        onSubmit(out);
      }
    }, [
      elh('label', { class: 'chk settings-chk' }, [enabledIn, elh('span', null, L.t('settings.source_field_enabled'))]),
      elh('label', { class: 'chk settings-chk' }, [autoFullTextIn, elh('span', null, L.t('settings.source_field_auto_full_text'))]),
      elh('div', { class: 'form-grid' }, [
        field(L.t('common.name'), nameIn),
        field(L.t('settings.source_field_type'), typeSel),
        urlField,
        siteUrlField,
        baseUrlField,
        channelField,
        field(L.t('settings.source_field_exclude_urls'), excludeIn.el, L.t('settings.source_field_exclude_urls_hint'), 'field-full'),
        field(L.t('settings.source_field_exclude_titles'), excludeTitleIn.el, L.t('settings.source_field_exclude_titles_hint'), 'field-full'),
        categoriesField,
        field(L.t('settings.source_field_default_tags'), tagsIn),
        field(L.t('settings.source_field_default_location'), locIn)
      ]),
      proxyBlock,
      scrapeBlock,
      elh('div', { class: 'form-actions' }, [
        elh('button', { type: 'submit', class: 'btn-primary' }, source ? L.t('settings.source_save_button') : L.t('settings.source_add_button')),
        elh('button', {
          type: 'button', onclick: function () { onCancel(); }
        }, L.t('settings.cancel_button'))
      ])
    ]);
    return form;
  }

  /* ---- groups ---- */

  function groupById(cfg, id) {
    return (cfg.sourceGroups || []).filter(function (g) { return g.id === id; })[0] || null;
  }

  function openGroupEditor(group) {
    var isNew = !group;

    var nameIn = elh('input', { type: 'text', value: group ? group.name : '', maxlength: '40' });
    var colorIn = elh('input', { type: 'color', value: (group && group.color) || '#0E6E66' });
    /* per-group schedule override; 'use default' reads back as everyMin null */
    var schedFields = L.settingsUI.scheduleFields((group && group.schedule) || null, true, null);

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
      var name = String(nameIn.value || '').trim();
      if (!name) { L.util.toast(L.t('sources.error_group_name_empty')); return; }
      var color = /^#[0-9a-f]{6}$/i.test(colorIn.value) ? colorIn.value : '#0E6E66';
      var sched = schedFields.readSchedule();
      var groups = clone(L.settings.get().sourceGroups || []);
      if (isNew) {
        groups.push({ id: L.util.uid(), name: name, color: color, schedule: sched });
      } else {
        groups = groups.map(function (g) {
          return g.id === group.id ? { id: g.id, name: name, color: color, schedule: sched } : g;
        });
      }
      L.settings.save({ sourceGroups: groups });
      L.util.toast(L.t('sources.toast_group_saved'));
      closeEditor();
      render();
    }

    nameIn.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') save();
    });

    overlay.appendChild(elh('div', { class: 'tag-editor' }, [
      elh('h3', null, isNew ? L.t('sources.group_editor_title_new') : L.t('sources.group_editor_title_edit')),
      field(L.t('common.name'), nameIn),
      elh('label', { class: 'field' }, [
        elh('span', { class: 'field-label' }, L.t('sources.group_color_label')),
        colorIn
      ]),
      elh('h4', { class: 'group-editor-subhead' }, L.t('schedule.group_section')),
      schedFields,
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

  /** Schedule override editor for the Ungrouped pseudo-group (no group record
   *  to hang it off, so it is stored at settings.schedule.ungrouped). */
  function openUngroupedScheduleEditor() {
    var raw = (L.settings.get().schedule || {}).ungrouped || null;
    var schedFields = L.settingsUI.scheduleFields(raw, true, null);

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
      L.settings.save({ schedule: { ungrouped: schedFields.readSchedule() } });
      L.util.toast(L.t('schedule.toast_saved'));
      closeEditor();
      render();
    }

    overlay.appendChild(elh('div', { class: 'tag-editor' }, [
      elh('h3', null, L.t('schedule.ungrouped_editor_title')),
      schedFields,
      elh('div', { class: 'row-actions tag-editor-actions' }, [
        elh('button', { type: 'button', onclick: closeEditor }, L.t('settings.cancel_button')),
        elh('button', { type: 'button', class: 'btn-primary', onclick: save }, L.t('settings.save_button'))
      ])
    ]));
    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKey);
  }

  function deleteGroup(group) {
    if (!confirm(L.t('sources.confirm_delete_group', { name: group.name }))) return;
    var cfg = L.settings.get();
    var groups = (cfg.sourceGroups || []).filter(function (g) { return g.id !== group.id; });
    var sources = cfg.sources.map(function (s) {
      if (s.groupId !== group.id) return s;
      var c = clone(s); c.groupId = null; return c;
    });
    L.settings.save({ sourceGroups: groups, sources: sources });
    L.util.toast(L.t('sources.toast_group_deleted', { name: group.name }));
    render();
  }

  /* ---- drag & drop ---- */

  var dragState = null; // { kind: 'source'|'group', id: string } while a drag is in flight

  function clearDropHints() {
    document.querySelectorAll('.source-group.drag-over').forEach(function (b) {
      b.classList.remove('drag-over');
    });
  }

  function reorderGroups(dragId, targetId) {
    if (dragId === targetId) return;
    var groups = clone(L.settings.get().sourceGroups || []);
    var from = -1, to = -1;
    groups.forEach(function (g, i) {
      if (g.id === dragId) from = i;
      if (g.id === targetId) to = i;
    });
    if (from === -1 || to === -1) return;
    var moved = groups.splice(from, 1)[0];
    groups.splice(to, 0, moved);
    L.settings.save({ sourceGroups: groups });
    render();
  }

  /** Make a group block accept dropped source rows (assign) and group headers (reorder). */
  function makeDropTarget(block, group) {
    function accepts() {
      if (!dragState) return false;
      if (dragState.kind === 'source') return true;
      return !!group && dragState.id !== group.id; // groups reorder onto other groups only
    }
    block.addEventListener('dragover', function (e) {
      if (!accepts()) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      block.classList.add('drag-over');
    });
    block.addEventListener('dragleave', function (e) {
      if (e.relatedTarget && block.contains(e.relatedTarget)) return;
      block.classList.remove('drag-over');
    });
    block.addEventListener('drop', function (e) {
      if (!accepts()) return;
      e.preventDefault();
      var st = dragState;
      dragState = null;
      clearDropHints();
      if (st.kind === 'source') moveSourceToGroup(st.id, group ? group.id : null);
      else reorderGroups(st.id, group.id);
    });
  }

  /* ---- source rows ---- */

  function saveSources(sources) {
    L.settings.save({ sources: sources });
  }

  function moveSourceToGroup(srcId, groupId) {
    var sources = L.settings.get().sources.map(function (s) {
      if (s.id !== srcId) return s;
      var c = clone(s); c.groupId = groupId || null; return c;
    });
    saveSources(sources);
    render();
  }

  function groupSelect(src, cfg) {
    var opts = [elh('option', { value: '', selected: !src.groupId }, L.t('sources.ungrouped'))]
      .concat((cfg.sourceGroups || []).map(function (g) {
        return elh('option', { value: g.id, selected: src.groupId === g.id }, g.name);
      }));
    return elh('select', {
      class: 'source-group-select',
      onchange: function (e) { moveSourceToGroup(src.id, e.target.value); }
    }, opts);
  }

  function sourceRow(src, cfg) {
    if (editingSourceId === src.id) {
      return sourceForm(src, function (updated) {
        var sources = cfg.sources.map(function (x) { return x.id === updated.id ? updated : x; });
        editingSourceId = null;
        saveSources(sources);
        render();
        L.util.toast(L.t('settings.toast_source_saved'));
      }, function () { editingSourceId = null; render(); });
    }
    /* drag starts from the ⋮⋮ handle only: handle mousedown arms the row,
       dragend/mouseup disarm it, so buttons and the select stay inert */
    var handle = elh('span', { class: 'drag', title: L.t('sources.drag_source_title') }, '⋮⋮');
    var row = elh('div', {
      class: 'source-row',
      ondragstart: function (e) {
        dragState = { kind: 'source', id: src.id };
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', src.id);
        e.currentTarget.classList.add('dragging');
      },
      ondragend: function (e) {
        dragState = null;
        e.currentTarget.classList.remove('dragging');
        e.currentTarget.removeAttribute('draggable');
        clearDropHints();
      }
    }, [
      handle,
      elh('label', { class: 'chk' }, [
        elh('input', {
          type: 'checkbox', checked: src.enabled !== false,
          onchange: function (e) {
            var sources = L.settings.get().sources.map(function (x) {
              if (x.id !== src.id) return x;
              var c = clone(x); c.enabled = e.target.checked; return c;
            });
            saveSources(sources);
          }
        })
      ]),
      elh('div', { class: 'source-meta' }, [
        elh('strong', null, src.name || L.t('settings.source_unnamed')),
        elh('span', { class: 'source-sub' }, src.type + ' · ' + (src.url || src.channelId || ''))
      ]),
      elh('div', { class: 'source-actions' }, [
        groupSelect(src, cfg),
        elh('button', { type: 'button', onclick: function () { editingSourceId = src.id; render(); } }, L.t('settings.edit_button')),
        elh('button', {
          type: 'button', class: 'btn-danger-ghost',
          onclick: function () {
            if (!confirm(L.t('settings.confirm_delete_source', { name: src.name }))) return;
            var sources = L.settings.get().sources.filter(function (x) { return x.id !== src.id; });
            editingSourceId = null;
            saveSources(sources);
            render();
          }
        }, L.t('settings.delete_button'))
      ])
    ]);
    handle.addEventListener('mousedown', function () { row.setAttribute('draggable', 'true'); });
    row.addEventListener('mouseup', function () { row.removeAttribute('draggable'); });
    return row;
  }

  /* ---- group blocks ---- */

  var COLLAPSE_KEY = 'lector.collapsedSourceGroups';
  var collapsedIds = (function () {
    try {
      var v = JSON.parse(localStorage.getItem(COLLAPSE_KEY));
      return Array.isArray(v) ? v : [];
    } catch (e) { return []; }
  })();

  function isCollapsed(id) { return collapsedIds.indexOf(id) !== -1; }

  function toggleCollapsed(id) {
    var i = collapsedIds.indexOf(id);
    if (i === -1) collapsedIds.push(id); else collapsedIds.splice(i, 1);
    try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify(collapsedIds)); } catch (e) { /* ignore */ }
  }

  /** Compact "every 30m · in 12m" summary for a group header, '' when unscheduled. */
  function scheduleChip(key) {
    var cfg = L.settings.get();
    var eff = L.schedule.effectiveCfg(cfg, key);
    if (!eff) return elh('span', { class: 'schedule-chip muted' }, L.t('schedule.chip_none'));
    var next = L.schedule.nextRunFor(key);
    return elh('span', {
      class: 'schedule-chip',
      title: L.t('schedule.chip_title')
    }, L.settingsUI.intervalLabel(eff.everyMin) +
       (next ? ' · ' + L.util.relTime(next.toISOString()) : ''));
  }

  function groupActions(group) {
    // group === null -> the Ungrouped pseudo-block ('__ungrouped__' scope)
    var isUngrouped = !group;
    var filterFn = isUngrouped
      ? function (s) { return !s.groupId; }
      : function (s) { return s.groupId === group.id; };
    var kids = [
      elh('button', {
        type: 'button', title: L.t('sources.group_read_title'),
        onclick: function () {
          L.views.setGroupFilter([isUngrouped ? '__ungrouped__' : group.id]);
          L.app.showSection('news');
        }
      }, L.t('sources.group_read_button')),
      elh('button', {
        type: 'button', title: L.t('sources.group_fetch_title'),
        onclick: function () { L.app.runFetch(filterFn); }
      }, L.t('masthead.fetch_btn'))
    ];
    if (isUngrouped) {
      kids.push(elh('button', {
        type: 'button', title: L.t('schedule.edit_title'),
        onclick: openUngroupedScheduleEditor
      }, L.t('schedule.edit_button')));
    }
    if (!isUngrouped) {
      kids.push(
        elh('button', {
          type: 'button', title: L.t('sources.group_edit_title'),
          onclick: function () { openGroupEditor(group); }
        }, L.t('settings.edit_button')),
        elh('button', {
          type: 'button', class: 'btn-danger-ghost', title: L.t('sources.group_delete_title'),
          onclick: function () { deleteGroup(group); }
        }, L.t('settings.delete_button'))
      );
    }
    return elh('div', { class: 'group-actions' }, kids);
  }

  function groupBlock(group, members, cfg) {
    var color = group ? group.color : '';
    var collapseId = group ? group.id : '__ungrouped__';
    var collapsed = isCollapsed(collapseId);
    var headAttrs = {
      class: 'group-head',
      title: L.t(collapsed ? 'sources.group_expand_title' : 'sources.group_collapse_title'),
      /* buttons and the select do their own thing — only bare header clicks toggle */
      onclick: function (e) {
        if (e.target.closest('button, select, input')) return;
        toggleCollapsed(collapseId);
        render();
      }
    };
    if (group) {
      headAttrs.draggable = 'true';
      headAttrs.title += ' · ' + L.t('sources.drag_group_title');
      headAttrs.ondragstart = function (e) {
        dragState = { kind: 'group', id: group.id };
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', group.id);
        e.currentTarget.parentNode.classList.add('dragging');
      };
      headAttrs.ondragend = function (e) {
        dragState = null;
        e.currentTarget.parentNode.classList.remove('dragging');
        clearDropHints();
      };
    }
    var head = elh('div', headAttrs, [
      elh('span', { class: 'group-dot', style: color ? { background: color } : null }),
      elh('h2', { class: 'group-name' }, group ? group.name : L.t('sources.ungrouped')),
      elh('span', { class: 'group-count' }, '(' + members.length + ')'),
      scheduleChip(collapseId),
      groupActions(group)
    ]);
    var block = elh('section', {
      class: 'source-group' + (group ? '' : ' source-group-ungrouped') + (collapsed ? ' collapsed' : '')
    }, [head].concat(members.map(function (src) { return sourceRow(src, cfg); })));
    if (color) block.style.borderLeftColor = color;
    makeDropTarget(block, group);
    return block;
  }

  /* ---- render ---- */

  var editingSourceId = null; // id being edited, or '__new__' for the add form, or null

  function render() {
    var container = document.getElementById('sources-container');
    if (!container) return;
    var cfg = L.settings.get();
    container.innerHTML = '';

    container.appendChild(elh('div', { class: 'toolbar sources-toolbar' }, [
      elh('button', {
        type: 'button', class: 'btn-primary',
        onclick: function () { editingSourceId = '__new__'; render(); }
      }, L.t('settings.add_source_button')),
      elh('button', {
        type: 'button',
        onclick: function () { openGroupEditor(null); }
      }, L.t('sources.new_group_button')),
      elh('span', { class: 'hint' }, L.t('sources.hint'))
    ]));

    if (editingSourceId === '__new__') {
      container.appendChild(sourceForm(null, function (created) {
        var sources = L.settings.get().sources.concat([created]);
        editingSourceId = null;
        saveSources(sources);
        render();
        L.util.toast(L.t('settings.toast_source_added'));
      }, function () { editingSourceId = null; render(); }));
    }

    (cfg.sourceGroups || []).forEach(function (g) {
      var members = cfg.sources.filter(function (s) { return s.groupId === g.id; });
      container.appendChild(groupBlock(g, members, cfg));
    });

    var ungrouped = cfg.sources.filter(function (s) { return !s.groupId; });
    /* always shown: it's the drop target for un-grouping a source */
    container.appendChild(groupBlock(null, ungrouped, cfg));
  }

  /* Keep the header chips honest after a scheduled run lands — only worth a
   * re-render while the Sources section is actually on screen. */
  L.bus.on('schedule-changed', function () {
    var sec = document.getElementById('section-sources');
    if (sec && sec.classList.contains('active')) render();
  });

  L.sourcesUI = {
    init: function () { /* rendered lazily on section activation */ },
    render: render,
    sourceForm: sourceForm
  };
})();
