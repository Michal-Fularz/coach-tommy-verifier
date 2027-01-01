# Todo

Active and upcoming work only. For completed items see
[`todo-done.md`](todo-done.md); for enduring vision and non-goals see
[`docs/product-vision.md`](docs/product-vision.md).

---

## Now (active milestone)

- [ ] Complete the 150-unique / 173-total blind rating pass in
  `verifier.html?rating=1` against [`data/rating/queue.json`](data/rating/queue.json)
  (`detector_hash: c496a8e7c4822b48`), export pinned ratings, and measure:
  - rater self-consistency (Cohen's κ on the 23 interleaved blind re-rates), and
  - real-world precision / false-positive rate on the 25-sample unbiased random stratum.

## Next (unlocked once the 150 labels are frozen)

- [ ] Evaluate the `path > arc` wide-bracket hypothesis surfaced in
  [`docs/review/2027-01-01/cadence-calibration.md`](docs/review/2027-01-01/cadence-calibration.md)
  (43% of 30 s and 35% of 60 s non-artifact flags have `path > arc` yet still
  pass `arcJump > 1.2 × path`).
- [ ] Evaluate large off-course bypasses with `ratio < 1.2` (`korba2025-001`:
  2.65 km saved at 1.09; `korba2026-002`: 356 m saved at 1.14) and `COVER_TOL`
  boundary slack on `saved <= arc` (`zs50-002`).
- [ ] Evaluate materiality gates (minimum `saved`/`depth`) and sparse-bend
  speed consistency (`vArc` vs. `vPath`) against the frozen 150 labels.
- [ ] Build the **Event Triage & Course-Audit View**: chunked whole-event scan
  reporting calibrated rates per 100 riders by tier alongside a separate
  course/signage hotspot audit (with % of field denominators, never mixed into
  individual rider cheating claims).

## Later / Deferred (gated — not needed now)

- [ ] Organizer-facing adjudication wording & appeals path (after calibrated
  triage protocol exists).
- [ ] Interpretable ML / decision-tree exploration (strictly gated on paired
  1 s ground truth — never trained on 30 s human labels alone).
- [ ] Basemap without a provider key (alternative to CARTO live tiles):
  self-hosted **PMTiles** (Protomaps) — one `.pmtiles` file (e.g.
  Poland extract via `pmtiles extract` from the daily planet build)
  served from GitHub Pages/R2, read by MapLibre GL via HTTP range
  requests. Zero provider, zero key, works offline; costs a
  Leaflet → MapLibre migration. See https://protomaps.com/ and
  https://github.com/protomaps/PMTiles. (CARTO Basemaps key, 5M
  req/month non-commercial, is the current live basemap.)
