"""Build course GPX for a TrackCourse event and try to export rider tracks.

Zimowy Szwung 2024 ran on trackcourse.com (https://event.trackcourse.com/view/zimowy-szwung-2024).
The three official course routes (50/100/150 km) come from the event KMZ at
/kmz-for-contest/5372. Participant GPX files (endpoint
/pl/get-participants/gpx/<gpxId>, ids listed on the event page) returned
empty tracks and later HTTP 500 for every rider checked in Dec 2025 — the
2024 trace archive is no longer served — so this event ships courses only;
build_data.py gives each one a synthetic "perfect match" rider.

Course timestamps are synthesized: points are spaced by cumulative distance
at a constant 20 km/h, starting at the distance's real first start time
(2024-12-07: 150 km 16:00, 100 km 16:28, 50 km 17:14 CET). That makes the
synthetic rider's track timed like a plausible ride; any uploaded GPX is
reconstructed against the course regardless of its own clock.
"""
import json
import re
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from xml.etree import ElementTree as ET

EVENT_URL = "https://event.trackcourse.com/view/zimowy-szwung-2024"
KMZ_URL = "https://event.trackcourse.com/kmz-for-contest/5372"
DISTANCE_KM = 50                  # 50 / 100 / 150 per event dir
START_LOCAL = "2024-12-07T17:14:00+01:00"   # 150 km: 16:00, 100 km: 16:28
AVG_SPEED_KMH = 20.0

OUT = Path(__file__).resolve().parent
OUT.mkdir(parents=True, exist_ok=True)

KML_NS = {"k": "http://www.opengis.net/kml/2.2"}


def fetch_kml():
    cache = OUT / "_event_course.kml"
    if cache.exists():
        return cache.read_text(encoding="utf-8")
    req = urllib.request.Request(KMZ_URL, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=120) as r:
        text = r.read().decode("utf-8")
    cache.write_text(text, encoding="utf-8")
    return text


def course_coords(kml):
    for pm in kml.findall(".//k:Placemark", KML_NS):
        name = pm.findtext("k:name", "", KML_NS).strip()
        if name == f"{DISTANCE_KM} km":
            line = pm.find(".//k:LineString/k:coordinates", KML_NS)
            if line is None:
                continue
            pts = []
            for triplet in line.text.split():
                lon, lat, *rest = (float(x) for x in triplet.split(","))
                ele = rest[0] if rest else 0.0
                pts.append((lat, lon, ele))
            return pts
    raise SystemExit(f"no '{DISTANCE_KM} km' LineString in KML")


def write_course_gpx(pts):
    start = datetime.fromisoformat(START_LOCAL).astimezone(timezone.utc)
    # haversine cumulative distance -> constant-speed timestamps
    def dist_m(a, b):
        la1, lo1, la2, lo2 = map(__import__("math").radians, (a[0], a[1], b[0], b[1]))
        h = (__import__("math").sin((la2 - la1) / 2) ** 2
             + __import__("math").cos(la1) * __import__("math").cos(la2)
             * __import__("math").sin((lo2 - lo1) / 2) ** 2)
        return 6371000 * 2 * __import__("math").asin(__import__("math").sqrt(h))

    rows, cum = [], 0.0
    prev = None
    for lat, lon, ele in pts:
        if prev is not None:
            cum += dist_m(prev, (lat, lon))
        prev = (lat, lon)
        t = start + timedelta(seconds=cum / (AVG_SPEED_KMH / 3.6))
        rows.append((lat, lon, ele, t))

    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<gpx creator="coach-tommy-verifier export_tracks.py" version="1.1"',
        '     xmlns="http://www.topografix.com/GPX/1/1">',
        "  <trk><name>course</name><trkseg>",
    ]
    for lat, lon, ele, t in rows:
        stamp = t.strftime("%Y-%m-%dT%H:%M:%SZ")
        lines.append(
            f'    <trkpt lat="{lat:.6f}" lon="{lon:.6f}"><ele>{ele:.1f}</ele>'
            f"<time>{stamp}</time></trkpt>"
        )
    lines.append("  </trkseg></trk></gpx>")
    (OUT / "course_route.gpx").write_text("\n".join(lines), encoding="utf-8")
    print(f"course_route.gpx: {len(rows)} pts, {cum / 1000:.1f} km")


def try_rider_gpx():
    """Rider export: archived 2024 data is gone from trackcourse.com."""
    page = urllib.request.Request(EVENT_URL, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(page, timeout=120) as r:
        html = r.read().decode("utf-8", "replace")
    raw = re.search(r"var \$geoJSON = \$\.parseJSON\('(.*?)'\);", html, re.S).group(1)
    riders = json.loads(raw)
    mine = [r for r in riders if r["pNumber"] == f"{DISTANCE_KM} km"]
    print(f"event page lists {len(mine)} riders on {DISTANCE_KM} km; "
          "their /pl/get-participants/gpx/<gpxId> downloads return empty "
          "tracks for this archived event — exporting none.")


if __name__ == "__main__":
    write_course_gpx(course_coords(ET.fromstring(fetch_kml())))
    try_rider_gpx()
