---
name: ct-add-race
description: Load this skill when adding a new race/event to coach-tommy-verifier — new event data bundle, corridor roads, PR flow. (Basemap tiles are CARTO live; no tile download/sync step.)
---

# Add a new race to Coach Tommy Verifier

End-to-end procedure for adding one race. Work in the verifier repo (this
repo) only — the basemap is CARTO live tiles (see step 3); there is no
tiles repo to sync anymore.

## 0. Prerequisites

- The race's live tracking URL (e.g. `https://sledzkropki.pl/events/view/<alias>`
  or `https://beta.sledzgps.pl/events/<alias>`) and access to its participant
  tracks. `export_sledzkropki.py` pulls from `https://api.sledzkropki.pl` (and
  reads `var sportEvent` from the event page for `event_id` and course route).
- **Read `docs/tracking-apis.md` first** — reference for the known providers
  and payload layouts (sledzkropki v2 vs v1 legacy, trackcourse.com KMZ),
  including the v1 field trap (`lt`=longitude, `lg`=latitude, unix seconds)
  and the detection recipe. Participant availability is independent of the
  layout: always attempt the participant export; if it yields nothing, ship
  the course-only event (build_data.py adds a synthetic rider).
- Event name convention: lowercase snake case matching the tracking platform
  name + distance, e.g. `zimowy_szwung_2026_150`. The directory name under
  `data/events/` IS the event name used everywhere (manifest, bundles, roads).
- Track files: one course file (`course*.gpx`; FIT course files are NOT
  supported — course waypoints are only read from GPX) and rider files named
  `<bib>_<Name>.gpx` or `<bib>_<Name>.fit`.

## 1. Event data

1. Run the parameterized sledzkropki exporter (preferred for sledzkropki.pl
   events; creates `data/events/<event>/`, downloads `course_route.gpx` when
   available and `<bib>_<Name>.gpx` per rider, auto-detecting v2 vs v1 legacy):
   ```
   python3 export_sledzkropki.py --alias <alias> --out data/events/<event>
   ```
   (Optional flags: `--event-id`, `--mode auto|v1|v2`, `--sleep`,
   `--overwrite`. For non-sledzkropki providers like trackcourse.com, copy files
   in manually or adapt a legacy `data/events/<event>/export_tracks.py`.)
   - `export_sledzkropki.py` writes raw snapshots to
     `data/events/<event>/_raw_json/` — that dir is NOT gitignored, so exclude
     it when committing.
2. Start a feature branch off latest `main` — all of the following lands via
   one PR (reviewed, then merged with `gh pr merge <N> --merge --delete-branch`).
3. `python3 build_data.py data/events/<event>`
   - Regenerating one event never truncates the others: new names are merged
     into `data/app/events.js` (default event `zimowy_szwung_2026_50` stays first).
     `events.js` is the **data layer**: it lists every event with a committed
     bundle, visible or not (partial runs self-heal it to completeness).
   - UI default visibility is a separate, hand-maintained file:
     `data/app/event_config.js` (`window.VERIFIER_EVENT_DEFAULTS`). Add the
     new event there only if it should be visible by default; otherwise it
     stays reachable via the UI's "Show all events" toggle.
   - An event with no rider files gets one synthetic "perfect match" rider
     (bib 0, "Upload GPX here") — that's intended, for single-track verification.
4. Append `<event>` to the `NAMES` array in `checks/load.test.mjs` (the test
   asserts the data-layer manifest equals that list verbatim — a new event
   breaks it until `NAMES` is updated).

## 2. Roads (Overpass, per event)

```
python3 download_roads.py data/events/<event>
```
- Fetches highway ways within ~2 km of the course corridor; writes
  `data/app/<event>.roads.js`. Expect 0.4–4.5 MB.
- Overpass is flaky under rate limits (502 / empty JSON). The script retries
  with mirrors; if it still fails, wait a minute and re-run. One event per
  invocation.

## 3. Tiles — nothing to do for the online site

- The basemap is **CARTO Basemaps live tiles** (`verifier.html`, free
  non-commercial key, domain-restricted). Adding an event needs **no tile
  download and no tiles-repo sync** — the old `coach-tommy-tiles` repo is
  retired (kept for history; the page no longer loads from it).
- `python3 download_tiles.py` only refreshes the local offline `tiles/`
  copy (gitignored working data), used via the `VERIFIER_TILE_URL`
  override in `verifier.html`. Run it only when you need offline tiles.
- **Tile ban (see AGENTS.md):** never bulk-download from
  `tile.openstreetmap.org` — this machine's public IP is blocked there
  (HTTP 200 placeholder tiles). `download_tiles.py` fetches from the
  `tile.openstreetmap.de` mirror first (`.org` only as fallback) and
  validates tile content (rejects known placeholder MD5s, retries on the
  next mirror). The existing `tiles/` corpus is clean — do not
  re-download it.

## 4. Verify

```
python3 -m unittest discover -s checks          # 14 tests
node --test checks/load.test.mjs                # 7 tests (uses real bundles)
node checks/reconstruct.test.mjs                # matching; 3 expected skips
```

## 5. Ship

1. Commit on the feature branch: `data/events/<event>/` (course + rider
   tracks, **excluding `_raw_json/`**),
   `data/app/events.js`, `data/app/<event>.js`, `data/app/<event>.roads.js`,
   and `checks/load.test.mjs`.
2. `gh pr create`, then delegate review via the `mf-delegate-pr-review` skill
   (engine `agy`, model `gemini-4-hydrogen-high`), run in background; on
   APPROVED merge, on CHANGES_REQUESTED fix and re-review.
3. After merge: `git checkout main && git pull --ff-only`. Never delete a PR's
   base branch, and never force-push.

## Gotchas

- Event bundles and roads are committed data: the hosted Pages site needs no
  build, so regenerated bundles must be committed, not left local. Tiles
  never enter the verifier repo — the online basemap is CARTO live tiles;
  the local gitignored `tiles/` dir is offline-only working data.
- If a roads bundle shrinks a lot (e.g. after a corridor change), check the
  way-count assertions in `checks/load.test.mjs` and adjust if needed.
