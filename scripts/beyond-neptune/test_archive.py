"""Run offline by default. Set BEYOND_LIVE=1 for the two cold archive reads."""
import csv
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError, URLError
import zipfile

import archive


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        cache = tempfile.TemporaryDirectory()
        self.addCleanup(cache.cleanup)
        self.directory = Path(cache.name)
        self.name = "c009-positions"
        self.product = archive.PRODUCTS[self.name][1]
        self.path = self.directory / self.product["sha256"]
        with zipfile.ZipFile(archive.ROOT / "scripts/neptune/practice-inputs.zip") as bundle:
            self.data = bundle.read("practice/openrsi/C009/positions.csv")

    def test_digest_required_on_every_read(self):
        self.path.write_bytes(self.data)
        paths, meter = archive.read_products(self.directory, [self.name], True, "cold")
        self.assertEqual(paths[self.name], self.path)
        self.assertEqual(meter, dict(transferred=0, hits=1))
        self.path.write_bytes(self.data[:-1] + b"!")
        with self.assertRaisesRegex(ValueError, "changed"):
            archive.read_products(self.directory, [self.name], True, "warm")

    def test_bounds_and_unknown_paths_fail_before_network(self):
        for names in [[], ["../positions"], ["https://example.org"], [self.name] * 2]:
            with self.assertRaises(ValueError):
                archive.read_products(self.directory, names, True, "abc")
        with patch.object(archive, "MAX_CACHE", 1024):
            with self.assertRaisesRegex(ValueError, "Cache full"):
                archive.read_products(self.directory, [self.name], True, "abc")
        (self.directory / ".bytes-abc").write_text(str(archive.MAX_TRANSFER))
        with self.assertRaisesRegex(ValueError, "budget"):
            archive.read_products(self.directory, [self.name], True, "abc")

    def test_archive_error_cannot_become_a_null_measurement(self):
        import io
        from http.client import HTTPResponse
        from unittest.mock import MagicMock
        bad = MagicMock(spec=HTTPResponse)
        bad.__enter__.return_value = bad
        bad.status = 200
        bad.getheader.side_effect = lambda name, default=None: default
        bad.read1.side_effect = io.BytesIO(b'<INFO name="QUERY_STATUS" value="ERROR"/>').read1
        with patch("urllib.request.OpenerDirector.open", return_value=bad):
            with self.assertRaisesRegex(ValueError, "incomplete"):
                archive.read_products(self.directory, [self.name], True, "a")
        self.assertFalse(self.path.exists())
        self.assertGreater(int((self.directory / ".bytes-a").read_text()), 0)

    def test_failed_cutout_identifies_the_product_without_replaying_or_echoing_the_response(self):
        import io
        body = io.BytesIO(b"private provider response")
        unavailable = HTTPError("https://unused.invalid/?private", 500, "private reason", {}, body)
        name = "392753-science"
        for error, detail in [(unavailable, "HTTP 500"), (URLError("private reason"), "unreachable"),
                              (URLError(TimeoutError("private reason")), "timed out")]:
            with self.subTest(detail=detail), patch("urllib.request.OpenerDirector.open", side_effect=error) as send:
                with self.assertRaises(OSError) as failure:
                    archive.read_products(self.directory, [name], True, "cold")
                message = str(failure.exception)
                self.assertIn(name, message)
                self.assertIn("datalab.noirlab.edu", message)
                self.assertIn(detail, message)
                self.assertNotIn("private", message)
                send.assert_called_once()
                self.assertEqual((self.directory / ".bytes-cold").read_text(), "0")
                self.assertFalse((self.directory / archive.PRODUCTS[name][1]["sha256"]).exists())
        self.assertTrue(body.closed)

    @unittest.skipUnless(os.environ.get("BEYOND_LIVE") == "1", "needs public archives")
    def test_public_recovery(self):
        from recovery import control
        ids = ["c048-positions", "c048-coverage", "c009-positions",
               "392753-science", "392753-mask", "392753-weight"]
        runs = []
        for participant in ["alpha", "beta"]:
            folder = self.directory / participant
            paths, meter = archive.read_products(folder, ids, True, "a")
            self.assertEqual(meter["transferred"], 890356)
            _, warm = archive.read_products(folder, ids, True, "a")
            self.assertEqual(warm, dict(transferred=0, hits=6))
            with paths["c048-positions"].open() as positions, paths["c048-coverage"].open() as coverage:
                used = {row["exposure"] for row in csv.DictReader(positions)}
                visits = {row["exposure"]: row for row in csv.DictReader(coverage)}
                self.assertEqual((len(used), len(visits)), (5, 79))
                self.assertEqual(sum(float(visits[x]["expected_snr"]) >= 5 for x in visits.keys()-used), 18)
            result = control(paths)
            self.assertLess(result["position"]["offsetArcsec"], 1)
            self.assertEqual(result["offset"]["result"], "no peak within control radius")
            self.assertEqual(result["outside"]["result"], "off chip")
            runs.append(result)
        self.assertEqual(*runs)


if __name__ == "__main__":
    unittest.main()
