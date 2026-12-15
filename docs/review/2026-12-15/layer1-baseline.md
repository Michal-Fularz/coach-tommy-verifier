# Layer 1 baseline: regression controls and cadence calibration

**Date:** 2026-12-15
**Branch:** `feat/layer1-map-veto`
**Scope:** Step 1 of the layered map-veto prototype. No change to
`verifier.html`; this records the baseline that later layers must beat.

## Inputs and commands

- Detector source: `verifier.html` (Layer-0 invariants enabled in
  `detectCuts()`; the plausibility gate is `arcJump <= 2*arc` and
  implied speed <= 15 m/s, not a direct `saved <= arc` check).
- Frozen queue: `data/rating/queue.json`, 152 unique samples
  (110 corner-like + 42 artefact-profile controls) + 23 blind re-rates
  = 175; queue `detector_hash` = `3e62af607fe05ba2`.
- Partial human labels: `~/Desktop/rating-export.json`, 26 ratings
  (all matched to queue samples; 2 are re-rates). Labels are partial,
  not a tuning/accuracy set.
- Commands:
  - `node scripts/check_rating_regression.mjs`
  - `node scripts/calibrate_downsample.mjs`
- Raw outputs were captured in the session scratch directory; the
  relevant numbers are reproduced below.

## Regression baseline

`check_rating_regression.mjs` exits 1, as expected, because five
artefact-profile controls are still flagged as `probable`/`confirmed`/
`uncertain`:

| control regressions | corner-like disagreements |
|---:|---:|
| 5 | 5 |

The five corner-like disagreements are all human "Rode course" samples
still flagged by the detector: `korba2025-002`, `brevet108-002`,
`zs100-002`, `korba2025-003`, `brevet108-003`.

### The five control regressions, by cause

The cause below is the mechanism that let the sample through Layer 0,
not the queue's coarse `saved>arc` / `long-chord` / `long-gap` bucket.
(`arcJump = saved + path`; Layer 0 currently permits `arcJump <= 2*arc`.)

| sample | queue conf | label | observed geometry | cause |
|---|---|---|---|---|
| `korba2023-001` | probable | Rode course | arc 286 m, path 328 m, maxDt 125 s | **long-gap.** A 125 s bracket on ~60 s data; path > arc, and the 2x bracket-overshoot allowance still admits `arcJump = 551 m <= 572 m`. |
| `korba2023-003` | uncertain | Rode course | arc 393 m, path 413 m, maxDt 131 s | **long-gap.** A 131 s bracket; path > arc, `arcJump = 540 m <= 786 m`. |
| `korba2024-003` | uncertain | Abandoned — returned to start | arc 924 m, path 482 m, maxDt 170 s | **long-gap.** 170 s is ~5.7x the event's ~30 s cadence; `arcJump = 989 m <= 1,848 m`. |
| `pyra300-003` | probable | Clear cut | arc 180,078 m, saved 314,429 m, path 191 m, chord 191 m, maxDt 30 s | **saved>arc / loop-wrap.** The HMM jumped ~314 km while the rider moved ~191 m. `arcJump = 314,620 m` slips just under `2*arc = 360,156 m`, so Layer 0's current 2x slack does not reject it. |
| `zs100-001` | confirmed | Rode course | arc 133 m, saved 206 m, path 45 m, chord 44 m, maxDt 5 s | **bracket overshoot at 5 s.** `arcJump = 251 m` vs arc 133 m, but <= `2*arc = 266 m`; the 2x slack was intended for sparse brackets and also admits this dense-cadence overshoot. |

Thus the five are 3 long-gap, 1 loop-wrap/`saved>arc`, and 1 dense
bracket-overshoot. The loop-wrap case is the only one in the queue's
`saved>arc` control subclass among the five; `zs100-001` also satisfies
the coarse `saved > arc` predicate even though its mechanism is bracket
overshoot.

The other two labeled controls (`korba2024-001`, `pyra150-003`) are
`artifact`, so the checker does not count them as regressions.

## Cadence calibration baseline

`calibrate_downsample.mjs` compares native ZS 2026 5 s tracks with every
6th (30 s) and every 12th (60 s) fix. The 5 s result is a **reference,
not ground truth**; it shares the detector and roads bundle. Cuts are
matched by rider and rounded 200 m km bucket.

| event | cadence | cuts (conf breakdown) | reference cuts vanished | new flags vs 5 s | new flags saved>arc | new flags chord>500 m | new flags maxDt>120 s |
|---|---|---|---:|---:|---:|---:|---:|
| ZS 2026 50 (12 riders) | 5 s | 117 (38 confirmed, 53 probable, 11 artifact, 15 uncertain) | — | — | — | — | — |
| | 30 s | 168 (84 probable, 51 artifact, 33 uncertain) | 95 | 145 (67 probable, 48 artifact, 30 uncertain) | 2 | 72 | 71 |
| | 60 s | 137 (37 probable, 78 artifact, 22 uncertain) | 107 | 127 (31 probable, 75 artifact, 21 uncertain) | 0 | 56 | 55 |
| ZS 2026 100 (36 riders) | 5 s | 243 (81 confirmed, 110 probable, 25 artifact, 27 uncertain) | — | — | — | — | — |
| | 30 s | 636 (211 probable, 240 artifact, 185 uncertain) | 184 | 577 (178 probable, 231 artifact, 168 uncertain) | 2 | 360 | 393 |
| | 60 s | 889 (208 probable, 426 artifact, 255 uncertain) | 214 | 860 (190 probable, 417 artifact, 253 uncertain) | 10 | 334 | 335 |
| ZS 2026 150 (24 riders) | 5 s | 101 (28 confirmed, 42 probable, 21 artifact, 10 uncertain) | — | — | — | — | — |
| | 30 s | 292 (178 probable, 64 artifact, 50 uncertain) | 73 | 264 (157 probable, 59 artifact, 48 uncertain) | 3 | 110 | 116 |
| | 60 s | 445 (177 probable, 140 artifact, 128 uncertain) | 80 | 424 (165 probable, 134 artifact, 125 uncertain) | 6 | 140 | 139 |

Interpretation: downsampling does not merely remove real cuts; it
invents hundreds of flags, dominated by long chords / long gaps. This
is cadence evidence against enabling any new layer by default, not a
ground-truth accuracy score.

## Baseline to beat

- Control regressions: **5** (must not increase; goal is to reject these
  without touching human "Clear cut" cases).
- Corner-like disagreements: **5** (report before/after; no threshold
  tuning on the 26 partial labels).
- Calibration: the 30 s/60 s invented-flag volumes above are the
  cadence-sensitivity baseline. Any Layer-2 "N other riders" feature
  must be interpretable despite these numbers.