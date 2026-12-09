---
name: ct-add-race
description: Load this skill when adding a new race/event to coach-tommy-verifier — new event data bundle, corridor roads, corridor tiles, tiles-repo sync, PR flow.
---

# Add a new race to Coach Tommy Verifier

End-to-end procedure for adding one race. Work in the verifier repo (this
repo); tiles ship from the sibling repo `../coach-tommy-tiles` ("tiles repo").

## 0. Prerequisites

- The race's live tracking URL (e.g. `https://beta.sledzgps.pl/events/<name>`)
  and access to its participant tracks. `export_tracks.py` pulls from the
  tracking API at `https://api.sledzkropki.pl` — the beta URL is only the
  human-facing event page.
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

1. Create `data/events/<event>/`. Get participant tracks via the event's
   `export_tracks.py` (each event dir keeps its own copy, adapted to the
   platform's URL), or copy files in manually.
   - `export_tracks.py` writes raw snapshots to `data/events/<event>/_raw_json/`
     — that dir is NOT gitignored, so exclude it when committing.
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

## 3. Tiles (OSM, all events)

```
python3 download_tiles.py
```
- Idempotent corridor tiling (every tile within ~2 km of any course/rider
  point, zooms 10–16) for every event in `data/app/events.js`; downloads only
  missing tiles into `tiles/` (gitignored working data). Takes a while — run
  in background and poll.
- Sync to the tiles repo **add-only** for event PRs:

```
rsync -a tiles/ ../coach-tommy-tiles/tiles/
cd ../coach-tommy-tiles && git checkout -b tiles-<event> && git add -A
git commit -m "tiles: <event> corridor" && git push -u origin tiles-<event>
```

  Do NOT use `--delete` in an event PR: the tiles repo's `main` legitimately
  keeps tiles for committed-but-hidden events, and a strict mirror would
  delete thousands of out-of-scope files. Deleting tiles is a deliberate
  cleanup — its own PR, only after checking the tiles are outside every
  bundled event's corridor.

- The tiles repo lands changes via feature branch + PR (per its README);
  merging to its `main` triggers the Pages deploy. Tile URLs can 404 for a
  few minutes while the CDN propagates — spot-check one new tile URL before
  concluding.

## 4. Verify

```
python3 -m unittest discover -s checks          # 14 tests
node --test checks/load.test.mjs                # 6 tests (uses real bundles)
node checks/reconstruct.test.mjs                # matching; 3 expected skips
```

## 5. Ship

1. Commit on the feature branch: `data/events/<event>/` (course + rider
   tracks and `export_tracks.py`, but **exclude `_raw_json/`**),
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
  never enter the verifier repo — they live only in coach-tommy-tiles plus
  the local gitignored `tiles/` working dir.
- If a roads bundle shrinks a lot (e.g. after a corridor change), check the
  way-count assertions in `checks/load.test.mjs` and adjust if needed.
