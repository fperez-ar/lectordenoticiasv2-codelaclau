/* Lector — views.js : news + archive card rendering, view modes */
window.L = window.L || {};

L.views = (function () {
  'use strict';

  var NEWS_LIMIT = 200;
  var STACK_LIMIT = 15;

  var state = {
    view: 'list',
    // news filters
    source: '',
    groups: [], // selected source-group ids ('__ungrouped__' = sources without a group); empty = all
    tags: [],
    unreadOnly: false,
    // archive filters
    q: '',
    archiveSource: '',
    from: '',
    to: '',
    // stack ordering: array of article ids, index 0 = top of pile
    stackOrder: [],
    // multi-select delete mode
    deleteMode: false,
    deleteSet: null
  };

  var cache = []; // all articles, published desc (store.allArticles order)

  /* ---------- helpers ---------- */

  function byId(id) { return document.getElementById(id); }

  function articleText(a) {
    return [a.title, a.summary, a.content, (a.tags || []).join(' ')]
      .join(' ').toLowerCase();
  }

  function snippet(a) {
    var t = a.summary || a.content || '';
    t = L.util.stripHtml(t);
    if (t.length > 260) t = t.slice(0, 260).replace(/\s+\S*$/, '') + '…';
    return t;
  }

  function pubTs(a) {
    var t = Date.parse(a.published || a.fetchedAt || '');
    return isNaN(t) ? 0 : t;
  }

  /* ---------- card ---------- */

  function makeCard(a, opts) {
    opts = opts || {};
    var el = L.util.el;

    var meta = el('div', { class: 'card-meta' }, [
      el('span', { class: 'card-source' }, a.sourceName || a.sourceId || ''),
      el('span', { class: 'card-sep' }, ' · '),
      el('span', { class: 'card-time', title: a.published ? L.util.fmtDate(a.published) : '' },
        a.published ? L.util.relTime(a.published) : '—')
    ]);

    var chips = el('div', { class: 'card-tags' }, (a.tags || []).map(function (tg) {
      var label = el('button', { class: 'chip-label', type: 'button', title: L.t('views.filter_by_tag', { tag: tg }) }, tg);
      label.addEventListener('click', function (ev) {
        ev.stopPropagation();
        setTagFilter(tg);
      });
      var remove = el('button', {
        class: 'chip-remove', type: 'button',
        title: L.t('views.remove_tag'), 'aria-label': L.t('views.remove_tag_aria', { tag: tg })
      }, '×');
      remove.addEventListener('click', function (ev) {
        ev.stopPropagation();
        removeTag(a, tg);
      });
      var chip = el('span', { class: 'chip' }, [label, remove]);
      var c = L.util.tagColor(tg);
      if (c) {
        L.util.applyTagColor(chip, tg);
        label.style.color = L.util.contrastText(c);
        remove.style.color = L.util.contrastText(c);
      }
      return chip;
    }));

    var body = el('div', { class: 'card-body' }, [
      el('h3', { class: 'card-title' }, [
        a.read ? null : el('span', { class: 'unread-dot', title: L.t('views.unread_label'), 'aria-label': L.t('views.unread_label') }),
        document.createTextNode(a.title || L.t('common.untitled_article'))
      ].filter(Boolean)),
      meta,
      el('p', { class: 'card-summary' }, snippet(a)),
      chips
    ]);

    var kids = [body];
    if (!opts.noOverflow) {
      var overflowBtn = el('button', {
        class: 'card-overflow', type: 'button',
        title: L.t('views.card_overflow_title'), 'aria-label': L.t('views.card_overflow_title')
      }, '⋮');
      var menu = el('div', { class: 'card-overflow-menu', hidden: true }, [
        el('button', { class: 'card-overflow-item', type: 'button' }, L.t('views.card_tag_option')),
        el('button', { class: 'card-overflow-item card-overflow-delete', type: 'button' }, L.t('settings.delete_button'))
      ]);

      menu.children[0].addEventListener('click', function (ev) {
        ev.stopPropagation();
        menu.hidden = true;
        showTagModal(a);
      });
      menu.children[1].addEventListener('click', function (ev) {
        ev.stopPropagation();
        menu.hidden = true;
        if (opts.onDelete) opts.onDelete(a);
        else deleteArticle(a);
      });

      overflowBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var was = menu.hidden;
        closeAllOverflowMenus();
        menu.hidden = !was;
      });

      var wrap = el('div', { class: 'card-overflow-wrap' }, [overflowBtn, menu]);
      kids.push(wrap);
    }
    var showImages = L.settings.get().showImages !== false;
    if (a.image && showImages) {
      kids.unshift(el('div', { class: 'card-thumb' }, [
        el('img', { src: a.image, alt: '', loading: 'lazy' })
      ]));
    }

    var card = el('article', {
      class: 'card' + (a.read ? ' is-read' : ' is-unread') + (a.image && showImages ? ' has-thumb' : ''),
      tabindex: '0',
      role: 'button',
      'data-id': a.id
    }, kids);

    function activate() {
      if (opts.onOpen) opts.onOpen(a);
      else if (!opts.noOpen) L.bus.emit('open-article', a);
    }
    card.addEventListener('click', activate);
    card.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); activate(); }
    });
    return card;
  }

  function closeAllOverflowMenus() {
    document.querySelectorAll('.card-overflow-menu').forEach(function (m) { m.hidden = true; });
  }

  function deleteArticle(a) {
    if (!window.confirm(L.t('views.confirm_delete_article', { title: a.title || L.t('views.default_article_label_this') }))) return;
    L.store.deleteArticle(a.id).then(function () {
      L.bus.emit('articles-changed');
    });
  }

  function enterDeleteMode() {
    state.deleteMode = true;
    state.deleteSet = new Set();
    updateDeleteBtn();
    renderArchive();
  }

  function exitDeleteMode() {
    state.deleteMode = false;
    state.deleteSet = null;
    updateDeleteBtn();
    renderArchive();
  }

  function toggleDeleteMode() {
    if (state.deleteMode) exitDeleteMode();
    else enterDeleteMode();
  }

  function updateDeleteBtn() {
    var btn = byId('btn-archive-delete');
    var cancelBtn = byId('btn-archive-delete-cancel');
    if (state.deleteMode) {
      var n = state.deleteSet ? state.deleteSet.size : 0;
      if (btn) {
        btn.textContent = L.t('archive.delete_mode_active', { n: n });
        btn.classList.add('btn-danger');
      }
      if (cancelBtn) cancelBtn.hidden = false;
    } else {
      if (btn) {
        btn.textContent = L.t('archive.delete_mode_btn');
        btn.classList.remove('btn-danger');
      }
      if (cancelBtn) cancelBtn.hidden = true;
    }
  }

  function deleteSelected() {
    if (!state.deleteSet || state.deleteSet.size === 0) {
      alert(L.t('archive.delete_selected_empty'));
      return;
    }
    var ids = Array.from(state.deleteSet);
    if (!window.confirm(L.t('archive.confirm_delete_selected', { n: ids.length }))) return;
    L.store.deleteArticles(ids).then(function () {
      exitDeleteMode();
      L.bus.emit('articles-changed');
    });
  }

  function toggleCardSelection(a, cardEl) {
    if (state.deleteSet.has(a.id)) {
      state.deleteSet.delete(a.id);
      cardEl.classList.remove('selected-for-delete');
    } else {
      state.deleteSet.add(a.id);
      cardEl.classList.add('selected-for-delete');
    }
    updateDeleteBtn();
  }

  function gatherAllTags() {
    var tagSet = {};
    cache.forEach(function (a) {
      (a.tags || []).forEach(function (t) { tagSet[t] = true; });
    });
    return Object.keys(tagSet).sort(function (a, b) { return a.localeCompare(b); });
  }

  function showTagModal(a) {
    var allTags = gatherAllTags();
    var current = a.tags || [];
    var el = L.util.el;

    var overlay = el('div', { class: 'tag-modal-overlay' });

    var searchInput = el('input', {
      type: 'search', class: 'tag-modal-search',
      placeholder: L.t('views.tag_modal_search')
    });

    var list = el('div', { class: 'tag-modal-list' });

    function renderList(filter) {
      filter = (filter || '').toLowerCase();
      list.innerHTML = '';
      var filtered = filter ? allTags.filter(function (t) { return t.toLowerCase().indexOf(filter) !== -1; }) : allTags;
      filtered.forEach(function (t) {
        var cb = el('input', { type: 'checkbox' });
        cb.checked = current.indexOf(t) !== -1;
        var item = el('label', { class: 'multiselect-item' }, [cb, document.createTextNode(' ' + t)]);
        cb.addEventListener('change', function () {
          if (cb.checked) { if (current.indexOf(t) === -1) current.push(t); }
          else { current = current.filter(function (x) { return x !== t; }); }
        });
        list.appendChild(item);
      });
    }
    renderList();
    searchInput.addEventListener('input', function () { renderList(searchInput.value); });

    var newInput = el('input', {
      type: 'text', class: 'tag-modal-new',
      placeholder: L.t('views.tag_modal_new')
    });
    var addNewBtn = el('button', { type: 'button', class: 'btn-primary' }, '+');
    addNewBtn.addEventListener('click', function () {
      var v = newInput.value.trim();
      if (!v || current.indexOf(v) !== -1) return;
      current.push(v);
      newInput.value = '';
      if (allTags.indexOf(v) === -1) { allTags.push(v); allTags.sort(function (x, y) { return x.localeCompare(y); }); }
      renderList(searchInput.value);
    });
    newInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { addNewBtn.click(); }
    });

    var newRow = el('div', { class: 'tag-modal-new-row' }, [newInput, addNewBtn]);

    var saveBtn = el('button', { type: 'button', class: 'btn-primary' }, L.t('settings.save_button'));
    var cancelBtn = el('button', { type: 'button' }, L.t('settings.cancel_button'));
    var actions = el('div', { class: 'form-actions' }, [cancelBtn, saveBtn]);

    var modal = el('div', { class: 'tag-modal' }, [
      el('h3', {}, L.t('views.tag_modal_title', { title: a.title || L.t('common.untitled_article') })),
      searchInput, list, newRow, actions
    ]);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    function close() { overlay.remove(); }

    cancelBtn.addEventListener('click', close);
    overlay.addEventListener('click', function (ev) { if (ev.target === overlay) close(); });
    saveBtn.addEventListener('click', function () {
      a.tags = current;
      L.store.updateArticle(a).then(function () { L.bus.emit('articles-changed'); });
      close();
    });
    document.addEventListener('keydown', function esc(ev) {
      if (ev.key === 'Escape') { close(); document.removeEventListener('keydown', esc); }
    });
    searchInput.focus();
  }

  function removeTag(a, tag) {
    a.tags = (a.tags || []).filter(function (t) { return t !== tag; });
    L.store.updateArticle(a).then(function () {
      L.bus.emit('articles-changed');
    });
  }

  function setTagFilter(tag) {
    // toggle: chip click adds tag; clicking again removes it
    var i = state.tags.indexOf(tag);
    if (i === -1) state.tags.push(tag);
    else state.tags.splice(i, 1);
    renderTagMenu();
    renderNews();
  }

  /* ---------- source-group chips ---------- */

  function sourceGroupMap() {
    var map = {}; // sourceId -> groupId
    (L.settings.get().sources || []).forEach(function (s) {
      if (s && s.id) map[s.id] = s.groupId || '';
    });
    return map;
  }

  function toggleGroupFilter(id) {
    var i = state.groups.indexOf(id);
    if (i === -1) state.groups.push(id);
    else state.groups.splice(i, 1);
    renderGroupMenu();
    populateFilters(cache);
    renderNews();
  }

  function setGroupFilter(ids) {
    state.groups = Array.isArray(ids) ? ids.slice() : [];
    renderGroupMenu();
    populateFilters(cache);
    renderNews();
  }

  function groupBtnLabel() {
    if (!state.groups.length) return L.t('map.group_all');
    if (state.groups.length <= 2) {
      var cfg = L.settings.get();
      var groups = cfg.sourceGroups || [];
      return state.groups.map(function (id) {
        if (id === '__ungrouped__') return L.t('sources.ungrouped');
        var g = groups.find(function (x) { return x.id === id; });
        return g ? g.name : id;
      }).join(', ');
    }
    return L.t('views.filter_groups_n', { n: state.groups.length });
  }

  function renderGroupMenu() {
    var root = byId('filter-groups');
    if (!root) return;
    var cfg = L.settings.get();
    var groups = cfg.sourceGroups || [];
    var hasUngrouped = (cfg.sources || []).some(function (s) { return s && !s.groupId; });

    root.hidden = !groups.length && !hasUngrouped;

    var btn = root.querySelector('.multiselect-btn');
    var menu = root.querySelector('.multiselect-menu');
    if (btn) {
      btn.textContent = groupBtnLabel();
      btn.classList.toggle('has-value', state.groups.length > 0);
    }
    if (!menu) return;
    menu.innerHTML = '';
    var el = L.util.el;

    if (state.groups.length) {
      var clear = el('button', { class: 'multiselect-clear', type: 'button' }, L.t('views.clear_all'));
      clear.addEventListener('click', function () {
        setGroupFilter([]);
      });
      menu.appendChild(clear);
    }

    var search = el('input', {
      type: 'search', class: 'multiselect-search',
      placeholder: L.t('views.filter_groups_search')
    });
    menu.appendChild(search);

    var list = el('div', { class: 'multiselect-list' });
    menu.appendChild(list);

    function buildItems(filter) {
      filter = (filter || '').toLowerCase();
      list.innerHTML = '';
      var any = false;

      var allItems = groups.map(function (g) { return { id: g.id, name: g.name, color: g.color, kind: 'group' }; });
      if (hasUngrouped) allItems.push({ id: '__ungrouped__', name: L.t('sources.ungrouped'), color: '', kind: 'ungrouped' });

      allItems.forEach(function (g) {
        if (filter && g.name.toLowerCase().indexOf(filter) === -1) return;
        any = true;
        var checked = state.groups.indexOf(g.id) !== -1;
        var cb = el('input', { type: 'checkbox' });
        cb.checked = checked;
        var dot = g.color ? el('span', { class: 'group-dot', style: 'background:' + g.color }) : null;
        var kids = [cb, document.createTextNode(' ')];
        if (dot) kids.push(dot, document.createTextNode(' '));
        kids.push(document.createTextNode(g.name));
        var item = el('label', { class: 'multiselect-item', role: 'option', 'aria-selected': String(checked) }, kids);
        cb.addEventListener('change', function () { toggleGroupFilter(g.id); });
        list.appendChild(item);
      });

      if (!any) {
        list.appendChild(el('div', { class: 'multiselect-empty' }, L.t('views.filter_groups_no_match')));
      }
    }
    buildItems();
    search.addEventListener('input', function () { buildItems(search.value); });
  }

  function initGroupMenu() {
    var root = byId('filter-groups');
    if (!root) return;
    var btn = root.querySelector('.multiselect-btn');
    var menu = root.querySelector('.multiselect-menu');
    if (!btn || !menu) return;
    btn.addEventListener('click', function () {
      var open = menu.hidden;
      menu.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      if (!menu.hidden) {
        var search = menu.querySelector('.multiselect-search');
        if (search) { search.value = ''; search.focus(); renderGroupMenu(); }
      }
    });
    document.addEventListener('click', function (ev) {
      if (!root.contains(ev.target) && !menu.hidden) {
        menu.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
      }
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && !menu.hidden) {
        menu.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
        btn.focus();
      }
    });
  }

  /* ---------- tag multi-select ---------- */

  var tagOptions = []; // [{value, label}] from populateFilters

  function tagBtnLabel() {
    if (!state.tags.length) return L.t('common.all_tags');
    if (state.tags.length <= 2) return state.tags.join(', ');
    return L.t('views.n_tags', { n: state.tags.length });
  }

  function renderTagMenu() {
    var root = byId('filter-tag');
    if (!root) return;
    var btn = root.querySelector('.multiselect-btn');
    var menu = root.querySelector('.multiselect-menu');
    if (btn) {
      btn.textContent = tagBtnLabel();
      btn.classList.toggle('has-value', state.tags.length > 0);
    }
    if (!menu) return;
    menu.innerHTML = '';
    var el = L.util.el;
    if (state.tags.length) {
      var clear = el('button', { class: 'multiselect-clear', type: 'button' }, L.t('views.clear_all'));
      clear.addEventListener('click', function () {
        state.tags = [];
        renderTagMenu();
        renderNews();
      });
      menu.appendChild(clear);
    }
    if (!tagOptions.length) {
      menu.appendChild(el('div', { class: 'multiselect-empty' }, L.t('views.no_tags')));
      return;
    }
    tagOptions.forEach(function (t) {
      var checked = state.tags.indexOf(t.value) !== -1;
      var cb = el('input', { type: 'checkbox' });
      cb.checked = checked;
      var item = el('label', { class: 'multiselect-item', role: 'option', 'aria-selected': String(checked) },
        [cb, document.createTextNode(' ' + t.label)]);
      cb.addEventListener('change', function () {
        setTagFilter(t.value);
      });
      menu.appendChild(item);
    });
  }

  function initTagMenu() {
    var root = byId('filter-tag');
    if (!root) return;
    var btn = root.querySelector('.multiselect-btn');
    var menu = root.querySelector('.multiselect-menu');
    if (!btn || !menu) return;
    btn.addEventListener('click', function () {
      var open = menu.hidden;
      menu.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
    });
    document.addEventListener('click', function (ev) {
      if (!root.contains(ev.target) && !menu.hidden) {
        menu.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
      }
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && !menu.hidden) {
        menu.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
        btn.focus();
      }
    });
  }

  /* ---------- filter option population ---------- */

  function fillSelect(sel, values, keep, firstLabel) {
    if (!sel) return;
    var current = keep;
    while (sel.options.length > 1) sel.remove(1);
    values.forEach(function (v) {
      sel.appendChild(L.util.el('option', { value: v.value }, v.label));
    });
    sel.value = current;
    if (sel.value !== current) { sel.value = ''; }
    if (firstLabel) sel.options[0].textContent = firstLabel;
  }

  function populateFilters(articles) {
    var srcMap = {}, tagCount = {};
    var srcGroup = state.groups.length ? sourceGroupMap() : null;
    articles.forEach(function (a) {
      if (a.sourceId) {
        if (srcGroup) {
          var gid = srcGroup[a.sourceId] || '__ungrouped__';
          if (state.groups.indexOf(gid) === -1) return;
        }
        srcMap[a.sourceId] = a.sourceName || a.sourceId;
      }
      (a.tags || []).forEach(function (t) { tagCount[t] = (tagCount[t] || 0) + 1; });
    });
    var sources = Object.keys(srcMap).sort(function (x, y) {
      return srcMap[x].localeCompare(srcMap[y]);
    }).map(function (id) { return { value: id, label: srcMap[id] }; });
    var tags = Object.keys(tagCount).sort(function (x, y) {
      return tagCount[y] - tagCount[x] || x.localeCompare(y);
    }).map(function (t) { return { value: t, label: t + ' (' + tagCount[t] + ')' }; });

    fillSelect(byId('filter-source'), sources, state.source);
    fillSelect(byId('archive-source'), sources, state.archiveSource);
    // sync state back in case a filtered value vanished
    state.source = byId('filter-source') ? byId('filter-source').value : state.source;
    tagOptions = tags;
    state.tags = state.tags.filter(function (t) { return tagCount[t]; });
    renderTagMenu();
    state.archiveSource = byId('archive-source') ? byId('archive-source').value : state.archiveSource;
  }

  /* ---------- news ---------- */

  function newsArticles() {
    var arr = cache.slice(0, NEWS_LIMIT);
    var srcGroup = state.groups.length ? sourceGroupMap() : null;
    return arr.filter(function (a) {
      if (state.source && a.sourceId !== state.source) return false;
      if (srcGroup) {
        // articles from deleted sources count as ungrouped
        var gid = srcGroup[a.sourceId] || '__ungrouped__';
        if (state.groups.indexOf(gid) === -1) return false;
      }
      if (state.tags.length && !state.tags.some(function (t) {
        return (a.tags || []).indexOf(t) !== -1;
      })) return false;
      if (state.unreadOnly && a.read) return false;
      return true;
    });
  }

  function renderNews() {
    var container = byId('news-container');
    if (!container) return;
    var arr = newsArticles();
    var countEl = byId('news-count');
    var unread = arr.filter(function (a) { return !a.read; }).length;
    if (countEl) countEl.textContent = (arr.length === 1 ? L.t('views.count_article_one') : L.t('views.count_articles_n', { n: arr.length })) +
      (unread ? L.t('views.count_unread_suffix', { n: unread }) : '');

    container.innerHTML = '';
    if (!arr.length) {
      container.appendChild(L.util.el('div', { class: 'empty-note' },
        L.t('views.no_articles')));
      return;
    }

    if (state.view === 'stack') {
      renderStack(container, arr);
    } else if (state.view === 'paper') {
      renderPaper(container, arr);
    } else {
      var frag = document.createDocumentFragment();
      arr.forEach(function (a) { frag.appendChild(makeCard(a)); });
      container.appendChild(frag);
    }
  }

  /* ---------- stack view ---------- */

  function renderStack(container, arr) {
    var pool = arr.slice(0, STACK_LIMIT);
    var byIdMap = {};
    pool.forEach(function (a) { byIdMap[a.id] = a; });

    // reconcile stackOrder with current pool
    var order = state.stackOrder.filter(function (id) { return byIdMap[id]; });
    pool.forEach(function (a) {
      if (order.indexOf(a.id) === -1) order.push(a.id);
    });
    state.stackOrder = order;

    var n = order.length;
    order.forEach(function (id, i) {
      var a = byIdMap[id];
      var isTop = (i === 0);
      var card = makeCard(a, {
        onOpen: function (art) {
          if (!isTop) {
            // clicking a buried card brings it to top
            state.stackOrder.splice(state.stackOrder.indexOf(art.id), 1);
            state.stackOrder.unshift(art.id);
            renderNews();
            return;
          }
          L.bus.emit('open-article', art);
          // send top card to the back of the pile
          state.stackOrder.splice(state.stackOrder.indexOf(art.id), 1);
          state.stackOrder.push(art.id);
          renderNews();
        }
      });
      card.classList.add('stack-card');
      if (isTop) card.classList.add('stack-top');
      card.style.zIndex = String(n - i);
      // layered offset pile
      card.style.setProperty('--stack-i', String(i));
      card.style.transform = 'translate(' + (i * 6) + 'px, ' + (i * 8) + 'px)' +
        (isTop ? '' : ' scale(' + (1 - i * 0.008) + ')');
      container.appendChild(card);
    });
  }

  /* ---------- paper view (newspaper front page) ---------- */

  // Rank by frontPage weights: score = sourceWeight × tagWeight1 × … × tagWeightN,
  // recency breaks ties. Score 0 excludes the article from paper view.
  function frontPageScore(a, fp) {
    fp = fp || {};
    var sourceDefault = fp.sourceDefault !== undefined ? fp.sourceDefault : 1;
    var tagDefault = fp.tagDefault !== undefined ? fp.tagDefault : 1;
    var weights = fp.sourceWeights || {};
    var score = (a.sourceId && weights[a.sourceId] !== undefined) ? weights[a.sourceId] : sourceDefault;
    var tagWeights = fp.tagWeights || {};
    var tags = a.tags || [];
    for (var i = 0; i < tags.length; i++) {
      var t = String(tags[i]).toLowerCase();
      var w = tagWeights[t] !== undefined ? tagWeights[t] : tagDefault;
      score *= w;
      if (score === 0) break;
    }
    return score;
  }

  function renderPaper(container, arr) {
    var fp = L.settings.get().frontPage || {};
    var leadCount = parseInt(fp.leadCount, 10);
    if (isNaN(leadCount) || leadCount < 0) leadCount = 0;
    if (leadCount > 10) leadCount = 10;

    var ranked = arr.map(function (a) {
      return { article: a, score: frontPageScore(a, fp) };
    }).filter(function (x) {
      return x.score > 0;
    }).sort(function (x, y) {
      if (y.score !== x.score) return y.score - x.score;
      return pubTs(y.article) - pubTs(x.article);
    }).map(function (x) { return x.article; });

    var lead = ranked.slice(0, leadCount);
    var rest = ranked.slice(leadCount);

    var frag = document.createDocumentFragment();
    lead.forEach(function (a, i) {
      var card = makeCard(a);
      card.classList.add(i === 0 ? 'paper-main' : 'paper-secondary');
      frag.appendChild(card);
    });
    rest.forEach(function (a) { frag.appendChild(makeCard(a)); });
    container.appendChild(frag);
  }

  /* ---------- archive ---------- */

  function archiveArticles() {
    var q = state.q.trim().toLowerCase();
    var fromTs = state.from ? Date.parse(state.from + 'T00:00:00') : null;
    var toTs = state.to ? Date.parse(state.to + 'T23:59:59.999') : null;
    return cache.filter(function (a) {
      if (state.archiveSource && a.sourceId !== state.archiveSource) return false;
      if (fromTs !== null || toTs !== null) {
        var ts = pubTs(a);
        if (fromTs !== null && ts < fromTs) return false;
        if (toTs !== null && ts > toTs) return false;
      }
      if (q && articleText(a).indexOf(q) === -1) return false;
      return true;
    });
  }

  function renderArchive() {
    var container = byId('archive-container');
    if (!container) return;
    var arr = archiveArticles();
    var countEl = byId('archive-count');
    if (countEl) countEl.textContent = L.t('views.archive_count', { shown: arr.length, total: cache.length });

    container.innerHTML = '';
    if (!arr.length) {
      container.appendChild(L.util.el('div', { class: 'empty-note' }, L.t('views.archive_no_matches')));
      return;
    }
    var frag = document.createDocumentFragment();
    // cap DOM size for very large archives
    arr.slice(0, 500).forEach(function (a) {
      var card = makeCard(a, { onDelete: deleteArticle, noOpen: state.deleteMode, noOverflow: state.deleteMode });
      if (state.deleteMode && state.deleteSet && state.deleteSet.has(a.id)) {
        card.classList.add('selected-for-delete');
      }
      if (state.deleteMode) {
        card.addEventListener('click', function (ev) {
          ev.stopPropagation();
          ev.preventDefault();
          toggleCardSelection(a, card);
        });
        card.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            ev.stopPropagation();
            toggleCardSelection(a, card);
          }
        });
      }
      frag.appendChild(card);
    });
    container.appendChild(frag);
    if (arr.length > 500) {
      container.appendChild(L.util.el('div', { class: 'empty-note' },
        L.t('views.archive_showing_first_500', { n: arr.length })));
    }
  }

  /* ---------- view switching ---------- */

  function setView(view) {
    if (['list', 'grid', 'stack', 'paper'].indexOf(view) === -1) view = 'list';
    state.view = view;
    ['news-container', 'archive-container'].forEach(function (id) {
      var c = byId(id);
      if (!c) return;
      c.classList.remove('view-list', 'view-grid', 'view-stack', 'view-paper');
      // archive never stacks or leads; fall back there
      var v = view;
      if (id === 'archive-container') {
        if (view === 'stack') v = 'list';
        else if (view === 'paper') v = 'grid';
      }
      c.classList.add('view-' + v);
    });
    document.querySelectorAll('.view-switch button').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-view') === view);
    });
    renderNews();
    renderArchive();
  }

  /* ---------- data refresh ---------- */

  function reload() {
    return L.store.allArticles().then(function (arr) {
      cache = arr || [];
      populateFilters(cache);
      renderNews();
      renderArchive();
    });
  }

  /* ---------- init ---------- */

  function init() {
    var s = L.settings.get();
    state.view = (s && s.view) || 'list';

    var fs = byId('filter-source');
    if (fs) fs.addEventListener('change', function () { state.source = fs.value; renderNews(); });
    initTagMenu();
    initGroupMenu();
    var fu = byId('filter-unread');
    if (fu) fu.addEventListener('change', function () { state.unreadOnly = fu.checked; renderNews(); });

    var as = byId('archive-search');
    if (as) as.addEventListener('input', L.util.debounce(function () {
      state.q = as.value; renderArchive();
    }, 250));
    var asrc = byId('archive-source');
    if (asrc) asrc.addEventListener('change', function () { state.archiveSource = asrc.value; renderArchive(); });
    var af = byId('archive-from');
    if (af) af.addEventListener('change', function () { state.from = af.value; renderArchive(); });
    var at = byId('archive-to');
    if (at) at.addEventListener('change', function () { state.to = at.value; renderArchive(); });

    var btnDel = byId('btn-archive-delete');
    if (btnDel) {
      btnDel.addEventListener('click', function () {
        if (state.deleteMode) deleteSelected();
        else toggleDeleteMode();
      });
    }
    var btnDelCancel = byId('btn-archive-delete-cancel');
    if (btnDelCancel) {
      btnDelCancel.addEventListener('click', function () { exitDeleteMode(); });
    }
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && state.deleteMode) { exitDeleteMode(); }
    });

    document.addEventListener('click', function (ev) {
      if (!ev.target.closest('.card-overflow-wrap')) closeAllOverflowMenus();
    });

    L.bus.on('articles-changed', function () { reload(); });
    L.bus.on('settings-changed', function () {
      // prune group selections that no longer exist, then re-render chips
      var cfg = L.settings.get();
      var live = { '__ungrouped__': true };
      (cfg.sourceGroups || []).forEach(function (g) { live[g.id] = true; });
      var pruned = state.groups.filter(function (id) { return live[id]; });
      var changed = pruned.length !== state.groups.length;
      state.groups = pruned;
      renderGroupMenu();
      if (changed || state.view === 'paper') renderNews();
    });

    renderGroupMenu();
    setView(state.view);
    reload();
  }

  return {
    init: init,
    renderNews: renderNews,
    renderArchive: renderArchive,
    setView: setView,
    setGroupFilter: setGroupFilter,
    setTagFilter: setTagFilter
  };
})();
