(function () {
  'use strict';
  window.L = window.L || {};

  // ---- Scoring/tuning constants (edit here) ----
  const MAX_TAGS_DEFAULT = 0;             // fallback when settings.maxTags is not a number
  const MAX_TAG_LENGTH = 40;              // drop generated tags longer than this (chars)
  const MIN_TOKEN_LENGTH = 4;             // skip tokens shorter than this
  const TITLE_TOKEN_WEIGHT = 3;           // score bump per token found in title
  const BODY_TOKEN_WEIGHT = 1;            // score bump per token found in summary/content
  const MIN_TAG_SCORE = 2;                // stop ranking when best candidate scores below this
  const ENTITY_MIN_WORDS = 2;             // multi-word entity: minimum words
  const ENTITY_MAX_WORDS = 4;             // multi-word entity: maximum words
  const SINGLE_ENTITY_MIN_LENGTH = 5;     // single-word entity: minimum chars
  const MULTIWORD_ENTITY_BOOST = 5;       // per-occurrence score for multi-word entities
  const SINGLE_ENTITY_BOOST = 2;          // per-occurrence score for single-word entities
  const ENTITY_TITLE_BOOST = 3;           // extra score when entity appears in title
  const MULTIWORD_COMPONENT_DAMPEN = 0.5; // reduce component-word scores when kept as multi-word tag

  const STOP_ES = [
    'a', 'acá', 'ahí', 'al', 'algo', 'algún', 'alguna', 'algunas', 'alguno', 'algunos',
    'allá', 'allí', 'ambos', 'ante', 'antes', 'aquel', 'aquella', 'aquellas', 'aquellos',
    'aqui', 'aquí', 'así', 'aun', 'aún', 'aunque', 'bajo', 'bien', 'cada', 'casi',
    'como', 'cómo', 'con', 'contra', 'cual', 'cuál', 'cuales', 'cualquier', 'cuando',
    'cuándo', 'cuanto', 'cuánto', 'de', 'debe', 'debido', 'del', 'demás', 'dentro',
    'desde', 'después', 'dice', 'dicho', 'dijo', 'donde', 'dónde', 'dos', 'durante',
    'e', 'el', 'él', 'ella', 'ellas', 'ello', 'ellos', 'en', 'entonces', 'entre',
    'era', 'eran', 'es', 'esa', 'esas', 'ese', 'eso', 'esos', 'esta', 'está', 'estaba',
    'estaban', 'estamos', 'estan', 'están', 'estar', 'estas', 'este', 'esto', 'estos',
    'estoy', 'etc', 'fue', 'fuera', 'fueron', 'gran', 'ha', 'haber', 'había', 'habían',
    'hace', 'hacen', 'hacer', 'hacia', 'han', 'hasta', 'hay', 'haya', 'hizo', 'hoy',
    'igual', 'incluso', 'la', 'las', 'le', 'les', 'lo', 'los', 'luego', 'más', 'mas',
    'me', 'mediante', 'menos', 'mi', 'mí', 'mientras', 'mis', 'mismo', 'misma', 'mucho',
    'muchos', 'muy', 'nada', 'ni', 'no', 'nos', 'nosotros', 'nuestra', 'nuestro', 'nueva',
    'nuevo', 'nunca', 'o', 'os', 'otra', 'otras', 'otro', 'otros', 'para', 'parte',
    'pero', 'poco', 'por', 'porque', 'pue', 'pues', 'puede', 'pueden', 'que', 'qué',
    'quien', 'quién', 'quienes', 'se', 'sea', 'según', 'segun', 'ser', 'será', 'si',
    'sí', 'sido', 'siempre', 'sin', 'sino', 'sobre', 'solo', 'sólo', 'son', 'su', 'sus',
    'tal', 'también', 'tambien', 'tan', 'tanto', 'te', 'tener', 'tiene', 'tienen',
    'toda', 'todas', 'todavía', 'todo', 'todos', 'tras', 'tres', 'tu', 'tú', 'tus',
    'un', 'una', 'unas', 'uno', 'unos', 'usted', 'va', 'van', 'varios', 'vez', 'y',
    'ya', 'yo'
  ];

  const STOP_EN = [
    'a', 'about', 'above', 'after', 'again', 'against', 'all', 'also', 'am', 'an',
    'and', 'any', 'are', 'as', 'at', 'back', 'be', 'because', 'been', 'before',
    'being', 'below', 'between', 'both', 'but', 'by', 'came', 'can', 'cannot',
    'come', 'could', 'day', 'did', 'do', 'does', 'doing', 'down', 'during', 'each',
    'even', 'every', 'few', 'first', 'for', 'from', 'further', 'get', 'go', 'going',
    'got', 'had', 'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'herself',
    'him', 'himself', 'his', 'how', 'however', 'i', 'if', 'in', 'into', 'is', 'it',
    'its', 'itself', 'just', 'know', 'last', 'like', 'made', 'make', 'many', 'may',
    'me', 'might', 'more', 'most', 'much', 'must', 'my', 'myself', 'never', 'new',
    'no', 'nor', 'not', 'now', 'of', 'off', 'on', 'once', 'one', 'only', 'or',
    'other', 'our', 'ours', 'ourselves', 'out', 'over', 'own', 'said', 'same',
    'say', 'says', 'see', 'she', 'should', 'since', 'so', 'some', 'still', 'such',
    'take', 'than', 'that', 'the', 'their', 'theirs', 'them', 'themselves', 'then',
    'there', 'these', 'they', 'this', 'those', 'through', 'time', 'to', 'today',
    'too', 'two', 'under', 'until', 'up', 'us', 'use', 'very', 'was', 'way', 'we',
    'well', 'went', 'were', 'what', 'when', 'where', 'which', 'while', 'who',
    'whom', 'why', 'will', 'with', 'would', 'year', 'years', 'yet', 'you', 'your',
    'yours', 'yourself', 'yourselves'
  ];

  const STOP = (function () {
    var s = Object.create(null);
    var i;
    for (i = 0; i < STOP_ES.length; i++) s[STOP_ES[i]] = true;
    for (i = 0; i < STOP_EN.length; i++) s[STOP_EN[i]] = true;
    return s;
  })();

  function stripHtmlSafe(s) {
    if (!s) return '';
    if (window.L.util && typeof window.L.util.stripHtml === 'function') {
      return window.L.util.stripHtml(String(s));
    }
    return String(s).replace(/<[^>]*>/g, ' ');
  }

  function isStop(wordLower) {
    return STOP[wordLower] === true;
  }

  const TOKEN_RE = /[A-Za-zÁÉÍÓÚÜÑáéíóúüñÀ-ÖØ-öø-ÿ][A-Za-zÁÉÍÓÚÜÑáéíóúüñÀ-ÖØ-öø-ÿ0-9'-]*/g;

  function tokenize(text) {
    if (!text) return [];
    const m = String(text).match(TOKEN_RE) || [];
    const out = [];
    for (var i = 0; i < m.length; i++) {
      // strip possessives and trailing quote/hyphen debris: "Ann's" -> "Ann", "hunt'" -> "hunt"
      const t = m[i].replace(/'s$/i, '').replace(/['-]+$/, '');
      if (t) out.push(t);
    }
    return out;
  }

  function isCapitalized(tok) {
    const c = tok.charAt(0);
    return c !== c.toLowerCase() && c === c.toUpperCase();
  }

  function extractEntities(text) {
    var entities = [];
    if (!text) return entities;

    var tokens = tokenize(text);
    var run = [];
    for (var i = 0; i <= tokens.length; i++) {
      const tok = tokens[i];
      const lower = tok ? tok.toLowerCase() : '';

      const connective = tok && run.length > 0 && (
        lower === 'de' ||
        lower === 'del' ||
        lower === 'la' ||
        lower === 'las' ||
        lower === 'los' ||
        lower === 'y' ||
        lower === 'of' ||
        lower === 'the'
      );

      if (tok && (isCapitalized(tok) || connective)) {
        run.push(tok);
      } else {

        while (run.length && !isCapitalized(run[run.length - 1])) run.pop();

        if (run.length >= ENTITY_MIN_WORDS && run.length <= ENTITY_MAX_WORDS) {
          entities.push(run.join(' '));
        } else if (run.length === 1) {
          var single = run[0].toLowerCase();
          if (!isStop(single) && run[0].length >= SINGLE_ENTITY_MIN_LENGTH) entities.push(run[0]);
        }
        run = [];
      }
    }
    return entities;
  }

  function generate(article, settings) {
    settings = settings || (window.L.settings ? window.L.settings.get() : {}) || {};
    var maxTags = typeof settings.maxTags === 'number' && settings.maxTags >= 0 ? settings.maxTags : MAX_TAGS_DEFAULT;
    if (maxTags === 0) return [];

    var title = stripHtmlSafe(article && article.title);
    var summary = stripHtmlSafe(article && article.summary);
    var content = stripHtmlSafe(article && article.content);

    var tags = [];
    var seen = Object.create(null);

    function addTag(t) {
      if (!t) return;
      t = String(t).toLowerCase().trim();
      if (!t || t.length > MAX_TAG_LENGTH || seen[t]) return;
      if (title && t === title.toLowerCase().trim()) return;
      seen[t] = true;
      tags.push(t);
    }

    const haystack = (title + ' ' + summary + ' ' + content).toLowerCase();
    const rules = Array.isArray(settings.tagRules) ? settings.tagRules : [];
    for (var r = 0; r < rules.length; r++) {
      const rule = rules[r];
      if (!rule || !rule.match || !rule.tag) continue;
      let hit;
      try {
        hit = new RegExp(rule.match, 'i').test(haystack);
      } catch (e) {
        hit = haystack.indexOf(String(rule.match).toLowerCase()) !== -1;
      }
      if (hit) {
        addTag(rule.tag);
        if (tags.length >= maxTags) return tags.slice(0, maxTags);
      }
    }

    const scores = Object.create(null);

    function bump(key, amount) {
      if (!key) return;
      scores[key] = (scores[key] || 0) + amount;
    }

    const titleTokens = tokenize(title);
    const bodyTokens = tokenize(summary + ' ' + content);
    let i, lower;

    const titleSet = Object.create(null);
    for (i = 0; i < titleTokens.length; i++) {
      lower = titleTokens[i].toLowerCase();
      if (lower.length < MIN_TOKEN_LENGTH || isStop(lower) || /^\d+$/.test(lower)) continue;
      titleSet[lower] = true;
      bump(lower, TITLE_TOKEN_WEIGHT);
    }
    for (i = 0; i < bodyTokens.length; i++) {
      lower = bodyTokens[i].toLowerCase();
      if (lower.length < MIN_TOKEN_LENGTH || isStop(lower) || /^\d+$/.test(lower)) continue;
      bump(lower, BODY_TOKEN_WEIGHT);
    }

    var entities = extractEntities(title).concat(extractEntities(summary), extractEntities(content));
    var entityFreq = Object.create(null);
    for (i = 0; i < entities.length; i++) {
      var eKey = entities[i].toLowerCase();
      entityFreq[eKey] = (entityFreq[eKey] || 0) + 1;
    }
    for (var ek in entityFreq) {
      var isMulti = ek.indexOf(' ') !== -1;
      var boost = isMulti ? MULTIWORD_ENTITY_BOOST : SINGLE_ENTITY_BOOST;
      var inTitle = title.toLowerCase().indexOf(ek) !== -1;
      bump(ek, entityFreq[ek] * boost + (inTitle ? ENTITY_TITLE_BOOST : 0));

      if (isMulti) {
        var parts = ek.split(' ');
        for (var p = 0; p < parts.length; p++) {
          if (scores[parts[p]]) scores[parts[p]] = scores[parts[p]] * MULTIWORD_COMPONENT_DAMPEN;
        }
      }
    }

    var ranked = [];
    for (var key in scores) ranked.push([key, scores[key]]);
    ranked.sort(function (a, b) {
      if (b[1] !== a[1]) return b[1] - a[1];
      return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
    });

    for (i = 0; i < ranked.length && tags.length < maxTags; i++) {
      var cand = ranked[i][0];
      if (ranked[i][1] < MIN_TAG_SCORE) break;

      var dup = false;
      for (var t = 0; t < tags.length; t++) {
        if (tags[t] === cand) { dup = true; break; }
        if (tags[t].indexOf(' ') !== -1 && tags[t].split(' ').indexOf(cand) !== -1) { dup = true; break; }
      }
      if (dup) continue;
      addTag(cand);
    }

    return tags.slice(0, maxTags);
  }

  function containsWord(textLower, nameLower) {
    if (!textLower || !nameLower) return false;
    var idx = textLower.indexOf(nameLower);
    var letter = /[a-z0-9áéíóúüñà-öø-ÿ]/;
    while (idx !== -1) {
      var before = idx > 0 ? textLower.charAt(idx - 1) : '';
      var afterIdx = idx + nameLower.length;
      var after = afterIdx < textLower.length ? textLower.charAt(afterIdx) : '';
      var okBefore = !before || !letter.test(before);
      var okAfter = !after || !letter.test(after);
      if (okBefore && okAfter) return true;
      idx = textLower.indexOf(nameLower, idx + 1);
    }
    return false;
  }

  function detectLocation(article, settings) {
    settings = settings || (window.L.settings ? window.L.settings.get() : {}) || {};
    var gaz = Array.isArray(settings.gazetteer) ? settings.gazetteer : [];
    if (!gaz.length || !article) return null;

    var fields = [
      stripHtmlSafe(article.title).toLowerCase(),
      stripHtmlSafe(article.summary).toLowerCase(),
      stripHtmlSafe(article.content).toLowerCase()
    ];

    for (var f = 0; f < fields.length; f++) {
      var text = fields[f];
      if (!text) continue;
      for (var g = 0; g < gaz.length; g++) {
        var place = gaz[g];
        if (!place || !place.name) continue;
        var names = [String(place.name)];
        if (Array.isArray(place.aliases)) {
          for (var a = 0; a < place.aliases.length; a++) {
            if (place.aliases[a]) names.push(String(place.aliases[a]));
          }
        }
        for (var n = 0; n < names.length; n++) {
          if (containsWord(text, names[n].toLowerCase())) {
            return place.name;
          }
        }
      }
    }
    return null;
  }

  window.L.tags = {
    generate: generate,
    detectLocation: detectLocation,

    _stopwords: STOP,
    _stoplists: { es: STOP_ES, en: STOP_EN },
    _tokenize: tokenize,
    _extractEntities: extractEntities
  };
})();
