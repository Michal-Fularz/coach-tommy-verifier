# Layer 2 prototype: hotspot grouping and course audit

> **Historical record (superseded by HEAD `f8df9d2`):** The runtime
> `LAYERS.grouping` / `?layers=grouping` annotation noted below was
> subsequently removed from `verifier.html`; only this offline script remains.
> See [docs/matching.md](../../matching.md).

**Date:** 2026-12-15
**Branch:** `feat/layer1-map-veto`
**Verdict: the turn/signage condition is met, but the feature does not
justify default-on use.** Grouping is implemented only as an optional,
default-off course-audit annotation (`?layers=grouping`). It must not be
read as individual cheating evidence.

## Method

`scripts/prototype_hotspots.mjs` extracts the production matching code
from `verifier.html` with the same slice pattern as
`build_rating_queue.mjs` / `check_rating_regression.mjs`:
geometry + `CUT_*` + `courseCumulative..analyze`. It does not reimplement
matching.

- Whole-event scan of all 10 queued events, chunked (25 riders) with
  progress on stdout.
- Keep only corner-like cuts that survived Layer 0:
  `chord < 500 m && saved <= arc && maxDt <= 120 s`.
- Cluster by `event | round(km / 200)`; require >=5 distinct riders.
- Classification (fixed before reading labels):
  - **dead-zone**: median `maxDt / riderCadence >= 2.5`, median `maxDt >=
    30 s`, and >=50% of cuts above 2.5x rider cadence.
  - **turn/signage**: >=50% of cuts at normal cadence. Subtypes separate
    mapped bypass (`roadFrac >= 80` and median `arc/path >= 1.2`) from
    straightlined bend / bracket overshoot (`arc/path < 1.2`) and
    mixed/low-road geometry.
  - otherwise **mixed/unclear**.

Scan result: 19,520 corner-like cuts in 29.7 s; 618 clusters with >=5
riders.

## Top 10 clusters

All ten are Poznańska Korba 2025/2026 at ~30 s cadence, all at normal
fix cadence with median roadFrac 100%. "arc/path" is the median physical
ratio, not the detector's bracket-inflated `arcJump/path`.

| # | event | bucket | riders | cuts | arc | path | arc/path | classification |
|---:|---|---:|---:|---:|---:|---:|---:|---|
| 1 | Korba 2026 | 11.2 km | 203 | 203 | 585 m | 287 m | 2.04 | turn/signage — mapped bypass/junction |
| 2 | Korba 2026 | 18.8 km | 185 | 227 | 144 m | 123 m | 1.17 | turn/signage — straightlined bend/bracket overshoot |
| 3 | Korba 2026 | 111.8 km | 178 | 178 | 143 m | 114 m | 1.26 | turn/signage — mapped bypass/junction |
| 4 | Korba 2025 | 111.4 km | 169 | 169 | 144 m | 110 m | 1.31 | turn/signage — mapped bypass/junction |
| 5 | Korba 2025 | 99.2 km | 165 | 165 | 132 m | 143 m | 0.93 | turn/signage — straightlined bend/bracket overshoot |
| 6 | Korba 2025 | 18.6 km | 159 | 159 | 162 m | 154 m | 1.05 | turn/signage — straightlined bend/bracket overshoot |
| 7 | Korba 2025 | 85.2 km | 153 | 153 | 128 m | 108 m | 1.18 | turn/signage — straightlined bend/bracket overshoot |
| 8 | Korba 2026 | 99.6 km | 152 | 152 | 132 m | 142 m | 0.93 | turn/signage — straightlined bend/bracket overshoot |
| 9 | Korba 2026 | 85.8 km | 149 | 149 | 128 m | 113 m | 1.13 | turn/signage — straightlined bend/bracket overshoot |
| 10 | Korba 2025 | 18.8 km | 147 | 147 | 150 m | 114 m | 1.31 | turn/signage — mapped bypass/junction |

All 618 clusters:

| class | clusters | share |
|---|---:|---:|
| turn/signage | 598 | 96.8% |
| dead-zone | 19 | 3.1% |
| mixed/unclear | 1 | 0.2% |

Within turn/signage, the subtype counts are 75 mapped bypass/junction,
344 straightlined bend/bracket overshoot, 133 mixed road geometry, and
46 straightlined bend/sparse chord. Thus "mostly turns" is true, but the
largest single subtype is a **sparse-cadence artifact profile**, not 344
clusters of deliberate shortcutting.

## Does "N other riders" separate the partial labels?

Each labeled corner-like sample was joined to its event/200 m cluster
(0 when no >=5-rider cluster exists). This is descriptive only; no
threshold was fit.

| human label | labeled corner samples | median cluster riders | values |
|---|---:|---:|---|
| Clear cut | 8 | 10 | 0, 6, 7, 10, 10, 73, 79, 143 |
| Rode course | 6 | 7.5 | 0, 0, 6, 9, 10, 159 |
| Ambiguous — request 1 s | 2 | 4.5 | 0, 9 |
| Abandoned — returned to start | 3 | 0 | 0, 0, 7 |

High counts appear on both sides (143 Clear cut vs 159 Rode course; 79
and 73 Clear cut vs 10 and 9 Rode course). The 26-label partial set does
not validate "many riders" as a cheating feature. It is a strong
**course-audit pointer**: hundreds of riders at one bend means course
GPX/signage/cadence geometry should be inspected before any individual.

The calibration baseline reinforces the warning: downsampling ZS 2026
from 5 s to 30 s/60 s invented 145/127 (50 km), 577/860 (100 km), and
264/424 (150 km) new flags. Grouping those invented flags would amplify
cadence artifacts, not measure rider behavior.

## Runtime port (behind `LAYERS.grouping`, default OFF)

Because the stated turn/signage condition was met, the feature was
ported as an annotation, with wording that keeps it in the course-audit
tier:

- `const LAYERS = { mapVeto: false, grouping: false }`; URL override is
  `?layers=map,grouping`. `map` is reserved and warns that Layer 1 was
  not shipped.
- With `?layers=grouping`, `ensureHotspots()` scans the current event's
  platform tracks in chunks of 20 with console progress, using the same
  `entryOf()`/`detectCuts()` code and corner-like predicate as the
  prototype. Results are cached per event as bucket -> distinct rider
  bibs. The scan never calls `detectCuts` with new logic and never
  changes a cut's `conf`, `saved`, or visibility.
- For a corner-like cut in a >=5-rider cluster, the popup adds
  "N other riders cut here (course-audit hint)", subtracting the
  current rider from the count. It is only rendered when not blind in
  rating mode.
- `checks/load.test.mjs` now also pins that optional layers default off
  in the no-`location` Node vm and that the `?layers=map,grouping`
  parser sets both flags. A separate vm smoke run loaded Korba 2026,
  scanned all 330 riders, found 119 clusters, and returned a non-null
  "other riders" count without errors.

Normal mode with no `layers` parameter does not start the scan, does
not alter cut detection, and leaves `detector_hash`
`3e62af607fe05ba2` unchanged.

## Decision

- **Layer 2 earned default-on? No.** Keep `grouping: false` until a
  larger label set and cadence-matched validation show that the
  annotation improves human adjudication.
- Keep the offline hotspot table as the course-audit output now. The
  runtime flag exists for inspection/testing only; the detector and
  verdict tiers are untouched.

## Reproduction

```sh
node scripts/prototype_hotspots.mjs --out /tmp/layer2-hotspots.json
```

The result JSON is a scratch artifact and is not committed.