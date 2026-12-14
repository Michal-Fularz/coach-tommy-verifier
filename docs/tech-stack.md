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
- **Map tiles come from CARTO Basemaps** (free non-commercial key,
  domain-restricted; see [Hosting](#hosting)). The map view fetches tiles
  live over the internet — no scraping, no tile repo to sync. For offline
  use you can point it at a local `tiles/` folder via `VERIFIER_TILE_URL`.
- **Push to deploy.** GitHub Pages serves the repository root directly from
  `main`, so updating a race or the UI is just a normal commit and push.

---

## Technical details

### Architecture

The app is a **single static page** — no server, no build step, no framework.
It runs from `file://` or GitHub Pages; course matching and data bundles work
locally without a backend, while map tiles are fetched live from CARTO
Basemaps (see [Hosting](#hosting)):

- `verifier.html` — the entire application: UI, matching algorithm (HMM /
  Viterbi), cut detection and rendering, in vanilla JavaScript.
- `index.html` — redirect stub to `verifier.html` (the Coach Tommy hub
  lives in the separate `coach-tommy` repo and links here).
- `vendor/leaflet/` — vendored Leaflet (CSS + JS + images); no external CDN, so
  the app has no third-party JS dependencies.
- map tiles — CARTO Basemaps raster tiles (Voyager style, zooms 10–18)
  fetched live with a free non-commercial API key restricted to
  `michal-fularz.github.io` + `localhost` (key in `verifier.html`; rotate
  in the CARTO dashboard if usage spikes). A local copy (untracked) is
  kept in `tiles/` for offline use; override the tile URL with
  `window.VERIFIER_TILE_URL` to point at it. The old
  [coach-tommy-tiles](https://github.com/Michal-Fularz/coach-tommy-tiles)
  repo is no longer used by the page.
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
        |  download_tiles.py (offline tiles only, ~41 MB per event;
        |                     online basemap is CARTO, fetched live)
        v
tiles/                      offline map tiles (untracked; local use via
                            VERIFIER_TILE_URL)
```

Scripts:

| Script | Purpose |
|---|---|
| `build_data.py` | Parses event GPX and FIT files into per-event bundles in `data/app/`. A course track is any file starting with `course`; riders are `<bib>_<Name>.gpx`/`.fit` (FIT parsed by `fit_reader.py`, stdlib only). Drops fixes without timestamps. An event with no rider files gets one synthetic "perfect match" rider (bib 0, "Upload GPX here") built from the course — select it and upload a GPX to verify a single track. |
| `download_roads.py` | Queries the Overpass API for the highway network within ~2 km of the course track (corridor fetch; course points decimated to ~1 km to keep the query small); writes `data/app/<event>.roads.js` for that one event (events are independent files). |
| `download_tiles.py` | Downloads OSM raster tiles for each event in the `data/app/` bundles: every tile within ~2 km of any course/rider point (corridor tiling, instead of a padded bounding box), zooms 10–16; writes `tiles/` (untracked, offline use only — the online basemap is CARTO, fetched live; see AGENTS.md for the tile-source ban). |
| `data/events/<event>/export_tracks.py` | Per-event downloader for participant tracks from sledzkropki.pl. |

All three pipeline scripts are idempotent and can be re-run; road and tile
downloads are rate-limited with sleeps.

### Manual downloads

These steps are **manual and run once per event** — they are not automated
and there is no CI for them:

- `export_tracks.py` pulls participant GPX tracks from the race tracking
  platform (sledzkropki.pl) and is inherently event-specific.
- `download_roads.py` fetches from Overpass; results are committed
  (`data/app/*.roads.js` here) so GitHub Pages needs no build and the
  verifier has no runtime dependency on Overpass. Map tiles are fetched
  live from CARTO Basemaps at runtime (free non-commercial key,
  domain-restricted — see [Hosting](#hosting)); `download_tiles.py` is
  only for offline `tiles/` copies. The old
  [coach-tommy-tiles](https://github.com/Michal-Fularz/coach-tommy-tiles)
  repo is retired (kept for history; the page no longer loads from it).

### Hosting

GitHub Pages serves the repository root at
<https://michal-fularz.github.io/coach-tommy-verifier/>. Because the per-event
bundles are committed, a deploy needs no build — push and the site is live. Map
tiles are fetched live from CARTO Basemaps (Voyager raster,
`basemaps.cartocdn.com`, free non-commercial key restricted to
`michal-fularz.github.io` + `localhost`, 5M requests/month; key lives in
`verifier.html` — rotate it in the CARTO dashboard if usage spikes).
Attribution: © OpenStreetMap contributors © CARTO. If the app ever becomes
commercial, swap to a paid plan/provider (one URL change) or to self-hosted
PMTiles (see `todo.md`).

### Adding an event

1. `python3 data/events/<event>/export_tracks.py` (or copy track files in,
   named `<bib>_<Name>.gpx`/`.fit` plus a `course*.gpx`/`course*.fit`)
2. `python3 build_data.py`
3. `python3 download_roads.py data/events/<event>`
4. No tile step for the online site — basemap tiles are fetched live from
   CARTO. (`python3 download_tiles.py` only refreshes the local offline
   `tiles/` copy; see AGENTS.md before running it.)
