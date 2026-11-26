/* Lector — reader.js : slide-in reading panel */
window.L = window.L || {};
L.reader = (function () {
  'use strict';

  var current = null;      // article currently open
  var frameLoaded = false; // has the Original iframe been given a src for `current`?

  function byId(id) { return document.getElementById(id); }

  var FONT_STACKS = { serif: 'var(--serif)', sans: 'var(--sans)' };
  var HL_COLORS = ['yellow', 'green', 'blue', 'pink', 'orange'];

  function applyFont() {
    var cfg = L.settings.get();
    var stack = FONT_STACKS[cfg.readerFontFamily] || FONT_STACKS.serif;
    document.documentElement.style.setProperty('--reader-font-family', stack);
    document.documentElement.style.setProperty('--reader-font-size', (cfg.readerFontSize || 1.05) + 'rem');
    if (cfg.readerWidth) {
      document.documentElement.style.setProperty('--reader-width', cfg.readerWidth + 'px');
    }
  }

  /* ---------- text pane rendering ---------- */

  function paragraphize(text, section) {
    var el = L.util.el;
    var clean = L.util.stripHtml(text || '');
    var parts = clean.split(/\n{2,}/).map(function (p) {
      return p.trim();
    }).filter(Boolean);
    if (!parts.length && clean.trim()) parts = [clean.trim()];
    return parts.map(function (p, idx) {
      var lines = p.split('\n');
      var kids = [];
      for (var i = 0; i < lines.length; i++) {
        if (i) kids.push(el('br'));
        kids.push(lines[i]);
      }
      return el('p', section ? { dataset: { hlSection: section, hlP: idx } } : {}, kids);
    });
  }

  function renderText(a) {
    var el = L.util.el;
    var pane = byId('reader-text');
    if (!pane) return;
    pane.innerHTML = '';

    var meta = el('div', { class: 'reader-meta' }, [
      el('a', {
        class: 'reader-source', href: a.link || '#',
        target: '_blank', rel: 'noopener'
      }, a.sourceName || a.sourceId || L.t('reader.source_fallback')),
      a.published ? el('span', { class: 'reader-sep' }, ' · ') : null,
      a.published ? el('span', { class: 'reader-date' }, L.util.fmtDate(a.published)) : null
    ].filter(Boolean));

    var chips = [];
    if (a.location) {
      chips.push(el('span', { class: 'chip chip-location', title: L.t('reader.location_title') }, '📍 ' + a.location));
    }
    (a.tags || []).forEach(function (tg) {
      var label = el('button', { class: 'chip-label', type: 'button', title: L.t('views.filter_by_tag', { tag: tg }) }, tg);
      label.addEventListener('click', function (ev) {
        ev.stopPropagation();
        if (L.views && L.views.setTagFilter) L.views.setTagFilter(tg);
      });
      var removeBtn = el('button', {
        class: 'chip-remove', type: 'button',
        title: L.t('views.remove_tag'), 'aria-label': L.t('views.remove_tag_aria', { tag: tg })
      }, '\u00d7');
      removeBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        removeReaderTag(a, tg);
      });
      var chip = el('span', { class: 'chip' }, [label, removeBtn]);
      var c = L.util.tagColor(tg);
      if (c) {
        L.util.applyTagColor(chip, tg);
        label.style.color = L.util.contrastText(c);
        removeBtn.style.color = L.util.contrastText(c);
      }
      chips.push(chip);
    });
    chips.push(makeAddTagChip(a));

    pane.appendChild(el('h2', { class: 'reader-title' }, a.title || L.t('common.untitled_article')));
    pane.appendChild(meta);
    pane.appendChild(el('div', { class: 'reader-chips' }, chips));

    if (a.videoId) {
      // youtube: click-to-play facade — thumbnail swaps to embedded player.
      // YouTube rejects embeds without an http(s) referrer, so on file://
      // the thumbnail links out to YouTube instead.
      var thumbUrl = a.image || ('https://i.ytimg.com/vi/' + a.videoId + '/hqdefault.jpg');
      var watchUrl = a.link || ('https://www.youtube.com/watch?v=' + a.videoId);
      var canEmbed = location.protocol === 'http:' || location.protocol === 'https:';
      var thumbKids = [
        el('img', { src: thumbUrl, alt: a.title || L.t('reader.video_thumbnail_alt') }),
        el('span', { class: 'play-badge' }, '▶')
      ];
      var facade;
      if (canEmbed) {
        facade = el('button', {
          class: 'reader-video', type: 'button', title: L.t('reader.play_video_title'),
          onclick: function () {
            var player = el('div', { class: 'reader-video playing' }, [
              el('iframe', {
                src: 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(a.videoId) + '?autoplay=1',
                allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen',
                allowfullscreen: 'true',
                title: a.title || L.t('reader.video_title_fallback')
              })
            ]);
            facade.replaceWith(player);
          }
        }, thumbKids);
      } else {
        facade = el('a', {
          class: 'reader-video',
          href: watchUrl,
          target: '_blank', rel: 'noopener', title: L.t('reader.watch_youtube_title')
        }, thumbKids);
      }
      pane.appendChild(facade);
      if (a.summary) {
        paragraphize(a.summary, 'summary').forEach(function (p) { pane.appendChild(p); });
      }
      if (a.transcript) {
        pane.appendChild(el('h3', { class: 'reader-subhead' }, L.t('reader.transcript_heading')));
        var wrap = el('div', { class: 'reader-transcript' });
        paragraphize(a.transcript, 'transcript').forEach(function (p) { wrap.appendChild(p); });
        pane.appendChild(wrap);
      }
    } else {
      if (a.image && L.settings.get().showImages !== false) {
        pane.appendChild(el('figure', { class: 'reader-figure' }, [
          el('img', { src: a.image, alt: '' })
        ]));
      }
      var body = a.content || a.summary || '';
      if (body) {
        var art = el('div', { class: 'reader-body' });
        paragraphize(body, 'body').forEach(function (p) { art.appendChild(p); });
        pane.appendChild(art);
      } else {
        pane.appendChild(el('p', { class: 'reader-empty' },
          L.t('reader.no_text_captured')));
      }
    }
    pane.scrollTop = 0;
    applyHighlights(a);
    if (L.playback) L.playback.bind(pane, a);
  }

  /* ---------- manual tags ---------- */

  function removeReaderTag(a, tg) {
    a.tags = (a.tags || []).filter(function (t) { return t !== tg; });
    L.store.updateArticle(a).then(function () {
      L.bus.emit('articles-changed');
      renderText(a);
    }).catch(function (e) {
      console.error('reader: failed to remove tag', e);
    });
  }

  function addManualTag(a, raw) {
    var tag = String(raw || '').toLowerCase().trim();
    if (!tag || tag.length > 40) return false;
    a.tags = a.tags || [];
    if (a.tags.indexOf(tag) !== -1) return false;
    a.tags.push(tag);
    L.store.updateArticle(a).then(function () {
      L.bus.emit('articles-changed');
    }).catch(function (e) {
      console.error('reader: failed to save tag', e);
    });
    return true;
  }

  // <datalist> with every tag in the archive (minus this article's own),
  // so typing in the "+ tag" input suggests existing tags.
  function refreshTagSuggestions(a) {
    var list = byId('tag-suggestions');
    if (!list) {
      list = document.createElement('datalist');
      list.id = 'tag-suggestions';
      document.body.appendChild(list);
    }
    L.store.allArticles().then(function (articles) {
      var seen = Object.create(null);
      (a.tags || []).forEach(function (t) { seen[t] = true; });
      var names = [];
      articles.forEach(function (art) {
        (Array.isArray(art.tags) ? art.tags : []).forEach(function (t) {
          if (!seen[t]) { seen[t] = true; names.push(t); }
        });
      });
      names.sort();
      list.innerHTML = '';
      names.forEach(function (t) {
        var opt = document.createElement('option');
        opt.value = t;
        list.appendChild(opt);
      });
    }).catch(function () { /* suggestions are best-effort */ });
  }

  function makeAddTagChip(a) {
    var el = L.util.el;
    var wrap = el('span', { class: 'chip chip-add' });
    var btn = el('button', { class: 'chip-add-btn', type: 'button', title: L.t('reader.add_tag_title') }, L.t('reader.add_tag_label'));

    function showInput() {
      var input = el('input', {
        class: 'chip-add-input', type: 'text',
        placeholder: L.t('reader.new_tag_placeholder'), maxlength: '40',
        list: 'tag-suggestions'
      });
      refreshTagSuggestions(a);
      function commit() {
        if (addManualTag(a, input.value)) {
          var nt = a.tags[a.tags.length - 1];
          var label = el('button', { class: 'chip-label', type: 'button', title: L.t('views.filter_by_tag', { tag: nt }) }, nt);
          label.addEventListener('click', function (ev) {
            ev.stopPropagation();
            if (L.views && L.views.setTagFilter) L.views.setTagFilter(nt);
          });
          var removeBtn = el('button', {
            class: 'chip-remove', type: 'button',
            title: L.t('views.remove_tag'), 'aria-label': L.t('views.remove_tag_aria', { tag: nt })
          }, '\u00d7');
          removeBtn.addEventListener('click', function (ev) {
            ev.stopPropagation();
            removeReaderTag(a, nt);
          });
          var chip = el('span', { class: 'chip' }, [label, removeBtn]);
          var c = L.util.tagColor(nt);
          if (c) {
            L.util.applyTagColor(chip, nt);
            label.style.color = L.util.contrastText(c);
            removeBtn.style.color = L.util.contrastText(c);
          }
          wrap.parentNode.insertBefore(chip, wrap);
          refreshTagSuggestions(a);
        }
        input.value = '';
      }
      input.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') {
          commit();
        } else if (ev.key === 'Escape') {
          ev.stopPropagation(); // don't close the reader panel
          wrap.replaceChild(btn, input);
        }
      });
      // Mouse-picking a datalist suggestion fires 'change' (not Enter):
      // commit when the value exactly matches a suggestion.
      input.addEventListener('change', function () {
        var list = byId('tag-suggestions');
        if (!list || !input.value) return;
        var opts = list.querySelectorAll('option');
        for (var i = 0; i < opts.length; i++) {
          if (opts[i].value === input.value) { commit(); return; }
        }
      });
      input.addEventListener('blur', function () {
        if (input.parentNode === wrap) wrap.replaceChild(btn, input);
      });
      wrap.replaceChild(input, btn);
      input.focus();
    }

    btn.addEventListener('click', showInput);
    wrap.appendChild(btn);
    return wrap;
  }

  /* ---------- highlighting ---------- */

  function charOffset(root, chars) { return L.util.charOffset(root, chars); }

  function textOffsetOf(root, node, offset) { return L.util.textOffsetOf(root, node, offset); }

  function wrapHighlight(root, start, end, color, id) {
    if (end <= start) return null;
    var s = charOffset(root, start), e = charOffset(root, end);
    var range = document.createRange();
    range.setStart(s.node, s.offset);
    range.setEnd(e.node, e.offset);
    var mark = document.createElement('mark');
    mark.className = 'reader-hl reader-hl-' + color;
    mark.dataset.hlId = id;
    mark.title = L.t('reader.remove_highlight_title');
    var frag = range.extractContents();
    mark.appendChild(frag);
    range.insertNode(mark);
    return mark;
  }

  function applyHighlights(a) {
    var hls = (a && a.highlights) || [];
    if (!hls.length) return;
    var pane = byId('reader-text');
    hls.forEach(function (h) {
      var p = pane.querySelector('p[data-hl-section="' + h.section + '"][data-hl-p="' + h.pIdx + '"]');
      if (p) wrapHighlight(p, h.start, h.end, h.color, h.id);
    });
  }

  function saveHighlight(h) {
    if (!current) return;
    current.highlights = current.highlights || [];
    current.highlights.push(h);
    L.store.updateArticle(current).catch(function (e) {
      console.error('reader: failed to save highlight', e);
    });
  }

  function removeHighlight(id) {
    if (!current) return;
    current.highlights = (current.highlights || []).filter(function (h) { return h.id !== id; });
    L.store.updateArticle(current).catch(function (e) {
      console.error('reader: failed to remove highlight', e);
    });
  }

  var hlPicker = null;
  var pendingSel = null; // {p, start, end}

  function hideHlPicker() {
    if (hlPicker) hlPicker.classList.add('hidden');
    pendingSel = null;
  }

  function showHlPicker(rect) {
    if (!hlPicker) return;
    hlPicker.classList.remove('hidden');
    var top = rect.top - hlPicker.offsetHeight - 8;
    if (top < 4) top = rect.bottom + 8;
    var left = rect.left + rect.width / 2 - hlPicker.offsetWidth / 2;
    if (left < 4) left = 4;
    if (left + hlPicker.offsetWidth > window.innerWidth - 4) left = window.innerWidth - 4 - hlPicker.offsetWidth;
    hlPicker.style.top = top + 'px';
    hlPicker.style.left = left + 'px';
  }

  function initHighlighting() {
    hlPicker = L.util.el('div', { id: 'hl-picker', class: 'hidden' });
    HL_COLORS.forEach(function (color) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'swatch-' + color;
      btn.title = L.t('reader.hl_swatch_title', { color: color });
      btn.addEventListener('mousedown', function (ev) { ev.preventDefault(); }); // keep selection alive
      btn.addEventListener('click', function () {
        if (!pendingSel) return;
        var id = L.util.uid();
        wrapHighlight(pendingSel.p, pendingSel.start, pendingSel.end, color, id);
        saveHighlight({
          id: id, color: color,
          section: pendingSel.p.dataset.hlSection,
          pIdx: Number(pendingSel.p.dataset.hlP),
          start: pendingSel.start, end: pendingSel.end
        });
        window.getSelection().removeAllRanges();
        hideHlPicker();
      });
      hlPicker.appendChild(btn);
    });
    document.body.appendChild(hlPicker);

    var pane = byId('reader-text');
    if (!pane) return;

    pane.addEventListener('mouseup', function () {
      var sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) { hideHlPicker(); return; }
      var range = sel.getRangeAt(0);
      var p = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
      p = p && p.closest('p[data-hl-section]');
      var pEnd = range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentElement;
      pEnd = pEnd && pEnd.closest('p[data-hl-section]');
      if (!p || !pEnd || p !== pEnd) { hideHlPicker(); return; }
      var start = textOffsetOf(p, range.startContainer, range.startOffset);
      var end = textOffsetOf(p, range.endContainer, range.endOffset);
      if (end <= start) { hideHlPicker(); return; }
      pendingSel = { p: p, start: start, end: end };
      showHlPicker(range.getBoundingClientRect());
    });

    pane.addEventListener('click', function (ev) {
      var mark = ev.target.closest && ev.target.closest('mark.reader-hl');
      if (!mark) return;
      var id = mark.dataset.hlId;
      var parent = mark.parentNode;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      parent.normalize();
      removeHighlight(id);
    });

    document.addEventListener('mousedown', function (ev) {
      if (hlPicker && !hlPicker.classList.contains('hidden') && !hlPicker.contains(ev.target) && !pane.contains(ev.target)) {
        hideHlPicker();
      }
    });
  }

  /* ---------- tabs ---------- */

  function activateTab(which) {
    var tabText = byId('tab-text'), tabOrig = byId('tab-original');
    var paneText = byId('reader-text'), paneOrig = byId('reader-original');
    var isText = which === 'text';
    if (tabText) tabText.classList.toggle('active', isText);
    if (tabOrig) tabOrig.classList.toggle('active', !isText);
    if (paneText) paneText.classList.toggle('active', isText);
    if (paneOrig) paneOrig.classList.toggle('active', !isText);
    if (L.playback && L.playback.setPaneVisible) L.playback.setPaneVisible(isText);
    if (!isText && current && !frameLoaded) {
      var frame = byId('reader-frame');
      if (frame && current.link) {
        frame.src = '/proxy?kind=frame&url=' + encodeURIComponent(current.link);
        frameLoaded = true;
      }
    }
  }

  /* ---------- open / close ---------- */

  function open(article) {
    if (!article) return;
    current = article;
    frameLoaded = false;

    var panel = byId('reader');
    if (panel) { panel.classList.remove('closed'); panel.classList.add('open'); }

    var ext = byId('frame-ext-link');
    if (ext) ext.href = article.link || '#';
    var frame = byId('reader-frame');
    if (frame) frame.removeAttribute('src');

    renderText(article);
    activateTab(location.hash === '#tab-original' ? 'original' : 'text');

    // mark read
    if (!article.read) {
      article.read = true;
      article.readAt = new Date().toISOString();
      L.store.updateArticle(article).then(function () {
        var s = L.settings.get();
        if (s && s.trackMetrics) {
          return L.store.addEvent({
            type: 'read',
            articleId: article.id,
            sourceId: article.sourceId,
            tags: article.tags || [],
            location: article.location || null,
            ts: article.readAt
          });
        }
      }).then(function () {
        if (L.views && L.views.renderNews) L.views.renderNews();
      }).catch(function (e) {
        console.error('reader: failed to mark read', e);
      });
    }
  }

  function close() {
    var panel = byId('reader');
    if (panel) { panel.classList.add('closed'); panel.classList.remove('open'); }
    var frame = byId('reader-frame');
    if (frame) frame.removeAttribute('src'); // stop any loading
    var vid = document.querySelector('#reader-text .reader-video.playing');
    if (vid) vid.remove(); // stop embedded video playback
    if (L.playback) L.playback.stop();
    frameLoaded = false;
    current = null;
  }

  /* ---------- resize ---------- */

  function initResize() {
    var handle = byId('reader-resize');
    var panel = byId('reader');
    if (!handle || !panel) return;
    var startX, startWidth;

    function onMove(ev) {
      var w = startWidth + (startX - ev.clientX);
      var min = 320, max = window.innerWidth * 0.95;
      if (w < min) w = min;
      if (w > max) w = max;
      document.documentElement.style.setProperty('--reader-width', w + 'px');
    }
    function onUp() {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      panel.classList.remove('resizing');
      var w = panel.getBoundingClientRect().width;
      L.settings.save({ readerWidth: Math.round(w) });
    }
    handle.addEventListener('mousedown', function (ev) {
      ev.preventDefault();
      startX = ev.clientX;
      startWidth = panel.getBoundingClientRect().width;
      panel.classList.add('resizing');
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  }

  /* ---------- init ---------- */

  function init() {
    var tabText = byId('tab-text'), tabOrig = byId('tab-original');
    if (tabText) tabText.addEventListener('click', function () { activateTab('text'); });
    if (tabOrig) tabOrig.addEventListener('click', function () { activateTab('original'); });

    var closeBtn = byId('reader-close');
    if (closeBtn) closeBtn.addEventListener('click', close);

    var playBtn = byId('reader-play');
    if (playBtn) playBtn.addEventListener('click', function () {
      if (L.playback) L.playback.toggle();
    });

    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        var panel = byId('reader');
        if (panel && !panel.classList.contains('closed')) close();
      }
    });

    L.bus.on('open-article', function (a) { open(a); });
    L.bus.on('settings-changed', function () {
      applyFont();
      if (current) renderText(current);
    });
    applyFont();
    initResize();
    initHighlighting();
    if (L.playback) L.playback.init();
  }

  return { init: init, open: open, close: close };
})();
