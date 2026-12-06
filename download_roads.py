#!/usr/bin/env python3
"""Download OSM road geometry for an event area via Overpass API.

Writes roads.js next to this script: window.VERIFIER_ROADS = { event: [...ways] },
keyed by event directory name; running it for another event merges into the
existing file. A legacy flat-array roads.js is attributed to the event whose
course bbox contains it. Each way is {"pts": [[lat,lng], ...], "t": highway}.
Used by the verifier to tell real shortcuts (ridden along an actual road)
from GPS-approximation artifacts (chord over terrain with no road).

Usage: python3 download_roads.py <event_dir>
"""
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
OVERPASS = "https://overpass-api.de/api/interpreter"
OVERPASS_MIRRORS = (
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
)
MARGIN = 0.02  # deg ~2 km beyond course bbox
HIGHWAYS = (
    "motorway|trunk|primary|secondary|tertiary|unclassified|residential|"
    "living_street|service|track|path|cycleway|footway|pedestrian|road"
)


def course_bbox(event_dir):
    """bbox from any course*.gpx in the event dir (falls back to all gpx)."""
    from xml.etree import ElementTree as ET
    NS = {"g": "http://www.topografix.com/GPX/1/1"}
    gpxs = sorted(Path(event_dir).glob("*.gpx"))
    course = next((g for g in gpxs if g.name.startswith("course")), gpxs[0])
    root = ET.parse(course).getroot()
    lats, lngs = [], []
    for p in root.findall(".//g:trkpt", NS):
        lats.append(float(p.get("lat")))
        lngs.append(float(p.get("lon")))
    return min(lats) - MARGIN, min(lngs) - MARGIN, max(lats) + MARGIN, max(lngs) + MARGIN


def fetch(bbox):
    q = f"""
[out:json][timeout:180];
way["highway"~"^({HIGHWAYS})$"]({bbox[0]},{bbox[1]},{bbox[2]},{bbox[3]});
out geom;
"""
    data = urllib.parse.urlencode({"data": q}).encode()
    for i, url in enumerate((OVERPASS, *OVERPASS_MIRRORS) * 2):
        try:
            req = urllib.request.Request(
                url, data=data,
                headers={"User-Agent": "coach-tommy-verifier/1.0 (local tooling)"})
            with urllib.request.urlopen(req, timeout=240) as r:
                return json.load(r)
        except Exception as e:
            print(f"  attempt {i+1} failed ({url}): {e}; retrying in 15 s")
            time.sleep(15)
    raise SystemExit("Overpass unreachable")


def load_existing(out):
    """Parse the current roads.js. Returns (dict, legacy_array_or_None)."""
    if not out.exists():
        return {}, None
    text = out.read_text(encoding="utf-8")
    m = re.search(r"window\.VERIFIER_ROADS\s*=\s*(.*?);\s*$", text, re.S)
    if not m:
        return {}, None
    data = json.loads(m.group(1))
    if isinstance(data, dict):
        return data, None
    return {}, data


def legacy_owner(ways):
    """Attribute a legacy flat-array roads.js to the event whose course bbox
    contains the ways' bbox (the file predates multi-event support)."""
    events = (HERE / "data" / "events").iterdir() if (HERE / "data" / "events").is_dir() else []
    wb = [
        min(p[0] for w in ways for p in w["pts"]),
        min(p[1] for w in ways for p in w["pts"]),
        max(p[0] for w in ways for p in w["pts"]),
        max(p[1] for w in ways for p in w["pts"]),
    ]
    for d in sorted(events):
        if not d.is_dir():
            continue
        for g in sorted(d.glob("*.gpx")):
            if not g.name.startswith("course"):
                continue
            from xml.etree import ElementTree as ET
            NS = {"g": "http://www.topografix.com/GPX/1/1"}
            root = ET.parse(g).getroot()
            lats = [float(p.get("lat")) for p in root.findall(".//g:trkpt", NS)]
            lngs = [float(p.get("lon")) for p in root.findall(".//g:trkpt", NS)]
            if (lats and wb[0] <= min(lats) and max(lats) <= wb[2]
                    and wb[1] <= min(lngs) and max(lngs) <= wb[3]):
                return d.name
    return None


def main():
    event_dir = sys.argv[1] if len(sys.argv) > 1 else str(
        HERE.parent / "events" / "zimowy_szwung_2026_50")
    event_name = Path(event_dir).name
    bbox = course_bbox(event_dir)
    print(f"bbox: {bbox}")
    js = fetch(bbox)
    ways = []
    for el in js.get("elements", []):
        geom = el.get("geometry") or []
        pts = [[round(p["lat"], 5), round(p["lon"], 5)]
               for p in geom if p.get("lat") is not None]
        if len(pts) >= 2:
            ways.append({
                "pts": pts,
                "t": el.get("tags", {}).get("highway", "?"),
            })
    merged, legacy = load_existing(HERE / "roads.js")
    if legacy is not None:
        owner = legacy_owner(legacy)
        print(f"migrated legacy flat roads.js -> {owner or 'discarded'} ({len(legacy)} ways)")
        if owner and owner not in merged:
            merged[owner] = legacy
    merged[event_name] = ways
    out = HERE / "roads.js"
    out.write_text(
        "// generated by download_roads.py - do not edit\n"
        "window.VERIFIER_ROADS = " + json.dumps(merged, separators=(",", ":")) + ";\n",
        encoding="utf-8")
    print(f"wrote {out} ({out.stat().st_size / 1e6:.1f} MB), "
          f"{len(ways)} ways for {event_name}, {sum(len(v) for v in merged.values())} total")


if __name__ == "__main__":
    main()
