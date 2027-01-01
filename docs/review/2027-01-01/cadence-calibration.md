# Cadence Downsampling Calibration (Post-PR #30 / PR #31)

- **Date:** 2027-01-01
- **Detector source:** [`src/matching.js`](../../../src/matching.js) (post-PR #30 Layer-0 invariants + PR #31 frozen-`s` walkback in `bracketFixes()`)
- **`detector_hash`:** `92382a6186cc2cd2` (16-char SHA-256 prefix of `src/matching.js`, matching [`data/rating/queue.json`](../../../data/rating/queue.json))
- **`main` base commit:** `4bacc9e` (`4bacc9e81e803e693495fb644cfa57ac318b98e0`)
- **Command:** `node scripts/calibrate_downsample.mjs`
- **Related docs:** [2026-12-15 Layer 1 baseline](../2026-12-15/layer1-baseline.md), [2026-12-20 PR #30 review](../2026-12-20/architecture-and-pr30-challenge.md), [How matching works](../../matching.md), [`scripts/calibrate_downsample.mjs`](../../../scripts/calibrate_downsample.mjs)

---

## Method

[`scripts/calibrate_downsample.mjs`](../../../scripts/calibrate_downsample.mjs) runs `projectTrack()` and `detectCuts()` from [`src/matching.js`](../../../src/matching.js) over the three native-5 s Zimowy Szwung 2026 bundles (`zimowy_szwung_2026_50`, `zimowy_szwung_2026_100`, `zimowy_szwung_2026_150`; 72 riders total, excluding the synthetic `bib = 0` upload placeholder) at three cadences:

- **5 s (native):** every fix (`step = 1`) — treated as the dense **reference, not ground truth** (it shares the same detector and OSM roads bundle).
- **30 s (every 6th):** every 6th fix (`step = 6`).
- **60 s (every 12th):** every 12th fix (`step = 12`).

Cuts are matched across cadences by `(bib, Math.round(km / 200))`. The underlying ZS 2026 event and road bundles (`data/app/zimowy_szwung_2026_*.js`) are unchanged since the [2026-12-15 baseline](../2026-12-15/layer1-baseline.md), so every delta below comes strictly from the detector changes in PR #30 (`saved <= arc`, `progressSpeed <= 30 m/s`, `maxDt > 120 s -> artifact`, loop-safe `bracketFixes`) and PR #31 (frozen-`s` off-course plateau walkback in `bracketFixes`).

---

## 2027-01-01 Measured Results (`detector_hash: 92382a6186cc2cd2`)

### Per-event cadence breakdown

| Event | Cadence | Total cuts (conf breakdown) | Ref cuts vanished | New flags vs. 5 s (conf breakdown) | New flags `saved>arc` | New flags `chord>500 m` | New flags `maxDt>120 s` |
|---|---|---|---:|---|---:|---:|---:|
| `zimowy_szwung_2026_50` (12 riders) | 5 s (native) | **143** (37 confirmed, 83 probable, 15 uncertain, 8 artifact) | — | — | — | — | — |
| | 30 s (every 6th) | **195** (97 probable, 14 uncertain, 84 artifact) | 117 | **168** (79 probable, 11 uncertain, 78 artifact) | 0 | 75 | 75 |
| | 60 s (every 12th) | **180** (56 probable, 18 uncertain, 106 artifact) | 131 | **168** (49 probable, 17 uncertain, 102 artifact) | 0 | 77 | 74 |
| `zimowy_szwung_2026_100` (36 riders) | 5 s (native) | **318** (68 confirmed, 213 probable, 28 uncertain, 9 artifact) | — | — | — | — | — |
| | 30 s (every 6th) | **896** (363 probable, 48 uncertain, 485 artifact) | 247 | **825** (328 probable, 40 uncertain, 457 artifact) | 0 | 420 | 454 |
| | 60 s (every 12th) | **1,200** (321 probable, 219 uncertain, 660 artifact) | 284 | **1,166** (302 probable, 216 uncertain, 648 artifact) | 0 | 453 | 449 |
| `zimowy_szwung_2026_150` (24 riders) | 5 s (native) | **126** (27 confirmed, 72 probable, 13 uncertain, 14 artifact) | — | — | — | — | — |
| | 30 s (every 6th) | **383** (212 probable, 19 uncertain, 152 artifact) | 93 | **350** (190 probable, 17 uncertain, 143 artifact) | 0 | 133 | 141 |
| | 60 s (every 12th) | **534** (207 probable, 96 uncertain, 231 artifact) | 99 | **507** (190 probable, 94 uncertain, 223 artifact) | 0 | 140 | 141 |

### Vanished 5 s reference cuts by confidence

| Event | Cadence vs. 5 s | Vanished total | Confirmed | Probable | Uncertain | Artifact |
|---|---|---:|---:|---:|---:|---:|
| `zimowy_szwung_2026_50` | 30 s | 117 | 22 | 78 | 12 | 5 |
| | 60 s | 131 | 29 | 82 | 14 | 6 |
| `zimowy_szwung_2026_100` | 30 s | 247 | 29 | 192 | 21 | 5 |
| | 60 s | 284 | 47 | 205 | 25 | 7 |
| `zimowy_szwung_2026_150` | 30 s | 93 | 9 | 64 | 12 | 8 |
| | 60 s | 99 | 10 | 66 | 12 | 11 |
| **All 3 events (72 riders)** | **30 s** | **457** | **60** | **334** | **45** | **18** |
| | **60 s** | **514** | **86** | **353** | **51** | **24** |

---

## Before (2026-12-15) vs. After (2027-01-01) Comparison

Totals summed across all three ZS 2026 events (72 riders), comparing the pre-PR #30 baseline ([`layer1-baseline.md`](../2026-12-15/layer1-baseline.md), `detector_hash: 3e62af607fe05ba2`) with current `src/matching.js` (`detector_hash: 92382a6186cc2cd2`):

### Overall cut totals and confidence tiers

| Cadence | Metric | Before (2026-12-15) | After (2027-01-01) | Delta |
|---|---|---:|---:|---:|
| **5 s (native)** | Total cuts | 461 | 587 | +126 (+27.3%) |
| | `confirmed` | 147 | 132 | −15 (−10.2%) |
| | `probable` | 205 | 368 | +163 (+79.5%) |
| | `uncertain` | 52 | 56 | +4 (+7.7%) |
| | `artifact` | 57 | 31 | −26 (−45.6%) |
| | Non-artifact (`confirmed` + `probable` + `uncertain`) | 404 | 556 | +152 (+37.6%) |
| **30 s (every 6th)** | Total cuts | 1,096 | 1,474 | +378 (+34.5%) |
| | `probable` | 473 | 672 | +199 (+42.1%) |
| | `uncertain` | 268 | 81 | −187 (−69.8%) |
| | `artifact` | 355 | 721 | +366 (+103.1%) |
| | Non-artifact (`probable` + `uncertain`) | 741 | 753 | +12 (+1.6%) |
| **60 s (every 12th)** | Total cuts | 1,471 | 1,914 | +443 (+30.1%) |
| | `probable` | 422 | 584 | +162 (+38.4%) |
| | `uncertain` | 405 | 333 | −72 (−17.8%) |
| | `artifact` | 644 | 997 | +353 (+54.8%) |
| | Non-artifact (`probable` + `uncertain`) | 827 | 917 | +90 (+10.9%) |

### Invented flags vs. 5 s reference (30 s and 60 s)

| Cadence | New-flag metric | Before (2026-12-15) | After (2027-01-01) | Delta |
|---|---|---:|---:|---:|
| **30 s vs. 5 s** | Reference cuts vanished | 352 | 457 | +105 |
| | New flags total | 986 | 1,343 | +357 |
| | — `probable` | 402 | 597 | +195 |
| | — `uncertain` | 246 | 68 | −178 |
| | — `artifact` | 338 | 678 | +340 |
| | — **Non-artifact residue (`probable` + `uncertain`)** | **648** | **665** | **+17** |
| | Profile: `saved > arc` | 7 | **0** | −7 (eliminated) |
| | Profile: `chord > 500 m` | 542 | 628 | +86 |
| | Profile: `maxDt > 120 s` | 580 | 670 | +90 (all now `artifact`) |
| **60 s vs. 5 s** | Reference cuts vanished | 401 | 514 | +113 |
| | New flags total | 1,411 | 1,841 | +430 |
| | — `probable` | 386 | 541 | +155 |
| | — `uncertain` | 399 | 327 | −72 |
| | — `artifact` | 626 | 973 | +347 |
| | — **Non-artifact residue (`probable` + `uncertain`)** | **785** | **868** | **+83** |
| | Profile: `saved > arc` | 16 | **0** | −16 (eliminated) |
| | Profile: `chord > 500 m` | 530 | 670 | +140 |
| | Profile: `maxDt > 120 s` | 529 | 664 | +135 (all now `artifact`) |

---

## Key Findings & Remaining Sparse-Cadence Residue

1. **Bug-class `saved > arc` false flags dropped to zero.** Across all 6 downsampled runs, `saved > arc` invented flags fell from **23** (`7` at 30 s + `16` at 60 s) to **0**, and dense 5 s `confirmed` cuts fell from **147 → 132** (−15) as Layer 0 rejected dense bracket overshoots (such as the `zs100-001` pattern where `saved > arc`).
2. **Long signal dropouts (`maxDt > 120 s`) are now cleanly isolated in `artifact`.** Because `detectCuts()` unconditionally assigns `conf = "artifact"` when `maxDt > CUT_MAX_DT` (120 s), **none** of the 670 (30 s) or 664 (60 s) long-gap new flags leak into `probable` or `uncertain`. That single change accounts for most of the shift out of `uncertain` (`−178` new flags at 30 s, `−72` at 60 s) and into `artifact` (`+340` at 30 s, `+347` at 60 s). At 30 s, 670 of 678 (98.8%) new `artifact` flags have `maxDt > 120 s`.
3. **Why total cuts and `probable` counts rose after PR #30 / PR #31:**
   - The 2026-12-15 baseline used an ad-hoc `arcJump <= 2 * arc` cap, which rejected wide sparse brackets whenever `arcJump > 2 * arc` even if `saved <= arc` was physically valid — while letting `saved > arc` slip through on large arcs. Replacing it with `saved <= arc` (`arcJump <= arc + path`) removes the bug class but admits wide-bracket chords where `path > arc` (in the current output, **200** cuts at 5 s, **462** at 30 s, and **508** at 60 s have `arcJump > 2 * arc` while satisfying `saved <= arc`; at 5 s, `186/200` of those land in `probable` on native ~30 s tracker stretches).
   - Loop-safe `bracketFixes()` plus PR #31's frozen-`s` walkback also stop dropping or mis-bracketing cuts on loops and off-course plateaus (`d > 30 m`), restoring genuine departure-to-rejoin spans that previously had distorted `i0` or tripped `pathSpeed <= 15 m/s` at rejoin.
4. **What sparse-cadence false-flag residue remains for the upcoming 150-label evaluation:**
   - Even with `saved > arc` eliminated and `maxDt > 120 s` quarantined to `artifact`, downsampling still invents **665** non-artifact flags at 30 s (**597 `probable` + 68 `uncertain`**) and **868** at 60 s (**541 `probable` + 327 `uncertain`**), while losing **457** (30 s) / **514** (60 s) of the 587 native 5 s cuts (`60` / `86` of the `132` `confirmed` cuts vanish).
   - Every surviving non-artifact false flag satisfies `saved <= arc` and `maxDt <= 120 s`. Its dominant signature is **sparse-bracket inflation along or near OSM roads** (`roadFrac >= 80%`, `10 s < maxDt <= 120 s`, `arcJump > 1.2 * path` even when `path > arc` — e.g., **322** of the 753 total 30 s non-artifact cuts and **324** of the 917 total 60 s non-artifact cuts have `arcJump > 2 * arc`, which under `saved <= arc` strictly implies `path > arc`).
   - **Action for the 150-label evaluation:** do not tune new heuristics against this downsampling proxy alone. Once the full 150-sample human rating set on `detector_hash: 92382a6186cc2cd2` is completed, evaluate specifically whether `path > arc` / sparse-bracket inflation separates real human-confirmed cuts from `"Rode course"` false positives on 30 s / 60 s events, while keeping 30 s platform tracks framed as triage (request 1 s GPX/TCX for adjudication) rather than automated disqualification.
