#!/usr/bin/env python3
"""Download map tiles covering the event area into tiles/ for offline use.

Uses OpenStreetMap raster tiles. Bounds are derived per event from the
per-event bundles in data/app/
(course + riders) padded by ~3 km, so distant events don't tile the corridor
between them. Native zooms 11-15 (page displays up to z16 by
upscaling). Usage: python3 download_tiles.py
"""
import json
import math
import sys
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
TEMPLATE = "https://tile.openstreetmap.org/{z}/{x}/{y}.png"
ZMIN, ZMAX = 10, 16
PAD_KM = 3.0


def deg_to_num(lat, lng, z):
    n = 2 ** z
    x = (lng + 180.0) / 360.0 * n
    y = (1.0 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * n
    return x, y


def event_bounds(ev):
    """Padded [lat0, lat1, lng0, lng1] for one event — computed per event so
    two distant events don't tile the corridor between them."""
    lats, lngs = [], []
    for p in ev["course"]["points"]:
        lats.append(p[0]); lngs.append(p[1])
    for r in ev["riders"]:
        for p in r["points"]:
            lats.append(p[0]); lngs.append(p[1])
    pad = PAD_KM / 111.0
    return [min(lats) - pad, max(lats) + pad,
            min(lngs) - pad * 1.6, max(lngs) + pad * 1.6]


def main():
    manifest = (HERE / "data" / "app" / "events.js").read_text().split("=", 1)[1].rstrip().rstrip(";")
    names = json.loads(manifest)
    data = []
    for n in names:
        js = (HERE / "data" / "app" / f"{n}.js").read_text().split("=", 1)[1].rstrip().rstrip(";")
        data.append(json.loads(js))
    bounds = [event_bounds(ev) for ev in data]
    total = 0
    for z in range(ZMIN, ZMAX + 1):
        n = 0
        for b in bounds:
            lat0, lat1, lng0, lng1 = b
            x0, y0 = deg_to_num(lat1, lng0, z)
            x1, y1 = deg_to_num(lat0, lng1, z)
            for x in range(int(x0), int(x1) + 1):
                for y in range(int(y0), int(y1) + 1):
                    dest = HERE / "tiles" / str(z) / str(x)
                    f = dest / f"{y}.png"
                    if f.exists():
                        continue
                    dest.mkdir(parents=True, exist_ok=True)
                    req = urllib.request.Request(
                        TEMPLATE.format(z=z, x=x, y=y),
                        headers={"User-Agent": "coach-tommy-verifier/1.0 (personal tool)"},
                    )
                    ok = False
                    for attempt in range(3):
                        try:
                            with urllib.request.urlopen(req, timeout=30) as r:
                                f.write_bytes(r.read())
                            ok = True
                            break
                        except Exception as e:
                            if attempt == 2:
                                print(f"  ! {z}/{x}/{y}: {e}", file=sys.stderr)
                            time.sleep(1.5 * (attempt + 1))
                    if ok:
                        n += 1
                        total += 1
                    time.sleep(0.15)
        print(f"z{z}: {n} tiles downloaded")
    print(f"done, {total} new tiles")


if __name__ == "__main__":
    main()
