# Tech stack & data pipeline

## Architecture

The app is a **single static page** — no server, no build step, no
framework. It runs from `file://` or GitHub Pages and works fully offline:

- `verifier.html` — the entire application: UI, matching algorithm (HMM /
  Viterbi), cut detection and rendering, in vanilla JavaScript.
- `index.html` — the Coach Tommy Random landing page linking the tools.
- `vendor/leaflet/` — vendored Leaflet (CSS + JS + images); no CDN, so the
  map works without internet.
- `tiles/` — OSM raster tiles (zooms 10–16) covering the event area,
  committed for GitHub Pages (~41 MB per event).
- `data.js` — generated bundle of course + rider tracks.
- `roads.js` — generated bundle of OSM road polylines.

## Data pipeline (Python 3, standard library only)

```
data/events/<event>/*.gpx|*.fit   raw tracks (export_tracks.py downloads
                                  from api.sledzkropki.pl; FIT parsed by
                                  fit_reader.py)
        |  build_data.py
        v
data.js                     bundled tracks for the app
        |  download_roads.py  (Overpass API, roads around the event area)
        v
roads.js                    road network for cut confidence
        |  download_tiles.py (OSM raster tiles, ~41 MB per event)
        v
tiles/                      offline map tiles (committed for GitHub Pages)
```

Scripts:

| Script | Purpose |
|---|---|
| `build_data.py` | Parses event GPX and FIT files into `data.js`. A course track is any file starting with `course`; riders are `<bib>_<Name>.gpx`/`.fit` (FIT parsed by `fit_reader.py`, stdlib only). Drops fixes without timestamps. An event with no rider files gets one synthetic "perfect match" rider (bib 0, "Upload GPX here") built from the course — select it and upload a GPX to verify a single track. |
| `download_roads.py` | Queries the Overpass API for the highway network in the course bounding box padded by ~0.02° (~2 km); writes `roads.js`, keyed by event name and merged with existing entries (legacy flat-array files are migrated). |
| `download_tiles.py` | Downloads OSM raster tiles for the bounds of each event in `data.js` padded by ~3 km (per event, so distant events don't tile the corridor between them), zooms 10–16; writes `tiles/`. |
| `data/events/<event>/export_tracks.py` | Per-event downloader for participant tracks from sledzkropki.pl. |

All three pipeline scripts are idempotent and can be re-run; road and tile
downloads are rate-limited with sleeps.

## Manual downloads

These steps are **manual and run once per event** — they are not automated
and there is no CI for them:

- `export_tracks.py` pulls participant GPX tracks from the race tracking
  platform (sledzkropki.pl) and is inherently event-specific.
- `download_roads.py` and `download_tiles.py` fetch from Overpass and
  OSM tile servers; results are committed so the hosted site stays fully
  offline and GitHub Pages needs no build.

Committed data currently adds ~40+ MB per event (mostly tiles). If that
becomes a problem, the planned escape hatch is hosting `tiles/`, `data.js`
and `roads.js` as GitHub Release assets. Note that Release download URLs
redirect without CORS headers, so `fetch()` would fail — but the app loads
`data.js`/`roads.js` via `<script src>` and tiles via Leaflet's `<img>`
layer, both of which follow redirects and are exempt from CORS. Google
Drive and similar hosts do not work either way.

## Hosting

GitHub Pages serves the repository root at
<https://michal-fularz.github.io/coach-tommy-verifier/>. Because `data.js`,
`roads.js` and `tiles/` are committed, a deploy needs no build — push and
the site is live.

## Adding an event

1. `python3 data/events/<event>/export_tracks.py` (or copy track files in,
   named `<bib>_<Name>.gpx`/`.fit` plus a `course*.gpx`/`course*.fit`)
2. `python3 build_data.py`
3. `python3 download_roads.py data/events/<event>`
4. `python3 download_tiles.py`
