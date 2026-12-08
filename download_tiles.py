#!/usr/bin/env python3
"""Download map tiles covering the event corridors into tiles/ for offline use.

Uses OpenStreetMap raster tiles. For each event in data/app/ every tile whose
area comes within ~2 km of any course or rider point is downloaded (corridor
tiling), instead of the event's padded bounding box — a long wandering course
no longer tiles mostly-empty land around it. Native zooms 10-16
(verifier.html sets maxNativeZoom 16 and upscales tiles up to maxZoom 18).
Idempotent: existing files are skipped. Rate-limited with sleeps.

tiles/ is working data (gitignored here); the shipped copy lives in the
coach-tommy-tiles repo. Usage: python3 download_tiles.py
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
CORRIDOR_KM = 2.0
POINT_GRID = 0.002  # deg, ~220 m — grid for deduplicating track points


def deg_to_num(lat, lng, z):
    n = 2 ** z
    x = (lng + 180.0) / 360.0 * n
    y = (1 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * n
    return x, y


def num_to_deg(x, y, z):
    """Top-left corner (lat, lng) of tile x/y at zoom z."""
    n = 2 ** z
    lng = x / n * 360.0 - 180.0
    lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))
    return lat, lng


def event_points(ev):
    """Course + rider points for one event, deduplicated on a ~220 m grid."""
    cells = set()
    for track in [ev["course"]] + ev["riders"]:
        for p in track["points"]:
            cells.add((math.floor(p[0] / POINT_GRID), math.floor(p[1] / POINT_GRID)))
    return [(gy * POINT_GRID + POINT_GRID / 2, gx * POINT_GRID + POINT_GRID / 2)
            for gy, gx in cells]


def corridor_tiles(points, z):
    """Set of (x, y) tiles whose area comes within CORRIDOR_KM of any point."""
    r = CORRIDOR_KM
    r2 = r * r
    n = 2 ** z
    col_lngs, row_lats = {}, {}
    tiles = set()
    for lat, lng in points:
        r_lng = r / (111.0 * math.cos(math.radians(lat)))
        x0 = int(deg_to_num(lat, lng - r_lng, z)[0])
        x1 = int(deg_to_num(lat, lng + r_lng, z)[0])
        y0 = int(deg_to_num(min(lat + r / 111.0, 85.0), lng, z)[1])
        y1 = int(deg_to_num(max(lat - r / 111.0, -85.0), lng, z)[1])
        for x in range(max(x0, 0), min(x1, n - 1) + 1):
            if x not in col_lngs:
                col_lngs[x] = (num_to_deg(x, 0, z)[1], num_to_deg(x + 1, 0, z)[1])
            west, east = col_lngs[x]
            hgap = 0.0
            if lng < west:
                hgap = (west - lng) * 111.0 * math.cos(math.radians(lat))
            elif lng > east:
                hgap = (lng - east) * 111.0 * math.cos(math.radians(lat))
            if hgap > r:
                continue
            for y in range(max(y0, 0), min(y1, n - 1) + 1):
                if y not in row_lats:
                    row_lats[y] = (num_to_deg(0, y, z)[0], num_to_deg(0, y + 1, z)[0])
                top, bot = row_lats[y]
                vgap = 0.0
                if lat > top:
                    vgap = (lat - top) * 111.0
                elif lat < bot:
                    vgap = (bot - lat) * 111.0
                if hgap * hgap + vgap * vgap <= r2:
                    tiles.add((x, y))
    return tiles


def download(url, f):
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "coach-tommy-verifier/1.0 (personal tool)"},
    )
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                f.write_bytes(r.read())
            return True
        except Exception as e:
            if attempt == 2:
                print(f"  ! {url}: {e}", file=sys.stderr)
            time.sleep(1.5 * (attempt + 1))
    return False


def main():
    manifest = (HERE / "data" / "app" / "events.js").read_text().split("=", 1)[1].rstrip().rstrip(";")
    names = json.loads(manifest)
    data = []
    for n in names:
        js = (HERE / "data" / "app" / f"{n}.js").read_text().split("=", 1)[1].rstrip().rstrip(";")
        data.append(json.loads(js))
    point_sets = [event_points(ev) for ev in data]
    total = 0
    for z in range(ZMIN, ZMAX + 1):
        n = 0
        for pts in point_sets:
            for x, y in sorted(corridor_tiles(pts, z)):
                dest = HERE / "tiles" / str(z) / str(x)
                f = dest / f"{y}.png"
                if f.exists():
                    continue
                dest.mkdir(parents=True, exist_ok=True)
                if download(TEMPLATE.format(z=z, x=x, y=y), f):
                    n += 1
                    total += 1
                time.sleep(0.15)
        print(f"z{z}: {n} tiles downloaded")
    print(f"done, {total} new tiles")


if __name__ == "__main__":
    main()
