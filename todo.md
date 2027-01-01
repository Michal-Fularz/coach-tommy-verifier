# Todo

Event-download pipeline polish (future events should not need manual
copy-paste):

- [x] Parameterize the sledzkropki downloader: one script taking
  `--alias` (and auto-detecting the v1 legacy layout vs v2, incl. the
  lt/lg/t field names) instead of a copy-pasted `export_tracks.py` per
  event with hardcoded alias/event-id. Implemented in
  [`export_sledzkropki.py`](export_sledzkropki.py) with unit tests in
  [`checks/test_export_sledzkropki.py`](checks/test_export_sledzkropki.py).
- [x] Document the full add-an-event runbook in one place
  (export → build_data → roads), including how to find a new
  event's alias/event-id on sledzkropki.pl. (Tiles step is gone: CARTO
  live basemap; see `.agents/skills/ct-add-race/SKILL.md` step 3.)
  Consolidated in [`docs/tech-stack.md`](docs/tech-stack.md#adding-an-event-runbook).

Deferred — future options, not needed:

- [ ] Basemap without a provider key (alternative to CARTO live tiles):
  self-hosted **PMTiles** (Protomaps) — one `.pmtiles` file (e.g.
  Poland extract via `pmtiles extract` from the daily planet build)
  served from GitHub Pages/R2, read by MapLibre GL via HTTP range
  requests. Zero provider, zero key, works offline; costs a
  Leaflet → MapLibre migration. See https://protomaps.com/ and
  https://github.com/protomaps/PMTiles. (CARTO Basemaps key, 5M
  req/month non-commercial, is the current live basemap.)
