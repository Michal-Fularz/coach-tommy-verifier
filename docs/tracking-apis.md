# Tracking platform APIs

Reference for the GPS-tracking providers the verifier pulls from. New
`sledzkropki.pl` events use the parameterized root downloader
[`export_sledzkropki.py`](../export_sledzkropki.py) (auto-detecting v1/v2
layouts); older event dirs under `data/events/` retain their historical
per-event `export_tracks.py` copies. This document is the cross-event API
reference.

**Participant availability is independent of the layout.** An old event on a
modern layout can still expose a full participant archive, and a newer event
can have a dead one (Zimowy Szwung 2024 on trackcourse.com returned empty
participant GPX and later HTTP 500 for every rider). Always *attempt* the
participant export; when it yields nothing, fall back to the course-only
event (one synthetic "perfect match" rider, bib 0, "Upload GPX here") —
`build_data.py` handles that automatically.

## Detection recipe

For a sledzkropki event page (`https://sledzkropki.pl/events/view/<alias>`):

1. Read `var sportEvent = {...}` from the page HTML: `id` (numeric event id,
   needed by some endpoints), `alias`, `date_start`, and `route` (the course
   GPX path on the same host).
2. Probe the layouts in order — first one that returns JSON wins:
   - **v2:** `https://api.sledzkropki.pl/events/<alias>/v2/manifest.json`
   - **v1 legacy:** `https://api.sledzkropki.pl/events/<alias>/manifest.json`
3. The course route is at `https://sledzkropki.pl/files/gpx/<route>` (the
   page's inline `getRoute(...)` call shows the exact path). Use the
   `route` string verbatim: some course filenames are NFD-normalized on
   the server (Poznańska Korba 2025/2026) and the NFC form returns
   HTTP 403 — NFD-normalize before quoting if you rebuild the name.

## Provider: sledzkropki.pl (sledzgps)

### v2 layout (2026 editions)

- Manifest: `https://api.sledzkropki.pl/events/<alias>/v2/manifest.json`
  - `event_id`, `snapshots: [{file, from, to}]`, `gap_from_ms` (ms).
- Snapshots: `https://api.sledzkropki.pl/events/<alias>/v2/<file>`
  - `tracks: [{uid, t_ms, lat, lng, alt_m, speed_kmh}]` — timestamps in
    **milliseconds**, fields named as you'd expect.
- Participant metadata: `https://api.sledzkropki.pl/api/v1/events/<event_id>/runners`
  - `[{id, user_id, name, number, start_ms, ...}]` — track points are keyed
    by `user_id` (`uid`), so build the metadata map on `user_id`.
- Gap chunk (anything after the last snapshot):
  `https://api.sledzkropki.pl/api/v1/events/<event_id>/tracks/gap/<from_seconds>?limit=50000`
  - paginated via `next_from` (ms); normalize with the
    `> 10_000_000_000 ? // 1000` guard (see `zimowy_szwung_2026_150`).

### v1 legacy layout (2025 editions and earlier)

- Manifest: `https://api.sledzkropki.pl/events/<alias>/manifest.json`
  (no `/v2/`). Same shape, but the gap field is `gap_from` in **unix
  seconds** (no `gap_from_ms`).
- Snapshots: `https://api.sledzkropki.pl/events/<alias>/<file>`
  - `tracks: [{uid, lt, lg, t, a, ...}]` — timestamps in **unix seconds**,
    and the field names are **counterintuitive**:
    - `lt` = **longitude** (~17 for Wielkopolska)
    - `lg` = **latitude** (~52)
    - `t` = unix seconds, `a` = altitude
  - Mapping `lt`→lat (the obvious-looking read) silently relocates every
    rider ~5,000 km — this bit us once (PR #14). The 2025 scripts normalize
    with `norm_point()`; reuse it.
- Participant metadata and gap endpoints: same as v2
  (`/api/v1/events/<event_id>/runners`, `/api/v1/events/<event_id>/tracks/gap/...`).
  For fully archived events the gap chunk may legitimately return empty —
  the snapshots then cover the whole event window.

Known aliases carry only the distance (`zimowy_szwung_50`), no year — the
repo directory name carries the year (`zimowy_szwung_2025_50`).

## Provider: trackcourse.com (Zimowy Szwung 2024)

- Event page: `https://event.trackcourse.com/view/zimowy-szwung-2024`
- Course: KMZ at `https://event.trackcourse.com/kmz-for-contest/<contest_id>`
  (KML inside; the three distance placemarks are named "50 km", "100 km",
  "150 km"). Course timestamps must be **synthesized** (constant speed from
  the real start time) — see `data/events/zimowy_szwung_2024_*/export_tracks.py`.
- Participants: endpoint `/pl/get-participants/gpx/<gpxId>` returned empty
  tracks and later HTTP 500 (checked Dec 2025) — treat as unavailable unless
  it comes back. These events ship courses only, with the synthetic rider.
