"""Download all GPS track data for a sledzkropki event and export GPX per runner.

Zimowy Szwung 2025 (100 km) ran on sledzkropki.pl, event id 1076, alias
"zimowy_szwung_100" (the platform aliases only carry the distance, the repo
directory carries the year). Unlike the 2026 editions this archive is served
from the v1 layout: manifest and snapshots live directly under
/events/zimowy_szwung_100/ (no /v2/ path), and snapshot track points use the
legacy field names lt/lg/t (unix seconds) instead of lat/lng/t_ms.
"""
import json
import re
import time
import urllib.request
import xml.sax.saxutils as sx
from pathlib import Path

BASE = "https://api.sledzkropki.pl"
API_ALIAS = "zimowy_szwung_100"
EVENT_ID = 1076
OUT = Path(__file__).resolve().parent
OUT.mkdir(parents=True, exist_ok=True)


def fetch_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode("utf-8-sig"))


manifest = fetch_json(f"{BASE}/events/{API_ALIAS}/manifest.json")
runners_meta = fetch_json(f"{BASE}/api/v1/events/{EVENT_ID}/runners")
meta = {r.get("user_id", r["id"]): r for r in runners_meta}

snap_files = [s["file"] for s in manifest["snapshots"]]
print(f"manifest: {len(snap_files)} snapshots, gap_from={manifest['gap_from_ms'] if 'gap_from_ms' in manifest else manifest['gap_from']}")


def norm_point(p):
    """Map a legacy (lt=lon, lg=lat, t seconds) or v2 (lat/lng/t_ms) point to v2 shape.

    The legacy payload's field names are counterintuitive: `lt` carries the
    longitude (~17) and `lg` the latitude (~52) for this event's location.
    """
    if "t_ms" in p:
        return p
    return {
        "uid": p["uid"],
        "t_ms": p["t"] * 1000 if p["t"] < 10_000_000_000 else p["t"],
        "lat": p["lg"],
        "lng": p["lt"],
        "alt_m": p.get("a"),
    }


# uid -> {t_ms: point}
points = {}
raw_dir = OUT / "_raw_json"
raw_dir.mkdir(exist_ok=True)

for i, f in enumerate(snap_files):
    url = f"{BASE}/events/{API_ALIAS}/{f}"
    try:
        d = fetch_json(url)
    except Exception as e:
        print(f"  ! {f}: {e}", flush=True)
        continue
    (raw_dir / f).write_text(json.dumps(d), encoding="utf-8")
    n = 0
    for p in d.get("tracks", []):
        p = norm_point(p)
        uid = p["uid"]
        t = p["t_ms"]
        pt = points.setdefault(uid, {})
        if t not in pt:
            pt[t] = p
            n += 1
    print(f"  {f}: {n} new points", flush=True)

# gap chunk: everything after the last snapshot
gap_from = manifest.get("gap_from_ms", manifest.get("gap_from", 0))
gap_from = gap_from // 1000 if gap_from > 10_000_000_000 else gap_from
total_gap = 0
while gap_from:
    d = fetch_json(f"{BASE}/api/v1/events/{EVENT_ID}/tracks/gap/{gap_from}?limit=50000")
    tr = d.get("tracks", [])
    for p in tr:
        p = norm_point(p)
        pt = points.setdefault(p["uid"], {})
        if p["t_ms"] not in pt:
            pt[p["t_ms"]] = p
    total_gap += len(tr)
    nxt = d.get("next_from")
    if not tr or (nxt is not None and nxt <= gap_from):
        break
    gap_from = nxt // 1000 if nxt > 10_000_000_000 else nxt
    if total_gap > 2_000_000:
        break
print(f"gap chunk: {total_gap} points")

# raw merged dump for later analysis
merged = {
    "event_alias": API_ALIAS,
    "event_id": EVENT_ID,
    "runners": runners_meta,
    "tracks": {str(u): [p for t, p in sorted(ps.items())] for u, ps in points.items()},
}
(OUT / "tracks-merged.json").write_text(json.dumps(merged), encoding="utf-8")


def esc(s):
    return sx.escape(str(s))


def gpx_for(uid):
    r = meta.get(uid, {})
    name = r.get("name", f"runner-{uid}")
    bib = r.get("number") or str(uid)
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<gpx version="1.1" creator="sledzgps-export" xmlns="http://www.topografix.com/GPX/1/1">',
        f"  <trk>",
        f"    <name>{esc(bib)} {esc(name)}</name>",
        f"    <trkseg>",
    ]
    for t, p in sorted(points[uid].items()):
        lat, lng = p["lat"], p["lng"]
        ts = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t / 1000))
        ele = p.get("alt_m")
        ele_s = f"<ele>{ele}</ele>" if ele is not None else ""
        lines.append(f"      <trkpt lat='{lat}' lon='{lng}'>{ele_s}<time>{ts}</time></trkpt>")
    lines.append("    </trkseg>")
    lines.append("  </trk>")
    lines.append("</gpx>")
    return bib, name, "\n".join(lines)


summary = []
for uid, ps in sorted(points.items()):
    if not ps:
        continue
    bib, name, gpx = gpx_for(uid)
    safe = re.sub(r"[^\w\s.-]", "", name, flags=re.UNICODE).strip().replace(" ", "_")
    fn = OUT / f"{bib}_{safe}.gpx"
    fn.write_text(gpx, encoding="utf-8")
    summary.append((bib, name, len(ps)))

for bib, name, n in summary:
    print(f"{bib} {name}: {n} points -> {bib}_{name}.gpx")
