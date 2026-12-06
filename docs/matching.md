# How matching works

This document describes every computation the verifier performs and each
assumption behind it. All numbers come from `verifier.html`; change them
there if you change them here.

The pipeline per rider: **GPX points → HMM map matching → deviation series →
smoothing → adaptive threshold → coverage → cut detection → confidence**.

## Inputs

- `data.js` — the official course polyline (and waypoints) plus every
  rider's track: `[lat, lng, ele, unix_time, speed_kmh]` per fix. Built by
  `build_data.py` from event GPX files.
- `roads.js` — OSM road polylines around the event area, used only to
  classify cut confidence.

Distances use the haversine formula; point-to-segment distance uses a planar
equirectangular approximation scaled by `cos(latitude)` at the segment's
midpoint — accurate at the local scale of a race course.

## 1. Map matching (HMM / Viterbi)

Each rider fix is matched to a position on the course polyline. A greedy
nearest-point projection fails at corners: once a rider cuts a corner, every
subsequent fix snaps back along the skipped arc, cascading errors. Instead
the verifier runs an HMM (Newson & Krumm style):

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

## 2. Deviation series and threshold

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

## 3. Coverage

A course segment counts as covered when the rider's **actual path** passes
within **30 m** (`COVER_TOL`) of it — not when the matched position spans
it. Between consecutive fixes the straight chord is sampled every ~30 m, and
each sample marks nearby segments covered. Sampling the chord matters:
spanning matched progress alone would mark corner cuts as covered, because a
cut chord's projections bracket the skipped arc. Coverage sums into the
"Course coverage" percentage (covered arc length / course length).

## 4. Cut detection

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

## 5. Confidence classification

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

## Known limitations

- Classification depends on the OSM road snapshot in `roads.js`; a new
  shortcut on an unmapped path will not register as "on road".
- The ~30 s cadence mode can hide real cuts behind `probable`/`uncertain`.
- Coverage tolerance of 30 m means a rider riding *parallel* to the course
  within 30 m gains coverage without riding it.
- Deviation-based off-course stats inherit GPS error; drift bands absorb
  most of it, but dense tree cover can push true on-course riding past the
  threshold.
