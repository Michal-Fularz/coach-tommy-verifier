# How matching works

This document explains how the verifier analyzes a rider's GPS track and detects
corner cuts — first in plain language (**Overview**), then with **what is
actually enabled today vs. rejected/offline**, every formula, threshold, and
edge case (**Technical details**), and **how to verify the algorithms yourself**.

All matching code lives in one shared file,
[`src/matching.js`](../src/matching.js) (loaded by both `verifier.html` and
every Node check/script — no build step). Change constants there if you change
them here.

---

## Overview

When checking whether a rider rode the whole course or cut a corner, simple
"snap every GPS point to the nearest route point" logic breaks down quickly:
GPX noise, crossing loops, and 30-second live-tracker gaps make riders jump
backwards or cut curves on paper even when they stayed on the road.

The verifier avoids that in five plain-English steps:

1. **Match the whole ride in sequence, not point by point.** Inspired by the
   classic **Newson & Krumm (2009)** map-matching paper, the verifier balances
   *how close* each GPS fix is to the route against *whether progress along the
   course makes sense* over time. That keeps the match moving steadily forward
   and makes a shortcut show up as a clean jump between two points.
2. **Adapt to each rider's GPS quality.** Tree cover and devices vary, so the
   verifier automatically finds a per-rider "normal wobble vs. off-course"
   cutoff instead of forcing one strict meter limit on everyone. Small GPS
   drift stays green and isn't counted as riding off-course.
3. **Check which parts of the route the rider actually passed near.** Instead
   of trusting matched progress alone, it traces the rider's actual path
   between GPS points and marks route segments covered only if the rider came
   within 30 m. Any skipped stretch where the rider saved significant distance
   becomes a candidate cut.
4. **Reject impossible detector glitches (Layer 0).** Before reporting any cut,
   sanity checks filter out impossible jumps caused by loop crossings, GPS
   teleports, or bracket overshoot — e.g., you cannot save more meters than the
   entire skipped section, you cannot teleport along the course faster than
   30 m/s, and a gap of more than 2 minutes without a GPS fix is treated as a
   signal dropout, not a probable shortcut.
5. **Tell real shortcuts apart from GPS shortcuts.** A ~30 s tracker
   straight-lines curves, drawing a chord straight across trees or fields, and
   GPS drift along a single road can pull fixes 35 m off-line without any
   bypass road existing. To distinguish a real shortcut from a sparse-GPS or
   drift artifact, the verifier checks the middle of the bypass against
   OpenStreetMap **bypass** roads (excluding road segments that lie on the
   official course itself) and checks both fix cadence and whether GPS actually
   recorded fixes off-course:
   - **Confirmed (dark red):** follows a separate bypass road, has at least one
     intermediate fix off-course, *and* has dense GPS fixes (at most 10 s
     between fixes inside the cut).
   - **Potential (light orange):** follows a bypass road with intermediate
     off-course fixes and sparse ~30 s cadence (*probable*), has only two
     bracketing fixes with zero intermediate fixes off-course or partial road
     support (*uncertain*), or has no bypass road / a >2 min signal dropout
     (*artifact*) — always check manually, or upload a 1 s Strava GPX/TCX in
     the sidebar for a definitive answer.

### What is actually enabled today (vs. rejected / offline)

There are **no hidden layers or experimental flags** running in `verifier.html`:

| Layer | Status | What it does |
|---|---|---|
| **HMM matching + coverage + Layer-0 invariants** | **Production** (`src/matching.js`) | Matches track, finds skipped arcs, enforces physical sanity rules, classifies confidence |
| **Layer 1 — OSM road-graph veto** | **Rejected (offline script only)** | `scripts/prototype_map_veto.mjs`. Vetoed 19/42 controls but also rejected valid cuts on unmapped paths / 10 m snap margins. Removed `?layers=map` flag from `verifier.html`. |
| **Layer 1 — Water barrier check** | **Rejected (offline probe only)** | A path made of OSM roads cannot cross water away from a road crossing; chord-based checks misfire on road bends around lakes/rivers. |
| **Layer 2 — Crowd hotspot grouping** | **Offline course-audit only** | `scripts/prototype_hotspots.mjs`. 96.8% of clusters were shared turns/bends (mostly 30 s straightlining artifacts), not cheating evidence. Removed `?layers=grouping` from `verifier.html`. |

```mermaid
flowchart LR
    A["GPS fixes<br/>(platform or 1 s upload)"] --> B["HMM Viterbi match<br/>(1D course polyline)"]
    B --> C["Deviation series<br/>(median-5 + Otsu T)"]
    B --> D["Actual-path coverage<br/>(30 m tolerance)"]
    D --> E["Uncovered runs >= 50 m<br/>+ postFinishCutoff &amp; bracketFixes"]
    E --> F["Layer-0 sanity gate<br/>saved <= arc, 2-fix path <= 15 m/s,<br/>progress <= 30 m/s"]
    F -->|pass| G["Bypass-only road check (mid 60%, 45 m)<br/>+ off-course fix count + maxDt"]
    F -->|fail| H["Dropped (bug / wrap)"]
    G --> I["confirmed / probable /<br/>uncertain / artifact"]
```

---

## Technical details

The pipeline per rider (all implemented in `src/matching.js`): **GPX points →
HMM map matching → deviation series → smoothing → adaptive threshold →
coverage → `bracketFixes` → Layer-0 sanity gate → confidence**.

### Inputs

- `data/app/<event>.js` — the official course polyline (and waypoints)
  plus every rider's track: `[lat, lng, ele, unix_time, speed_kmh]` per fix.
  Built by `build_data.py` from event GPX files.
- `data/app/<event>.roads.js` — OSM road polylines around the event area,
  used only to classify cut confidence.

Distances use the haversine formula; point-to-segment distance uses a planar
equirectangular approximation scaled by `cos(latitude)` at the segment's
midpoint — accurate at the local scale of a race course.

### 1. Map matching (HMM / Viterbi)

Each rider fix is matched to a position on the course polyline. A greedy
nearest-point projection fails at corners: once a rider cuts a corner, every
subsequent fix snaps back along the skipped arc, cascading errors. Instead
the verifier runs a Viterbi Hidden Markov Model adapted from:

> Paul Newson & John Krumm, **"Hidden Markov Map Matching Through Noise and
> Sparseness"**, *ACM SIGSPATIAL GIS 2009*
> ([DOI: 10.1145/1653771.1653818](https://doi.org/10.1145/1653771.1653818) ·
> [Microsoft Research](https://www.microsoft.com/en-us/research/publication/hidden-markov-map-matching-through-noise-and-sparseness/))

**How it adapts the paper:** Newson & Krumm match noisy, sparse GPS traces onto
a full **2D road network** by comparing shortest-path driving distance against
straight-line Euclidean distance between consecutive fixes. Here, the target
network collapses to a **1D official course polyline**, so transition costs
penalize implausible arc-length progress `Δs` relative to elapsed time `Δt`
and backward jumps rather than computing shortest paths across a road graph:

- **States** for each fix are projections onto course segments within a
  spatial grid (cell ≈ 550 m, 3×3 neighborhood), limited to candidates
  within **150 m** (`CAND_R`). The very first fix also gets a state at the
  course start, so riders who begin far from the first course point still
  anchor correctly.
- **Emission cost** is `(distance / 10)²` — quadratic penalty on distance
  from the course.
- **Transition cost** penalizes implausible progress between fixes:
  forward progress above **12 m/s** (`VMAX`) is penalized as
  `((Δs − VMAX·Δt) / 50)²`, and backward progress beyond **30 m** as
  `((−Δs − 30) / 10)²`. Progress up to race speed is free, so corner cuts
  appear as deliberate (penalized but globally optimal) jumps rather than
  forcing the match onto the skipped arc.
- A fix with no candidate states (far off course) carries the previous
  matched position forward.

Viterbi backtracking yields, per fix, the arc position `s` on the course and
the deviation `d` from it.

### 2. Deviation series and threshold

The raw deviation series is smoothed with a **rolling median, window 5**, to
remove GPS speckle.

The off-course threshold `T` is then chosen:

- **Adaptive (default)**: Otsu's method on a 60-bin histogram of the
  deviations (0–150 m). The threshold that maximizes between-class variance
  splits "on-course noise" from "real excursions", clamped to **12–60 m**.
  This adapts to each rider's GPS quality and course density.
- **Manual**: the slider (5–60 m) overrides it.

The threshold drives everything downstream:

- `d < T` → on course.
- `T ≤ d < driftMax(T)` → **drift**, where `driftMax(T) = max(50, 1.5·T)`.
  Drift is treated as sensor/pathing tolerance, not a violation, and is
  excluded from off-course distance and time.
- `d ≥ driftMax(T)` → off course. Off-course **time** additionally counts
  only segments where implied speed exceeds 0.5 m/s, which excludes
  standing around before the start or after the finish.

### 3. Coverage

A course segment counts as covered when the rider's **actual path** passes
within **30 m** (`COVER_TOL`) of it — not when the matched position spans
it. Between consecutive fixes the straight chord is sampled every ~30 m, and
each sample marks nearby segments covered. Sampling the chord matters:
spanning matched progress alone would mark corner cuts as covered, because a
cut chord's projections bracket the skipped arc. Coverage sums into the
"Course coverage" percentage (covered arc length / course length).

### 4. Cut detection & Layer-0 invariants

Uncovered runs of consecutive course segments are candidate cuts. A run
becomes a reported cut when all of the following hold:

1. The uncovered course arc is at least **50 m** (`CUT_MIN_ARC`) — shorter
   gaps are GPS noise.
2. **Loop-safe bracketing (`postFinishCutoff` + `bracketFixes`)**: first,
   `postFinishCutoff(s, courseLen)` computes a per-rider end bound once in
   $O(n)$: on single-lap courses (all bundled routes are single-lap 1D polylines
   `0 → courseLen`), once a rider has genuinely ridden on the course
   (`25% ≤ s < finishZone`, where
   `finishZone = courseLen − min(1000 m, 5% · courseLen)`), reached
   `finishZone`, and then wrapped backward below `25%` of the course (e.g.
   getting in a car at finish and driving home past the start), scanning stops
   at that wrap index so post-finish movement is never bracketed as a race cut.
   Pre-start standing at a shared start/finish venue toggles between `~0` and
   `~courseLen` without entering `[25%, finishZone)`, so it never trips the
   guard, while late-starting trackers turning on anywhere before `finishZone`
   (including the final quarter) are still protected. Known boundaries: tracks
   that turn on inside `finishZone` itself, jump directly from `<25%` to
   `≥finishZone`, or finish `>1 km` before the polyline end are outside this
   guard. Within `0..raceEnd`, `bracketFixes` finds the *earliest* fix `i1`
   matched at or after the gap end (`s[i1] >= cum[j2]`) *only after* seeing at
   least one prior fix at or before the gap start (`s[i] <= cum[j] + 5`). Then
   walk `i0` backward from `i1 - 1` to the nearest fix with
   `s[i0] <= cum[j] + 5`. When the deviation series `d` is supplied, also walk
   `i0` backward (`while (i0 > 0 && d[i0] > COVER_TOL && s[i0 - 1] <= lo + 5)`)
   and `i1` forward (`while (i1 < limit - 1 && d[i1] > COVER_TOL && s[i1 + 1] >= hi)`)
   across off-course fixes — covering both `> CAND_R` frozen-`s` plateaus and
   `31–150 m` off-course fixes where HMM nudges `s` slightly, while strictly
   preserving the bracket bounds so `i1` never wraps across a pre-start
   finish-area jump or past `raceEnd`. Because `s` is not globally sorted
   (pre-start standing near the finish area, crossing loops, post-finish wraps,
   post-abandon returns to start), this prevents bracketing a gap with fixes
   from a different visit to the same location while measuring bypasses and
   detours from their true departure to rejoin fixes.
3. The ridden path between those fixes is at least **15 m**
   (`CUT_MIN_PATH`) — fixes must actually differ.
4. **Layer-0 physical sanity gate (bug-class invariants, no threshold tuning):**
   - **`saved <= arc`** (`arcJump - pathLen <= arc`): you cannot save more
     meters than the entire skipped section. Rejects HMM loop-wraps (e.g.
     skipping 180 km while reporting 314 km saved) and dense bracket overshoot
     (e.g. 5 s cut with 206 m saved on a 133 m arc).
   - **`pathLen / durGap <= 15 m/s` on 2-fix gaps only (`i1 - i0 <= 1`)**
     (`CUT_MAX_PATH_SPEED`, 54 km/h): rejects 2-fix tracker timestamp-burst
     glitches where zero intermediate fixes exist to prove travel. Multi-fix
     rides (`i1 - i0 >= 2`) are **not** capped on `pathSpeed`, so fast descents
     and motorized/car pickups remain visible to organizers; in non-blind
     `verifier.html` views (cut popups and sidebar rows, excluding `artifact`
     cuts and blind `?rating=1` mode), any cut averaging above 54 km/h displays
     `avg N km/h — fast / motorized`.
   - **`arcJump / durGap <= 30 m/s`** (`CUT_MAX_PROGRESS_SPEED`): rejects
     HMM teleports across loops even when the rider barely moved (`pathLen`
     is tiny), while keeping fast descents, switchback cuts, and multi-fix
     motorized rides (108 km/h course-progress ceiling).
5. **Stackable detection reasons (`kind: "shortcut" | "bypass"`)**: once
   Layer-0 physics and `CUT_MIN_PATH` pass, a run is reported if **either**:
   - **Shortcut (`isShortcut`)**: the matched progress jump exceeds **1.2 ×**
     the ridden path (`arcJump > CUT_RATIO * pathLen`) — classic shortcut
     saving at least ~17% relative to the matched arc jump.
   - **Bypass (`isBypass`)**: sustained multi-fix excursion genuinely outside
     the **150 m** HMM course corridor (`i1 - i0 >= 2 && maxDev > CAND_R`,
     where `maxDev` is the maximum `proj.d[i]` over `i0..i1`). Catches large
     shorter bypasses with `ratio < 1.2`, longer asphalt detours, and shop
     detours skipping a course arc (`saved <= 0`), without flooding on
     `31–150 m` city/sidewalk GPS drift.

Each reported cut records `kind` (`"shortcut"` when `isShortcut` holds,
otherwise `"bypass"`), `beyondCorridor` (boolean), the skipped arc length,
signed meters saved (`arcJump − pathLen`, displayed as `+N m longer` when
negative), and the **depth**: for sampled points along the skipped arc, the
minimum distance to the bypass path, maximized over arc points. Depth separates
real shortcuts from tight racing lines that graze the same terrain.

### 5. Confidence classification

Three signals decide whether a cut is a real shortcut or an artifact:

**Bypass-only road fraction (`buildRoadGrid` + `distToRoad`)** — before indexing
the event's OSM roads into `roadGrid`, any OSM road segment `[a, b]` that lies
on the official course itself is excluded (`distToCourse ≤ 30 m` (`COVER_TOL`)
at both endpoints `a`, `b` and midpoint `(a + b) / 2`). That way, parallel GPS
drift along a single winding road cannot credit the course's own road as a
shortcut road, while separate parallel or diagonal bypass roads (>30 m
off-course) stay indexed. The middle **60 %** of the bypass path is then
sampled every ~15 m, and each sample checks distance to the remaining bypass
road network within **45 m** (`ROAD_TOL`). The middle of the path is used
deliberately: a chord that leaves and rejoins the course is near junctions at
its ends but crosses terrain mid-way if no bypass road exists, while a real
shortcut along another road stays on a bypass road throughout. The 45 m
tolerance exists because tracker fixes can sit up to ~40 m off OSM geometry in
the field; chords over forest with no bypass road run 100 m+ away.

**Off-course fix evidence (`i1 - i0`)** — when a candidate has only 2 bracketing
fixes (`i1 - i0 ≤ 1`, zero intermediate fixes off-course), the GPS never
actually placed the rider off the course; only a straight chord spans the gap.
Such candidates stay visible (zero recall loss) but are capped at `uncertain`
rather than `probable` or `confirmed`.

**Fix cadence (`maxDt`)** — the largest time gap (in seconds without a GPS
fix) between consecutive fixes inside the cut. Tracking platforms drop to
~30 s updates on long stretches (even on 5 s events like Zimowy Szwung 2026),
making straight-lined corners ambiguous; gaps above **120 s** (`CUT_MAX_DT`,
over 2 minutes without signal) are tracker dropouts, not probable shortcuts.

**Beyond-corridor rule (`ROAD_CORRIDOR = 2000 m`)** — `download_roads.py`
downloads OSM roads only within a **2,000 m** corridor around the official
course (`CORRIDOR_M = 2000`). When a rider leaves the course for multiple fixes
past that boundary (`beyondCorridor = (i1 - i0 >= 2) && maxDev > ROAD_CORRIDOR`),
`roadFrac` would spuriously drop toward 0% simply because roads are not mapped
there. Those multi-fix beyond-corridor excursions bypass the `roadFrac` gate and
classify directly by fix cadence (`confirmed` if `maxDt <= 10 s`, `probable` if
`10 s < maxDt <= 120 s`), while still honoring `chord < 30 m` and
`maxDt > 120 s` (`artifact`). In non-blind UI views they display
`outside 2 km road map` instead of a misleading road percentage. A 2-fix gap
(`i1 - i0 <= 1`) never sets `beyondCorridor`.

Combining the signals:

| Condition | Class |
|---|---|
| Chord between bracketing fixes < 30 m | `artifact` (no real movement) |
| Longest gap without signal `maxDt > 120 s` (`CUT_MAX_DT`) | `artifact` (signal dropout) |
| Multi-fix excursion beyond 2 km road corridor (`i1 - i0 ≥ 2 && maxDev > ROAD_CORRIDOR`) and `maxDt ≤ 10 s` | `confirmed` |
| Multi-fix excursion beyond 2 km road corridor (`i1 - i0 ≥ 2 && maxDev > ROAD_CORRIDOR`) and `10 s < maxDt ≤ 120 s` | `probable` |
| Bypass road fraction ≥ 80 %, ≥1 off-course fix, **and** `maxDt ≤ 10 s` | `confirmed` |
| Bypass road fraction ≥ 80 %, ≥1 off-course fix, **and** sparse fixes (`10 s < maxDt ≤ 120 s`) | `probable` |
| Bypass road fraction ≥ 80 %, **but** only 2 bracketing fixes (`i1 - i0 ≤ 1`, zero intermediate off-course fixes) | `uncertain` (capped — GPS never placed rider off-course) |
| Bypass road fraction < 40 % (no separate bypass road under the path) | `artifact` (GPS drift / straightlined curve) |
| Otherwise (`40 % ≤ roadFrac < 80 %`) | `uncertain` |

`confirmed` renders dark red; `probable`, `uncertain` and `artifact` render
as light orange "potential — check manually" (artifact at lower opacity).
In cut popups, any cut with `maxDt > 120 s` is explicitly marked
`(signal gap → artifact)`.

### How to verify the algorithms yourself

Every algorithm check runs locally with no external packages (Node + Python 3):

```sh
node --test checks/load.test.mjs checks/layer0.test.mjs checks/rating.test.mjs checks/deeplink.test.mjs
node checks/reconstruct.test.mjs
python3 checks/test_fit_reader.py
python3 -m unittest checks.test_corridor
python3 -m unittest checks.test_export_sledzkropki
node scripts/check_rating_regression.mjs   # compares against pinned baseline ratings
```

- `checks/layer0.test.mjs` — synthetic unit tests proving `bracketFixes`,
  loop-wrap rejection, 5 s overshoot rejection, `maxDt > 120 s` dropout
  downgrade, valid dense cut confirmation, and fast-descent/switchback
  preservation.
- `scripts/calibrate_downsample.mjs` — compares native 5 s ZS 2026 tracks with
  30 s / 60 s downsampled versions to measure cadence sensitivity (latest
  calibration report:
  [`docs/review/2027-01-01/cadence-calibration.md`](review/2027-01-01/cadence-calibration.md)).
- `verifier.html?rating=1` — blinded single-cut review mode (highlights the
  active target cut, dims other cuts on the same rider, shows neutral scale
  facts and hover timestamps on platform GPS dots, and falls back to drawing
  queued geometry if a historical sample is no longer flagged by Layer 0).

### 6. Uploaded 1 s tracks

The sidebar accepts a GPX/TCX export (e.g. from Strava) for the selected
rider. Parsing happens in the browser; the file never leaves the machine.
The uploaded track becomes the active source: the whole pipeline re-runs
on it, while the platform track stays on the map as a slate casing
underneath the colored line (and vice versa when the platform track is
active). A switch next to the upload control flips which track drives
the verdict, cuts, stats and rider dot; each source keeps its own
analysis cache and its own Otsu threshold, so switching back is instant.
The rider list marks riders with an upload as `· GPX`, and the status
line shows the parsed fix count and median cadence, warning when the
file is not ~1 s data or when course coverage drops below 50 % (likely
wrong file for that rider). GPS dots show the platform fixes from
zoom 14 — they are the evidence of sparsity, most valuable exactly when
the platform track is the slate ghost — and the uploaded fixes from
zoom 18, where 1 s spacing is individually resolvable. Dots take their
track's role color: deviation colors when active, slate when ghost.
Dual-track display is suppressed for the synthetic "Upload GPX here"
rider, whose platform track is the course itself.

Strava strips all timestamps from GPX exports of another athlete's
activity, so untimed exports are supported: the uploaded points are
aligned to the rider's platform track with a monotonic dynamic program —
the upload walks forward, the platform index never goes backwards, and
each step costs the spatial distance plus a progress-mismatch penalty
(the difference between the platform's path progress over the step and
the upload's own step distance, asymmetrically weighted: the platform
advancing while the upload stands still is the signature of fixes
carried along the wrong lap and is penalized 20× harder than the
reverse). Both ends of the alignment are anchored to the platform's
ends. The progress penalty is what keeps loop courses honest: they pass
within meters of themselves, so spatial cost alone cannot tell the
first visit from the second, while a lap-sized progress jump pays a
lap-sized penalty. Each fix's time then interpolates on its matched
platform segment, and times are forced monotonic. Alignment fails —
with a clear message — when more than 5 % of fixes land more than
150 m from the platform track (wrong rider or file). The
reconstruction assumes both tracks are the same ride at roughly
constant pace between platform fixes, and re-uploads always align
against the original platform track, never a previously uploaded one.
One known limit: inside a long standstill (hours waiting at a start pen,
or a long mid-ride stop) the time of individual fixes is unrecoverable
from GPS — a few fixes there can end up minutes off before the alignment
re-syncs. They do not affect cut detection on moving data.

Dense tracks change the results in three systematic ways, all toward the
truth (with one caveat on small cuts):

- **Bracketing tightens.** With ~30 s platform fixes, the bracketing fixes
  around a skipped section sit far from its true entry/exit, so `pathLen`
  (ridden path between brackets) and `arcJump` (matched progress jump) are
  both inflated by projection overshoot. Cuts have been flagged where the
  rider actually rode *farther* than the skipped arc — the reported
  "saved" meters are then an upper bound, not a real saving. With 1 s
  fixes the brackets pin the entry/exit, `arcJump ≈ arc`, and the
  `CUT_RATIO` gate becomes the honest test: the shortcut must actually be
  at least 20 % shorter than the skipped arc. Some platform-flagged cuts
  legitimately disappear on 1 s data; cuts with real savings remain, now
  with accurate `saved` values.
- **`confirmed` becomes reachable.** The cadence signal (`maxDt ≤ 10 s`)
  is satisfied by real 1 s recordings, so a shortcut that follows an OSM
  road classifies as `confirmed` instead of being demoted to `probable`
  for sparse tracking.
- **Small cuts can disappear.** Dense fixes hug the course at the cut's
  entry/exit, so the 30 m coverage tolerance marks the first and last
  ~30 m of the skipped arc covered. A cut whose uncovered middle then
  falls below the 50 m `CUT_MIN_ARC` gate is no longer reported — small
  corner cuts (<~100 m arc) may need the platform track or manual
  inspection, while larger cuts are reported with honest numbers.

### Known limitations

- Classification depends on the OSM road snapshot in the event's
  `data/app/<event>.roads.js`; a new
  shortcut on an unmapped path will not register as "on road".
- The ~30 s cadence mode can hide real cuts behind `probable`/`uncertain`,
  and its loose cut bracketing inflates both the ridden path and the
  matched progress jump — "saved" meters on platform tracks are upper
  bounds (see *Uploaded 1 s tracks* above). Upload a 1 s export to get
  honest numbers.
- Coverage tolerance of 30 m means a rider riding *parallel* to the course
  within 30 m gains coverage without riding it. Coverage also depends on
  fix cadence: the same path sampled more densely marks more borderline
  segments covered.
- Deviation-based off-course stats inherit GPS error; drift bands absorb
  most of it, but dense tree cover can push true on-course riding past the
  threshold.
