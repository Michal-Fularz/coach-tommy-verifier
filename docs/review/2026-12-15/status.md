# Status of `docs/review/2026-12-15/`

**Last reviewed:** 2027-01-01 (at `main` post-PR #37)
**Authoritative current docs:** [`docs/matching.md`](../../matching.md),
[`docs/product-vision.md`](../../product-vision.md),
[`todo.md`](../../../todo.md), [`todo-done.md`](../../../todo-done.md),
[`docs/review/2026-12-20/architecture-and-pr30-challenge.md`](../2026-12-20/architecture-and-pr30-challenge.md),
[`docs/review/2027-01-01/cadence-calibration.md`](../2027-01-01/cadence-calibration.md).

All six committed files in this directory are **historical 2026-12-15 design,
challenge, and experiment records**. This file tracks what was completed, what
was partially completed, what was intentionally rejected, and what was
superseded.

---

## Per-document summary

| Document | Status | What was done | What remains / was rejected or superseded |
|---|---|---|---|
| [`verification-protocol-and-rating-set.md`](verification-protocol-and-rating-set.md) | **Partially done** | Two-stage triage vs. adjudication framing adopted in [`docs/product-vision.md`](../../product-vision.md) & [`docs/matching.md`](../../matching.md). Blinded rating UI (`verifier.html?rating=1`), stratified 150-sample queue with interleaved 15% blind re-rates + unbiased random stratum, pin/hash guards, Layer-0 invariants, and 5 s → 30 s/60 s calibration all shipped (PR #29–#32, #37). | **Remaining** (tracked in [`todo.md`](../../../todo.md)): complete the 150 blind ratings + κ/precision check; evaluate materiality gates & heuristics after labels; build calibrated Event Triage & Course-Audit UI; optional paired 1 s subset / interpretable ML later. **Rejected:** runtime Layer-1 road-graph veto, chord water-barrier veto, and Layer-2 popup badge. |
| [`plan-challenge-opencode.md`](plan-challenge-opencode.md) | **Mostly done (with 1 deliberate adaptation)** | Accepted §7b re-ordering: fixed Layer-0 `saved <= arc`, `pathSpeed <= 15 m/s`, `progressSpeed <= 30 m/s`, loop-safe `bracketFixes()` + frozen-`s` walkback (PR #30, #31); fixed rating UI blinding leaks, async races, and `(event, bib, km, arc)` + `detector_hash` pinning (PR #29, #30, #31, #32); ran 5 s ZS 2026 downsampling calibration (PR #29, #37); added unbiased random stratum (PR #32). | **Deliberate adaptation:** used absolute `maxDt > 120 s → artifact` instead of bare `2.5× medianCadence` (which breaks 5 s ZS 2026 tracks that legitimately drop to 30–31 s stretches). **Not done:** rating 15 ZS 2026 situations on both 5 s and downsampled 30 s to measure human flip rate. **Left as-is per owner:** `rider_name` kept in `data/rating/queue.json`. |
| [`layer1-baseline.md`](layer1-baseline.md) | **Superseded** | Recorded the pre-PR #30 baseline (`detector_hash: 3e62af607fe05ba2`). | **Superseded** by [`docs/review/2027-01-01/cadence-calibration.md`](../2027-01-01/cadence-calibration.md) (`92382a6186cc2cd2`) and the permanently pinned baseline [`data/rating/ratings-2026-12-15-pinned.json`](../../../data/rating/ratings-2026-12-15-pinned.json). Note: the Dec 15 regression table had joined pre-pinning `rating-export.json` (`67d0450`) against the regenerated `fbf7672` queue (25/26 `sample_id`s scrambled; see 2027-01-01 erratum in [`architecture-and-pr30-challenge.md`](../2026-12-20/architecture-and-pr30-challenge.md)). |
| [`layer1-map-veto.md`](layer1-map-veto.md) | **Done (concluded — rejected for runtime)** | Offline prototype [`scripts/prototype_map_veto.mjs`](../../../scripts/prototype_map_veto.mjs) built and evaluated; verdict **FAIL — do not ship runtime veto** kept. | Reserved `?layers=map` / `LAYERS.mapVeto` runtime flag was removed from `verifier.html` in PR #30. Offline prototype remains for reference only. |
| [`layer2-hotspots.md`](layer2-hotspots.md) | **Partially done / Superseded** | Offline prototype [`scripts/prototype_hotspots.mjs`](../../../scripts/prototype_hotspots.mjs) built and evaluated (showed 96.8% of clusters are shared bends/straightlining, not cheating proof). | Runtime `?layers=grouping` / `LAYERS.grouping` popup annotation was removed from `verifier.html` in PR #30. A dedicated Event Triage & Course-Audit View (using % of field denominators instead of raw `>= 5` counts) is tracked in [`todo.md`](../../../todo.md) for after the 150 ratings. |
| [`implementation-record.md`](implementation-record.md) | **Superseded** | Logged the intermediate PR #30 prototype commit (`4edf12e`) prior to the PR #30 challenge review. | Superseded by the final PR #30 cleanup (`f8df9d2` / `e5cbcf6`) and PR #31–#37. See [`docs/review/2026-12-20/architecture-and-pr30-challenge.md`](../2026-12-20/architecture-and-pr30-challenge.md) §7 and [`todo-done.md`](../../../todo-done.md) for the current record. |
