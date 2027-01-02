# Coach Tommy Verifier

![Coach Tommy Verifier](assets/hero.jpg)

**Live site: <https://michal-fularz.github.io/coach-tommy-verifier/>**

Single-page tool for verifying rider GPS tracks against the official course of
a bike race (built for Zimowy Szwung 2026, 50 km). It overlays each rider's
track on the official route over a live basemap, colors deviations,
and detects **corner cuts** with a confidence classification.

## Usage

No server or build step — just open `verifier.html` in a browser
(`index.html` redirects there; the Coach Tommy hub lives at
<https://michal-fularz.github.io/coach-tommy/>). Course data and OSM roads are loaded
locally from the per-event bundles in `data/app/` (only the selected
event is fetched); map tiles are fetched live from CARTO Basemaps
(free non-commercial key), so the map needs internet. For offline use,
point `VERIFIER_TILE_URL` at a local `tiles/` copy.

Pick an event, then select a rider in the sidebar. The map shows the official
course (dark line), the rider's track, and any skipped course sections. The
stats panel summarizes distance, coverage, off-course time and cuts. Use
**Copy link** in the sidebar to share a direct deep link to the selected
event, rider, and inspected cut (`?event=...&rider=...&cut=...`).

For organizers reviewing a full field, switch to the **Event triage** tab in
the sidebar and click **Scan event** to run a chunked whole-event scan locally
in the browser. It separates a **Course / reroute audit** (locations where
multiple riders diverged, with `% of field` denominators and per-event
**Mute reroute** toggles) from the ranked **Rider triage** list and tier rates
per 100 riders.

Platform tracking can drop to ~30 s updates, which makes corner cuts
ambiguous. To verify a rider properly, upload their 1 s Strava export
(GPX/TCX) via **Strava file (1 s GPS)** in the sidebar — the file is
parsed in your browser, never uploaded anywhere, and the matching and cut
detection re-run on the dense track. The platform track stays on the map
in slate for comparison, and a switch next to the upload control flips
which track drives the verdict, cuts and stats (the slate line is always
the other one). Exports of another athlete's activity have no timestamps
(Strava strips them); they are reconstructed automatically by aligning
the file with that rider's platform track.

Events without participant tracking have a single **Upload GPX here** rider
—a copy of the course, i.e. a perfect match. Select it and upload a GPX to
check one track against the course; an untimed export is aligned against
the course itself. Each upload replaces the previous one — reload the page
to start over.

## How to read the map

**Track colors** (rider's line):

| Color | Meaning |
|---|---|
| Dark green | On course (deviation below the off-course threshold) |
| Lightening green gradient | Drift — within sensor and pathing tolerance; lighter means farther off. Drift is not counted in off-course stats |
| Orange | Far off course (up to 150 m) |
| Red | Way off course (more than 150 m) |

**Cut colors** (skipped course sections, marked on the map and listed in the
stats panel):

| Color | Meaning |
|---|---|
| Dark red (thick) | **Confirmed** cut — the shortcut follows a real road and the tracker reported dense fixes |
| Light orange | **Potential** cut — check manually (may be an artifact of GPS straight-lining or sparse tracking) |
| Slate (thick, under the colored line) | The other track — platform or uploaded GPX, whichever is not active. Where slate peeks out from under the colored line, the two tracks disagree (e.g. a sparse platform chord straight-lining a curve). Slate blue-grey, distinct from the dark-grey official course line |

The dashed red line between the cut's endpoints shows the chord the rider
actually took. Click a cut section on the map for details: time, meters
saved, road %, and fix gap. Clicking the rider's track instead shows time,
kilometers on course, deviation, and speed.

## Threshold

The off-course threshold is adaptive per rider: Otsu's method on the
deviation histogram splits normal on-course noise from real excursions.
Uncheck **Adaptive** and use the slider to set a fixed threshold (5–60 m).

Further reading:

- [Product vision](docs/product-vision.md) — purpose, two-stage triage vs.
  adjudication philosophy, and explicit non-goals.
- [How matching works](docs/matching.md) — the matching algorithm, cut
  detection and every assumption behind the numbers.
- [Tech stack & data pipeline](docs/tech-stack.md) — architecture, scripts
  and how to add an event.
- [Roadmap / Todo](todo.md) and [Completed work](todo-done.md).

## Privacy

The repository contains GPS tracks of event participants (public race
tracking data from sledzkropki.pl), including real names.

---

## Other Coach Tommy tools

Coach Tommy Random's bike tooling family:

- **Route Verifier** (this repo) — <https://michal-fularz.github.io/coach-tommy-verifier/verifier.html> · [GitHub](https://github.com/Michal-Fularz/coach-tommy-verifier)
- **Tommy's Garage** — offline bike fleet stats: component wear, service
  history and ride mileage. <https://michal-fularz.github.io/tommy-garage/> · [GitHub](https://github.com/Michal-Fularz/tommy-garage)
- **Coach Tommy Random** — LLM-powered personal coaching assistant built on
  Intervals.icu. [GitHub](https://github.com/Michal-Fularz/coach-tommy-random)
