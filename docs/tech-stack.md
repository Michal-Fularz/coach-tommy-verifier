# Tech stack & data pipeline

This document explains how the site is built and hosted — first at a high level
(**Overview**), then with every file, script, and hosting detail (**Technical
details**).

---

## Overview

The verifier is a plain static website (HTML, CSS, and vanilla JavaScript) with
no backend server, no database, and no frontend build step:

- **Everything runs in your browser.** Opening `verifier.html` loads the
  page directly (`index.html` is a redirect stub to it) — all route
  matching, cut detection, and optional 1 s GPX/TCX uploads happen
  locally on your device.
- **Event data is pre-packaged once per race.** A few small Python scripts
  (using only the Python standard library) turn raw GPX/FIT race files and
  nearby OpenStreetMap roads into static `.js` bundles committed to this repo.
- **Map tiles live in a separate repo.** Because OSM map images take ~41–50 MB
  per event, they are hosted on a sister GitHub Pages repo
  ([coach-tommy-tiles](https://github.com/Michal-Fularz/coach-tommy-tiles)) so
  this repository stays lightweight. That means the map view normally fetches
  tiles over the internet, though you can point it at a local `tiles/` folder
  for offline use.
- **Push to deploy.** GitHub Pages serves the repository root directly from
  `main`, so updating a race or the UI is just a normal commit and push.

---

## Technical details

### Architecture

The app is a **single static page** — no server, no build step, no framework.
It runs from `file://` or GitHub Pages; course matching and data bundles work
locally without a backend, while map tiles come from a separate Pages site (see
[Hosting](#hosting)):

- `verifier.html` — the entire application: UI, matching algorithm (HMM /
  Viterbi), cut detection and rendering, in vanilla JavaScript.
- `index.html` — redirect stub to `verifier.html` (the Coach Tommy hub
  lives in the separate `coach-tommy` repo and links here).
- `vendor/leaflet/` — vendored Leaflet (CSS + JS + images); no external CDN, so
  the app has no third-party JS dependencies.
- map tiles — OSM raster tiles (zooms 10–16) covering each event area,
  ~41 MB per event. They live in the separate
  [coach-tommy-tiles](https://github.com/Michal-Fularz/coach-tommy-tiles)
  repo (served by its own GitHub Pages), so this repo stays slim. A local
  copy (untracked) is kept in `tiles/` for offline use; override the tile
  URL with `window.VERIFIER_TILE_URL` to point at it.
- `data/app/events.js` — tiny manifest of event names; the app loads it
  statically and lazy-loads the selected event only. It lists *every* event
  with a committed bundle (the data layer); which ones the chooser shows by
  default is `data/app/event_config.js`'s call (the rest stay reachable via
  the "Show all events" toggle).
- `data/app/<event>.js` — per-event bundle of course + rider tracks.
- `data/app/<event>.roads.js` — per-event OSM road polylines.

### Data pipeline (Python 3, standard library only)

```
data/events/<event>/*.gpx|*.fit   raw tracks (export_tracks.py downloads
                                  from api.sledzkropki.pl; FIT parsed by
                                  fit_reader.py)
        |  build_data.py
        v
data/app/<event>.js         per-event bundled tracks (manifest: events.js)
        |  download_roads.py  (Overpass API, roads around the event area)
        v
data/app/<event>.roads.js   road network for cut confidence
        |  download_tiles.py (OSM raster tiles, ~41 MB per event)
        v
tiles/                      offline map tiles (untracked; synced to the
                            coach-tommy-tiles repo for GitHub Pages)
```

Scripts:

| Script | Purpose |
|---|---|
| `build_data.py` | Parses event GPX and FIT files into per-event bundles in `data/app/`. A course track is any file starting with `course`; riders are `<bib>_<Name>.gpx`/`.fit` (FIT parsed by `fit_reader.py`, stdlib only). Drops fixes without timestamps. An event with no rider files gets one synthetic "perfect match" rider (bib 0, "Upload GPX here") built from the course — select it and upload a GPX to verify a single track. |
| `download_roads.py` | Queries the Overpass API for the highway network within ~2 km of the course track (corridor fetch; course points decimated to ~1 km to keep the query small); writes `data/app/<event>.roads.js` for that one event (events are independent files). |
| `download_tiles.py` | Downloads OSM raster tiles for each event in the `data/app/` bundles: every tile within ~2 km of any course/rider point (corridor tiling, instead of a padded bounding box), zooms 10–16; writes `tiles/` (untracked; sync to the tiles repo). |
| `data/events/<event>/export_tracks.py` | Per-event downloader for participant tracks from sledzkropki.pl. |

All three pipeline scripts are idempotent and can be re-run; road and tile
downloads are rate-limited with sleeps.

### Manual downloads

These steps are **manual and run once per event** — they are not automated
and there is no CI for them:

- `export_tracks.py` pulls participant GPX tracks from the race tracking
  platform (sledzkropki.pl) and is inherently event-specific.
- `download_roads.py` fetches from Overpass and `download_tiles.py` from
  OSM tile servers; results are committed (`data/app/*.roads.js` here, tiles in the
  tiles repo) so GitHub Pages needs no build and the verifier has no runtime
  dependency on Overpass or live OSM servers.

Tiles are hosted outside this repo in
[coach-tommy-tiles](https://github.com/Michal-Fularz/coach-tommy-tiles),
deployed by GitHub Actions on push. The tiles there add ~50 MB per event;
if that ever becomes a problem, the escape hatch is GitHub Release assets
(note: Release download URLs redirect without CORS headers, so `fetch()`
would fail — but the app loads tiles via Leaflet's `<img>` layer, which
follows redirects and is exempt from CORS; the bundles load via
`<script src>` and would need a same-origin host or a different mechanism).
Google Drive and similar hosts do not work either way.

### Hosting

GitHub Pages serves the repository root at
<https://michal-fularz.github.io/coach-tommy-verifier/>. Because the per-event
bundles are committed, a deploy needs no build — push and the site is live. Map
tiles are served from <https://michal-fularz.github.io/coach-tommy-tiles/>
(deployed by an Actions workflow in that repo; the Pages CDN can lag a few
minutes after a tiles push).

### Adding an event

1. `python3 data/events/<event>/export_tracks.py` (or copy track files in,
   named `<bib>_<Name>.gpx`/`.fit` plus a `course*.gpx`/`course*.fit`)
2. `python3 build_data.py`
3. `python3 download_roads.py data/events/<event>`
4. `python3 download_tiles.py`, then sync the new tiles to the tiles repo
   add-only (`rsync -a tiles/ ../coach-tommy-tiles/tiles/`) on a feature
   branch + PR there (see its README). Tile deletion is a deliberate
   cleanup in its own PR, never part of an event PR.
