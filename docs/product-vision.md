# Product Vision — Coach Tommy Verifier

Enduring purpose, principles, and boundaries for this repository. For active
work items see [`todo.md`](../todo.md); for shipped history see
[`todo-done.md`](../todo-done.md); for algorithm details see
[`docs/matching.md`](matching.md).

---

## 1. Mission & Audience

**Coach Tommy Verifier** is a zero-backend, browser-local GPS verification tool
for bikepacking, brevet, and gravel race organizers and participants.

- **Organizers** use it to review participant tracks against the official race
  route, triage suspicious course deviations on sparse platform tracking, and
  adjudicate cases cleanly when a rider supplies a 1 s device export.
- **Participants** use it to inspect their own ride, upload a Strava GPX/TCX
  privately in the browser (files never leave their device), and verify whether
  a detour or corner deviation affected course coverage.

---

## 2. Core Verification Philosophy: Triage vs. Adjudication

The verifier enforces a strict **two-stage protocol** and never collapses both
stages into a single misleading verdict:

1. **Stage 1 — Screening / Triage (sparse platform tracking, ~30–60 s):**
   - Platform trackers straight-line bends and produce wide bracketing gaps.
   - Output is triage language (*"possible — check manually"*), answering:
     **"Which riders should we ask for a 1 s file?"** and **"Which course
     sections confused many riders?"**
   - Sparse platform flags are **not** proof of cheating.
2. **Stage 2 — Adjudication (dense 1 s GPX/TCX upload or native 5 s tracks):**
   - Dense fixes pin exact cut entry/exit, produce honest `saved` meters, and
     provide intermediate points along the bypass.
   - Only dense data can reach the `confirmed` tier or support organizer
     decisions.

---

## 3. Architectural & Engineering Principles

- **Static, zero-backend, zero-build-step:** opens directly from GitHub Pages
  or local `file://`. No server, no database, no bundler, no external JS CDNs
  (Leaflet is vendored).
- **Single source of truth for matching:** all HMM matching, coverage,
  bracketing, Layer-0 invariants, and untimed upload alignment live in
  [`src/matching.js`](../src/matching.js), loaded directly by `verifier.html`
  and every Node script/check.
- **Privacy by default for uploads:** Strava/Garmin GPX and TCX uploads are
  parsed and aligned 100% client-side in the browser.
- **Evidence before tuning:**
  - *Bug-class physics invariants (Layer 0)* — impossible savings, teleports,
    loop-wraps, multi-minute signal dropouts, frozen-`s` bracketing errors —
    are fixed on first principles and locked with unit tests.
  - *Heuristic thresholds & ranking changes* wait for frozen, blinded human
    labels and cadence downsampling calibration. Never tune thresholds on
    un-audited or partial samples.
- **Subtraction over accretion:** keep production `verifier.html` lean,
  transparent, and explainable to organizers. Speculative prototypes stay
  offline in `scripts/` and never ship behind dead runtime flags.

---

## 4. Explicit Non-Goals & Rejected Directions

Recorded here so future contributors and agents do not re-introduce them:

- **No hard Layer-1 OSM road-graph veto:** Polish OSM trail/path coverage is
  incomplete and road bundles lack OSM node IDs; binary shortest-path vetoes
  reject genuine cuts on unmapped paths and small snap margins.
- **No chord-based water-barrier veto:** straight chords across river bends or
  bridges misfire on legitimate cuts, and paths composed of OSM roads cannot
  cross water away from a road crossing anyway.
- **No Layer-2 crowd-hotspot badge in per-rider cut popups:** 96.8% of clusters
  are shared bends/straightlining artifacts rather than cheating evidence;
  multi-rider clustering belongs in a separate course-audit view, not inside
  individual rider cut popups.
- **No bare `2.5× medianCadence` dropout gate:** breaks native 5 s tracks
  (Zimowy Szwung 2026) that legitimately drop to 30–31 s stretches; keep the
  absolute `maxDt > 120 s` signal-dropout rule.
- **No ML trained solely on 30 s human labels:** imitating sparse heuristic or
  human guesses locks in blind spots (L2MM circularity); any future ML
  exploration must validate against paired 1 s ground truth.
- **No bulk scraping of `tile.openstreetmap.org`:** prohibited by OSMF tile
  policy (our IP is blocked); production basemap tiles are served live via
  CARTO Basemaps.
