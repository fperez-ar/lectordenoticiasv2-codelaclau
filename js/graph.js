/* Lector — graph.js : canvas force-directed relational map */
window.L = window.L || {};

L.graph = (function () {
  'use strict';

  var STOPWORDS = {};
  ('the and for with from that this have has was were are you your not but all une los las del con por para una sobre entre desde hasta como cuando donde tras ante bajo cada esta este esto estos estas ellos ellas nosotros ustedes porque también según durante contra hacia luego pero más menos muy sin qué cómo dónde año años día días dice dijo será fueron sido tiene tienen hacer puede pueden nuevo nueva about after before their there which would could should other into over than then them they what when where while news video')
    .split(/\s+/).forEach(function (w) { STOPWORDS[w] = 1; });

  var nodes = [];   // {a, x, y, vx, vy, r, degree, color, label}
  var edges = [];   // {i, j, w}
  var running = false;
  var iter = 0;
  var MAX_ITERS = 300;
  var hoverNode = null;
  var canvas, ctx, tooltip;
  var dpr = 1, W = 0, H = 0;

  function byId(id) { return document.getElementById(id); }

  /* ---------- palette (stable hash by source) ---------- */

  var PALETTE = ['#0E6E66', '#C77D1F', '#A33B2E', '#3B5BA5', '#6B4E9E',
    '#2E7D4F', '#B5486B', '#946B2D', '#31708E', '#7A6A28'];

  function sourceColor(sourceId) {
    var s = String(sourceId || '');
    var h = 0;
    for (var i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    return PALETTE[Math.abs(h) % PALETTE.length];
  }

  /* ---------- graph construction ---------- */

  function titleTokens(a) {
    var out = {};
    L.util.stripHtml(a.title || '').toLowerCase()
      .split(/[^a-záéíóúüñà-öø-ÿ0-9]+/i)
      .forEach(function (t) {
        if (t.length > 3 && !STOPWORDS[t]) out[t] = 1;
      });
    return out;
  }

  function edgeWeight(a, b, toksA, toksB) {
    var w = 0;
    // shared tags ×2
    var tagsB = {};
    (b.tags || []).forEach(function (t) { tagsB[t] = 1; });
    (a.tags || []).forEach(function (t) { if (tagsB[t]) w += 2; });
    // same non-null location ×2
    if (a.location && b.location && a.location === b.location) w += 2;
    // title token overlap
    for (var t in toksA) if (toksB[t]) w += 1;
    return w;
  }

  /** Rebuild #map-group options from settings (reflects renames/deletes).
   *  Returns the currently selected group id ('' = all). */
  function syncGroupSelect() {
    var sel = byId('map-group');
    if (!sel) return '';
    var prev = sel.value;
    var cfg = L.settings.get();
    var groups = cfg.sourceGroups || [];
    while (sel.options.length > 1) sel.remove(1);
    groups.forEach(function (g) {
      sel.appendChild(L.util.el('option', { value: g.id }, g.name));
    });
    var hasUngrouped = (cfg.sources || []).some(function (s) { return s && !s.groupId; });
    if (hasUngrouped) {
      sel.appendChild(L.util.el('option', { value: '__ungrouped__' }, L.t('sources.ungrouped')));
    }
    sel.value = prev;
    if (sel.value !== prev) sel.value = ''; // selected group was deleted
    sel.hidden = !groups.length;
    return sel.value;
  }

  function build() {
    var scopeSel = byId('map-scope');
    var thrEl = byId('map-threshold');
    var scope = scopeSel ? scopeSel.value : 'recent';
    var threshold = thrEl ? parseInt(thrEl.value, 10) || 1 : 2;

    var gid = syncGroupSelect();
    var cfg = L.settings.get();
    var srcGroup = {};   // sourceId -> groupId ('' when ungrouped)
    (cfg.sources || []).forEach(function (s) { if (s && s.id) srcGroup[s.id] = s.groupId || ''; });
    var groupColor = {}; // groupId -> color
    (cfg.sourceGroups || []).forEach(function (g) { if (g.color) groupColor[g.id] = g.color; });

    return L.store.allArticles().then(function (arr) {
      arr = arr || [];
      if (scope === 'recent') arr = arr.slice(0, 100);
      if (gid) {
        arr = arr.filter(function (a) {
          var g = srcGroup[a.sourceId]; // undefined = deleted source -> ungrouped
          return gid === '__ungrouped__' ? !g : g === gid;
        });
      }

      var toks = arr.map(titleTokens);
      var deg = new Array(arr.length).fill(0);
      edges = [];
      for (var i = 0; i < arr.length; i++) {
        for (var j = i + 1; j < arr.length; j++) {
          var w = edgeWeight(arr[i], arr[j], toks[i], toks[j]);
          if (w >= threshold) {
            edges.push({ i: i, j: j, w: w });
            deg[i]++; deg[j]++;
          }
        }
      }

      // seed positions (keep old position if node persists, by article id)
      var oldPos = {};
      nodes.forEach(function (n) { oldPos[n.a.id] = n; });
      nodes = arr.map(function (a, idx) {
        var prev = oldPos[a.id];
        var angle = (idx / Math.max(arr.length, 1)) * Math.PI * 2;
        var rad = Math.min(W, H) * 0.35 || 200;
        return {
          a: a,
          x: prev ? prev.x : W / 2 + Math.cos(angle) * rad * (0.5 + Math.random() * 0.5),
          y: prev ? prev.y : H / 2 + Math.sin(angle) * rad * (0.5 + Math.random() * 0.5),
          vx: 0, vy: 0,
          degree: deg[idx],
          r: 4 + Math.min(10, Math.sqrt(deg[idx]) * 2.2),
          color: groupColor[srcGroup[a.sourceId]] || sourceColor(a.sourceId)
        };
      });

      // label the top-20 by degree
      var ranked = nodes.slice().sort(function (x, y) { return y.degree - x.degree; });
      var labelSet = {};
      ranked.slice(0, 20).forEach(function (n) { if (n.degree > 0) labelSet[n.a.id] = 1; });
      nodes.forEach(function (n) {
        n.label = labelSet[n.a.id]
          ? (n.a.title || '').slice(0, 34) + ((n.a.title || '').length > 34 ? '…' : '')
          : null;
      });
    });
  }

  /* ---------- layout ---------- */

  function resize() {
    if (!canvas) return;
    var rect = canvas.parentElement.getBoundingClientRect();
    var toolbar = canvas.parentElement.querySelector('.toolbar');
    var th = toolbar ? toolbar.getBoundingClientRect().height : 0;
    dpr = window.devicePixelRatio || 1;
    W = Math.max(300, rect.width);
    H = Math.max(300, rect.height - th - 16);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function step() {
    var cool = Math.max(0.02, 1 - iter / MAX_ITERS);
    var n = nodes.length;
    var i, j, a, b, dx, dy, d2, d, f;

    // repulsion (O(n^2), fine for ≤ a few hundred nodes)
    var K = 2200;
    for (i = 0; i < n; i++) {
      a = nodes[i];
      for (j = i + 1; j < n; j++) {
        b = nodes[j];
        dx = a.x - b.x; dy = a.y - b.y;
        d2 = dx * dx + dy * dy;
        if (d2 < 1) { d2 = 1; dx = (Math.random() - 0.5); dy = (Math.random() - 0.5); }
        f = K / d2;
        var dd = Math.sqrt(d2);
        var fx = (dx / dd) * f, fy = (dy / dd) * f;
        a.vx += fx; a.vy += fy;
        b.vx -= fx; b.vy -= fy;
      }
    }

    // springs on edges
    var REST = 90, SPRING = 0.02;
    edges.forEach(function (e) {
      a = nodes[e.i]; b = nodes[e.j];
      dx = b.x - a.x; dy = b.y - a.y;
      d = Math.sqrt(dx * dx + dy * dy) || 1;
      var rest = REST / Math.min(3, Math.sqrt(e.w));
      f = SPRING * (d - rest) * Math.min(2, e.w * 0.4);
      var fx = (dx / d) * f, fy = (dy / d) * f;
      a.vx += fx; a.vy += fy;
      b.vx -= fx; b.vy -= fy;
    });

    // centering + integrate
    for (i = 0; i < n; i++) {
      a = nodes[i];
      a.vx += (W / 2 - a.x) * 0.005;
      a.vy += (H / 2 - a.y) * 0.005;
      a.vx *= 0.85; a.vy *= 0.85;
      a.x += a.vx * cool;
      a.y += a.vy * cool;
      // keep in bounds
      a.x = Math.max(a.r + 2, Math.min(W - a.r - 2, a.x));
      a.y = Math.max(a.r + 2, Math.min(H - a.r - 2, a.y));
    }
    iter++;
  }

  /* ---------- painting ---------- */

  function paint() {
    if (!ctx) return;
    ctx.clearRect(0, 0, W, H);

    // edges
    edges.forEach(function (e) {
      var a = nodes[e.i], b = nodes[e.j];
      ctx.strokeStyle = 'rgba(92,101,112,' + Math.min(0.55, 0.12 + e.w * 0.06) + ')';
      ctx.lineWidth = Math.min(3, 0.5 + e.w * 0.3);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    });

    // nodes
    nodes.forEach(function (n) {
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
      ctx.fillStyle = n.color;
      ctx.globalAlpha = n.a.read ? 0.55 : 1;
      ctx.fill();
      ctx.globalAlpha = 1;
      if (n === hoverNode) {
        ctx.strokeStyle = '#171D26';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    });

    // labels
    ctx.font = '11px system-ui, -apple-system, sans-serif';
    ctx.textBaseline = 'bottom';
    ctx.textAlign = 'center';
    nodes.forEach(function (n) {
      if (!n.label) return;
      ctx.fillStyle = 'rgba(23,29,38,0.75)';
      ctx.fillText(n.label, n.x, n.y - n.r - 3);
    });

    if (!nodes.length) {
      ctx.fillStyle = '#5C6570';
      ctx.font = '14px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(L.t('map.empty_state'), W / 2, H / 2);
    }
  }

  function loop() {
    if (!running) return;
    step();
    paint();
    if (iter < MAX_ITERS) {
      requestAnimationFrame(loop);
    } else {
      running = false;
      paint();
    }
  }

  function startLayout() {
    iter = 0;
    if (!running) {
      running = true;
      requestAnimationFrame(loop);
    }
  }

  /* ---------- interaction ---------- */

  function nodeAt(x, y) {
    // iterate backwards so top-painted nodes win
    for (var i = nodes.length - 1; i >= 0; i--) {
      var n = nodes[i];
      var dx = x - n.x, dy = y - n.y;
      if (dx * dx + dy * dy <= (n.r + 3) * (n.r + 3)) return n;
    }
    return null;
  }

  function onMove(ev) {
    var rect = canvas.getBoundingClientRect();
    var x = ev.clientX - rect.left, y = ev.clientY - rect.top;
    var n = nodeAt(x, y);
    if (n !== hoverNode) {
      hoverNode = n;
      canvas.style.cursor = n ? 'pointer' : 'default';
      if (!running) paint();
    }
    if (tooltip) {
      if (n) {
        tooltip.textContent = L.t('map.tooltip_title_source', { title: n.a.title || '', source: n.a.sourceName || '' });
        tooltip.hidden = false;
        tooltip.style.left = Math.min(x + 14, W - 240) + 'px';
        tooltip.style.top = (y + 14) + 'px';
      } else {
        tooltip.hidden = true;
      }
    }
  }

  function onClick(ev) {
    var rect = canvas.getBoundingClientRect();
    var n = nodeAt(ev.clientX - rect.left, ev.clientY - rect.top);
    if (n) L.bus.emit('open-article', n.a);
  }

  /* ---------- api ---------- */

  function draw() {
    if (!canvas) return;
    resize();
    build().then(function () {
      startLayout();
    }).catch(function (e) {
      console.error('graph: build failed', e);
    });
  }

  function init() {
    canvas = byId('map-canvas');
    if (!canvas) return;
    resize();

    // tooltip element positioned over the canvas
    tooltip = L.util.el('div', { class: 'map-tooltip', hidden: '' });
    tooltip.hidden = true;
    tooltip.style.position = 'absolute';
    tooltip.style.pointerEvents = 'none';
    var parent = canvas.parentElement;
    if (parent) {
      if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative';
      parent.appendChild(tooltip);
    }

    canvas.addEventListener('mousemove', onMove);
    canvas.addEventListener('mouseleave', function () {
      hoverNode = null;
      if (tooltip) tooltip.hidden = true;
      if (!running) paint();
    });
    canvas.addEventListener('click', onClick);

    var redraw = byId('btn-map-redraw');
    if (redraw) redraw.addEventListener('click', draw);
    var thr = byId('map-threshold');
    if (thr) thr.addEventListener('change', draw);
    var scope = byId('map-scope');
    if (scope) scope.addEventListener('change', draw);
    var group = byId('map-group');
    if (group) group.addEventListener('change', draw);

    window.addEventListener('resize', L.util.debounce(function () {
      var section = byId('section-map');
      if (section && section.classList.contains('active')) draw();
    }, 200));

    L.bus.on('section-changed', function (name) {
      if (name === 'map') draw();
    });
  }

  return { init: init, draw: draw };
})();
