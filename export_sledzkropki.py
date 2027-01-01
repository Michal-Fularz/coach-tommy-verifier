#!/usr/bin/env python3
"""Download GPS track data (and course GPX when available) from sledzkropki.pl.

Parameterized replacement for per-event copy-pasted export_tracks.py scripts.
Auto-detects the v2 layout (/events/<alias>/v2/manifest.json, lat/lng/t_ms) vs
the v1 legacy layout (/events/<alias>/manifest.json, lt=lon/lg=lat/t seconds).
See docs/tracking-apis.md for full provider details.

Usage:
    python3 export_sledzkropki.py --alias <alias> --out data/events/<event>
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import xml.sax.saxutils as sx
from pathlib import Path

API_BASE = "https://api.sledzkropki.pl"
WEB_BASE = "https://sledzkropki.pl"
USER_AGENT = "Mozilla/5.0"
GAP_LIMIT = 50000
MAX_GAP_POINTS = 2_000_000
MS_THRESHOLD = 10_000_000_000


def fetch_bytes(url: str, timeout: int = 60) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def fetch_json(url: str, timeout: int = 60):
    return json.loads(fetch_bytes(url, timeout=timeout).decode("utf-8-sig"))


def parse_event_page(html: str) -> dict:
    """Extract event_id, alias, date_start, and course route from event HTML."""
    result = {"event_id": None, "alias": None, "date_start": None, "route": None}
    match = re.search(r"\bvar\s+sportEvent\s*=\s*", html)
    if match:
        try:
            obj, _ = json.JSONDecoder().raw_decode(html, match.end())
        except json.JSONDecodeError:
            obj = None
        if isinstance(obj, dict):
            raw_id = obj.get("id")
            if raw_id is not None and str(raw_id).strip().isdigit():
                result["event_id"] = int(str(raw_id).strip())
            if isinstance(obj.get("alias"), str) and obj["alias"].strip():
                result["alias"] = obj["alias"].strip()
            if isinstance(obj.get("date_start"), str) and obj["date_start"].strip():
                result["date_start"] = obj["date_start"].strip()
            if isinstance(obj.get("route"), str) and obj["route"].strip():
                result["route"] = obj["route"].strip()

    if not result["route"]:
        route_match = re.search(r"""getRoute\(\s*(['"])([^'"]+)\1""", html)
        if route_match and route_match.group(2).strip():
            result["route"] = route_match.group(2).strip()

    return result


def fetch_manifest(alias: str, mode: str = "auto", fetch_json_fn=fetch_json) -> tuple[str, dict]:
    """Fetch sledzkropki manifest, auto-detecting v2 vs v1 legacy layout."""
    if mode not in ("auto", "v1", "v2"):
        raise ValueError(f"Unsupported mode: {mode!r}")

    quoted_alias = urllib.parse.quote(alias, safe="")
    v2_url = f"{API_BASE}/events/{quoted_alias}/v2/manifest.json"
    v1_url = f"{API_BASE}/events/{quoted_alias}/manifest.json"

    def _validate(data, url):
        if not isinstance(data, dict) or not isinstance(data.get("snapshots"), list):
            raise ValueError(f"Invalid manifest payload from {url}")
        return data

    if mode == "v2":
        return "v2", _validate(fetch_json_fn(v2_url), v2_url)
    if mode == "v1":
        return "v1", _validate(fetch_json_fn(v1_url), v1_url)

    # mode == "auto": probe v2 first, fall back to v1 legacy
    v2_err = None
    try:
        return "v2", _validate(fetch_json_fn(v2_url), v2_url)
    except (urllib.error.URLError, ValueError, OSError) as exc:
        v2_err = exc

    try:
        return "v1", _validate(fetch_json_fn(v1_url), v1_url)
    except (urllib.error.URLError, ValueError, OSError) as v1_err:
        raise RuntimeError(
            f"Could not fetch manifest for alias {alias!r}: "
            f"v2 ({v2_url}) failed with {v2_err}; "
            f"v1 ({v1_url}) failed with {v1_err}"
        ) from v1_err


def _to_ms(ts) -> int:
    val = float(ts)
    return int(round(val * 1000)) if val < MS_THRESHOLD else int(round(val))


def _to_sec(ts) -> int:
    val = float(ts)
    return int(val // 1000) if val > MS_THRESHOLD else int(val)


def norm_point(p: dict) -> dict:
    """Normalize a v2 (lat/lng/t_ms) or v1 legacy (lt=lon, lg=lat, t seconds) point.

    CRITICAL: In v1 legacy payloads, `lt` carries longitude (~17 in Poland) and
    `lg` carries latitude (~52). Mapping lt->lat relocates riders ~5,000 km.
    """
    uid = p["uid"]
    t_raw = p["t_ms"] if "t_ms" in p else p["t"]
    t_ms = _to_ms(t_raw)

    if "lat" in p and "lng" in p:
        lat = p["lat"]
        lng = p["lng"]
        alt_m = p.get("alt_m", p.get("a"))
    elif "lt" in p and "lg" in p:
        lat = p["lg"]
        lng = p["lt"]
        alt_m = p.get("a", p.get("alt_m"))
    else:
        raise ValueError(f"Unrecognized track point fields: {sorted(p.keys())}")

    out = {
        "uid": uid,
        "t_ms": t_ms,
        "lat": lat,
        "lng": lng,
        "alt_m": alt_m,
    }
    if p.get("speed_kmh") is not None:
        out["speed_kmh"] = p["speed_kmh"]
    return out


def sanitize_name(name: str, fallback: str) -> str:
    safe = re.sub(r"[^\w\s.-]", "", str(name), flags=re.UNICODE).strip()
    safe = re.sub(r"\s+", "_", safe).strip(".")
    return safe or fallback


def rider_filename(bib, name: str, uid) -> str:
    raw_bib = str(bib).strip() if bib is not None and str(bib).strip() else str(uid)
    safe_bib = re.sub(r"[^\w.-]", "", raw_bib).strip(".") or str(uid)
    safe_name = sanitize_name(name, fallback=f"runner-{uid}")
    return f"{safe_bib}_{safe_name}.gpx"


def _esc(val) -> str:
    return sx.escape(str(val))


def build_gpx(bib, name: str, points_by_t: dict) -> str:
    """Render a rider's points (dict of t_ms -> normalized point) as GPX 1.1."""
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<gpx version="1.1" creator="sledzgps-export" xmlns="http://www.topografix.com/GPX/1/1">',
        "  <trk>",
        f"    <name>{_esc(bib)} {_esc(name)}</name>",
        "    <trkseg>",
    ]
    for t_ms, p in sorted(points_by_t.items()):
        lat, lng = _esc(p["lat"]), _esc(p["lng"])
        ts = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t_ms / 1000))
        ele = p.get("alt_m")
        ele_s = f"<ele>{_esc(ele)}</ele>" if ele is not None else ""
        spd = p.get("speed_kmh")
        ext = (
            f"<extensions><speed_kmh>{_esc(spd)}</speed_kmh></extensions>"
            if spd is not None
            else ""
        )
        lines.append(
            f"      <trkpt lat='{lat}' lon='{lng}'>{ele_s}<time>{ts}</time>{ext}</trkpt>"
        )
    lines.append("    </trkseg>")
    lines.append("  </trk>")
    lines.append("</gpx>")
    return "\n".join(lines)


def _course_url(route: str) -> str:
    if route.startswith("http://") or route.startswith("https://"):
        parts = urllib.parse.urlsplit(route)
        return urllib.parse.urlunsplit((
            parts.scheme,
            parts.netloc,
            urllib.parse.quote(parts.path, safe="/%"),
            parts.query,
            parts.fragment,
        ))
    if route.startswith("/"):
        return f"{WEB_BASE}{urllib.parse.quote(route, safe='/')}"
    return f"{WEB_BASE}/files/gpx/{urllib.parse.quote(route, safe='/')}"


def download_course_gpx(
    route: str,
    out_dir: Path,
    overwrite: bool = False,
    fetch_bytes_fn=fetch_bytes,
) -> Path | None:
    """Download course GPX to out_dir/course_route.gpx, handling NFD 403 quirk."""
    dest = out_dir / "course_route.gpx"
    if dest.exists() and not overwrite:
        print(f"course: keeping existing {dest.name}", flush=True)
        return dest

    candidates = [route]
    nfd = unicodedata.normalize("NFD", route)
    if nfd != route:
        candidates.append(nfd)

    last_err = None
    for cand in candidates:
        url = _course_url(cand)
        try:
            raw = fetch_bytes_fn(url)
            if b"<gpx" not in raw[:2048].lower():
                raise ValueError(f"Response from {url} does not look like GPX")
            dest.write_bytes(raw)
            print(f"course: wrote {dest.name} ({len(raw)} bytes)", flush=True)
            return dest
        except (urllib.error.URLError, ValueError, OSError) as exc:
            last_err = exc
    print(f"course: ! failed to download {route!r}: {last_err}", flush=True)
    return None


def _build_runner_lookup(runners_meta: list[dict]) -> tuple[dict, dict]:
    by_user_id = {}
    by_id = {}
    for r in runners_meta:
        if r.get("user_id") is not None:
            by_user_id[r["user_id"]] = r
        if r.get("id") is not None:
            by_id[r["id"]] = r
    return by_user_id, by_id


def export_event(
    alias: str,
    out_dir: Path,
    event_id: int | None = None,
    mode: str = "auto",
    sleep: float = 0.0,
    overwrite: bool = False,
    fetch_json_fn=fetch_json,
    fetch_bytes_fn=fetch_bytes,
    sleep_fn=time.sleep,
) -> dict:
    """Export one sledzkropki event into out_dir."""
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    def _pause():
        if sleep > 0:
            sleep_fn(sleep)

    layout, manifest = fetch_manifest(alias, mode=mode, fetch_json_fn=fetch_json_fn)
    resolved_event_id = event_id
    if resolved_event_id is None and manifest.get("event_id") is not None:
        resolved_event_id = int(manifest["event_id"])

    quoted_alias = urllib.parse.quote(alias, safe="")
    course_path = out_dir / "course_route.gpx"
    need_course = overwrite or not course_path.exists()
    page_info = {"event_id": None, "route": None}
    if resolved_event_id is None or need_course:
        page_url = f"{WEB_BASE}/events/view/{quoted_alias}"
        try:
            html = fetch_bytes_fn(page_url).decode("utf-8-sig", errors="replace")
            page_info = parse_event_page(html)
        except (urllib.error.URLError, OSError) as exc:
            print(f"event page: ! could not fetch {page_url}: {exc}", flush=True)
        if resolved_event_id is None and page_info.get("event_id") is not None:
            resolved_event_id = page_info["event_id"]

    downloaded_course = None
    if page_info.get("route"):
        _pause()
        downloaded_course = download_course_gpx(
            page_info["route"],
            out_dir,
            overwrite=overwrite,
            fetch_bytes_fn=fetch_bytes_fn,
        )

    runners_meta = []
    if resolved_event_id is not None:
        _pause()
        try:
            runners_meta = fetch_json_fn(f"{API_BASE}/api/v1/events/{resolved_event_id}/runners")
        except (urllib.error.URLError, ValueError, OSError) as exc:
            print(f"runners: ! failed to fetch metadata for event_id={resolved_event_id}: {exc}", flush=True)
    else:
        print("runners: ! event_id unknown; skipping runners metadata and gap chunk", flush=True)

    meta_by_uid, meta_by_id = _build_runner_lookup(runners_meta)

    snap_files = [s["file"] for s in manifest.get("snapshots", []) if isinstance(s, dict) and s.get("file")]
    gap_raw = manifest.get("gap_from_ms", manifest.get("gap_from", 0))
    print(
        f"manifest ({layout}): alias={alias}, event_id={resolved_event_id}, "
        f"{len(snap_files)} snapshots, gap_from={gap_raw}",
        flush=True,
    )

    points: dict = {}
    raw_dir = out_dir / "_raw_json"
    raw_dir.mkdir(exist_ok=True)
    snap_prefix = f"{API_BASE}/events/{quoted_alias}/v2" if layout == "v2" else f"{API_BASE}/events/{quoted_alias}"

    for snap_name in snap_files:
        safe_snap = Path(urllib.parse.urlsplit(snap_name).path).name
        if not safe_snap:
            continue
        raw_path = raw_dir / safe_snap
        if raw_path.exists() and not overwrite:
            d = json.loads(raw_path.read_text(encoding="utf-8"))
        else:
            _pause()
            url = f"{snap_prefix}/{snap_name}"
            try:
                d = fetch_json_fn(url)
            except (urllib.error.URLError, ValueError, OSError) as exc:
                print(f"  ! {snap_name}: {exc}", flush=True)
                continue
            raw_path.write_text(json.dumps(d), encoding="utf-8")

        added = 0
        for raw_p in d.get("tracks", []):
            p = norm_point(raw_p)
            pt = points.setdefault(p["uid"], {})
            if p["t_ms"] not in pt:
                pt[p["t_ms"]] = p
                added += 1
        print(f"  {snap_name}: {added} new points", flush=True)

    # Gap chunk: everything after the last snapshot
    gap_from = _to_sec(gap_raw) if gap_raw else 0
    total_gap = 0
    while gap_from and resolved_event_id is not None:
        _pause()
        gap_url = f"{API_BASE}/api/v1/events/{resolved_event_id}/tracks/gap/{gap_from}?limit={GAP_LIMIT}"
        try:
            d = fetch_json_fn(gap_url)
        except (urllib.error.URLError, ValueError, OSError) as exc:
            print(f"gap chunk: ! failed at {gap_from}: {exc}", flush=True)
            break
        tr = d.get("tracks", [])
        for raw_p in tr:
            p = norm_point(raw_p)
            pt = points.setdefault(p["uid"], {})
            if p["t_ms"] not in pt:
                pt[p["t_ms"]] = p
        total_gap += len(tr)
        nxt = d.get("next_from")
        nxt_s = _to_sec(nxt) if nxt is not None else None
        if not tr or nxt_s is None or nxt_s <= gap_from:
            break
        gap_from = nxt_s
        if total_gap > MAX_GAP_POINTS:
            break
    print(f"gap chunk: {total_gap} points", flush=True)

    merged_path = out_dir / "tracks-merged.json"
    if overwrite or not merged_path.exists():
        merged = {
            "event_alias": alias,
            "event_id": resolved_event_id,
            "layout": layout,
            "runners": runners_meta,
            "tracks": {str(u): [p for _, p in sorted(ps.items())] for u, ps in points.items()},
        }
        merged_path.write_text(json.dumps(merged), encoding="utf-8")

    written = []
    skipped = []
    for uid, ps in sorted(points.items()):
        if not ps:
            continue
        r = meta_by_uid.get(uid) or meta_by_id.get(uid) or {}
        name = r.get("name") or f"runner-{uid}"
        bib = r.get("number") or str(uid)
        fn = out_dir / rider_filename(bib, name, uid)
        if fn.exists() and not overwrite:
            skipped.append(fn.name)
            continue
        fn.write_text(build_gpx(bib, name, ps), encoding="utf-8")
        written.append((bib, name, len(ps), fn.name))

    for bib, name, count, fname in written:
        print(f"{bib} {name}: {count} points -> {fname}")
    if skipped:
        print(f"skipped {len(skipped)} existing GPX file(s) (pass --overwrite to replace)")

    return {
        "alias": alias,
        "event_id": resolved_event_id,
        "layout": layout,
        "course_path": downloaded_course or (course_path if course_path.exists() else None),
        "written": written,
        "skipped": skipped,
    }


def _non_negative_float(value: str) -> float:
    parsed = float(value)
    if parsed < 0:
        raise argparse.ArgumentTypeError("--sleep must be >= 0")
    return parsed


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Download participant tracks (and course GPX) from sledzkropki.pl."
    )
    parser.add_argument(
        "--alias",
        required=True,
        help="sledzkropki.pl event alias (e.g. zimowy_szwung_2026_50)",
    )
    parser.add_argument(
        "--out",
        required=True,
        type=Path,
        help="output event directory (e.g. data/events/zimowy_szwung_2026_50)",
    )
    parser.add_argument(
        "--event-id",
        type=int,
        default=None,
        help="numeric sledzkropki event id (auto-detected if omitted)",
    )
    parser.add_argument(
        "--mode",
        choices=("auto", "v1", "v2"),
        default="auto",
        help="sledzkropki API layout (default: auto)",
    )
    parser.add_argument(
        "--sleep",
        type=_non_negative_float,
        default=0.0,
        help="seconds to sleep between HTTP requests (default: 0)",
    )
    parser.add_argument(
        "--overwrite",
        action="store_true",
        help="re-download cached snapshots/course and overwrite existing GPX files",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        export_event(
            alias=args.alias,
            out_dir=args.out,
            event_id=args.event_id,
            mode=args.mode,
            sleep=args.sleep,
            overwrite=args.overwrite,
        )
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
