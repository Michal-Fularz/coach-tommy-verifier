# Adversarial review: verification protocol and map-first plan

**Reviewer:** OpenCode (independent challenge)
**Date:** 2026-12-15
**Target:** `docs/review/2026-12-15/verification-protocol-and-rating-set.md` (§5, §6.1, §7a), with evidence from `verifier.html`, `scripts/build_rating_queue.mjs`, `data/rating/queue.json`, `download_roads.py`, and the event GPX tracks.

---

**Verdict: rethink.** The screening/adjudication split, the regression-set idea, and "no threshold tuning before labels" are sound, but the concrete queue in `data/rating/queue.json` is ~20% matcher phantoms and long-dropout noise, the rating UI leaks the "blind" verdict and collects rationale tags after revealing it, and the map-first Level-1/2 features are being ordered before fixing bugs that already dominate the data.

---

## Assumptions challenged

### 1. "Frozen human labels on 30 s data are a stable regression target to tune against."

**Why it's shaky.** The plan quotes Yin et al. that hand labels "cannot be considered ground truth", then proceeds to freeze hand labels as the thing thresholds are tuned against. The proposed self-consistency check (κ on 15% re-rates) tests whether the owner is *repeatable*, not whether the labels are *correct*; a rater can be consistently wrong. At 30 s, the information needed to answer the question is often not in the track at all.

Concrete counterexample: a rider follows a 300 m road bend at 8 m/s with one fix just before the bend and one just after (30 s apart, ~240 m). The recorded path between those fixes is a straight chord, and `projectTrack`'s coverage marks course segments within 30 m of that chord (`verifier.html:771–780`). A rider who actually rode the bend produces the *same* polyline in the data as a rider who cut across the field. A human looking at the 30 s map cannot distinguish them either; the label becomes the owner's prior about whether the chord looks like a road, not rider behavior. The same applies to every uncovered arc whose whole evidence is two bracketing fixes.

The plan says the paired 1 s subset is "the only way to know whether human triage on sparse data is reliable" — then `build_rating_queue.mjs` line 17 and line 256 skip it because "no 1 s uploads exist in the repo", and the later sequence still tunes heuristics against the 170 unvalidated labels. There is also dense data the plan overlooks: `zimowy_szwung_2026_50/100/150` GPX tracks are **5 s cadence** (all 75 riders; queue samples from those events have `maxDt` 5 s and the 7 `confirmed` samples in the queue are all ZS 2026). That is not 1 s, but it is a far better reference than 30 s for the owner to rate and for downsampling experiments.

**Severity:** blocker for using labels as an accuracy target; acceptable as a change-detection/regression aid if labelled as such.

**Evidence / cheap test:** Rate ~15 ZS 2026 situations first on 5 s, then on the same tracks downsampled to 30 s (matching the existing `checks/reconstruct.test.mjs` harness). Report disagreement rate. If the owner flips labels on the same ride, κ and threshold tuning against 30 s labels are not measuring truth. Keep the stratified set for "did a code change flip owner-reviewed cases", and do not report label agreement as classifier accuracy.

### 2. "The rating queue is a set of cut situations worth labelling."

**Why it's shaky.** The queue is generated from the current detector without any sanity filter on matching failures, and the current detector has a loop/pre-start self-intersection bug that produces gigantic phantom "cuts". These are not ambiguous situations — they are impossible outputs that the owner will spend time on and that distort every stratum and hotspot.

Concrete data from `data/rating/queue.json` (150 unique samples):

- **28 of 150 unique samples have `saved > 5 km`**, including `pyra300-001` with `saved = 314,429 m`, `arc = 180,078 m`, `depth = 111,256 m`, `roadFrac = 100`, `maxDt = 30`. Its bracketing `chordCoords` are ~200 m apart near Poznań start/finish; `arcJump = saved + pathLen` represents an HMM jump of hundreds of km while the rider moved ~200 m. Same pattern in `korba2023-001`, `pyra150-001`, and 17 of the 48 `probable` samples.
- These mega-cuts are sorted first by the queue's `byDepthDesc` within the `probable`/`uncertain` strata (`build_rating_queue.mjs:147–156`), so the strata advertised as "edge cases near thresholds" are dominated by matcher failures.
- **41 of 150 unique samples have `maxDt > 60 s`, 28 have `maxDt > 120 s`**; `poznanska_korba_2024` samples have median `maxDt = 600 s`. A 10-minute tracker dropout whose straight chord happens to sit within 45 m of a road is currently `probable` with `roadFrac = 100` (`verifier.html:854–856` only checks `maxDt <= 10` for `confirmed`, no upper sanity bound). Calling a 10-minute gap "probable" is not a cut classification.
- `findCutFor` matches the live recomputed cut to the sample by `Math.round(c.km)` only (`verifier.html:1524–1526`), and hotspots cluster by `Math.round(c.km / 200)` of the cut *start* (`build_rating_queue.mjs:160–170`) — a 180 km phantom jump and a real 200 m cut at km 0 share a hotspot bucket. The "957 hotspot clusters" number is inflated by this.

**Severity:** blocker for freezing labels; fixing this before rating is cheap.

**Evidence / cheap test:** Filter the queue in Python/Node: count samples with `arcJump - pathLen` impossible relative to `maxDt` (progress speed > 12 m/s or `saved > course length`), inspect the 28 mega samples. Fix loop handling/pre-start trimming in `projectTrack`/`detectCuts` or add a sanity rejection (`arcJump` should be close to `arc` plus a bracket overshoot allowance; `saved` should be plausible for the gap duration) and rebuild before asking the owner to spend hours rating. Also gate `maxDt` against rider median cadence (e.g. >2.5× median or >60 s → `gap/unknown`, not `probable`).

### 3. "First ask whether the shortcut is physically possible on the map; graph connectivity entry→exit replaces `roadFrac`."

**Why it's shaky.** Three separate problems:

1. **It is not the right first gate.** The first question for a flagged cut is "is this gap even informative?" (loop mis-match, pre-start/finish-area jump, long dropout, bracket overshoot). The queue shows data-validity failures outnumber map-impossibility cases by a wide margin. Map possibility is a necessary-condition filter, not the discriminator.
2. **Connectivity via the course's own road makes the test near-vacuous.** For a straightline artifact on a curving course road, entry and exit are connected in the OSM graph *by the very road the rider was supposed to ride* — the skipped arc. The plan says "consistent with bracketing fixes (length, shape)", but never specifies that the skipped course arc must be excluded from the graph search, nor what "shape" means. Without excluding the skipped arc and requiring the alternate route length ≤ plausible ridden path length (accounting for 30 s bracket overshoot, documented in `docs/matching.md` §6), almost every artifact on a mapped road passes "connectivity".
3. **False negatives on unmapped paths.** Rural Polish OSM misses forest tracks, field paths, driveways, construction/re-routed paths, and `highway=steps`/`bridleway`/`construction` are not even in `download_roads.py`'s `HIGHWAYS` regex (line 33–36). A real cut along an unmapped track would be classified "physically impossible", the opposite of the owner's rule. `natural=water` is well mapped from satellite; small paths and ditches are not.

**Severity:** major (design flaw and ordering).

**Evidence / cheap test:** Take the 5 s ZS 2026 tracks where the verifier's own 5 s result is `confirmed` vs 30 s `artifact`; check how many 30 s artifacts would pass a graph connectivity query that does *not* exclude the skipped arc (I expect nearly all), and how many real 5 s cuts are on ways absent from the roads bundle. Prototype the "alternate route excluding skipped arc, length bounded by observed path/time" predicate offline on one event first.

### 4. "Barrier crossing: chord crosses water away from a bridge = artifact."

**Why it's shaky.** The "bypass chord" is a straight line between two fixes, not the rider's path. Failure modes:

- **Road bends around a lake/river.** A rider follows a road curving around a lake or a river meander; two consecutive fixes on either side produce a chord that crosses water. The rider is 100% on the road, the chord crosses the lake → flagged artifact. This is a very common geometry in Wielkopolska lake/river corridors.
- **GPS error near banks.** Tracker fixes sit up to ~40 m off OSM geometry (`verifier.html:627–629`). A fix on a shore road can land inside the water polygon; a naive chord/water intersection test needs margins or it flags on-course riders. Conversely, a fix 30 m from a narrow stream line can miss a real crossing.
- **Bridges, culverts, fords, tunnels.** `download_roads.py` stores only `pts` and `t=highway`; it does not store `bridge=yes`, `tunnel=yes`, `ford=yes`, `layer`, or `access`. Many small road-stream crossings are untagged culverts, not bridges. A road's `bridge=yes` tag on a long way may cover multiple segments. River crossings on footbridges/cycle bridges need the bridge check to work on the actual crossing node, not a radius.
- **Data completeness and relations.** `natural=water` lakes in Poland are frequently multipolygon relations, not just closed ways; `waterway=river` can be a relation or bank polygon plus centerline; ditches/streams are often missing. Adding relations multiplies payload and query complexity. And in winter (ZS events in December), lakes can be frozen; crossing a frozen lake on foot/bike is physically possible even if the plan calls it impossible.
- **Low yield.** Most rural Polish corner cuts cross fields/forest, not water. A water test only fires on the small fraction of chords that intersect mapped water; it does almost nothing for the bulk of `artifact` cases like straightlined forest bends.

**Severity:** major (likely misfires both directions, adds bundle/Overpass complexity for narrow benefit).

**Evidence / cheap test:** Before changing `download_roads.py`, run an offline geometric test on a few known-clean on-course 5 s/30 s tracks near lakes and rivers and count false barrier hits on riders who stayed on the mapped road. Measure on the queue how many artifact chords actually cross mapped water at all. If the number is small, drop the feature or keep it offline-only.

### 5. "Road-graph connectivity is feasible in the browser and stronger than `roadFrac`."

**Why it's shaky.**

- **The roads bundle has no graph.** `download_roads.py:103–111` writes only `{"pts", "t"}` with coordinates rounded to 5 decimals. There are no OSM node IDs, way IDs, or crossing attributes. Connectivity would have to be reconstructed by matching coordinates — workable for simple shared nodes, but it merges duplicate-coordinate overpasses/tunnels/dual carriageways (no `layer`/`bridge` tags) and depends on rounding equality. Ways can also cross without sharing a vertex if OSM data is imperfect. One-way and turn restrictions are mostly irrelevant for cycling, but `access=private`, `foot=no`, construction, and `highway` types matter and are dropped.
- **Computational cost is not in the 11–14 ms/rider benchmark.** That benchmark covers `entryOf`/`detectCuts` only. Building an adjacency graph from 4–22 MB of roads (brevet roads file is 9.8 MB; Korba 2026 data is 22 MB) and running Dijkstra/A* per cut during a whole-event scan (Korba 2024 had ~10,600 candidates over 311 riders) is a different order of magnitude, and the plan wants it per cut, not per rider. Doing it only for the selected rider is cheap; doing it as a feature for every cut in a chunked whole-event scan is not.
- **Wrong predicate vs. distance profile.** The actual question is "is there a *short* alternate route?" not "are entry and exit connected somewhere in the graph?" In OSM, entry and exit are almost always connected through the surrounding road network (even if the alternate route is 5 km longer than the observed path). The useful quantities are shortest alternate route length relative to observed path length/travel time, and distance of bypass sample points to a road that is *not* the skipped course arc. The plan's "shape" is undefined.

**Severity:** major (under-specified, wrong predicate and underestimated cost).

**Evidence / cheap test:** On one event, measure: (a) time/memory to build coordinate-joined adjacency from the `.roads.js` bundle in Node/browser; (b) time for 1,000 alternate-route queries; (c) how often "connected" is true vs. "alternate route ≤ observed path × 1.15 after excluding skipped arc". If the strict predicate works, consider computing it offline (FMM/Valhalla/local script) only for queued/selected cuts, not in the browser.

### 6. "Hotspots and 'N other riders cut here' are the honest basis for judgment and cross-event comparison."

**Why it's shaky.** A hotspot is an association, not an intent signal. Concrete confounders the plan does not separate:

- **Cadence/geometry artifacts cluster by construction.** Riders on the same bend at similar speed and phase-locked 30 s fixes produce the same straight chord; dozens of riders at one bend become a ≥5-rider hotspot with zero cheating. The cluster persists even if every rider rode the course.
- **Signage/course-GPX mismatch/construction reroute.** If the official GPX differs from the marked course or a temporary detour, everyone takes the same alternate road — a hotspot that means "course problem", not individual cheating. The plan labels "course problem" in the rating UI but still treats hotspot density as a feature to judge cuts.
- **Tracker dead zones.** A cell-coverage hole at the same place for everyone produces simultaneous gaps; `maxDt` catches it but the hotspot looks like "many riders cut here".
- **Base rates and denominators.** "≥5 riders" on a 12-rider ZS event is 42%; on a 330-rider Korba it is 1.5%. Comparing flagged riders per 100 across events still confounds course windingness, road density, cadence (ZS 2026 is 5 s, Korba 2023 is ~60 s, see #8), and rider field size. A hotspot needs the denominator: how many riders actually passed that km within tolerance, and what fraction of all riders have a gap > threshold there. Also `km` rounding to 200 m buckets mixes short cuts and long arcs; key on the skipped arc interval, not its start km.

**Severity:** major for using hotspots as a cheating feature; acceptable as a triage pointer to "look at this course location" if denominators and cadence controls are added.

**Evidence / cheap test:** Inspect the top 10 hotspot clusters on 5 s ZS 2026 (where dense fixes disambiguate) and on maps: how many are bends in the course road, course GPX errors, or dead zones? Compute per-km exposure (riders within 30 m of course) and fraction flagged per cadence class.

### 7. "Stratified queue of 150 samples is adequate to tune thresholds; random sampling is useless."

**Why it's shaky.** The queue is stratified on the classifier's own features (`roadFrac` bands, `conf`) and then sorted by depth/saved within bands. That is a fine *edge-case regression set*, but it cannot estimate false-positive rate, precision, or prevalence, which is exactly what "calibrated thresholds" needs. There is no unbiased control stratum:

- Tuning a threshold on samples selected because they sit near the old threshold can make the owner's reviewed boundary cases flip while silently degrading the other 95% of cuts; you have no estimate of what happens outside the queue.
- Caps (max 2 per rider, max 30 per event) exclude the riders with the most cuts — often the most relevant cases — and 30/event plus 10 events omits `zimowy_szwung_2024_*`, `zimowy_szwung_2025_*`, `grasuj_4_2026` even though their `.roads.js` exist in `data/app/` (event visibility in `event_config.js` is separate; queue omission is not justified in the script). Korba 2023/2024 get 44 of 150 samples despite the plan itself citing their 60 s cadence as past the accuracy cliff.
- `roadFrac < 20` cuts and cuts from riders with zero flags are never sampled.

**Severity:** blocker for any accuracy/calibration claim; minor for pure regression flipping.

**Evidence / cheap test:** Add a separate random stratum: e.g. 30–50 random cuts from the full pool (no roadFrac filter, weighted by event/rider) plus ~20 random rider-course windows with no cut, kept separate from the edge-case set. Report both numbers: edge-case flips and random-sample precision. At minimum, document that the queue supports only "did the classifier change its mind on reviewed cases", not "is the classifier more accurate".

### 8. "Platform tracks are ~30 s, Korba 2023/2024 ~60 s, and `confirmed` is unreachable on platform data."

**Why it's shaky — factual errors in the plan that affect thresholds and comparability.** Sampling the repo's GPX/queue:

- `zimowy_szwung_2026_50/100/150` are **5 s** tracks (median dt 5 s in GPX; queue `maxDt` = 5 s; 7 `confirmed` samples in the queue from ZS 2026). So `confirmed` is not unreachable on platform data — only on the ~30 s events. The plan's §3 headline "confirmed would read 0 everywhere" is wrong for 2026 ZS.
- `poznanska_korba_2024` GPX median dt is **30 s**, not 60 s; `poznanska_korba_2023` is ~59 s. `maxDt` of 600 s in Korba 2024 samples is dropouts, not cadence.
- `brevet_niepodleglosci_2026_108` is mostly 30 s with some 5 s stretches; `grasuj_4_2026` has mixed ~11 s.

This matters because the plan's cadence gates (10 s), cross-event rate comparisons, and "no 1 s data" conclusion all treat cadence as two buckets (30/60) when it is per-event and per-rider. It also means a 5 s dense subset exists for calibration right now.

**Severity:** major (wrong premise and missed calibration asset).

**Evidence / cheap test:** Already measured by parsing GPX timestamps; incorporate per-event/per-rider median cadence into confidence/gap gating and into any cross-event comparison.

### 9. "The frozen labels form a replayable regression suite."

**Why it's shaky.** As implemented, the queue is not replayable after code changes:

- `showRatingSample` re-runs the current matcher on the rider and `findCutFor` picks the live cut whose rounded `km` equals the frozen sample's `km` (`verifier.html:1524–1546`), then displays the live geometry. Change a threshold or the HMM and the sample's cut may disappear, move, split, or merge; the UI then falls back to drawing stored `latlngs` but there is no defined evaluation semantics ("flip" = new cut overlapping frozen latlngs? same rider/time window?).
- The queue stores `latlngs`, `chordCoords`, and scalars but not the bracket fix indices/timestamps, the rider track window, or `arcJump`/`pathLen`/stratum. A regression harness cannot re-run changed thresholds on the same situation without knowing the bracket fixes, and cannot reconstruct why a sample was selected. It also stores `rider_name` publicly in `data/rating/queue.json` (fine for owner, worth noting for a public repo) and rerate records have no `rerate_of` parent id (pairing must be inferred from event+rider+km, fragile if two cuts share km).

**Severity:** major (protocol under-specified).

**Evidence / cheap test:** Change one threshold in a branch and try to evaluate all 173 frozen samples automatically. If it requires manual matching, store bracket time range/indices, `arcJump`, `path`, and a `rerate_of` link now, and define the evaluation rule (e.g. new cut overlaps frozen skipped-arc interval ≥50% for the same rider).

### 10. "The rating mode is blind and collects clean labels/rationale."

**Why it's shaky.** Several leaks/contaminations in the current implementation:

- `drawCuts` colors and weights the skipped arc from `CONF_COLOR[c.conf]` / `opacity: c.conf === "artifact" ? .4 : .7` / `weight` (`verifier.html:945–947`) **even when `ratingBlind()` is true**; only the popup text is hidden. The legend also shows "confirmed cut" vs "possible — check". The classifier verdict is encoded in the visual before rating.
- `saveRating({ label })` on the first label click sets `st.revealed = true` and renders `ratingReveal` with `conf · roadFrac · saved · depth · maxDt` (`verifier.html:1611–1620`, `1602–1608`). The owner then still has to click confidence, rationale tags, and note — and the plan says rationale tags "are what let us extract heuristics later". Those tags are collected **after** the classifier verdict is shown.
- Labels remain editable after reveal: all label/confidence/tag buttons stay enabled, so the owner can revise the label after seeing `probable`/`roadFrac 100` and the reveal text. Keyboard digits 1–5 also call `saveRating` again after reveal.
- `ratingBlind()` returns false while `ratingState` is null (before the `fetch` completes, `verifier.html:1497`), so initial event/rider selection can briefly render the normal verdict before the queue loads.
- Rerates are appended at the end of the queue in generation order, with sequential `sample_id`s (`zs50-013` after `zs50-012`); the UI shows sample index `N/173`, so the owner can see the last 23 are rerates and may recognize repeats. Pairing is also not obscured by shuffling them into the main sequence.

**Severity:** major (invalidates the "blind" and "rationale tags" claims).

**Evidence / cheap test:** Code inspection above. Fix: suppress confidence-dependent styling/legend while blind; require label+confidence+tags+note before one "Submit" action that reveals; freeze labels after submit (or log first submission); set `ratingState` before first render; shuffle rerates into the sequence and store `rerate_of`.

### 11. "DNF/abandon-and-return, loop courses, pre-start standing, and tracker dropouts are handled."

**Why it's shaky.** The label list adds "Abandoned — returned to start", but the matcher/protocol do not handle these as classes:

- **Loop/out-and-back courses** (Pyra 150/300, brevet 108 likely): the course passes near itself; `projectTrack` has 150 m candidates on all nearby segments and HMM chooses states by distance/progress, so fixes near a self-intersection can match to a distant arc position. This produces the 180–314 km phantom jumps above, and `detectCuts` then reports the whole intermediate course as skipped. Nothing in the plan addresses loop state disambiguation; "loop proximity" is only listed as a future ML feature and "loop confusion" as a rating tag.
- **Pre-start standing near finish/start**: `detectCuts` itself notes `s` is not globally sorted because tracks open near the finish area (`verifier.html:798–800`), and `projectTrack` adds a forced `s=0` state for the first fix alongside normal candidates (`verifier.html:713`). The `i0` scan is `for (i = 0; i < n; i++) if (s[i] <= cum[j] + 5) i0 = i;` — it takes the *last* fix in the whole recording with `s <= gap start + 5`, including fixes after the rider may have been matched elsewhere; on a loop/overlap this can bracket a cut with fixes from a different visit to the same location. No trimming of pre-start/post-finish standing, no lap counting.
- **DNF / truncated track**: a rider who stops mid-course has no `i1` after the course gap end, so no cut exists (they appear only as low coverage, not in the rating queue). A rider who abandons and rides a road back to start can produce one large flagged cut that looks like a shortcut; "Abandoned — returned to start" is in the UI labels but not in the plan's §6.1 schema and not detectable from the cut alone.
- **Tracker dropout**: as in #2, `maxDt` is only a 10 s threshold for `confirmed`, so 10-minute gaps with a road-like chord are `probable`. The evaluator cannot distinguish "no data" from "possible cut".

**Severity:** major (these are the cases the owner actually sees, and some dominate the queue).

**Evidence / cheap test:** Inspect the top-20 depth samples and a handful of ZS 2026 confirmed cuts, comparing their bracket timestamps/indices and course s to rider motion; trim standing periods (speed <0.5 m/s) before matching and test loop events with a synthetic 30 s trace. Add explicit labels/classes: `tracker gap`, `matcher/loop confusion`, `DNF — no finish`, `abandoned return`, separate from `clear cut` / `course problem`.

### 12. "The planned work (water bundle + graph connectivity + whole-event scan + grouping) is proportionate for a solo-maintained static site."

**Why it's shaky.** This is a static GitHub Pages site where event JS bundles are already 2–22 MB and `.roads.js` 0.4–9.8 MB. Adding water polygons/relations and bridge tags via Overpass will grow every event's roads bundle (lakes as multipolygons are heavy), require rerunning the script for all events, and add browser memory/time on top of existing matching. The owner has to race ~173 samples manually (likely 1–2 min each, 3–6 hours) before any of it is used. Meanwhile the queue itself is 20% junk and the UI contaminates labels. "Level 1 then Level 2 then thresholds" is months of work for a solo maintainer before the first useful calibration result, and §7a puts labels before fixes that are clearly bugs, not threshold tuning (loop jumps, dropout gate, blinding).

Also, the `confirmed` tier and `roadFrac` can be improved much more cheaply: percentile of distance-to-road rather than fraction within a generous 45 m, tolerances at 10/20/45 m, road class (`track`/`path` vs `residential`), requiring the nearest road to differ from the skipped course arc, materiality (`depth`, `saved`), and cadence-relative `maxDt`. One caveat on the "require intermediate fixes on the bypass" idea: at 30 s that is nearly useless — a 300 m cut in 30 s has no intermediate fix by construction — so it only applies to 5 s/1 s tracks and ZS 2026.

**Severity:** major (priority/proportionality).

**Evidence / cheap test:** Estimate hours for rating vs. implementing each feature; test the cheap `roadFrac` variants on the existing 5 s ZS tracks downsampled to 30 s before writing any Overpass query. Do not add water/graph until labels (plus 5 s reference) show they would change decisions on a meaningful number of cases.

### 13. "Cross-event comparison can wait, but rates per 100 riders + hotspot list will be the honest metric."

**Why it's shaky.** Rates per 100 riders still compare courses with different cadence (5 s vs 30 s vs 60 s), bending, road density, and field size. A 60 s event will flag more straightlined-chord artifacts per 100 than a 5 s event even with identical rider behavior. The denominator should be exposure-normalized — e.g. flagged riders divided by riders traversing that segment, or flagged cuts per 100 km-rider with cadence-matched comparison groups — and the metric needs a calibrated classifier first. Deferring stats is right; the specific proposed metric in §3/§7 is not yet safe.

**Severity:** minor/major for future stats; the plan already defers the panel.

**Evidence / cheap test:** Compute the same raw-rate metric on ZS 2026 5 s tracks downsampled to 30 s vs. original 5 s; the change gives a lower bound on cadence confounding.

### 14. "Every unreported small cut is noise; materiality gates and hotspot tracking cover systemic small cuts."

**Why it's shaky.** `COVER_TOL = 30 m` already swallows the ends of cuts; `docs/matching.md` §6 notes small cuts (<~100 m arc) can disappear on dense data because the first/last ~30 m are marked covered. At 30 s, bracket overshoot inflates `saved` (documented as an upper bound). Tuning `CUT_MIN_ARC`/`CUT_RATIO`/materiality against 30 s labels may optimize overshoot artifacts rather than real behavior, and "clear cut" labels have no materiality scale. The plan mentions materiality gates and systemic small cuts but gives no thresholds or evidence they are separable at 30 s.

**Severity:** minor (mostly a consequence of #1 and #9; don't tune these gates on 30 s labels).

**Evidence / cheap test:** On 5 s ZS 2026, compare cuts found at 5 s vs. the same tracks downsampled to 30 s: which side is closer to the owner's judgement, and how much does `saved` change? Keep small-cut systemic tracking as a separate hotspot/exposure metric, not individual flags.

---

## What I'd cut or defer

- **Cut the 28 mega/impossible samples from the queue now** (and any `maxDt` >> rider cadence outliers), or rebuild the queue after the loop/pre-start fix. Do not ask the owner to rate a 314 km "cut".
- **Defer the water bundle and barrier test.** It has narrow yield in lowland Poland, high bundle/Overpass/relation/bridge/culvert complexity, and a chord-based test that misfires on roads bending around water. If it is ever wanted, prototype offline on existing cut JSON first; only add water to `download_roads.py` if it changes ≥5% of decisions on 5 s reference cases.
- **Defer in-browser road-graph connectivity.** Replace with a cheap road-distance/road-class/alternate-road profile on bypass samples (excluding the skipped course arc corridor) first. If graph connectivity is needed, compute it offline per selected cut with a real node-aware OSM graph (or FMM/Valhalla), not in the whole-event browser scan.
- **Defer the whole-event scan, hotspot km list, and "N other riders cut here" feature** until the matcher sanity fixes and labels exist; when built, key clusters on overlapping skipped-arc intervals, require a per-segment exposure denominator, and compare within cadence classes. Do not present hotspots as cheating evidence.
- **Defer event stats panel and ML** (already out of scope; agree).
- **Cut the claim that 5 s/1 s is unavailable:** use ZS 2026 5 s tracks as a dense reference subset immediately; skip the paired-1 s requirement until someone actually uploads 1 s files, but label the 5 s comparison as "dense reference", not ground truth.
- **Rerates and event coverage:** shuffle rerates into the queue and store `rerate_of`; include the omitted events (`zs2024`, `zs2025`, `grasuj_4_2026`) or explicitly justify exclusion; add a separate unbiased random stratum for calibration.

## What I'd do first instead

1. **Fix bugs and the measurement instrument before Level 1/2 features** (none of this is threshold tuning):
   - Loop/pre-start/standing hygiene in `projectTrack`/`detectCuts`: trim pre-start/post-finish standing; reject or cap `arcJump` progress inconsistent with elapsed time × VMAX (this removes the 180–314 km jumps); fix the `i0` backward scan so a cut cannot be bracketed by fixes from another loop visit; handle self-intersecting courses by lap/time segmentation or stronger progress continuity.
   - Add a data-gap gate: per rider median cadence, classify cuts with `maxDt` > ~2.5× median (or >60 s absolute) as `gap/unknown`, not `probable`. This alone removes most of the 28/150 long-dropout samples.
   - Make `roadFrac` cheaply better before new geometry: distance-to-road percentiles/tighter tolerance, road class, and exclude samples lying on the skipped course arc's own road; combine with `depth`/materiality.
   - Fix rating mode blinding/contamination: no `conf`-dependent styling/legend while blind; set `ratingState` before first render; single submit after label+confidence+tags+note, then reveal and lock; shuffle rerates and store `rerate_of`; store bracket window/`arcJump`/`path` and define overlap-based replay semantics.
2. **Rebuild the queue** with clean strata plus a small unbiased random control (30–50) and a dedicated ZS 2026 5 s subset; first validate the owner's 30 s labels against the same cuts on 5 s tracks downsampled/not downsampled. Compute κ and 30 s-vs-5 s agreement; if agreement is poor, stop before tuning thresholds and treat the rating set only as a "reviewed cases" regression list.
3. **Only after that**, evaluate cheap features (road profile, cadence-relative gaps, arc geometry, grouping with exposure denominators) against the frozen labels + 5 s reference. Add water/graph/grouping only if the cheap features plateau and the labels show a specific failure mode they would fix.
