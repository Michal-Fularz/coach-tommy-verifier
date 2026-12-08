"""Download all GPS track data for a sledzkropki event and export GPX per runner."""
import json
import re
import sys
import time
import urllib.request
import xml.sax.saxutils as sx
from pathlib import Path

BASE = "https://api.sledzkropki.pl"
ALIAS = "zimowy_szwung_2026_100"
OUT = Path(__file__).resolve().parent
OUT.mkdir(parents=True, exist_ok=True)


def fetch_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode())


manifest = fetch_json(f"{BASE}/events/{ALIAS}/v2/manifest.json")
runners_meta = fetch_json(f"{BASE}/api/v1/events/{manifest['event_id']}/runners")
meta = {r.get("user_id", r["id"]): r for r in runners_meta}

snap_files = [s["file"] for s in manifest["snapshots"]]
print(f"manifest: {len(snap_files)} snapshots, gap_from_ms={manifest['gap_from_ms']}")

# uid -> {t_ms: point}
points = {}
raw_dir = OUT / "_raw_json"
raw_dir.mkdir(exist_ok=True)

for i, f in enumerate(snap_files):
    url = f"{BASE}/events/{ALIAS}/v2/{f}"
    try:
        d = fetch_json(url)
    except Exception as e:
        print(f"  ! {f}: {e}", flush=True)
        continue
    (raw_dir / f).write_text(json.dumps(d), encoding="utf-8")
    n = 0
    for p in d.get("tracks", []):
        uid = p["uid"]
        t = p["t_ms"]
        pt = points.setdefault(uid, {})
        if t not in pt:
            pt[t] = p
            n += 1
    print(f"  {f}: {n} new points", flush=True)

# gap chunk: everything after the last snapshot
gap_from = manifest["gap_from_ms"] // 1000
total_gap = 0
while True:
    d = fetch_json(f"{BASE}/api/v1/events/{manifest['event_id']}/tracks/gap/{gap_from}?limit=50000")
    tr = d.get("tracks", [])
    for p in tr:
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
    "event_alias": ALIAS,
    "event_id": manifest["event_id"],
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
    start = r.get("start_ms")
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
        spd = p.get("speed_kmh")
        ext = ""
        if spd is not None:
            ext = (
                "<extensions><speed_kmh>%s</speed_kmh></extensions>" % spd
            )
        lines.append(f"      <trkpt lat='{lat}' lon='{lng}'>{ele_s}<time>{ts}</time>{ext}</trkpt>")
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
