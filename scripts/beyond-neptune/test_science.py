"""Independent acceptance examples. They never enter a mission repository."""
import csv
from collections import Counter
import math
import os
from pathlib import Path
from statistics import mean
import tempfile
import unittest

import archive


class ScienceTests(unittest.TestCase):
    def test_conditional_diameter(self):
        # TESS TNO-2. Only a scale check at the paper's rounded H_V.
        values = [1329 * 10**(-3.6 / 5) / p**0.5 for p in (0.04, 0.08, 0.25)]
        self.assertEqual(list(map(round, values)), [1266, 895, 506])
        # Two equal light contributors each have half the reflecting area.
        self.assertLess(values[1] / math.sqrt(2), values[1])
        self.assertAlmostEqual(values[0] / values[-1], 2.5)

    def test_selection_effect_changes_sign_with_observer(self):
        angles = [math.radians((j + 0.5) / 100 - 180) for j in range(36_000)]
        self.assertAlmostEqual(mean(map(math.cos, angles)), 0, places=10)
        for center, sign in ((0, 1), (math.pi, -1)):
            detected = [a for a in angles if math.cos(a - center) > 0.5]
            self.assertEqual(len(detected), 12000)
            self.assertAlmostEqual(mean(map(math.cos, detected)), sign * 0.827, places=3)

    def test_index(self):
        positions = [p for _, p in archive.PRODUCTS.values()
                     if p["product"].endswith("/positions.csv")]
        self.assertEqual(len(positions), 494)
        self.assertNotIn("c001-positions", archive.PRODUCTS)
        self.assertEqual(archive.PRODUCTS["c048-evidence-arc"][1]["bytes"], 2162)
        self.assertEqual(archive.PRODUCTS["rubin-bodies"][1]["bytes"], 206874)

    @unittest.skipUnless(os.environ.get("BEYOND_LIVE") == "1", "needs public archives")
    def test_survey_union_and_release_overlap(self):
        with tempfile.TemporaryDirectory() as cache:
            ids = ["planet-nine-v3", "c048-evidence-arc", "rubin-bodies"]
            products, meter = archive.read_products(Path(cache), ids, True, "overlap")
            self.assertEqual(meter["transferred"], 13209718)
            _, warm = archive.read_products(Path(cache), ids, False)
            self.assertEqual(warm, dict(transferred=0, hits=3))
            arc = archive.recipe("c048-evidence-arc", products["c048-evidence-arc"])
            self.assertTrue(arc["providerChecksum"].startswith("git-blob-sha1:"))
            self.assertEqual(len(arc["sha256"]), 64)
            with products["rubin-bodies"].open(newline="") as stream:
                self.assertEqual(sum(1 for _ in csv.DictReader(stream)), 346)
            groups = Counter()
            ids = set()
            with products["planet-nine-v3"].open(newline="") as stream:
                data = (line for line in stream if not line.startswith("#"))
                for row in csv.DictReader(data, skipinitialspace=True):
                    index = int(row["index"])
                    self.assertNotIn(index, ids)
                    ids.add(index)
                    flags = tuple(int(row[key]) for key in ("ZTF", "DES", "PS1"))
                    self.assertTrue(set(flags) <= {0, 1})
                    groups[flags] += 1
            self.assertEqual(len(ids), 100_000)
            self.assertEqual([sum(n for group, n in groups.items() if group[j])
                              for j in range(3)], [56173, 10187, 68745])
            self.assertEqual(sum(n for group, n in groups.items() if sum(group) > 1), 51920)
            self.assertEqual(groups[0, 0, 1], 17054)
            # Counts pertain only to this model, independent of whether a planet exists.
            self.assertEqual(len(ids) - groups[0, 0, 0], 78260)


if __name__ == "__main__":
    unittest.main()
