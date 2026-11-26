# Lector

Self-contained HTML5 news reader. RSS/Atom with per-source scraping fallback, YouTube sources with transcripts, archive with search, auto-tags, location detection, reading metrics, and a relational map. No build step, no dependencies, no server-side code — except an optional local TTS sidecar for the neural voice.

## Run

```sh
./launch.sh          # serves on port 8093 and opens the browser
./launch.sh 3000     # custom port (or PORT=3000 ./launch.sh)
TTS=0 ./launch.sh    # app only (no neural voice sidecar)
```

Or open `index.html` directly (`file://` works), or serve with any static server.

### Docker

`docker-compose.yml` brings up the whole stack — the app on `8093` and the TTS sidecar on `8094`:

```sh
cp .env.example .env          # optional: ports, model, device
docker compose up -d --build
docker compose logs -f tts    # first run downloads the model (~2 GB, a few minutes)
docker compose down           # model weights survive in the hf-cache volume
```

- App only: `docker compose up -d lector`.
- NVIDIA host (real GPU inference): `docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --build`.
- **Apple Silicon:** containers get no GPU/MPS, so synthesis runs ~30× slower than real time (a 3 s sentence takes ~90 s here). Use the native `./tts/setup.sh` path on a Mac; Docker is for Linux/GPU boxes and NAS deployments.
- `serve.py` honours `LECTOR_BIND` (default `127.0.0.1`, set to `0.0.0.0` in the image) so the published port is reachable.

Adding another service-backed feature = one more service block: attach it to the `lector` network, read config from `.env`, add a healthcheck, publish the port the browser must reach (the app calls services directly, so they need CORS headers). Named volumes keep any model/data download across `down`.

**Neural voice (optional).** `./tts/setup.sh` installs the Qwen3-TTS runtime into `tts/.venv`; from then on `launch.sh` also starts the sidecar on port 8094 and **Settings → Playback → Speech engine → Qwen3-TTS** becomes usable. See [`tts/README.md`](tts/README.md). Without it the app behaves exactly as before.

Feeds are fetched through a configurable CORS proxy (default: `corsproxy.io`). Change it in **Settings → CORS proxy URL** — `{url}` is replaced with the encoded target URL. Each source can override this in its editor's **Proxy** section: global default, no proxy (direct fetch; needs CORS headers from the site), a custom proxy URL, or a Google News `site:` mirror (RSS only; for sites whose CDN blocks public proxies — e.g. Infobae — at the cost of Google-redirect links).

Fetch runs are recorded in a rolling log (**Settings → Log**, last 300 entries, survives reloads).

**Scheduled fetch** (Settings → Schedule) refreshes source groups on a timer: a global default interval plus an optional per-group override set on each group in the Sources section, both with an active-hours window (ranges may wrap past midnight) and a weekday mask. It runs in the page, so nothing fetches once every Lector tab is closed — a group that fell overdue while you were away fetches once on the next load, not once per missed slot. Groups run one at a time and never overlap a manual fetch. Off by default.

## Features

- **Sources** (Settings → Sources): three types.
  - `rss` — feed URL; if a scrape config is also filled in, it is used as fallback when the feed fails or returns nothing.
  - `scrape` — page URL + CSS locators per field: item, title, link (+attr), summary, date (+attr), image (+attr), optional full-article content selector.
  - `youtube` — channel ID (or URL); pulled via the channel's Atom feed. Transcripts are fetched best-effort when enabled; note that YouTube blocks the public CORS proxies for watch pages, so transcripts generally require pointing the proxy setting at a self-hosted proxy (video metadata and descriptions work regardless).
- **Views**: list, grid, and stack (pile of papers — click the top card to read and send it to the back). Switch in the News toolbar.
- **Reader panel**: slide-in with a *Text* tab (extracted text, tags, location, transcript for videos) and an *Original* tab (iframe of the source page; sites that refuse framing get an "open in new tab" link).
- **Read aloud** (Settings → Playback): the play button in the reader header reads the open article. Two engines: *browser voices* (Web Speech API, OS voices — default, nothing downloaded, no audio leaves the page) or *Qwen3-TTS* (a local neural server from `tts/`, nicer voice, still local). A floating miniplayer handles previous / pause / next sentence and speed (0.5×, 1×, 2×, 3×); the spoken sentence is highlighted and scrolled into view. Language is detected per article (Spanish, English, Russian, Japanese by script) and can be forced; `ru`/`ja` need a voice installed in the OS (browser engine only). With the neural engine, upcoming sentences are synthesized ahead and cached, so playback stays gapless and re-reads are instant.
- **Archive**: every fetched article is stored in IndexedDB, deduplicated by normalized URL and by title. Search across title/text/tags, filter by source and date range.
- **Import/export** (Archive toolbar): exports a `lector-archive` JSON. Imports:
  - Lector archive JSON
  - potrero-noticias snapshots (`output/latest.json` / timestamped files) — select several at once, dedup handles overlap
  - any JSON array of objects with `title` + `url`/`link`
  - the potrero SQLite DB is not parseable in-browser; export it first:
    `sqlite3 articles.db ".mode json" "select url,title,source_name,body,description,published_at,fetched_at from articles" > articles.json`
- **Auto-tags**: rule-based (Settings → Tag rules: substring → tag) plus keyword/entity extraction (Spanish + English stopwords). Cap per article configurable.
- **Location detection**: gazetteer of names + aliases (Settings → Gazetteer), scanned title-first.
- **Metrics**: read events recorded per article (toggleable); dashboard shows totals, reads/day, top tags/sources/locations, and a generic by-event-type table (new event types appear automatically).
- **Relational map**: force-directed graph of articles; edges weighted by shared tags, shared location, and title overlap. Threshold slider, recent-100 or whole-archive scope, click a node to read.
- Every feature has a toggle in **Settings**; map/metrics/stack view can be hidden entirely.

## Layout

```
index.html      shell + section markup
css/app.css     all styling
js/util.js      helpers + event bus        js/store.js     IndexedDB layer
js/settings.js  settings + settings UI     js/tags.js      tags + location
js/fetcher.js   proxy fetch, RSS/scrape/YT js/importer.js  import/export
js/views.js     card views                 js/reader.js    side panel
js/playback.js  read-aloud (Web Speech or local Qwen3-TTS)
js/graph.js     relational map             js/metrics.js   dashboard
js/schedule.js  scheduled auto-fetch
js/app.js       boot + navigation (hash-routed: #archive, #map, #metrics, #settings)
tts/            optional Qwen3-TTS sidecar (server.py, setup.sh, Dockerfile, .venv)
docker-compose.yml  app + sidecars; .env.example  stack config
docs/CONTRACT.md  module API contract      docs/POTRERO.md  import format spec
```

Data lives in the browser: IndexedDB `lector` (articles, events) + localStorage `lector-settings`. Export regularly if the archive matters.

## Localization

All UI text lives in `js/strings.js` (`L.t(key, vars)`; static markup uses `data-i18n*` attributes in `index.html`). To add a locale, call `L.addStrings('xx', {...})` with the same keys and set `L.locale = 'xx'`.

```sh
node tests/i18n.test.js
```

Checks: every stringtable key is used somewhere (no dead entries), no duplicate keys/values in the table, no hardcoded user-facing strings left in `js/*.js` outside `L.t()`/`data-i18n*`.

## Tests

Stdlib-only Node scripts, no dependencies:

```sh
node tests/i18n.test.js        # stringtable / i18n static checks
node tests/tagmanager.test.js  # settings > tags table (sort, search, delete) against a fake DOM
node tests/categories.test.js  # rss category extraction, whitelist filter, source-form picker
node tests/schedule.test.js    # scheduled fetch: interval math, active-hours window, due targets
node tests/views.test.js       # card views + archive delete mode
node tests/scrapeauto.test.js  # generic scrape heuristics against a fake DOM
node tests/scrapefallback.test.js  # rss -> scrape fallback gating and filters
node tests/playback.test.js    # read-aloud: sentence split, language detect, queue, voice pick, speech state machine, qwen requests/cache/prefetch
python3 tests/tts_server.test.py   # tts/server.py HTTP contract against a fake model
```
