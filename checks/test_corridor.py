"""Unit tests for the corridor math in download_tiles/download_roads."""
import importlib.util
import math
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent


def load(name):
    spec = importlib.util.spec_from_file_location(name, HERE.parent / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


tiles = load("download_tiles")
roads = load("download_roads")


def rect_dist_km(lat, lng, top, west, bot, east):
    """Distance in km from (lat, lng) to a lat/lng rectangle, 0 if inside."""
    dlat = max(bot - lat, lat - top, 0.0) * 111.0
    dlng = max(west - lng, lng - east, 0.0) * 111.0 * math.cos(math.radians(lat))
    return math.hypot(dlat, dlng)


class CorridorTilesTest(unittest.TestCase):
    def test_centre_tile_included(self):
        # A point near the middle of tile (x, y) must pull that tile in.
        z = 14
        top, west = tiles.num_to_deg(8876, 5529, z)
        bot, east = tiles.num_to_deg(8877, 5530, z)
        self.assertIn((8876, 5529), tiles.corridor_tiles([(top + (bot - top) / 2,
                                                           west + (east - west) / 2)], z))

    def test_every_tile_within_corridor(self):
        # Each returned tile's rectangle must come within CORRIDOR_KM of the
        # point (distance measured to the rectangle, not its corner).
        z = 14
        lat, lng = 52.0, 21.0
        for x, y in tiles.corridor_tiles([(lat, lng)], z):
            ttop, twest = tiles.num_to_deg(x, y, z)
            tbot, teast = tiles.num_to_deg(x + 1, y + 1, z)
            d = rect_dist_km(lat, lng, ttop, twest, tbot, teast)
            self.assertLessEqual(d, tiles.CORRIDOR_KM + 1e-6,
                                 f"tile {x}/{y} rectangle is {d:.2f} km away")

    def test_subset_of_bbox(self):
        # Corridor tiles must all lie inside the 3 km-padded bbox of the
        # same points (the old download area) — corridor only ever saves.
        z = 14
        pts = [(52.0, 21.0 + i * 0.01) for i in range(60)]
        pad = 3.0 / 111.0
        lat0, lat1 = 52.0 - pad, 52.0 + pad
        lng0, lng1 = 21.0 - pad * 1.6, 21.0 + 0.6 + pad * 1.6
        x0, y0 = tiles.deg_to_num(lat1, lng0, z)
        x1, y1 = tiles.deg_to_num(lat0, lng1, z)
        bbox = {(x, y) for x in range(int(x0), int(x1) + 1)
                for y in range(int(y0), int(y1) + 1)}
        corridor = tiles.corridor_tiles(pts, z)
        self.assertTrue(corridor <= bbox)
        self.assertLess(len(corridor), len(bbox))


class DecimateTest(unittest.TestCase):
    def test_keeps_first_and_spreads(self):
        pts = [(52.0, 21.0), (52.0, 21.0001), (52.0, 21.005), (52.0, 21.02)]
        kept = roads.decimate(pts)
        self.assertEqual(kept[0], pts[0])
        self.assertGreater(len(kept), 1)
        self.assertLess(len(kept), len(pts))

    def test_single_point(self):
        self.assertEqual(roads.decimate([(52.0, 21.0)]), [(52.0, 21.0)])

    def test_query_points_capped(self):
        # 150 km course sampled every ~20 m decimates to roughly km-spaced
        # points, i.e. a few hundred — not tens of thousands.
        pts = [(52.0 + i * 2e-4, 21.0) for i in range(7500)]
        self.assertLess(len(roads.decimate(pts)), 200)


if __name__ == "__main__":
    unittest.main()
