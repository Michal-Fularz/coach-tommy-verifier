# Verification protocol, event stats, and the rating/regression set

**Author:** Mistral Vibe (muse-ember-1.1 [max])
**Date:** 2026-12-15
**Status:** Review / design note — no code changed. Input to a future
rating-mode implementation in `verifier.html`.
**Related:** `docs/matching.md` (current algorithm), `docs/tech-stack.md`.

---

## 1. Question

Can we show event-level statistics ("how many confirmed cuts, go through
them one by one") so organizers can quickly assess an event — and use it
to show that Zimowy Szwung 2026 was far more problematic than e.g.
Poznańska Korba? And should a human rating tool (label situations one by
one) come first, feeding (a) a regression test set for the heuristic and
(b) possibly an ML verifier later?

Short answer: the stats page is feasible but premature. The classifier's
`confirmed` tier is unreachable on platform data, `probable` is
uncalibrated, and cross-event raw counts are not comparable. Tighten the
verification protocol first; build the rating tool as a measurement
instrument; freeze its labels as a regression suite; treat ML as a
separate pet project that must validate against 1 s ground truth, never
against human labels alone.

## 2. What the current code actually computes

Per rider (`verifier.html`, documented in `docs/matching.md`):

- HMM map matching to the 1D course polyline → arc position `s`, deviation `d`.
- Coverage: course segments passed within 30 m by the rider's actual path.
- Candidate cuts: uncovered runs ≥ 50 m arc, bracketing fixes exist,
  ridden path ≥ 15 m, skipped arc > 1.2 × ridden path.
- Per cut: `km`, `arc`, `saved` (arcJump − pathLen), `depth`, `roadFrac`
  (middle 60% of bypass within 45 m of OSM roads), `maxDt` (largest fix
  gap inside the cut), geometry for fly-to (`latlngs`, `chordCoords`).
- Confidence: `confirmed` = roadFrac ≥ 80% **and** maxDt ≤ 10 s;
  `probable` = roadFrac ≥ 80% with sparse fixes; `artifact` = roadFrac
  < 40% or chord < 30 m; else `uncertain`.

Per-rider verdicts, evidence lists with tap-to-fly-to, and rider dots
already exist. A whole-event scan reuses `entryOf()`/`detectCuts()` —
measured cost ≈ 11–14 ms/rider (Node benchmark, 2026-12-15): Korba 2026
(330 riders) ≈ 4–5 s, ZS 2026 events < 1 s. In-browser it must be
chunked with progress, not run synchronously.

## 3. Why "confirmed cuts per event" is currently meaningless

1. **`confirmed` requires ≤ 10 s fixes.** Platform tracks are ~30 s
   (Korba 2023/2024: ~60 s). On platform data `confirmed` is essentially
   unreachable; it only appears after a 1 s Strava/GPX upload. A stats
   headline of "confirmed cuts" would read 0 everywhere and mislead
   organizers in both directions.
2. **`probable` is uncalibrated.** No measured false-positive rate.
   At 30 s cadence, bracketing is loose: `saved` is an upper bound
   (documented in `docs/matching.md` §6), and some flagged cuts are
   riders who actually rode *farther* than the skipped arc.
3. **Artifact volume scales with course windingness, not cheating.**
   Benchmark (platform tracks, all events): Korba 2024 produced
   ~10,600 artifact candidates over 311 riders; Korba 2023 only ~2,600
   over 290 (60 s cadence changes coverage marking). Raw counts compare
   courses and cadences, not rider behavior.
4. **Cross-event comparison needs rates, not counts.** Rider fields
   differ 10× (ZS 2026: 12–36 riders; Korba: ~300–330), distances and
   cadences differ. Defensible metrics: flagged riders per 100 riders,
   per confidence tier, plus hotspot clustering (below).

## 4. What the literature says (web review, 2026-12-15)

- **Newson & Krumm (2009)** — the HMM our matcher adapts. Evaluated by
  downsampling 1 Hz ground truth; accuracy breaks down as the sampling
  interval grows. Correctly matches routes even at 30 s sampling *on
  their test course* — but that is route recovery, not cut adjudication.
- **Yin et al., TSAS 2018 (feature-based matching)** — "accuracy
  decreases significantly when the sampling period grows larger than
  30 seconds." Our platform cadence sits exactly at the cliff; Korba
  2023/2024 (60 s) is past it. This is consistent with
  `checks/reconstruct.test.mjs` excluding Korba 2023/2024.
- **Lou et al., ST-matching (2009)** and **collaborative matching
  (PMC 2020)** — sparse points are resolved with global path
  constraints and *other trajectories*, not per-point features. We hold
  an unused asset here: ~300 riders on the same course. Hotspot
  density (many riders skipping the same segment) is a collaborative
  signal the current per-rider classifier ignores.
- **Evaluation standard:** synthetic ground truth (known path →
  simulated sparse fixes) or downsampled 1 Hz with known route. Yin et
  al. explicitly warn that hand-corrected human labels "cannot be
  considered ground truth" for ambiguous trajectories.
- **ML map-matching (L2MM; transformer seq2seq, arXiv:2404.12460)** —
  trained on 30k+ trajectories with HMM-generated ground truth at 15 s.
  L2MM's own paper notes it performs *worse than HMM* at high frequency
  because its "truth" is HMM output. Lesson: a model trained on
  heuristic/human labels learns to imitate the teacher, blind spots
  included. ML is viable only against independent ground truth
  (paired 1 s tracks), and only with a serious feature set (see §6).

## 5. Proposed verification protocol (tighten first, stats second)

Two stages, never merged into one headline number:

1. **Screening (platform data).** Flag riders/hotspots for review.
   Language: "possible — check manually." This is triage: "who do we
   ask for their 1 s file?" No verdicts at this tier.
2. **Adjudication (1 s upload).** Only here can a cut become
   `confirmed` or be rejected: tight brackets, material `saved`,
   on-road bypass evidenced by actual intermediate fixes.

Additions the current classifier lacks:

- **Materiality gates** — minimum `saved`/`depth`/`arc` below which a
  deviation is not a cut.
- **Hotspot clustering** — many riders cutting the same ~100 m segment
  is a course/signage problem, not individual cheating. Also the most
  robust signal sparse data can give, and the honest basis for
  ZS-vs-Korba comparison (rates + hotspots, not raw counts).
- **Calibration** — downsample known 1 s uploads to 30 s/60 s, measure
  false-flag rates per tier against known clean/cut cases. Without
  this, every threshold is a guess.
- **Systemic small cuts** — precision-only tightening misses the case
  where everyone saves 20 m at one corner: individually immaterial,
  collectively race-defining. Hotspot tracking covers this explicitly.

Intended use decision (owner, 2026-12-15): internal triage first
("who do we request a 1 s file from?"). Organizer-facing verdicts
require the adjudication tier plus stricter wording and an appeals
path — out of scope until the protocol exists.

## 6. Rating tool: regression set first, ML second

The owner will rate situations one by one (map view, 30 s data). Two
purposes must stay separate:

### 6.1 Purpose A — heuristic regression set (build this)

Frozen human labels as a test suite: change a threshold, see exactly
which situations flip. This is the primary deliverable and needs no ML.

Design requirements:

- **Stratified queue (~150 samples):** edge cases near current
  thresholds, hotspot clusters, multiple events/cadences. Random
  sampling is useless (Korba 2024: ~95% boring artifacts).
- **Blinding:** hide rider name and current classifier verdict during
  rating (anchoring bias is real).
- **Label schema:** `rode course / ambiguous—request 1s / clear cut /
  course problem`, plus confidence and rationale tags (follows road,
  chord over terrain, sparse gap, parallel path, loop confusion).
  Rationale tags are what let us extract heuristics later.
- **Self-consistency check:** blind re-rate ~15% of samples weeks
  later; report agreement (Cohen's κ). If self-agreement is low, the
  labels are not a stable target for anything.
- **Paired 1 s subset (~30 samples):** rate on 30 s first, then reveal
  the 1 s track. This measures rater accuracy against ground truth —
  the only way to know whether human triage on sparse data is reliable
  enough to build on. Labels without this subset lock in blind spots:
  "heuristic flipped vs. my label" ≠ "heuristic got worse."

### 6.2 Purpose B — ML verifier (pet project, later)

Agreed: separate pet project, not on the critical path. Constraints
from the literature review:

- Features must encode what a human sees on the map, not just current
  scalars: bypass-to-road distance distribution (not only ≥80% within
  45 m), road class of bypass, topological connection entry→exit,
  course curvature at gap, fix positions relative to chord vs curve,
  speed consistency, hotspot density, loop proximity. This feature
  work costs roughly as much as the rating tool itself.
- Train/validate **only** against paired 1 s ground truth, never
  against human labels alone (L2MM circularity lesson).
- Prefer an interpretable model (decision tree / logistic regression)
  over a DNN: organizers need a defensible rule ("road ≥80%, saved
  ≥X m, depth ≥Y m, gap ≤Z s"), not a black-box score. A DNN directly
  on map images is a legitimate pet-project exploration, but its
  output cannot be presented as verification evidence.
- Entry condition: heuristics plateau on the regression set **and**
  labels prove consistent (κ check) **and** a paired 1 s gold set
  exists. Until then, ML is premature.

### 6.3 Sequence

1. Rating mode in `verifier.html` (reuses map, `flyToCut`, cut
   rendering; ~150 lines estimated).
2. Paired 1 s adjudication subset → measure rater + classifier accuracy.
3. Freeze labels as regression suite; tune heuristics against it.
4. Event stats panel on top of the tightened protocol (chunked scan,
   progress, counts by tier, % riders affected, hotspot km list,
   prev/next step-through via existing `selectRider` + `flyToCut`).
5. ML exploration only after 2–3, against 1 s ground truth.

## 7. Open questions for the owner

- Label categories above (`rode course / ambiguous—request 1s / clear
  cut / course problem`) — are these the decisions you want per
  situation?
- Is triage (request 1 s file) the intended organizer-facing action,
  or do you want verdicts to riders eventually? (Recommendation:
  triage first.)
- Cross-event comparison format: rates per 100 riders + hotspot list
  (recommended) vs. raw counts (misleading, see §3).

## 7a. Addendum (2026-12-15, owner review): map-first adjudication

Owner question: does prior art use the underlying map to decide
cut-vs-not? Web review (9 queries) findings, then the agreed design.

### What the literature actually offers

- **Nobody publishes a cut adjudicator.** The field solves "which road
  was the rider on?" (map matching to the 2D network); cut-vs-not is a
  layer on top that only we (and undisclosed commercial efforts) build.
- **Li et al. 2013 (joint map matching)** is the most on-point result:
  single-trajectory matching systematically prefers "cutting the
  corner"; matching many traces jointly fixes it. Independent support
  for the collaborative/hotspot direction in §5.
- **Fujino et al. 2018** ("Detecting Deviations from Intended Routes")
  is the closest published analogue to our problem: compare each track
  to the intended route, accumulate deviation evidence across all
  riders per location.
- **Goodrich et al. 2021** ("How to Catch Marathon Cheaters") is
  sensor-placement theory (where to put RFID mats so any cut is
  detected) — about checkpoint placement, not GPS adjudication.
- **LaceUp × ETH Zürich** is building commercial GPS-manipulation
  detection (trained on deliberately shortened tracks); criteria
  undisclosed.
- **Off-the-shelf matchers** (Valhalla/Meili `trace_attributes`, OSRM
  `match`, GraphHopper, FMM, PyTrack, mappymatch) all snap traces to
  the road network and output matched path + per-point error. Any of
  them could replace our `roadFrac` heuristic with a proper
  graph-connectivity test; FMM or local Valhalla are the pragmatic
  candidates. None adjudicates cuts by itself.

### Agreed design: map first, then grouping

Owner's rule (2026-12-15): **first ask whether the shortcut is
physically possible on the map; only then look at other riders.**
At ≤30 s sampling, a chord that crosses a river at a random location,
or terrain with no road/trail at all, is a sparsity artifact — a real
rider cannot have ridden it. Conversely a bypass that follows a real
road/trail is physically possible and needs the grouping/context
level to judge.

Level 1 — map possibility (per cut, replaces/augments `roadFrac`):

- **Road-graph connectivity:** is there a connected path in the OSM
  road/trail graph from cut entry to exit, consistent with the
  bracketing fixes (length, shape)? Stronger than "middle 60% of
  chord within 45 m of any road" — disconnected nearby roads no
  longer count.
- **Barrier crossing:** does the bypass chord cross water (river/
  lake polygons, waterway lines) away from a bridge (road crossing
  the waterway)? Crossing at a random location = artifact signal,
  regardless of roadFrac.
- **Data gap:** `download_roads.py` currently fetches only
  `highway=*` ways (incl. `path`/`track`/`footway` — trails are in).
  Water is **not** in the bundle; adding `natural=water`,
  `waterway=*` (and ideally `bridge=*` crossings) to the Overpass
  query is a prerequisite for the barrier test.

Level 2 — grouping (other riders): **not in the verifier today.**
Grouping exists only offline in `scripts/build_rating_queue.mjs`
(hotspot clusters by rounded km, ≥5 riders — 957 found). The verifier
analyzes one rider at a time; `roadGrid` is the only cross-rider
asset (shared roads). Next step per §6.3: chunked whole-event scan
reusing `entryOf()`/`detectCuts()`, hotspot km list, then
per-cut "N other riders cut here" as a feature — measured against
the frozen rating labels before any threshold changes.

Sequencing: finish blind rating → freeze labels → implement Level 1
features (graph connectivity + water barrier) → evaluate against
labels → add Level 2 grouping. No threshold changes before the
regression set exists (§6.1).

## 7b. Addendum 2 (2026-12-15): adversarial review — agreed, plan reordered

Independent adversarial review by OpenCode (DeepSeek V4.1 Flash Free):
`plan-challenge-opencode.md` (same directory). Verdict: "Rethink the
ordering." Owner + implementer verified its numbers against
`data/rating/queue.json` — they hold. **We agree with the review.**
Its objections, condensed (full text in the challenge file):

1. **Most flagged "cuts" are not corner cuts.** Of 150 queue samples:
   57 have `saved > arc` (impossible savings — matched-progress jumps
   over dropouts/stops/loop wraps; queue max `saved` = 314 km), 40 have
   bracketing chords > 500 m (max 21.7 km), 28 have fix gaps > 120 s,
   29 imply > 45 km/h. Only 62/150 are corner-cut-like. Map tests are
   silent on the rest.
2. **ZS 2026 is 5 s platform data** (median dt = 5 s), so `confirmed`
   is already reachable there (7 in queue). §3.1's premise was derived
   from Korba/Pyra cadences and misapplied to the flagship event.
3. **Blinding leaks in the rating UI:** any `saveRating` patch (confidence,
   tag, note) reveals the verdict before labeling; the rider list with
   verdict dots stays visible while blind; queue order is block-ordered
   by stratum with re-rates appended at the end (κ would measure
   within-session repeat, not stability).
4. **Labels are not pinned:** no detector hash, no stratum/path/dur in
   queue or export; regenerating renumbers sample_ids.
5. **Connectivity-as-gate is near-useless** (the course's own road always
   connects; predicted >90% yes-rate). Useful only as a shortest-path
   *length veto*. **Water test on the chord misfires** on the classic
   real cut (bridge across a meander neck) — must apply to the graph
   path, `river`/`natural=water` only (streams are crossable/frozen).
6. **Hotspots likely cluster tracker dead zones**, not cuts; a ≥5-rider
   threshold means different things at 12 vs 330 riders.
7. **Sampling on `roadFrac` bands biases tuning**; corner-cut-like
   samples are mostly ZS 2026 (5 s), so thresholds tuned on the queue
   would not transfer to 60 s events.

### Revised plan: layered, bottom-up (owner's framing, reviewer's order)

The layers are additive — each new layer consumes the previous layer's
output and can be evaluated independently against the frozen labels.
Nothing built so far is thrown away; the queue and rating mode stay,
with the instrument pinned (objections 3–4) before more rating.

- **Layer 0 — invariants (bug fixes, no tuning):** in `detectCuts()`,
  reject/relabel cuts where `saved > arc`, where implied speed
  (`pathLen/dt`) exceeds plausibility, or where the fix gap is minutes
  long. Removes the indefensible output class ("saved 180,739 m").
- **Layer 1 — map possibility (veto-only):** shortest road-graph path
  entry→exit as a length lower bound (veto when still ≥ arc/1.2);
  water-barrier applied to the graph path, not the chord. Requires
  re-fetching roads with node refs + water classes. Built only if
  Layer 0 leaves a meaningful straightlined-curve residue.
- **Layer 2 — grouping (course audit first, cheat feature second):**
  whole-event scan → hotspot km list, after dead-zone dropouts are
  filtered by Layer 0. "N other riders cut here" becomes a feature
  only once hotspots are shown to be turns/signage, not dropouts.
- **Calibration instead of missing paired 1 s:** downsample ZS 2026
  5 s tracks to 30 s/60 s, run the detector on both, measure per-tier
  false-flag/vanish rates. This is the §6.1 paired-subset measurement
  using data already in the repo — no owner time, no rider cooperation.
- **Instrument pinning (before further rating):** `detector_hash` +
  `stratum`/`path`/`dur`/`chord` in queue and export; labels keyed on
  `(event, bib, km, arc)`; queue shuffled with seeded PRNG, re-rates
  interleaved; reveal only on label; hide rider list/dots while blind.

Sequencing: pin instrument → Layer 0 invariants → calibration report →
rebuild queue from the corner-cut-like residue → rate → evaluate
Layer 1/2 features against labels. Threshold tuning still waits for
labels (§6.1), but bug-class invariants do not.

## 8. Sources

- Newson & Krumm, "Hidden Markov Map Matching Through Noise and
  Sparseness," ACM SIGSPATIAL 2009.
  https://dl.acm.org/doi/10.1145/1653771.1653818
- Lou et al., "Map-Matching for Low-Sampling-Rate GPS Trajectories"
  (ST-matching), ACM SIGSPATIAL 2009.
  https://dl.acm.org/doi/10.1145/1653771.1653820
- Yin et al., "Feature-based Map Matching for Low-Sampling-Rate GPS
  Trajectories," TSAS 2018.
  https://yifangyin.github.io/publications/TSAS-18.pdf
- "A Trajectory Collaboration Based Map Matching Approach for
  Low-Sampling-Rate GPS Trajectories," PMC 2020.
  https://pmc.ncbi.nlm.nih.gov/articles/PMC7180571/
- Jiang & Chen, "L2MM: Learning to Map Matching with Deep Models for
  Low-Quality GPS Trajectory Data," ACM TKDD 2022.
  https://dl.acm.org/doi/10.1145/3550486
- "NLP-enabled Trajectory Map-matching using Transformer
  Sequence-to-Sequence Model," arXiv:2404.12460.
  https://arxiv.org/abs/2404.12460
- Internal: `docs/matching.md` (algorithm + known limitations),
  `checks/reconstruct.test.mjs` (Korba 2023/2024 exclusion rationale).
- Li et al., "Large-Scale Joint Map Matching of GPS Traces," 2013 —
  single-trajectory matching prefers cutting corners; joint matching
  fixes it. https://www.cs.utexas.edu/~huangqx/lhkzg-lsjmmgt-13.pdf
- Fujino et al., "Detecting Deviations from Intended Routes Using
  Vehicular GPS Tracks," 2018. https://dl.acm.org/doi/10.1145/3204455
- Goodrich et al., "How to Catch Marathon Cheaters: New Approximation
  Algorithms for Tracking Paths," WADS 2021.
  https://arxiv.org/pdf/2104.12337
- LaceUp × ETH Zürich, "Fairness in GPS sport" (commercial GPS
  manipulation detection). https://laceup.ch/en/blog/digital-doping-1
- Valhalla/Meili map matching (`trace_attributes`).
  https://valhalla.github.io/valhalla/api/map-matching/
- FMM (Fast Map Matching, C++/Python, OSM). https://github.com/cyang-kth/fmm
- OSRM `match` service; GraphHopper map matching; PyTrack (IEEE Access
  2022); mappymatch (NREL, pure Python).
