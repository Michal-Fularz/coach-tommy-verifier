# How matching works

This document explains how the verifier analyzes a rider's GPS track and detects
corner cuts — first in plain language (**Overview**), then with every formula,
threshold, and edge case (**Technical details**).

All numbers in the technical section come directly from `verifier.html`;
change them there if you change them here.

---

## Overview

When checking whether a rider rode the whole course or cut a corner, simple
"snap every GPS point to the nearest route point" logic breaks down quickly:
GPX noise, crossing loops, and 30-second live-tracker gaps make riders jump
backwards or cut curves on paper even when they stayed on the road.

The verifier avoids that in four plain-English steps:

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
   is flagged as a candidate cut.
4. **Tell real shortcuts apart from GPS shortcuts.** A ~30 s tracker straight-lines
   curves, drawing a chord straight across trees or fields. To distinguish a
   real shortcut from a sparse-GPS artifact, the verifier checks the middle of
   the bypass against OpenStreetMap roads and checks how frequently fixes were
   recorded:
   - **Confirmed (dark red):** follows a real road *and* has dense GPS fixes.
   - **Potential (light orange):** either follows a road with sparse ~30 s
     fixes (*probable*), crosses terrain with no road (*artifact*), or sits
     in between (*uncertain*) — always check these manually, or upload a 1 s
     Strava GPX/TCX in the sidebar for a definitive answer.

---

## Technical details

The pipeline per rider: **GPX points → HMM map matching → deviation series →
smoothing → adaptive threshold → coverage → cut detection → confidence**.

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

### 4. Cut detection

Uncovered runs of consecutive course segments are candidate cuts. A run
becomes a reported cut when all of the following hold:

1. The uncovered course arc is at least **50 m** (`CUT_MIN_ARC`) — shorter
   gaps are GPS noise.
2. Bracketing fixes exist: the last fix matched at or before the gap start
   (+5 m slack), and a later fix matched at or after the gap end. The scan
   is in time order, because `s` is **not** globally sorted — tracks open
   with pre-start standing near the finish area, so arc position ≈ course
   end at the start of the recording.
3. The ridden path between those fixes is at least **15 m**
   (`CUT_MIN_PATH`) — fixes must actually differ.
4. The skipped course arc exceeds **1.2 ×** the ridden path (`CUT_RATIO`) —
   the rider saved distance by leaving the course.

Each reported cut records the skipped arc length, meters saved
(`arcJump − pathLen`), and the **depth**: for sampled points along the
skipped arc, the minimum distance to the bypass path, maximized over arc
points. Depth separates real shortcuts from tight racing lines that graze
the same terrain.

### 5. Confidence classification

Two signals decide whether a cut is a real shortcut or an artifact:

**Road fraction** — the middle **60 %** of the bypass path is sampled every
~15 m, and each sample checks distance to the OSM road network within
**45 m** (`ROAD_TOL`). The middle of the path is used deliberately: a chord
that straightlines a curve of the *same* road is near that road at its ends
but crosses terrain mid-way, while a real shortcut along another road stays
on road throughout. The 45 m tolerance exists because tracker fixes can sit
up to ~40 m off OSM geometry in the field; chords over forest with no road
run 100 m+ away.

**Fix cadence** — the largest time gap between fixes inside the cut. The
tracking platform drops to ~30 s updates on long stretches, which makes
straight-lined corners ambiguous: with one fix per 30 s, "the rider followed
the curve" and "the rider cut it" are indistinguishable.

Combining the two:

| Condition | Class |
|---|---|
| Chord between bracketing fixes < 30 m | `artifact` (no real movement) |
| Road fraction ≥ 80 % **and** max fix gap ≤ 10 s | `confirmed` |
| Road fraction ≥ 80 % **and** sparse fixes | `probable` |
| Road fraction < 40 % (no road under the path) | `artifact` (straightlined curve) |
| Otherwise | `uncertain` |

`confirmed` renders dark red; `probable`, `uncertain` and `artifact` render
as light orange "potential — check manually" (artifact at lower opacity).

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
