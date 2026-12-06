# Coach Tommy Verifier

![Coach Tommy Verifier](assets/hero.jpg)

**Live site: <https://michal-fularz.github.io/coach-tommy-verifier/>** — landing
page with links to the hosted [Route Verifier](https://michal-fularz.github.io/coach-tommy-verifier/verifier.html)
and [Tommy's Garage](https://michal-Fularz.github.io/tommy-garage/) ([GitHub](https://github.com/Michal-Fularz/tommy-garage)).

Single-page tool for verifying rider GPS tracks against the official course of
a bike race (built for Zimowy Szwung 2026, 50 km). It overlays each rider's
track on the official route over locally cached map tiles, colors deviations,
and detects **corner cuts** with a confidence classification.

Part of the Coach Tommy Random bike tooling (see also `tommy-garage`).

## Usage

No server or build step — just open `verifier.html` in a browser (or the
landing page `index.html`). Map tiles,
course data (`data.js`) and OSM roads (`roads.js`) are loaded locally, so it
works offline.

Select a rider in the sidebar:

- **Track coloring** — dark green = on course; the drift band (within sensor
  and pathing tolerance) is the same green lightening as deviation grows;
  orange/red = far off / way off. Drift does not count toward the off-course
  stats.
- **Cut detection** — skipped course sections are marked on the map and in
  the stats panel. Dark red = **confirmed** cut (shortcut follows a real road
  and the tracker reported dense fixes); light orange = **potential** cut,
  check manually (artifact of GPS straight-lining or sparse tracking).

The off-course threshold is adaptive per rider (Otsu on the deviation
histogram) and can be overridden with the slider.

## Data pipeline

```
data/events/<event>/*.gpx   raw tracks (export_tracks.py downloads from api.sledzkropki.pl)
        |  build_data.py
        v
data.js                     bundled tracks for the app
        |  download_roads.py  (Overpass API, roads around the event area)
        v
roads.js                    road network for cut confidence
        |  download_tiles.py (OSM raster tiles, ~41 MB per event)
        v
tiles/                      offline map tiles (committed for GitHub Pages)
```

To add an event:

1. `python3 data/events/<event>/export_tracks.py` (or copy GPX files in,
   named `<bib>_<Name>.gpx` plus a `course*.gpx`)
2. `python3 build_data.py`
3. `python3 download_roads.py data/events/<event>`
4. `python3 download_tiles.py`

## Method notes

- Track-to-course projection uses HMM map matching (Viterbi) constrained to
  the course polyline, so corner cuts appear as deliberate progress jumps
  instead of cascading greedy snaps.
- Coverage is computed by chord proximity: the rider's actual path between
  consecutive fixes must pass within 30 m of a course segment.
- A cut is flagged when the course arc between bracketing fixes exceeds
  1.2x the path actually ridden.
- Confidence combines two signals: whether the bypass follows a real OSM
  road (middle 60% of the path sampled), and the tracker fix cadence. The
  platform switches to ~30 s updates for long stretches, which makes
  straight-lined corners ambiguous — those are demoted to artifact/uncertain
  instead of being reported as cuts.

## Privacy

The repository contains GPS tracks of event participants (public race
tracking data from sledzkropki.pl), including real names.
