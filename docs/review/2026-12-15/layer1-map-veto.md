# Layer 1 prototype: road-graph map veto

> **Historical record (superseded by HEAD `f8df9d2`):** The reserved
> `LAYERS.mapVeto` / `?layers=map` flag noted below was subsequently removed
> from `verifier.html`. See [docs/matching.md](../../matching.md).

**Date:** 2026-12-15
**Branch:** `feat/layer1-map-veto`
**Verdict: FAIL — do not implement the runtime veto.** The rule rejects
45% of artefact-profile controls but also 3/9 human "Clear cut" cases.
That is not an acceptable bug-class invariant. `LAYERS.mapVeto` remains a
reserved, default-off flag; `verifier.html` has no map-veto logic.

## Method

`scripts/prototype_map_veto.mjs` is offline-only and consumes the frozen
`data/rating/queue.json` geometry. It does not reimplement matching or
modify `detectCuts()`.

1. Parse `data/app/<event>.roads.js`.
2. Build a graph from all way vertices, unioning vertices within ~10 m
   and connecting consecutive vertices of each way. This is necessary
   because the bundle has no OSM node IDs. Known limitation: overpasses,
   dual carriageways, and nearby parallel ways can merge; genuine road
   links can also be missed if ways cross without a shared vertex. No
   roads were re-downloaded.
3. Project each query point onto its nearest road **segment** (max 250 m)
   rather than collapsing it to the nearest vertex. Run Dijkstra for the
   shortest road path between the two projections. (Nearest-vertex
   snapping was tried during prototyping and could collapse a 170 m chord
   to zero when one vertex sat between its endpoints.)
4. Primary rule: entry/exit are the skipped-arc endpoints (`latlngs`),
   and veto when `shortest >= arc / 1.2`. The bracketing-fix variant
   (`chordCoords`) is a sensitivity check, not the primary rule.
5. Evaluate all 42 unique controls plus every one of the 26 partially
   labeled samples. No threshold tuning, no ML.

Graph sizes: 17,089–87,477 snapped nodes and 19,724–128,276 edges per
needed event. All 61 evaluated samples had a road edge within 250 m;
the largest primary snap was 29 m (bracketing-variant max 125 m), so no
sample was silently dropped for lack of a nearby road.

## Aggregate separation

| population | primary: skipped-arc endpoints | sensitivity: bracketing fixes |
|---|---:|---:|
| all 42 controls | **19 vetoed (45%)** | 16 vetoed (38%) |
| controls currently flagged (`conf != artifact`, 27) | 11 vetoed (41%) | 8 vetoed (30%) |
| control `saved>arc` | 7/14 | 0/14 |
| control `long-chord` | 5/14 | 6/14 |
| control `long-gap` | 7/14 | 10/14 |
| all 26 labeled | 13 vetoed | 11 vetoed |
| **human Clear cut** | **3/9 vetoed** | **4/9 vetoed** |
| human Rode course | 5/9 vetoed | 3/9 vetoed |
| human Abandoned — returned to start | 4/5 vetoed | 3/5 vetoed |
| human Ambiguous — request 1 s | 1/3 vetoed | 1/3 vetoed |

The `conf != artifact` row is the operationally relevant denominator:
the other 15 controls are already rendered as artifacts/not flagged and
cannot be "fixed" by a veto.

The success criterion was "reject controls without rejecting human
Clear cut cases." Neither variant meets it. On the five baseline
control regressions, the primary rule would suppress three
(`korba2023-001`, `korba2023-003`, `zs100-001`) and leave
`korba2024-003` and `pyra300-003`. It would also suppress only one of
the five baseline corner-like Rode-course disagreements (`zs100-002`).
So a theoretical "5 -> 2 control regressions" improvement is bought by
rejecting three human Clear cuts and leaving most corner disagreements
untouched.

Replaying the checker's definitions with the veto applied makes the
trade-off explicit:

| rule | control regressions (baseline 5) | corner-like disagreements (baseline 5) |
|---|---:|---:|
| primary: skipped-arc endpoints | 2 | **7** (4 old Rode-course + 3 new Clear-cut vetoes) |
| sensitivity: bracketing fixes | 3 | **9** (5 old Rode-course + 4 new Clear-cut vetoes) |

The bracketing variant is worse on the saved>arc class (0/14): a
loop-wrap/bracket failure can leave two nearby fixes whose local road
path is short while `arc/1.2` is huge, so the map rule cannot see the
bug. This confirms the adversarial review's objection that map
possibility is not a substitute for Layer-0 data-validity gates.

## Per labeled sample (primary rule)

`shortest` is the full Dijkstra road-path length between skipped-arc
endpoints; veto means `shortest >= arc/1.2`.

| sample | population | human label | queue conf | shortest | arc/1.2 | veto |
|---|---|---|---|---:|---:|---|
| `korba2023-001` | control:long-gap | Rode course | probable | 271 m | 238 m | **YES** |
| `korba2023-003` | control:long-gap | Rode course | uncertain | 393 m | 328 m | **YES** |
| `korba2023-002` | corner | Rode course | artifact | 511 m | 440 m | **YES** |
| `korba2024-001` | control:long-chord | Ambiguous — request 1 s | artifact | 27,535 m | 35,652 m | no |
| `korba2024-003` | control:long-gap | Abandoned — returned to start | uncertain | 538 m | 770 m | no |
| `korba2024-002` | corner | Abandoned — returned to start | uncertain | 451 m | 437 m | **YES** |
| `zs100-001` | control:saved>arc | Rode course | confirmed | 133 m | 111 m | **YES** |
| `zs100-002` | corner | Rode course | probable | 189 m | 170 m | **YES** |
| `pyra300-003` | control:saved>arc | Clear cut | probable | 103,936 m | 150,065 m | no |
| `pyra300-001` | corner | Abandoned — returned to start | uncertain | 414 m | 344 m | **YES** |
| `pyra300-002` | corner | Ambiguous — request 1 s | probable | 355 m | 375 m | no |
| `korba2026-001` | corner | Clear cut | artifact | 344 m | 287 m | **YES** |
| `korba2026-002` | corner | Clear cut | uncertain | 259 m | 310 m | no |
| `korba2026-003` | corner | Clear cut | probable | 127 m | 155 m | no |
| `korba2025-001` | corner | Clear cut | uncertain | 144 m | 211 m | no |
| `korba2025-002` | corner | Rode course | probable | 113 m | 283 m | no |
| `korba2025-003` | corner | Rode course | probable | 501 m | 909 m | no |
| `zs150-001` | corner | Clear cut | uncertain | 59 m | 107 m | no |
| `zs150-002` | corner | Clear cut | confirmed | 303 m | 293 m | **YES** |
| `pyra150-003` | control:long-chord | Abandoned — returned to start | artifact | 6,741 m | 5,734 m | **YES** |
| `pyra150-001` | corner | Ambiguous — request 1 s | uncertain | 137 m | 114 m | **YES** |
| `pyra150-002` | corner | Abandoned — returned to start | probable | 219 m | 183 m | **YES** |
| `brevet108-002` | corner | Rode course | probable | 162 m | 360 m | no |
| `brevet108-003` | corner | Rode course | probable | 456 m | 472 m | no |
| `zs50-001` | corner | Clear cut | confirmed | 195 m | 206 m | no |
| `zs50-002` | corner | Clear cut | uncertain | 187 m | 150 m | **YES** |

### Why the three Clear-cut vetoes matter

- `korba2026-001`: queue `artifact`, roadFrac 25%. The road graph cannot
  support a 20% saving; the human sees a cut, but it may use an unmapped
  track or cross terrain. A roads-only veto turns OSM coverage gaps into
  false certainty.
- `zs150-002`: native 5 s, `confirmed`, roadFrac 100%. The graph misses
  the threshold by only 10 m (303 m vs 293 m). A 10 m snap/geometry
  uncertainty is enough to erase a dense, road-following cut.
- `zs50-002`: `uncertain`, roadFrac 57%. The shortest road path is longer
  than the threshold even though the human judged the corner cut clear.
  This is exactly the borderline materiality case that must not become a
  bug-class veto.

## Water test (Korba 2026 only)

**Verdict: no additional value; do not extend `download_roads.py`.**

- Fetched `waterway=river`, `natural=water` (ways + relations), explicitly
  excluding streams/ditches, to a scratch Overpass cache outside the repo
  (58 river lines, 1,295 water polygons after relation-member extraction).
- Tested all 25 unique Korba 2026 queue samples. The chord crosses water
  in **4/25** samples: `korba2026-002` (human Clear cut), `korba2026-007`
  (corner), `korba2026-009` (control), `korba2026-021` (corner).
- The shortest **graph path** crosses water in **0/25**; crossings away
  from a road crossing: **0**. The graph path was computed in full even
  when it exceeded the veto threshold, so this is not a truncation
  artifact.

This reproduces the meander-neck failure mode: the chord hits water
where the road path does not. Because a graph path is already composed
of OSM road segments, any water intersection on it would be a
road/water crossing (bridge, culvert, ford, or shoreline overlap). The
water barrier therefore adds no independent veto on top of the graph
test. The raw water download stays out of git.

## Decision

- **Layer 1 earned default-on? No.**
- **Ported to UI? No.** `?layers=map` only sets the reserved
  `LAYERS.mapVeto` flag and logs a warning; there is no runtime veto
  implementation. This keeps normal behavior unchanged and avoids
  hiding an unvalidated classifier behind a flag.
- Future work, if more labels arrive: fix the Layer-0 bracket/loop
  failure modes first, and use map features only as explanatory
  evidence (or a no-water, node-aware OSM graph), not as a hard veto.

## Reproduction

```sh
node scripts/prototype_map_veto.mjs --out /tmp/layer1.json
node scripts/prototype_map_veto.mjs --event poznanska_korba_2026 --water \
  --water-cache /tmp/korba2026-water-overpass.json --out /tmp/layer1-water.json
```

The water cache and result JSON are scratch artifacts and are not
committed.