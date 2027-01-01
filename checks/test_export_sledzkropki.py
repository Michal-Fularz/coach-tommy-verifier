"""Unit tests for export_sledzkropki.py (mocked HTTP, zero live network calls)."""
import contextlib
import io
import json
import tempfile
import unicodedata
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

import build_data
import export_sledzkropki as exp


def _http_error(url, code):
    return urllib.error.HTTPError(url, code, f"HTTP {code}", hdrs=None, fp=io.BytesIO(b""))


class ParseArgsTest(unittest.TestCase):
    def test_required_and_defaults(self):
        args = exp.parse_args(["--alias", "zimowy_szwung_2026_50", "--out", "data/events/zs50"])
        self.assertEqual(args.alias, "zimowy_szwung_2026_50")
        self.assertEqual(args.out, Path("data/events/zs50"))
        self.assertIsNone(args.event_id)
        self.assertEqual(args.mode, "auto")
        self.assertEqual(args.sleep, 0.0)
        self.assertFalse(args.overwrite)

    def test_all_optional_flags(self):
        args = exp.parse_args([
            "--alias", "brevet_niepodleglosci_2026_108",
            "--out", "/tmp/out",
            "--event-id", "1307",
            "--mode", "v1",
            "--sleep", "0.25",
            "--overwrite",
        ])
        self.assertEqual(args.event_id, 1307)
        self.assertEqual(args.mode, "v1")
        self.assertAlmostEqual(args.sleep, 0.25)
        self.assertTrue(args.overwrite)

    def test_invalid_mode_rejected(self):
        with contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit):
                exp.parse_args(["--alias", "a", "--out", "b", "--mode", "v3"])

    def test_negative_sleep_rejected(self):
        with contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit):
                exp.parse_args(["--alias", "a", "--out", "b", "--sleep", "-1"])

    def test_main_returns_nonzero_on_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.object(exp, "export_event", side_effect=RuntimeError("boom")):
                with contextlib.redirect_stderr(io.StringIO()):
                    rc = exp.main(["--alias", "bad", "--out", tmp])
        self.assertEqual(rc, 1)


class NormPointTest(unittest.TestCase):
    def test_v2_point_preserved(self):
        raw = {
            "uid": 10,
            "t_ms": 1767258000000,
            "lat": 52.4064,
            "lng": 16.9252,
            "alt_m": 85.5,
            "speed_kmh": 24.3,
        }
        pt = exp.norm_point(raw)
        self.assertEqual(pt["uid"], 10)
        self.assertEqual(pt["t_ms"], 1767258000000)
        self.assertAlmostEqual(pt["lat"], 52.4064)
        self.assertAlmostEqual(pt["lng"], 16.9252)
        self.assertAlmostEqual(pt["alt_m"], 85.5)
        self.assertAlmostEqual(pt["speed_kmh"], 24.3)

    def test_v1_legacy_lt_lg_t_mapping(self):
        # CRITICAL: in sledzkropki v1 legacy payloads, lt=longitude (~17) and lg=latitude (~52).
        raw = {
            "uid": 42,
            "lt": 16.9252,
            "lg": 52.4064,
            "t": 1767258000,
            "a": 92,
        }
        pt = exp.norm_point(raw)
        self.assertEqual(pt["uid"], 42)
        self.assertEqual(pt["t_ms"], 1767258000000)
        self.assertAlmostEqual(pt["lat"], 52.4064)
        self.assertAlmostEqual(pt["lng"], 16.9252)
        self.assertEqual(pt["alt_m"], 92)

    def test_v1_legacy_millisecond_timestamp_not_double_scaled(self):
        raw = {"uid": 7, "lt": 17.0, "lg": 52.1, "t": 1767258000123}
        pt = exp.norm_point(raw)
        self.assertEqual(pt["t_ms"], 1767258000123)
        self.assertIsNone(pt["alt_m"])

    def test_float_timestamp_and_unknown_shape_error(self):
        pt = exp.norm_point({"uid": 3, "lt": 16.9, "lg": 52.4, "t": "1767258000.5"})
        self.assertEqual(pt["t_ms"], 1767258000500)
        with self.assertRaises(ValueError):
            exp.norm_point({"uid": 3, "t": 1767258000, "x": 1, "y": 2})


class ParseEventPageTest(unittest.TestCase):
    def test_extracts_sport_event_fields(self):
        html = """
        <html><body><script>
        var sportEvent = {"id": 1307, "alias": "brevet_niepodleglosci_2026_108",
                          "date_start": "2026-11-11 08:00:00",
                          "route": "brevet_108.gpx"};
        </script></body></html>
        """
        info = exp.parse_event_page(html)
        self.assertEqual(info["event_id"], 1307)
        self.assertEqual(info["alias"], "brevet_niepodleglosci_2026_108")
        self.assertEqual(info["route"], "brevet_108.gpx")

    def test_fallback_get_route_call(self):
        html = """
        <script>
        var sportEvent = {"id": "1198", "alias": "poznanska_korba_2026"};
        getRoute("Poznanska_Korba_2026.gpx");
        </script>
        """
        info = exp.parse_event_page(html)
        self.assertEqual(info["event_id"], 1198)
        self.assertEqual(info["route"], "Poznanska_Korba_2026.gpx")

    def test_missing_sport_event_returns_empty(self):
        info = exp.parse_event_page("<html><body>no metadata</body></html>")
        self.assertIsNone(info["event_id"])
        self.assertIsNone(info["route"])


class FilenameAndGpxTest(unittest.TestCase):
    def test_sanitize_preserves_unicode_and_replaces_spaces(self):
        self.assertEqual(
            exp.rider_filename("100", "Urszula Jamróz", uid=1),
            "100_Urszula_Jamróz.gpx",
        )

    def test_sanitize_strips_unsafe_characters_and_collapses_spaces(self):
        self.assertEqual(
            exp.rider_filename("42", 'Jan / "Kowalski"   Jr.', uid=2),
            "42_Jan_Kowalski_Jr.gpx",
        )

    def test_sanitize_falls_back_when_name_empty_after_stripping(self):
        self.assertEqual(
            exp.rider_filename("", "///...", uid=99),
            "99_runner-99.gpx",
        )

    def test_build_gpx_and_parse_with_build_data(self):
        pts = {
            1767258060000: {
                "uid": 1, "t_ms": 1767258060000,
                "lat": 52.4100, "lng": 16.9300, "alt_m": 88.2, "speed_kmh": 25.0,
            },
            1767258000000: {
                "uid": 1, "t_ms": 1767258000000,
                "lat": 52.4064, "lng": 16.9252, "alt_m": None,
            },
        }
        gpx = exp.build_gpx(bib="7", name="Jan & <Anna>", points_by_t=pts)
        self.assertIn("<name>7 Jan &amp; &lt;Anna&gt;</name>", gpx)
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "7_Jan_Anna.gpx"
            p.write_text(gpx, encoding="utf-8")
            parsed, waypoints = build_data.parse_gpx(p)
        self.assertEqual(waypoints, [])
        self.assertEqual(len(parsed), 2)
        # Sorted chronologically
        self.assertEqual(parsed[0], [52.4064, 16.9252, None, 1767258000, None])
        self.assertEqual(parsed[1], [52.41, 16.93, 88.2, 1767258060, 25.0])


class FetchManifestTest(unittest.TestCase):
    def test_auto_prefers_v2(self):
        calls = []

        def fake_json(url):
            calls.append(url)
            if "/v2/manifest.json" in url:
                return {"event_id": 2001, "snapshots": [{"file": "s1.json"}], "gap_from_ms": 1767258000000}
            raise AssertionError(f"Unexpected URL: {url}")

        layout, manifest = exp.fetch_manifest("ev_2026", mode="auto", fetch_json_fn=fake_json)
        self.assertEqual(layout, "v2")
        self.assertEqual(manifest["event_id"], 2001)
        self.assertEqual(len(calls), 1)

    def test_auto_falls_back_to_v1_on_404(self):
        calls = []

        def fake_json(url):
            calls.append(url)
            if "/v2/manifest.json" in url:
                raise _http_error(url, 404)
            return {"snapshots": [{"file": "s1.json"}], "gap_from": 1767258000}

        layout, manifest = exp.fetch_manifest("ev_2025", mode="auto", fetch_json_fn=fake_json)
        self.assertEqual(layout, "v1")
        self.assertEqual(manifest["gap_from"], 1767258000)
        self.assertEqual(len(calls), 2)

    def test_explicit_v1_skips_v2(self):
        calls = []

        def fake_json(url):
            calls.append(url)
            return {"snapshots": [], "gap_from": 0}

        layout, _ = exp.fetch_manifest("ev_2025", mode="v1", fetch_json_fn=fake_json)
        self.assertEqual(layout, "v1")
        self.assertEqual(calls, ["https://api.sledzkropki.pl/events/ev_2025/manifest.json"])

    def test_explicit_v2_does_not_fallback(self):
        def fake_json(url):
            raise _http_error(url, 404)

        with self.assertRaises(urllib.error.HTTPError):
            exp.fetch_manifest("ev_2025", mode="v2", fetch_json_fn=fake_json)


class ExportEventEndToEndTest(unittest.TestCase):
    SAMPLE_COURSE = (
        b'<?xml version="1.0" encoding="UTF-8"?>'
        b'<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">'
        b'<trk><name>Course</name><trkseg>'
        b'<trkpt lat="52.4064" lon="16.9252"><time>2026-01-01T08:00:00Z</time></trkpt>'
        b'<trkpt lat="52.4100" lon="16.9300"><time>2026-01-01T08:05:00Z</time></trkpt>'
        b'</trkseg></trk></gpx>'
    )

    def test_v2_export_with_gap_pagination_and_course(self):
        alias = "zimowy_szwung_2026_50"
        routes = {
            f"{exp.API_BASE}/events/{alias}/v2/manifest.json": {
                "event_id": 1500,
                "snapshots": [{"file": "snap_001.json"}],
                "gap_from_ms": 1767258060000,
            },
            f"{exp.API_BASE}/api/v1/events/1500/runners": [
                {"id": 9001, "user_id": 101, "name": "Anna Nowak", "number": "12"},
            ],
            f"{exp.API_BASE}/events/{alias}/v2/snap_001.json": {
                "tracks": [
                    {"uid": 101, "t_ms": 1767258000000, "lat": 52.4064, "lng": 16.9252, "alt_m": 80, "speed_kmh": 20.0},
                ],
            },
            f"{exp.API_BASE}/api/v1/events/1500/tracks/gap/1767258060?limit=50000": {
                "tracks": [
                    {"uid": 101, "t_ms": 1767258120000, "lat": 52.4100, "lng": 16.9300, "alt_m": 82, "speed_kmh": 22.0},
                ],
                # next_from in ms equal to current gap_from -> must terminate cleanly!
                "next_from": 1767258060000,
            },
        }
        web_bytes = {
            f"{exp.WEB_BASE}/events/view/{alias}": (
                b'<script>var sportEvent = {"id": 1500, "alias": "zimowy_szwung_2026_50", '
                b'"route": "zs_50.gpx"};</script>'
            ),
            f"{exp.WEB_BASE}/files/gpx/zs_50.gpx": self.SAMPLE_COURSE,
        }

        def fake_json(url):
            if url in routes:
                return routes[url]
            raise _http_error(url, 404)

        def fake_bytes(url):
            if url in web_bytes:
                return web_bytes[url]
            raise _http_error(url, 404)

        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / alias
            result = exp.export_event(
                alias=alias,
                out_dir=out,
                mode="auto",
                fetch_json_fn=fake_json,
                fetch_bytes_fn=fake_bytes,
                sleep_fn=lambda _: None,
            )
            self.assertEqual(result["layout"], "v2")
            self.assertEqual(result["event_id"], 1500)
            self.assertTrue((out / "course_route.gpx").exists())
            rider_gpx = out / "12_Anna_Nowak.gpx"
            self.assertTrue(rider_gpx.exists())
            self.assertTrue((out / "tracks-merged.json").exists())

            # Verify output directory is directly consumable by build_data.py
            bundled = build_data.bundle_event(out)
            self.assertIsNotNone(bundled)
            self.assertEqual(len(bundled["riders"]), 1)
            self.assertEqual(bundled["riders"][0]["bib"], "12")
            self.assertEqual(bundled["riders"][0]["name"], "Anna Nowak")
            self.assertEqual(len(bundled["riders"][0]["points"]), 2)

    def test_v1_legacy_auto_detect_event_id_nfd_course_and_lt_lg_fix(self):
        alias = "poznanska_korba_2026"
        nfc_route = "Poznańska_Korba_2026.gpx"
        nfd_route = unicodedata.normalize("NFD", nfc_route)
        nfd_url = f"{exp.WEB_BASE}/files/gpx/{exp.urllib.parse.quote(nfd_route, safe='/')}"
        nfc_url = f"{exp.WEB_BASE}/files/gpx/{exp.urllib.parse.quote(nfc_route, safe='/')}"

        routes = {
            f"{exp.API_BASE}/events/{alias}/manifest.json": {
                "snapshots": [{"file": "snap_001.json"}],
                "gap_from": 1767259000,
            },
            f"{exp.API_BASE}/api/v1/events/1198/runners": [
                {"id": 500, "user_id": 77, "name": "Michał Kowal", "number": "5"},
            ],
            f"{exp.API_BASE}/events/{alias}/snap_001.json": {
                "tracks": [
                    {"uid": 77, "lt": 16.9252, "lg": 52.4064, "t": 1767258000, "a": 85},
                ],
            },
            f"{exp.API_BASE}/api/v1/events/1198/tracks/gap/1767259000?limit=50000": {
                "tracks": [],
            },
        }
        page_html = (
            f'<script>var sportEvent = {{"id": 1198, "alias": "{alias}", '
            f'"route": "{nfc_route}"}};</script>'
        ).encode("utf-8")

        def fake_json(url):
            if url in routes:
                return routes[url]
            raise _http_error(url, 404)

        def fake_bytes(url):
            if url == f"{exp.WEB_BASE}/events/view/{alias}":
                return page_html
            if url == nfc_url:
                raise _http_error(url, 403)
            if url == nfd_url:
                return self.SAMPLE_COURSE
            raise _http_error(url, 404)

        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / alias
            result = exp.export_event(
                alias=alias,
                out_dir=out,
                mode="auto",
                fetch_json_fn=fake_json,
                fetch_bytes_fn=fake_bytes,
                sleep_fn=lambda _: None,
            )
            self.assertEqual(result["layout"], "v1")
            self.assertEqual(result["event_id"], 1198)
            self.assertTrue((out / "course_route.gpx").exists())

            pts, _ = build_data.parse_gpx(out / "5_Michał_Kowal.gpx")
            self.assertEqual(len(pts), 1)
            # lat MUST be 52.4064 (lg) and lng MUST be 16.9252 (lt)
            self.assertAlmostEqual(pts[0][0], 52.4064)
            self.assertAlmostEqual(pts[0][1], 16.9252)
            self.assertEqual(pts[0][2], 85.0)
            self.assertEqual(pts[0][3], 1767258000)

    def test_overwrite_false_preserves_existing_and_sleep_called(self):
        alias = "ev_cache"
        sleeps = []
        snap_calls = []

        def fake_json(url):
            if url.endswith("/v2/manifest.json"):
                return {"event_id": 10, "snapshots": [{"file": "s1.json"}], "gap_from_ms": 0}
            if url.endswith("/runners"):
                return [{"id": 1, "user_id": 1, "name": "Rider One", "number": "1"}]
            if url.endswith("/v2/s1.json"):
                snap_calls.append(url)
                return {"tracks": [{"uid": 1, "t_ms": 1767258000000, "lat": 52.4, "lng": 16.9}]}
            raise _http_error(url, 404)

        def fake_bytes(url):
            raise _http_error(url, 404)

        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / alias
            out.mkdir()
            (out / "course_route.gpx").write_text("existing-course", encoding="utf-8")
            (out / "1_Rider_One.gpx").write_text("existing-rider", encoding="utf-8")
            raw_dir = out / "_raw_json"
            raw_dir.mkdir()
            (raw_dir / "s1.json").write_text(
                json.dumps({"tracks": [{"uid": 1, "t_ms": 1767258000000, "lat": 52.4, "lng": 16.9}]}),
                encoding="utf-8",
            )

            # With overwrite=False: cached snapshot used, existing GPX untouched
            exp.export_event(
                alias=alias,
                out_dir=out,
                event_id=10,
                sleep=0.5,
                overwrite=False,
                fetch_json_fn=fake_json,
                fetch_bytes_fn=fake_bytes,
                sleep_fn=sleeps.append,
            )
            self.assertEqual(snap_calls, [])
            self.assertEqual((out / "1_Rider_One.gpx").read_text(encoding="utf-8"), "existing-rider")
            self.assertEqual((out / "course_route.gpx").read_text(encoding="utf-8"), "existing-course")

            # With overwrite=True: snapshot re-fetched, sleep called, GPX overwritten
            exp.export_event(
                alias=alias,
                out_dir=out,
                event_id=10,
                sleep=0.5,
                overwrite=True,
                fetch_json_fn=fake_json,
                fetch_bytes_fn=fake_bytes,
                sleep_fn=sleeps.append,
            )
            self.assertEqual(len(snap_calls), 1)
            self.assertIn(0.5, sleeps)
            self.assertIn("<gpx ", (out / "1_Rider_One.gpx").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
