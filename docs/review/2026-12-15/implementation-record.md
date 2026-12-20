# Implementation record: Layer 0 baseline, Layer 1 map-veto prototype, Layer 2 grouping

> **Historical record (superseded by HEAD `f8df9d2`):** The runtime `LAYERS`
> flags (`?layers=map`, `?layers=grouping`) and the 5 remaining Layer-0 control
> regressions described below were subsequently removed/fixed in this PR. See
> [docs/matching.md](../../matching.md) and
> [architecture-and-pr30-challenge.md](../2026-12-20/architecture-and-pr30-challenge.md)
> for the current production state.

**Record date:** 2026-12-17
**Work dates:** 2026-12-15 to 2026-12-17
**Branch:** `feat/layer1-map-veto`
**Commit:** `4edf12e` (`feat: prototype map veto and hotspot grouping behind flags`)
**Pull request:** [#30](https://github.com/Michal-Fularz/coach-tommy-verifier/pull/30)
**Status:** Layer 0 is production baseline. Layer 1 was rejected as a
runtime veto. Layer 2 ships only as an optional, default-off course-audit
annotation. No threshold tuning was performed on the partial labels.

## 1. Executive summary

The starting point was the merged rating-mode work (PR #29) with a
frozen queue and 26 owner labels. The question was whether map
possibility (Layer 1) and rider grouping (Layer 2) improve on the
current Layer-0 detector without hiding errors behind new complexity.

Results:

- **Layer 0 is the current baseline.** The regression checker reports
  **5 control regressions and 5 corner-like disagreements** on the 26
  labels. Those are the numbers to beat.
- **Layer 1 did reduce controls, but not acceptably.** The proposed
  shortest-road-path veto rejected 19/42 controls (11/27 of the
  currently flagged ones) but also 3/9 human "Clear cut" cases. In a
  counterfactual replay, control regressions improved 5 -> 2, while
  corner-like disagreements worsened 5 -> 7. It was **not implemented in
  `verifier.html`**.
- **Layer 2 mostly finds course/geometry situations, not proof of
  cheating.** Of 618 clusters with >=5 riders, 598 (96.8%) were
  turn/signage, 19 (3.1%) dead-zone, and 1 mixed/unclear. The feature
  exists behind `?layers=grouping`, default off, as a course-audit
  annotation only.
- **Normal mode is unchanged.** `detector_hash` remains
  `3e62af607fe05ba2`; the queue was not regenerated. `LAYERS` is
  `{ mapVeto: false, grouping: false }`. The `map` flag is reserved and
  explicitly warns that no runtime Layer-1 veto was shipped.
- **A visual sample atlas was built for the owner.** It shows the
  skipped arc, rider GPS readouts with timestamps, bracketing chord,
  Layer-1 shortest road path, and the Layer 0 -> Layer 1 -> combined
  pipeline. It lives in the session scratch directory, not in git.

## 2. Starting state and baseline

### Inputs

- `data/rating/queue.json`: 152 unique samples (110 corner-like + 42
  artefact-profile controls) + 23 blind re-rates = 175 total.
- `~/Desktop/rating-export.json`: 26 ratings, all matched to queue
  samples; 2 are re-rates. The labels are partial, not an accuracy or
  threshold-tuning set.
- Queue `detector_hash`: `3e62af607fe05ba2`.
- Normative plan: `verification-protocol-and-rating-set.md` §5, §6.1,
  §7a, and especially §7b.
- Adversarial review: `plan-challenge-opencode.md`.
- Current algorithm: `docs/matching.md`.

The baseline is **the detector with Layer-0 invariants**, not the
unmodified historical code from before Layer 0. The Layer-0
plausibility gate is `arcJump <= 2*arc` and implied speed <= 15 m/s;
it is not a direct `saved <= arc` check.

### Regression baseline

`node scripts/check_rating_regression.mjs` exits 1 because the controls
below are still flagged. That exit code is the known baseline, not a new
regression introduced by this work.

| metric | baseline |
|---|---:|
| control regressions | **5** |
| corner-like disagreements | **5** |

The five control regressions, classified by mechanism:

| sample | label | cause |
|---|---|---|
| `korba2023-001` | Rode course | long-gap: 125 s bracket on ~60 s data; path > arc, still admitted by the 2x bracket allowance |
| `korba2023-003` | Rode course | long-gap: 131 s bracket; path > arc |
| `korba2024-003` | Abandoned — returned to start | long-gap: 170 s, ~5.7x the event's ~30 s cadence |
| `pyra300-003` | Clear cut | loop-wrap / `saved>arc`: ~314 km jump while the rider moved ~191 m; `arcJump` slips under `2*arc` |
| `zs100-001` | Rode course | dense 5 s bracket overshoot: `arcJump = 251 m`, arc = 133 m, but <= `2*arc = 266 m` |

The five baseline corner-like disagreements are `korba2025-002`,
`brevet108-002`, `zs100-002`, `korba2025-003`, and `brevet108-003`.

### Cadence calibration baseline

`node scripts/calibrate_downsample.mjs` compares native ZS 2026 5 s
tracks with every 6th (30 s) and every 12th (60 s) fix. The 5 s result
is a reference, not ground truth.

| event | 5 s cuts | 30 s cuts (vanished / new) | 60 s cuts (vanished / new) |
|---|---:|---:|---:|
| ZS 2026 50 | 117 | 168 (95 / 145) | 137 (107 / 127) |
| ZS 2026 100 | 243 | 636 (184 / 577) | 889 (214 / 860) |
| ZS 2026 150 | 101 | 292 (73 / 264) | 445 (80 / 424) |

Downsampling invents hundreds of flags, mostly long chords/gaps. This
is evidence against enabling grouping as a cheating signal by default.

Full details: [layer1-baseline.md](layer1-baseline.md).

## 3. Layer 1 — map-possibility veto prototype

### Implementation

`scripts/prototype_map_veto.mjs` (new):

- Parses the existing `data/app/<event>.roads.js` bundles; no OSM
  re-download.
- Snaps way vertices within ~10 m to build a graph. The bundle has no
  OSM node IDs; this limitation is recorded, including the risk of
  merging overpasses/parallel ways and missing crossings without shared
  vertices.
- Projects query points onto the nearest road **segment** (not just the
  nearest vertex, which could collapse a 170 m chord to zero during
  prototyping) and runs Dijkstra.
- Primary rule: shortest road path between the skipped-arc endpoints
  (`latlngs`) is `>= arc / 1.2`.
- Bracketing fixes (`chordCoords`) are reported separately as a
  sensitivity check.
- Evaluates all 42 unique controls plus every labeled sample. No
  threshold tuning and no new matching implementation.

### Separation results

| population | primary veto (skipped-arc endpoints) | sensitivity (bracketing fixes) |
|---|---:|---:|
| all 42 controls | **19/42 (45%)** | 16/42 (38%) |
| currently flagged controls (`conf != artifact`, 27) | **11/27 (41%)** | 8/27 (30%) |
| control `saved>arc` | 7/14 | 0/14 |
| control `long-chord` | 5/14 | 6/14 |
| control `long-gap` | 7/14 | 10/14 |
| human Clear cut | **3/9 vetoed** | 4/9 vetoed |
| human Rode course | 5/9 vetoed | 3/9 vetoed |
| human Abandoned | 4/5 vetoed | 3/5 vetoed |
| human Ambiguous | 1/3 vetoed | 1/3 vetoed |

Counterfactual replay of the regression checker's definitions:

| rule | control regressions (baseline 5) | corner-like disagreements (baseline 5) |
|---|---:|---:|
| primary | 2 | **7** (4 old Rode-course + 3 new Clear-cut vetoes) |
| bracketing sensitivity | 3 | **9** (5 old Rode-course + 4 new Clear-cut vetoes) |

The three Clear cuts vetoed by the primary rule were:

- `korba2026-001`: shortest 344 m vs limit 287 m; queue `artifact`,
  roadFrac 25%. Road-only logic turns possible OSM coverage gaps into
  false certainty.
- `zs150-002`: native 5 s, `confirmed`, roadFrac 100%; shortest 303 m
  vs limit 293 m. A 10 m graph/snap uncertainty is enough to erase it.
- `zs50-002`: shortest 187 m vs limit 150 m; `uncertain`, roadFrac
  57%. This is not a bug-class invariant.

**Decision:** Layer 1 did not meet "reject controls without rejecting
human Clear cuts." No runtime map-veto code was added. `?layers=map`
sets a reserved flag and logs a warning; it does not filter cuts.

### Water test

- Korba 2026 only.
- Fetched `waterway=river` and `natural=water` (ways + relations),
  deliberately excluding streams/ditches. The raw Overpass cache stayed
  outside git.
- Tested all 25 unique Korba 2026 queue samples.
- Bracketing chord crosses water in **4/25**, including human Clear cut
  `korba2026-002`.
- Shortest graph path crosses water in **0/25**; crossings away from a
  road crossing: **0**.
- Because a graph path is already made of OSM road segments, a water
  intersection on it would be a road/water crossing. Water adds no
  independent veto on top of the graph in this sample.
- `download_roads.py` was not changed.

Full details and per-sample table:
[layer1-map-veto.md](layer1-map-veto.md).

## 4. Layer 2 — whole-event grouping prototype

### Implementation

`scripts/prototype_hotspots.mjs` (new):

- Reuses the production matching extraction pattern from
  `build_rating_queue.mjs` and `check_rating_regression.mjs`.
- Scans all 10 events in chunks of 25 riders with progress output.
- Keeps only corner-like cuts that survived Layer 0:
  `chord < 500 && saved <= arc && maxDt <= 120`.
- Clusters by `event | round(km / 200)` with >=5 distinct riders.
- Classifies clusters using fixed, pre-stated rules:
  - dead-zone: median `maxDt / riderCadence >= 2.5`, median `maxDt >=
    30 s`, and >=50% of cuts above 2.5x rider cadence;
  - turn/signage: >=50% of cuts at normal cadence, with subtypes for
    mapped bypass vs straightlined bend/bracket overshoot;
  - otherwise mixed/unclear.

Scan: 19,520 corner-like cuts in 29.7 s; 618 clusters.

### Classification

| class | clusters | share |
|---|---:|---:|
| turn/signage | 598 | 96.8% |
| dead-zone | 19 | 3.1% |
| mixed/unclear | 1 | 0.2% |

Turn/signage subtypes: 75 mapped bypass/junction, 344 straightlined
bend/bracket overshoot, 133 mixed road geometry, 46 straightlined
bend/sparse chord. The largest subtype is therefore a sparse-cadence
artifact profile, not deliberate shortcutting.

All top-10 clusters were Korba 2025/2026 at normal ~30 s cadence:

| # | event | bucket | riders | subtype |
|---:|---|---:|---:|---|
| 1 | Korba 2026 | 11.2 km | 203 | mapped bypass/junction |
| 2 | Korba 2026 | 18.8 km | 185 | straightlined bend/bracket overshoot |
| 3 | Korba 2026 | 111.8 km | 178 | mapped bypass/junction |
| 4 | Korba 2025 | 111.4 km | 169 | mapped bypass/junction |
| 5 | Korba 2025 | 99.2 km | 165 | straightlined bend/bracket overshoot |
| 6 | Korba 2025 | 18.6 km | 159 | straightlined bend/bracket overshoot |
| 7 | Korba 2025 | 85.2 km | 153 | straightlined bend/bracket overshoot |
| 8 | Korba 2026 | 99.6 km | 152 | straightlined bend/bracket overshoot |
| 9 | Korba 2026 | 85.8 km | 149 | straightlined bend/bracket overshoot |
| 10 | Korba 2025 | 18.8 km | 147 | mapped bypass/junction |

Grouping does not separate the partial labels:

| human label | samples | median cluster riders |
|---|---:|---:|
| Clear cut | 8 | 10 |
| Rode course | 6 | 7.5 |
| Ambiguous — request 1 s | 2 | 4.5 |
| Abandoned — returned to start | 3 | 0 |

**Decision:** the turn/signage condition for proposing the feature was
met, so an annotation was implemented behind `LAYERS.grouping`. It is
not default-on and is not a cheat score. It is a pointer to locations
that need course/signage/cadence review.

Full details: [layer2-hotspots.md](layer2-hotspots.md).

## 5. Runtime changes in `verifier.html`

The production matching slices were not changed. Consequently the
queue's `detector_hash` remains `3e62af607fe05ba2`.

Added after the `courseCumulative..analyze` extraction slice:

```js
const LAYERS = { mapVeto: false, grouping: false };
```

- URL override: `?layers=map,grouping`.
- `map` sets the reserved `mapVeto` flag and warns that the offline
  prototype did not separate labels; there is no runtime veto.
- `grouping` enables a chunked whole-event scan in `ensureHotspots()`:
  platform tracks only, chunks of 20, console progress, per-event cache
  keyed by 200 m bucket -> Set of rider bibs, >=5 distinct riders.
- `drawCuts()` can add "N other riders cut here (course-audit hint)" to
  a popup. It never changes `conf`, cut geometry, saved distance, or
  verdicts. Rating-blind mode suppresses it. Uploaded 1 s tracks do not
  inherit platform-track cluster counts.
- `typeof location !== "undefined"` guards URL access, so the Node vm
  checks run in normal mode with both flags off.

`checks/load.test.mjs` was extended to pin:

- default `{ mapVeto: false, grouping: false }` without `location`;
- `?layers=map,grouping` parsing.

A separate browser-like vm smoke test loaded Korba 2026, scanned all
330 riders, found 119 clusters, and returned a non-null "other riders"
count without errors.

## 6. Visual regression atlas and follow-up clarification

The owner asked to see how the layers behave on regression samples,
with real GPS readouts and timestamps. A scratch generator
(`visualize_layer_samples.mjs`, session scratch only) produced 13
sample pages:

- 5 control regressions;
- 5 corner-like disagreements;
- 3 human Clear cuts that Layer 1 would incorrectly veto.

Local URL while the scratch server is running:

- Index: http://127.0.0.1:8765/index.html
- Example: http://127.0.0.1:8765/zs100-001.html

The atlas shows:

- red: official skipped arc;
- blue: rider track;
- blue dots: **actual GPS readouts**, with full UTC timestamp and delta
  from the previous readout on hover;
- pink dashed: bracketing chord;
- green: Layer-1 shortest mapped road path;
- grey: OSM roads;
- the explicit pipeline `Layer 0 -> Layer 1 -> Layer 0 + 1`.

Two follow-up issues were fixed in the scratch atlas:

1. **Missing basemap:** the generator had omitted the CARTO key. It now
   copies the verifier's hostname-based key logic. Tile requests return
   HTTP 200. This was not a verifier key problem.
2. **GPS evidence visibility:** initially only bracket/context dots were
   emphasized. The final atlas includes the entire ride: every GPS
   readout can be hovered for timestamp and sampling delta, and the
   bracket readouts are larger/darker. This lets the owner compare two
   consecutive timestamps directly (for example 5 s, 30 s, or 60 s
   sampling) rather than inferring cadence from a line.

The atlas is **scratch only**. It is not part of the PR and is not
reproducible from a committed script yet. To restart the server:

```sh
python3 -m http.server 8765 --bind 127.0.0.1 \
  --directory /private/var/folders/gm/0mfcln092hq9dh68k2mnlhs80000gn/T/opencode/layer-samples
```

## 7. Owner doubts raised in this session, and the answers

### "Is the baseline Layer 0?"

Yes. The baseline is the current detector with Layer-0 invariants
enabled. The baseline score is 5 control regressions and 5
corner-like disagreements on the 26 labels.

### "Layer 1 did not help on controls?"

It did help controls: 19/42 overall, 11/27 currently flagged, and the
five baseline control regressions would drop to two. The reason it was
rejected is the other side of the trade-off: it also vetoed 3/9 human
Clear cuts and increased corner-like disagreements from 5 to 7.

### "Layer 2 is not that useful?"

It is not useful as an individual cheating verdict. Cluster size does
not separate Clear cut from Rode course. It is useful as a course-audit
pointer: most clusters are shared course bends, sparse-cadence
straightlines, or possible signage/GPX problems.

### "Can each layer vote? Can we show Layer 0: cut, Layer 0+1: not cut?"

The clear model is a **sequential pipeline**, not independent voting:

```text
Layer 0 proposes a cut
        ↓
Layer 1 can suppress it only if validated
        ↓
Layer 2 adds context without changing the verdict
```

Layer 1 cannot find cuts that Layer 0 missed; "no veto" is not proof of
a cut; Layer 2 is not a validated verdict. The atlas displays exactly
the requested `Layer 0 -> Layer 1 -> Layer 0 + 1` states for each
sample, but this is counterfactual for Layer 1: it is not wired into
the production verifier.

### "The map has no tiles / is the API key broken?"

The verifier's key logic was fine. The scratch atlas had omitted the
key parameter. It now uses the same hostname-based CARTO key logic as
`verifier.html`, and tile requests were verified at HTTP 200.

### "Where are the GPS readouts and timestamps?"

Every dot is a real readout from the rider track, not a snapped or
interpolated point. Hovering shows UTC timestamp and delta from the
previous readout. The blue line connects the readouts; the dots are the
evidence. The entire ride is included, so panning/zooming reveals more
readouts.

## 8. Open issues and risks

1. **Layer 0 still admits five known control regressions.** The 2x
   bracket allowance is too permissive for dense-cadence overshoot and
   some loop wraps. Long-gap controls remain admitted because
   `arcJump` can still look plausible relative to a long skipped arc.
2. **Layer 1 is not safe as a bug-class invariant.** It vetoes 3/9
   human Clear cuts. The road graph has no OSM node IDs, so connectivity
   depends on 10 m coordinate snapping; unmapped real paths and
   borderline 20%-saving cases become false vetoes.
3. **Water adds no demonstrated value.** The chord misfires; the graph
   path has no water crossings in the 25-sample Korba probe. The raw
   water data is scratch only.
4. **Layer 2 is confounded by cadence and geometry.** 344/618 clusters
   are straightlined bend/bracket overshoot. Top-10 clusters are all
   30 s Korba events; no 5 s ZS cluster appears in the top 10. Cluster
   size does not separate the partial human labels.
5. **Cluster denominator/exposure is not in the runtime annotation.**
   The current count is "riders flagged in this 200 m bucket", not a
   rate adjusted for event size, cadence, or how many riders passed the
   location.
6. **The runtime grouping scan is optional but can be expensive.** It
   is chunked and yields to the UI, but it currently reports progress
   only to the console and caches per event. It is not exercised by
   the regression checker.
7. **Labels remain partial.** 26 ratings are enough to reject this
   Layer-1 rule, not enough to tune thresholds, estimate precision, or
   enable Layer 2 by default. Two of the 26 are re-rates.
8. **The atlas is not yet a repository artifact.** It is useful for the
   owner now, but the generator and HTML are scratch files. The PR
   contains the prototypes and reports, not the atlas.
9. **Reserved flag semantics:** `?layers=map` intentionally does
   nothing except warn. Enabling the URL flag must not be mistaken for
   an active Layer-1 veto.

## 9. Recommended next steps

1. **Finish/freeze more owner labels before any tuning.** Keep the
   queue and `detector_hash` pinned. Re-run
   `check_rating_regression.mjs` after each detector change. Treat the
   current 26 as regression evidence, not an accuracy estimate.
2. **Fix Layer-0 bug classes first.** In particular:
   - distinguish loop-wrap / bracket overshoot from real savings
     (`saved > arc` and `arcJump` plausibility, rather than only the
     permissive `2*arc` cap);
   - test cadence-relative gap gates (for example long gaps relative to
     rider median cadence) without tuning them on the 26 labels;
   - add synthetic fixtures for loop wrap, dense-bracket overshoot, and
     long dropout.
   Acceptance: the five controls are rejected while all human Clear
   cuts remain candidates.
3. **Keep Layer 1 out of the UI unless new evidence reverses the
   trade-off.** If revisited, use a node-aware OSM graph on selected
   events and report both control and Clear-cut effects. Require zero
   Clear-cut vetoes on a larger label set before even considering a
   flagged runtime experiment. Water remains out of
   `download_roads.py` unless it adds independent value.
4. **Use Layer 2 as a course-audit work queue.** Inspect the top-10
   Korba locations against the official GPX/signage and OSM geometry.
   Separate mapped bypasses from bracket-overshoot artifacts, add
   exposure denominators, and compare within cadence classes. Only
   after that consider default-on wording/behavior.
5. **Decide whether to productize the atlas.** If it is useful, commit
   the generator and a self-contained HTML/report (no raw Overpass
   data), or integrate a debug-only layer in `verifier.html` behind a
   separate flag. Keep GPS timestamps as the primary evidence.
6. **Review and merge PR #30 only after the checks are rerun on any
   subsequent code change.** The PR is a prototype + measurement
   record, not a classifier improvement. Keep `tiles/`, `_raw_json/`,
   `tracks-merged.json`, raw Overpass data, and scratch result JSON out
   of git.

## 10. Validation performed

| check | result |
|---|---|
| `node --test checks/load.test.mjs` | 8/8 pass |
| `node checks/reconstruct.test.mjs` | ALL PASS |
| `python3 checks/test_fit_reader.py` | 8 tests OK |
| `python3 -m unittest checks.test_corridor` | 6 tests OK |
| `node scripts/check_rating_regression.mjs` | unchanged baseline: 5 control regressions, 5 corner-like disagreements (exit 1 by design) |
| vm grouping smoke | 330 Korba 2026 riders scanned, 119 clusters, no errors |
| atlas tile check | CARTO requests HTTP 200 after key fix |

## 11. Artifact index

| artifact | purpose |
|---|---|
| [layer1-baseline.md](layer1-baseline.md) | baseline commands, control causes, calibration tables |
| [layer1-map-veto.md](layer1-map-veto.md) | graph method, full 26-label separation table, water verdict |
| [layer2-hotspots.md](layer2-hotspots.md) | scan method, top-10 table, label cross-check, runtime decision |
| `scripts/prototype_map_veto.mjs` | offline Layer-1 graph/Dijkstra/water prototype |
| `scripts/prototype_hotspots.mjs` | offline Layer-2 whole-event scan/clustering |
| `verifier.html` | default-off `LAYERS` flags + grouping annotation only |
| `checks/load.test.mjs` | default/URL flag contract tests |
| `data/rating/queue.json` | unchanged frozen queue, `detector_hash` `3e62af607fe05ba2` |
| PR [#30](https://github.com/Michal-Fularz/coach-tommy-verifier/pull/30) | branch publication and review |
