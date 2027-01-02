# Todo — Done

Completed roadmap and polish items moved out of [`todo.md`](todo.md). For
enduring goals see [`docs/product-vision.md`](docs/product-vision.md).

---

## 2027-01-02

- [x] **Event Triage & Course-Audit View**: added pure classic-UMD
  [`src/triage.js`](src/triage.js) and the opt-in **Event triage** sidebar tab
  in [`verifier.html`](verifier.html) (strictly hidden in blind `?rating=1`
  mode, zero changes to [`src/matching.js`](src/matching.js)) featuring a
  chunked, cancellable whole-event scan that warms the rider cache, unmuted
  rates per 100 riders by tier with honest Stage 1 triage copy, a separate
  **Course / reroute audit** using 250 m midpoint clustering with symmetric
  lower-median outlier-arc guards, `% of field` denominators, map arc
  highlights, and per-event `localStorage` reroute muting, plus a ranked
  **Rider triage** list jumping straight to cuts and updating shareable deep
  links; locked with [`checks/triage.test.mjs`](checks/triage.test.mjs) in CI.
- [x] **Multi-fix speed cap removal, post-finish loop-wrap guard & 61-sample CI regression suite**:
  scoped `CUT_MAX_PATH_SPEED` (`15 m/s`) in [`src/matching.js`](src/matching.js)
  strictly to 2-fix gaps (`i1 - i0 <= 1`) so real multi-fix fast descents and
  motorized pickups are preserved without adding new speed constants; added
  first-principles `postFinishCutoff()` + `bracketFixes(..., end)` to block
  post-finish car drives home (`korba2024-003` / `#94`) without breaking
  pre-start standing or mid-race crossings; surfaced a non-blind
  `avg N km/h — fast / motorized` cue in [`verifier.html`](verifier.html);
  pinned 14 additional ratings in
  [`data/rating/ratings-2027-01-02-audit-pinned.json`](data/rating/ratings-2027-01-02-audit-pinned.json)
  (61 total across 3 pinned files), upgraded
  [`scripts/check_rating_regression.mjs`](scripts/check_rating_regression.mjs)
  to hard-fail on control, Clear-cut (`confirmed|probable`), and `verge-drift`
  regressions with closest `(km, arc)` matching, and rebuilt
  [`data/rating/queue.json`](data/rating/queue.json)
  (`detector_hash: 9bd8ae7d7b5b1f27`).

## 2027-01-01

- [x] **Stackable bypass / beyond-corridor rules & off-course bracket walkback**
  ([PR #41](https://github.com/Michal-Fularz/coach-tommy-verifier/pull/41)):
  resolved `korba2025-001` (2.65 km bypass at ratio 1.09), `korba2026-002`
  (356 m bypass at ratio 1.14), `pyra300-003` (shop detour), and `zs50-002`
  (nudged-`s` off-course bracket walkback across `31–150 m` fixes) via
  stackable `isBypass` (`i1 - i0 >= 2 && maxDev > CAND_R`), `beyondCorridor`
  (`> 2 km` road map), and clean detour UI copy.
- [x] **Bypass-only `roadGrid`, 2-fix `uncertain` cap & Jan-01 pinned ratings**
  ([PR #40](https://github.com/Michal-Fularz/coach-tommy-verifier/pull/40)):
  excluded course-road segments from `buildRoadGrid()`, capped 2-fix gaps at
  `uncertain`, and pinned 21 ratings in
  [`data/rating/ratings-2027-01-01-pinned.json`](data/rating/ratings-2027-01-01-pinned.json).
- [x] **Cosine-latitude projection & bracketed `pathCoords` rendering**
  ([PR #39](https://github.com/Michal-Fularz/coach-tommy-verifier/pull/39)):
  scaled longitude by `cos(midLat)` in `projOnSeg()` and rendered full
  bracketed `pathCoords` polylines.
- [x] **Refresh 5 s → 30 s / 60 s cadence downsampling calibration**
  ([PR #37](https://github.com/Michal-Fularz/coach-tommy-verifier/pull/37)):
  re-ran [`scripts/calibrate_downsample.mjs`](scripts/calibrate_downsample.mjs)
  against `detector_hash: 92382a6186cc2cd2` (post-PR #30 Layer 0 + PR #31
  frozen-`s` walkback), published
  [`docs/review/2027-01-01/cadence-calibration.md`](docs/review/2027-01-01/cadence-calibration.md),
  and linked it from [`docs/matching.md`](docs/matching.md).
- [x] **Parameterize the `sledzkropki.pl` downloader & consolidate add-an-event runbook**
  ([PR #36](https://github.com/Michal-Fularz/coach-tommy-verifier/pull/36)):
  added stdlib-only [`export_sledzkropki.py`](export_sledzkropki.py)
  (`--alias`, auto-detecting v1 legacy `lt`/`lg`/`t` vs. v2 layouts) with 23
  mocked unit tests in
  [`checks/test_export_sledzkropki.py`](checks/test_export_sledzkropki.py)
  wired into CI, consolidated the add-an-event runbook and `src/matching.js`
  architecture note in [`docs/tech-stack.md`](docs/tech-stack.md), and updated
  [`.agents/skills/ct-add-race/SKILL.md`](.agents/skills/ct-add-race/SKILL.md).
- [x] **Shareable deep links + Copy link button**
  ([PR #35](https://github.com/Michal-Fularz/coach-tommy-verifier/pull/35)):
  added `?event=...&rider=...&cut=...` URL boot and Copy link button in
  [`verifier.html`](verifier.html) (disabled in blind `?rating=1` mode) with
  contract tests in [`checks/deeplink.test.mjs`](checks/deeplink.test.mjs)
  wired into CI.
- [x] **Speed up rating regression check (~23×) & wire into CI**
  ([PR #34](https://github.com/Michal-Fularz/coach-tommy-verifier/pull/34)):
  filtered [`scripts/check_rating_regression.mjs`](scripts/check_rating_regression.mjs)
  to needed `(event, rider_bib)` pairs (`32.95 s → 1.42 s`) and added it to
  [`.github/workflows/checks.yml`](.github/workflows/checks.yml).
- [x] **GitHub Actions CI workflow**
  ([PR #33](https://github.com/Michal-Fularz/coach-tommy-verifier/pull/33)):
  added [`.github/workflows/checks.yml`](.github/workflows/checks.yml) running
  Node and Python test suites on pushes to `main` and pull requests.
- [x] **Add unbiased random stratum & rebuild rating queue**
  ([PR #32](https://github.com/Michal-Fularz/coach-tommy-verifier/pull/32)):
  added a 25-sample unbiased `random` stratum drawn first in
  [`scripts/build_rating_queue.mjs`](scripts/build_rating_queue.mjs), rebuilt
  [`data/rating/queue.json`](data/rating/queue.json) (150 unique / 173 total,
  `detector_hash: 92382a6186cc2cd2`), and hardened `ratingOf()` in
  [`verifier.html`](verifier.html) to ignore legacy unpinned `localStorage`
  entries.
- [x] **Fix frozen-`s` off-course departure bracketing & pin 2026-12-15 ratings**
  ([PR #31](https://github.com/Michal-Fularz/coach-tommy-verifier/pull/31)):
  walked `bracketFixes()` in [`src/matching.js`](src/matching.js) back across
  frozen-`s` off-course plateaus (`d > COVER_TOL`), permanently pinned the 26
  true `67d0450` owner ratings in
  [`data/rating/ratings-2026-12-15-pinned.json`](data/rating/ratings-2026-12-15-pinned.json),
  hardened unpinned `sample_id` guards in `check_rating_regression.mjs` and
  `verifier.html`, and added the audit erratum to
  [`docs/review/2026-12-20/architecture-and-pr30-challenge.md`](docs/review/2026-12-20/architecture-and-pr30-challenge.md).

## 2026-12-20

- [x] **Shared matching core, Layer-0 invariants & rating-mode hardening**
  ([PR #30](https://github.com/Michal-Fularz/coach-tommy-verifier/pull/30)):
  extracted classic UMD [`src/matching.js`](src/matching.js) (zero build step),
  enforced `saved <= arc`, `pathSpeed <= 15 m/s`, `progressSpeed <= 30 m/s`,
  `maxDt > 120 s → artifact`, and loop-safe `bracketFixes()`, removed runtime
  `?layers=map` / `?layers=grouping` flags (keeping offline prototypes in
  `scripts/`), fixed `?rating=1` blinding/highlighting/timestamps/async races,
  added [`checks/layer0.test.mjs`](checks/layer0.test.mjs) and
  [`checks/rating.test.mjs`](checks/rating.test.mjs), and rewrote
  [`docs/matching.md`](docs/matching.md).

## 2026-12-15

- [x] **Initial blinded rating mode, stratified queue & calibration harness**
  ([PR #29](https://github.com/Michal-Fularz/coach-tommy-verifier/pull/29)):
  built `verifier.html?rating=1`, `scripts/build_rating_queue.mjs`,
  `scripts/check_rating_regression.mjs`, and `scripts/calibrate_downsample.mjs`.
