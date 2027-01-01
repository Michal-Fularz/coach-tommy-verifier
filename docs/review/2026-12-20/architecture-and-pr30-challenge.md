# Architecture & PR #30 Challenge Review

- **Date:** 2026-12-20
- **Reviewer / Model:** Gemini Helium (High)
- **Branch reviewed:** `feat/layer1-map-veto` (`9a24bd6`, `4edf12e`; PR #30 stacked on merged PR #29 `2d21938`)
- **Related docs:** [implementation-record.md](../2026-12-15/implementation-record.md), [plan-challenge-opencode.md](../2026-12-15/plan-challenge-opencode.md), [verification-protocol-and-rating-set.md](../2026-12-15/verification-protocol-and-rating-set.md)

---

## 1. Executive Summary

The repository has a strong, pragmatic core: a zero-dependency static browser verifier that separates sparse-track triage from 1 s adjudication, with dual-track GPX comparison and untimed Strava timestamp reconstruction. However, **PR #30 drifted away from the repo's own agreed sequence (`§7b`)**: it moved on to 1,924 lines of Layer 1/2 prototypes, feature flags, and review logs **before** resolving the 5 remaining Layer-0 control regressions that still fail `check_rating_regression.mjs` and mislead human reviewers.

This review captures the strengths, challenges the weak decisions and hidden bugs found in the code and partial labels, audits the rating tool (`?rating=1`), and records the remediation plan.

---

## 2. What Is Working Well (Keep)

- **Triage vs. adjudication framing** (`verification-protocol-and-rating-set.md` §5): treating sparse platform tracks as *"who do we ask for a 1 s file?"* and dense uploads as adjudication is honest and defensible.
- **Zero-dependency static site + dual-track GPX comparison:** browser-local parsing, monotonic DP timestamp reconstruction (`reconstructTimes` in `verifier.html:427–516`), and slate ghost overlays directly serve organizers.
- **Default-off caution in PR #30:** `LAYERS` defaulted to `{ mapVeto: false, grouping: false }`, keeping production `detector_hash` (`3e62af607fe05ba2`) unchanged.
- **Cadence downsampling calibration** (`scripts/calibrate_downsample.mjs`, `layer1-baseline.md`): clearly quantified that sparse 30 s / 60 s sampling invents hundreds of false flags (e.g., ZS 2026 100 km: 243 cuts at 5 s → 636 at 30 s → 889 at 60 s).

---

## 3. Core Challenges & Findings

### 3.1 PR #30 moved on to Layers 1 & 2 before resolving remaining Layer-0 control regressions

Layer-0 invariants were partially added before PR #30, but `verification-protocol-and-rating-set.md` §7b explicitly ordered:
*pin instrument → fix Layer-0 invariants → calibration report → rebuild queue → rate → evaluate Layer 1/2.*

Instead, PR #30 added 712 lines in `scripts/prototype_map_veto.mjs`, 228 lines in `scripts/prototype_hotspots.mjs`, 89 lines in `verifier.html`, and ~878 lines of markdown reports — while leaving all three Layer-0 failure modes unresolved in `detectCuts()` (`verifier.html:788–884`):

1. **Missing `saved <= arc` check, wrong speed quantity, & permissive `2 * arc` cap (`verifier.html:813–822`):**
   ```js
   const durGap = pts[i1][3] - pts[i0][3];
   const impliedSpeed = durGap > 0 ? pathLen / durGap : Infinity;
   const plausible = arcJump <= 2 * arc && impliedSpeed <= 15;
   ```
   - The comment explicitly says *"a 'saving' larger than the skipped arc itself"*, yet the code checks `arcJump <= 2 * arc` and **never checks `arcJump - pathLen <= arc`** (`saved <= arc`). That omission alone admits both `pyra300-003` (`saved = 314,429 m > arc = 180,078 m`, `arcJump = 314,620 m <= 360,156 m`) and dense 5 s overshoot `zs100-001` (`maxDt = 5 s`, `arc = 133 m`, `saved = 206 m`, `path = 45 m`, `conf = confirmed`).
   - Checking `pathLen / durGap` catches fast straight-line jumps but **completely misses HMM loop-wraps** where the rider barely moved. On `pyra300-003` (`path = 191 m`, `dur = 30 s`), `impliedSpeed` is `6.37 m/s` while implied **course progress speed** (`arcJump / durGap`) is **10,487 m/s** (~37,754 km/h).
   - A multiplicative cap (`k * arc`) is also poorly shaped: too tight on short 30 s bends and absurdly loose on 180 km arcs.
2. **Naive `i0` loop scan (`verifier.html:804–807`):**
   `for (let i = 0; i < n; i++) if (s[i] <= cum[j] + 5) i0 = i;` takes the last fix in the *entire* recording with `s <= cum[j] + 5`, inviting cross-lap / wrong-visit bracketing on loop and out-and-back courses (and failing on post-abandon returns to start where a late fix pushes `i0` past `i1`).
3. **No dropout / `maxDt` gate for `probable`/`uncertain`:**
   `korba2023-001` (125 s, `path > arc`), `korba2023-003` (131 s, `path > arc`), and `korba2024-003` (170 s on ~30 s data) remain admitted as `probable`/`uncertain` instead of being downgraded to `artifact` as tracker gaps. Note that **bare `2.5 × medianCadence` would break ZS 2026** (where median is 5 s yet stretches legitimately drop to 30–31 s, giving 6.0–6.2× on `Clear cut` samples `zs150-001` and `zs50-002`).

### 3.2 The 26 partial human labels are too noisy to judge Layer 1 cleanly

> [!IMPORTANT]
> **Erratum (2027-01-01 audit):** The table below joined pre-pinning `~/Desktop/rating-export.json` (`exported_at: 2026-12-15T19:33:41Z`, `sample_id`-only) against the *regenerated* `fbf7672` `data/rating/queue.json` (`2026-12-15T20:59:07Z`), scrambling **25 of 26 `sample_id`s** (the ratings were actually made against `67d0450`, `2026-12-15T17:04:36Z`). When joined to the true `67d0450` samples, the owner's 26 ratings were clean and self-consistent (`pyra300-003` `"shop detour"` was `#315` at km 235.8, while `#307`'s 180 km wrap was `pyra300-001` correctly labeled `"Abandoned — returned to start"`). Those 26 true ratings are now permanently pinned in [data/rating/ratings-2026-12-15-pinned.json](../../../data/rating/ratings-2026-12-15-pinned.json), and `check_rating_regression.mjs` / `importRatings()` now refuse silent `sample_id`-only matching across mismatched hashes.

Inspecting both `data/rating/queue.json` and `~/Desktop/rating-export.json` reveals why the headline *"Layer 1 vetoed 3/9 human Clear cuts"* needs scrutiny:

| Sample | Layer-1 vetoed? | Queue geometry | Owner label / note | Observation |
|---|---|---|---|---|
| `pyra300-003` | No (in 9 Clear-cut denom.) | `arc = 180,078 m`, `saved = 314,429 m`, `path = 191 m`, `dur = 30 s`, `conf = probable` | `Clear cut` (`high`), note: `"shop detour"` | Rider #307 has **1 cut total** — a 180 km / 314 km HMM loop-wrap (`arcStart` ~53.35°N to `arcEnd` ~52.66°N, `chordCoords` 191 m apart at 52.63°N). The rater judged a real local shop detour and couldn't tell the flagged cut was a 314 km bug. |
| `zs50-002` | **Yes** | `arc = 180 m`, `path = 173 m`, `saved = 66 m`, `dur = 31 s`, `conf = uncertain` | `Clear cut` (`high`) | Physical difference is only **7 m (4%)**, inflated to 66 m saved by bracket overshoot. Layer 1's `shortest = 187 m >= 150 m (arc/1.2)` is not obviously wrong here. |
| `korba2026-001` | **Yes** | `roadFrac = 25%`, `conf = artifact` | `Clear cut` (`high`), tags: `["loop confusion", "follows road"]` | Counterfactual-scoring mismatch: Layer 0 already downgraded it to `artifact` (not one of the 5 baseline disagreements), whereas the counterfactual replay counted Layer 1's veto as a new Clear-cut disagreement. |
| `zs150-002` | **Yes** | `arc = 351 m`, `path = 230 m`, `maxDt = 5 s`, `roadFrac = 100%`, `confirmed` | `Clear cut` (`high`) | The **one** genuinely concerning veto — missed `arc / 1.2 = 292.5 m` by only **10.5 m** (`303 m`) on a coordinate-snapped graph with no OSM node IDs. |

Rejecting Layer 1 as a hard runtime veto is still the right decision (incomplete Polish OSM paths + missing node IDs guarantee false negatives), **but** the 26 partial labels should be treated as an unaudited sample until reviewed with full geometry visible.

### 3.3 Rating / Marking Tool Code Audit (`verifier.html:1594–1894`)

Reviewing `?rating=1` specifically for what can mislead a rater:

1. **Active target cut is not visually distinguished (`verifier.html:1035–1062, 1670–1675`).**
   `drawCuts(entry.cov.cuts)` renders **every** cut on the rider in identical `#c2571f` with identical popup text (`"Rate this situation in the panel"`). If a rider has multiple cuts, the rater cannot tell which one is being scored. Also, once Layer 0 rejects a queued control sample, `findCutFor(sample)` returns `null` and the map draws nothing at the target location unless rating mode falls back to rendering `sample.cut`.
2. **Visual scale & raw-fix context beats leaking bracketed numbers.**
   Hiding `conf`, `roadFrac`, and rider identity is right for blinding. Showing `arc`/`path`/`dur`/`maxDt` while blind exposes detector-bracketed quantities that can nudge raters toward detector heuristics; **prefer highlighting the active target cut (dimming other cuts) and showing raw GPS fix dots + timestamps** first so `pyra300-003` is visually obvious without leaking classifier features.
3. **Mega-cuts zoom out to regional scale.**
   `flyToCut` fits `layer.getBounds()` (`verifier.html:1067`), which for `pyra300-003` spans ~1° of latitude (~110 km). When the user zooms back in to inspect the rider track/shop detour, the 3,095-point orange arc blends into the map.
4. **Async navigation race (`verifier.html:1656–1666`).**
   `showRatingSample()` updates `st.idx` synchronously *before* `await selectEvent(sample.event)`, while leaving `st.revealed` at the previous sample's value until after the `await`. Pressing `1–5` during load labels an unseen sample, and `ratingBlind()` briefly stays `false` if the prior sample was revealed.
5. **Fragile cut matching (`verifier.html:1645–1648`).**
   `findCutFor(sample)` matches only `Math.round(c.km) === Math.round(sample.cut.km)` without verifying `arc` or `chord`.
6. **Revealed stats vs. live map can diverge (`verifier.html:1734–1735`).**
   `ratingReveal` displays frozen `sample.cut` numbers from `queue.json`, whereas the map renders live `entry.cov.cuts`. After any detector change, the map and the reveal line can silently disagree.
7. **`importRatings()` overwrites `revealed` and ignores `detector_hash` (`verifier.html:1825–1833`).**
   Line 1829 hardcodes `revealed: !!r.label` (locking unrevealed drafts on re-import; should preserve `r.revealed ?? !!r.label`), and the importer never warns when `data.detector_hash` differs from `ratingState.detectorHash`.
8. **Dead UI element in rating mode (`verifier.html:1366, 1496`).**
   `selectRider()` unhides `#riderToggle` (`"Rider — Change rider"`), whose click handler is only wired inside normal `init()`, not `initRating()`.

*(Note on blinding that **is** working properly in current `verifier.html`: `drawCuts` hides `conf` colors and `#mapCutLegend`, `ridersWrap` hides rider list/dots, `showStats` hides verdict/evidence/stats, and labels lock after explicit `Reveal verdict`.)*

### 3.4 Layer 1 prototype critique (`scripts/prototype_map_veto.mjs`)

- **Hard binary veto (`shortest >= arc / 1.2`) without node IDs** (`SNAP_M = 10 m`, missing `highway=steps|bridleway|construction`) turns small snap uncertainty and unmapped trails into false negatives.
- **Water test was predictable from first principles:** a path composed of OSM road segments cannot cross water away from a road crossing, so the 0/25 water result on Korba 2026 confirmed what the graph construction already implied.
- **Minor coordinate bug (`prototype_map_veto.mjs:71, 209`):** `lat0` is used as the longitude origin (`lng - lat0`). Relative deltas cancel, so distances survive, but it should be `lng0` if the script is ever reused.

### 3.5 Layer 2 (`?layers=grouping`) critique

- **Most clusters are cadence artifacts, not cuts.** Of 618 clusters (`layer2-hotspots.md`), 598 (96.8%) are `turn/signage`, and **344/598** are `straightlined bend/bracket overshoot`.
- **Misleading runtime copy (`verifier.html:1057`):** `"N other riders cut here (course-audit hint)"` implies deliberate cutting when most clusters are 30 s straightlining.
- **No exposure denominator & wrong bucket key:** raw `>= 5` riders treats a 12-rider event identically to a 330-rider event, and `Math.round(c.km / 200)` keys on start km rather than overlapping skipped arcs.
- **Unnecessary runtime cost (when opted in):** with `?layers=grouping` enabled, `ensureHotspots()` (`verifier.html:997–1032`) runs HMM matching on every rider in an event and fills `cache` just to attach a popup string that does not separate Clear cut (median 10) from Rode course (median 7.5). On completion it also calls `drawCuts()`, which closes any open cut popup mid-inspection.

### 3.6 Reality check on 30 s data (owner feedback incorporated)

Many real events (including **Zimowy Szwung 2026 50 km**) only provide ~30 s platform tracks. Completely dismissing 30 s review is wrong: **a human reading the underlying map *can* often distinguish a real road bypass from a straightlined curve**, especially when real GPS fix dots and timestamps are clear.

The practical consequence is not "give up on 30 s", it is:
- **Keep 30 s for human-assisted triage** backed by honest geometry (Layer 0) and clear map evidence (GPS fix dots, timestamps, road context).
- **Do not over-trust automated hard vetoes on 30 s data**, and **do not treat bracket-inflated `saved` as exact** — report it honestly as an upper bound when cadence is sparse.
- **Use ZS 2026 5 s tracks** (plus any 1 s uploads) alongside human review as a *dense reference*, not as the only reality.

### 3.7 Code, Architecture & Repo Hygiene Debt

- **Monolithic `verifier.html` (1,907 lines) + fragile `indexOf` slicing:** 6 scripts (`build_rating_queue.mjs`, `check_rating_regression.mjs`, `prototype_hotspots.mjs`, `calibrate_downsample.mjs`, `checks/load.test.mjs`, `checks/reconstruct.test.mjs`) extract JS directly from `verifier.html` using exact comment/variable sentinels. One innocuous edit breaks multiple tools.
- **Duplicated predicates:** `isCornerLike` / `isControl` appears across `verifier.html`, `build_rating_queue.mjs`, `prototype_hotspots.mjs`, and `prototype_map_veto.mjs:57`; `Math.round(c.km / 200)` bucketing appears across `verifier.html`, `prototype_hotspots.mjs`, and `build_rating_queue.mjs:181`.
- **Dead flag in `verifier.html`:** `?layers=map` exists solely to log a warning that it does nothing.
- **Repo hygiene:** `.gitignore` omits `_raw_json/`, `tracks-merged.json`, and `.commandcode/` (all untracked in the working tree). Local `main` (`69ec13d`) is behind `origin/main` (`2d21938`). `data/rating/queue.json` (871 KB) commits rider names publicly.

---

## 4. Prioritized Action Plan

1. **Second-opinion review of this document** via `agy --model gemini-4-neon-medium` — **done**; findings incorporated above and logged in §6.
2. **Subtract from PR #30:** remove `?layers=map` (`LAYERS.mapVeto`) and `?layers=grouping` (`LAYERS.grouping` / `ensureHotspots` / `hotspotOtherRiders` / `isCornerLikeCut`) from `verifier.html`, and update `checks/load.test.mjs` accordingly. Keep the offline scripts (`prototype_map_veto.mjs`, `prototype_hotspots.mjs`) as non-production analysis artifacts.
3. **Fix Layer 0 in `detectCuts()` (pure correctness, no threshold tuning on the 26 labels):**
   - Enforce **`saved <= arc`** (`arcJump - pathLen <= arc`), matching the existing comment.
   - Check course-progress speed with a true physical ceiling (`arcJump / durGap <= 30` m/s, not `15` m/s — real descents/switchback skips like `brevet108-003` hit `21.5 m/s` while `pyra300-003` hits `10,487 m/s`).
   - Downgrade tracker-dropout spans (`maxDt > 120` s) to `artifact` rather than using a bare `2.5 × medianCadence` gate (which would drop real 5 s ZS 2026 shortcuts during 30 s stretches).
   - Fix the `i0` loop scan: find the earliest `i1` with `s[i1] >= cum[j2]` *after* any prior `s[i] <= cum[j] + 5` (preserving pre-start handling), then walk `i0` backward from `i1 - 1` to the nearest `s[i] <= cum[j] + 5`.
   - Ensure `?rating=1` falls back to rendering `sample.cut` when `findCutFor(sample)` returns `null` after Layer 0 rejects a queued control, so the upcoming owner audit does not show an empty road.
   - Add synthetic unit tests covering loop wrap, 5 s bracket overshoot, long dropout, pre-start finish-area fixes, and a valid shortcut.
4. **Small structural cleanup (classic global + CommonJS `src/matching.js`, zero build step, preserves `file://`):**
   - Extract pure matching/geometry/upload-alignment helpers into `src/matching.js` so `verifier.html`, checks, and scripts load the single source instead of `indexOf`-slicing HTML.
   - Update `.gitignore` for `_raw_json/`, `tracks-merged.json`, and `.commandcode/`.
5. **Audit the 26 labels with the owner (deferred per owner):** decide on further rating-mode UI improvements (highlighting the active target cut while dimming others, async navigation race guard, `importRatings` `revealed` & `detector_hash` fixes, hiding dead `#riderToggle`).
6. **Verify everything** with all repo checks (`node --test checks/load.test.mjs`, `node checks/reconstruct.test.mjs`, `python3 checks/test_fit_reader.py`, `python3 -m unittest checks.test_corridor`, plus the new Layer-0 test) and record exact results.

---

## 5. Questions Requiring Owner Input (Before Any Follow-Up)

1. **Rating UI blind metadata:** Prioritize target-cut highlighting + raw GPS fix dots/timestamps while blind (no detector features), or also display neutral geometry (`arc`, `path`, `dur`, `maxDt`)?
2. **Local `main` sync & PR #30:** Should fixes be committed on `feat/layer1-map-veto` (updating PR #30) without pushing until you review? (Default: keep changes local / uncommitted or committed locally — no push without confirmation.)
3. **Rider names in `data/rating/queue.json`:** Keep as-is (repo is already public with event rider names in `data/app/*.js`), or strip `rider_name` from `queue.json`?

---

## 6. Second-Opinion Review Log (`agy --model gemini-4-neon-medium`)

Verified against the repository before applying:

| # | `agy` finding | Verdict | Action taken |
|---|---|---|---|
| 1 | `detectCuts()` comment says `saved <= arc`, code only checks `arcJump <= 2 * arc` | **Accepted** | Added to §3.1 & §4.3 |
| 2 | Three Layer-0 traps: `15 m/s` too tight for `arcJump/durGap`; bare `2.5×` breaks 5 s ZS / misses 60 s Korba; `i0` fix must preserve pre-start | **Accepted** | Specified `30 m/s`, `maxDt > 120 s` → `artifact`, and earliest-`i1`/backward-`i0` algorithm in §3.1 & §4.3 |
| 3 | Layer-0 rejection breaks `?rating=1` map display when `findCutFor()` returns `null` | **Accepted** | Added `sample.cut` fallback rendering to §3.3 & §4.3 |
| 4 | Defer `src/matching.js` extraction to a separate PR | **Noted / kept per owner ask** | Owner explicitly requested step 5 cleanup now; using classic UMD script (`<script src="src/matching.js">`) so `file://` and GitHub Pages both work cleanly, isolated as its own step and fully checked |
| 5 | Reword "skipped Layer 0" → "moved on before resolving remaining 5 regressions" | **Accepted** | Reworded §1 & §3.1 |
| 6 | §3.2 table mixed `pyra300-003` with the 3 vetoed samples; `korba2026-001` is counterfactual mismatch, not double-counting | **Accepted** | Added `Layer-1 vetoed?` column & corrected wording |
| 7 | Missed async `showRatingSample` race, `importRatings` `revealed`/`detector_hash` bugs, blind-metadata nuance | **Accepted** | Added to §3.3 & updated §5 Q1 |
| 8 | Minor line refs & `ensureHotspots` opt-in/popup-close note | **Partially accepted** | Verified against `verifier.html`: kept `1734–1735` & `1829` (exact lines in file), kept `build_rating_queue.mjs:181` for `Math.round(c.km / 200)`, added `prototype_map_veto.mjs:57`, `calibrate_downsample.mjs` (6 slicing scripts total), and opt-in + popup-close note |

---

## 7. Execution & Verification Log (2026-12-20)

Changes made on `feat/layer1-map-veto` (committed and pushed in `f8df9d2`, followed by PR #30 review remediation):

- **Subtracted PR #30 runtime flags:** removed `LAYERS`, `?layers=map`, `?layers=grouping`, `ensureHotspots()`, `hotspotOtherRiders()`, `isCornerLikeCut()`, `hotspotBucket()`, and the `LAYERS` test from [verifier.html](../../../verifier.html) and [checks/load.test.mjs](../../../checks/load.test.mjs).
- **Extracted shared matching core:** created classic UMD [src/matching.js](../../../src/matching.js) (zero build step, preserves `file://` and Node CommonJS) and removed `indexOf`-slicing from all 6 scripts/checks (`build_rating_queue.mjs`, `check_rating_regression.mjs`, `calibrate_downsample.mjs`, `prototype_hotspots.mjs`, `checks/load.test.mjs`, `checks/reconstruct.test.mjs`). `build_rating_queue.mjs` now hashes `src/matching.js` for `detector_hash`. `data/rating/queue.json` was **not** regenerated (kept frozen for the owner's upcoming audit).
- **Fixed Layer-0 invariants & bracketing in [src/matching.js](../../../src/matching.js):**
  - Enforced `saved <= arc` (`arcJump - pathLen <= arc`).
  - Added `progressSpeed <= 30 m/s` (`CUT_MAX_PROGRESS_SPEED`) alongside `pathSpeed <= 15 m/s` (`CUT_MAX_PATH_SPEED`).
  - Downgraded tracker dropouts (`maxDt > 120 s`, `CUT_MAX_DT`) to `artifact`.
  - Replaced naive `i0` scan with `bracketFixes(s, lo, hi)` (earliest `i1 >= hi` after any prior `s[i] <= lo + 5`, then walk `i0` backward from `i1 - 1`).
  - Added a `?rating=1` fallback in [verifier.html](../../../verifier.html) to render `sample.cut` when `findCutFor(sample)` returns `null`.
- **Tests & repo hygiene:** added [checks/layer0.test.mjs](../../../checks/layer0.test.mjs) (7 synthetic Layer-0 tests) and ignored `data/events/*/_raw_json/`, `data/events/*/tracks-merged.json`, and `.commandcode/` in [.gitignore](../../../.gitignore).

### Verification results

| Check | Result |
|---|---|
| `node --test checks/load.test.mjs checks/layer0.test.mjs` | **14/14 pass** |
| `node checks/reconstruct.test.mjs` | **ALL PASS** |
| `python3 checks/test_fit_reader.py` | **8 tests OK** |
| `python3 -m unittest checks.test_corridor` | **6 tests OK** |
| `node scripts/check_rating_regression.mjs` | **PASS (exit 0)**: `5 → 0` control regressions, `5 → 2` corner-like disagreements, `8/8` non-control `Clear cut` samples preserved (`pyra300-003` now `not flagged`) |

### Note on `docs/matching.md` & follow-up updates

- **Rating-mode fixes applied in [verifier.html](../../../verifier.html):**
  - Highlighted the active target cut (dimming other cuts on the same rider) and extracted `drawRatingFallback(sample)` so Layer-0-rejected queued cuts stay visible both blind and after `Reveal verdict`.
  - Added neutral scale facts (`#ratingFacts`: `km`, `arc`, `path`, `dur`, `max gap`) while blind (no `conf`, `roadFrac`, `saved`, or rider identity) and interactive tooltips on platform GPS dots (`HH:MM:SS (+Δt s)`).
  - Closed the async `showRatingSample()` navigation race (`st.loading`, synchronous reset of `st.revealed`/`targetCut`/`liveCut`, guarded `saveRating()` and `1–5` keys).
  - Tightened `findCutFor(sample)` to check both `km` and `arc` (`±max(20 m, 10%)`).
  - Marked stale revealed snapshots in `#ratingReveal` when the live detector disagrees.
  - Fixed `importRatings()` to preserve `r.revealed` (instead of forcing `!!r.label`) and warn on `detector_hash` mismatch.
  - Hid the dead `#riderToggle` button in rating mode; added `(signal gap → artifact)` label for `maxDt > 120 s` in cut popups.
- **Updated [docs/matching.md](../../matching.md):** rewritten with a plain-English 5-step overview, production vs. rejected/offline table, Mermaid pipeline diagram, exact Layer-0 and `bracketFixes` rules, `maxDt > 120 s` dropout handling, and self-verification commands.
- **Left as-is per owner:** `rider_name` stays in `data/rating/queue.json`; `data/rating/queue.json` was not regenerated (original `detector_hash: 3e62af607fe05ba2`).
- **PR #30 review outcome:** `cmd` (`deepseek/deepseek-v4.1-flash`) initially requested changes on `f8df9d2`, then **`APPROVED`** `fd9330a` after the blinding, `revealed`, drift-note, doc, and test fixes ([comment](https://github.com/Michal-Fularz/coach-tommy-verifier/pull/30#issuecomment-7893714402)). Final non-blocking nits (`docs/matching.md` test command, this status line, and `revealRating()` loading guard) were cleaned up before merge.
