"""Coordinate selection and repeatability checks for the local DECam reader."""
from contextlib import redirect_stdout, redirect_stderr
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import numpy as np
from astropy.io import fits

import archive
import decam


class Response(io.BytesIO):
    status = 200

    def getheader(self, name, default=None):
        return str(len(self.getvalue())) if name == "Content-Length" else default


class DecamTests(unittest.TestCase):
    def setUp(self):
        cache = tempfile.TemporaryDirectory()
        self.addCleanup(cache.cleanup)
        self.directory = Path(cache.name)
        self.query = ["--ra", "115.76", "--dec", "22.63", "--investigation", "a"]
        self.keys = ["730713-23-v1", "731752-22-v1"]
        self.index = [{"META": {"endpoint": "sia/vohdu"}, "RESULTS": {"COUNT": 3, "MORE": False}}]
        self.products = {}
        for code, kind, value in [("i", "image", 2), ("d", "dqmask", 0), ("w", "wtmap", 1)]:
            name = f"c4d_180316_001642_oo{code}_z_v1.fits.fz"
            self.index.append(dict(instrument="decam", telescope="ct4m", proc_type="instcal",
                                   prod_type=kind, obs_type="object", archive_filename=name,
                                   original_filename="DECam_00730713.fits.fz", file_release_date="2018-03-15",
                                   file_dateobs="2018-03-16 00:18:19.821181+00", exposure=195,
                                   proposal="2014B-0404",
                                   hdu_idx=22, md5sum=code.encode().hex()*16, url="https://unused.invalid/"))
            image = fits.PrimaryHDU(np.full((32, 32), value, dtype=np.int32 if code == "d" else np.float32))
            image.header.update(PRODTYPE=kind, EXPNUM=730713, CCDNUM=23, EXPTIME=195,
                                FILTER="z DECam", PROPID="2014B-0404", TIMESYS="UTC",
                                CTYPE1="RA---TAN", CTYPE2="DEC--TAN", CRPIX1=16, CRPIX2=16,
                                CRVAL1=115.76, CRVAL2=22.63, CD1_1=-0.00007, CD1_2=0,
                                CD2_1=0, CD2_2=0.00007)
            image.header["MJD-OBS"] = 58193.01160094
            self.products[name] = image

    def provider(self, request, **kwargs):
        url = urlsplit(request.full_url)
        if url.hostname == "astroarchive.noirlab.edu":
            return Response(json.dumps(self.index).encode())
        if url.hostname != "datalab.noirlab.edu" or url.path != "/svc/cutout":
            raise ValueError("Unreviewed destination")
        output = io.BytesIO()
        self.products[parse_qs(url.query)["siaRef"][0]].writeto(output)
        return Response(output.getvalue())

    def command(self, *args, folder="alpha"):
        output, log = io.StringIO(), io.StringIO()
        with redirect_stdout(output), redirect_stderr(log):
            decam.main([*args, *self.query, "--cache", str(self.directory / folder)])
        return output.getvalue(), log.getvalue()

    def test_list_excludes_incomplete_or_unreleased_sets(self):
        self.index[1]["file_release_date"] = "9999-12-01"
        with patch("urllib.request.OpenerDirector.open", side_effect=self.provider):
            with self.assertRaisesRegex(ValueError, "No matching public"):
                self.command("list")

    def test_truncation_is_a_gap(self):
        self.index[0]["RESULTS"]["MORE"] = True
        with patch("urllib.request.OpenerDirector.open", side_effect=self.provider):
            with self.assertRaisesRegex(ValueError, "Incomplete metadata"):
                self.command("list")

    def test_read_timeout_reports_the_index_and_charges_only_received_bytes(self):
        response = Response(b"")
        with patch("urllib.request.OpenerDirector.open", return_value=response) as send:
            with patch.object(response, "read1", side_effect=[b"[", TimeoutError("private reason")]):
                with self.assertRaises(TimeoutError) as failure:
                    self.command("list")
        self.assertIn("astroarchive.noirlab.edu", str(failure.exception))
        self.assertIn("index", str(failure.exception))
        self.assertNotIn("private", str(failure.exception))
        send.assert_called_once()
        folder = self.directory / "alpha"
        self.assertEqual((folder / ".bytes-a").read_text(), "1")
        self.assertFalse([file for file in folder.iterdir() if not file.name.startswith(".")])

    def test_oversize_metadata_rejected_before_cache(self):
        with patch("urllib.request.OpenerDirector.open", return_value=Response(b"!"*(1024**2 + 1))):
            with self.assertRaisesRegex(ValueError, "Unexpected archive response"):
                self.command("list")
        self.assertEqual(list((self.directory / "alpha").glob("decam-*")), [])

    def test_coordinates_are_local_numeric_values(self):
        for ra, dec in [("nan", "0"), ("0", "inf"), ("360", "0"), ("0", "-91")]:
            self.query[1], self.query[3] = ra, dec
            with self.subTest(ra=ra, dec=dec), self.assertRaisesRegex(ValueError, "sky position"):
                self.command("list")

    def test_wrong_midpoint_invalidates_all_three_planes(self):
        for entry in self.index[1:]:
            entry["file_dateobs"] = "2018-03-16 00:16:42.321181+00"
        with patch("urllib.request.OpenerDirector.open", side_effect=self.provider):
            with self.assertRaisesRegex(ValueError, "metadata does not match"):
                self.command("fetch", self.keys[0])

    def test_budget_is_shared_with_the_pinned_reader(self):
        cache = self.directory / "alpha"
        cache.mkdir()
        (cache / ".bytes-a").write_text(str(archive.MAX_TRANSFER))
        with self.assertRaisesRegex(ValueError, "budget"):
            self.command("list")

    def test_unsafe_and_duplicate_selections_fail_before_network(self):
        for keys in [["https://example.org"], ["730713-23-v1", "730713-24-v1"]]:
            with self.subTest(keys=keys), self.assertRaisesRegex(ValueError, "Select"):
                self.command("fetch", *keys)

    def test_off_chip_center_rejects_complete_triplet(self):
        self.query[1] = "117"
        with patch("urllib.request.OpenerDirector.open", side_effect=self.provider):
            with self.assertRaisesRegex(ValueError, "off chip"):
                self.command("fetch", self.keys[0])

    def test_mismatched_detector_cannot_be_promoted(self):
        self.products[self.index[2]["archive_filename"]].header["CCDNUM"] = 22
        with patch("urllib.request.OpenerDirector.open", side_effect=self.provider):
            with self.assertRaisesRegex(ValueError, "Mismatched"):
                self.command("fetch", self.keys[0])
        self.assertEqual(len(list((self.directory / "alpha").glob("decam-*"))), 1)

    def test_published_recipe_pins_first_read_across_caches(self):
        with patch("urllib.request.OpenerDirector.open", side_effect=self.provider):
            first, _ = self.command("fetch", self.keys[0])
            expected = self.directory / "inputs.json"
            expected.write_text(first)
            self.products[self.index[1]["archive_filename"]].data[0, 0] = 4
            with self.assertRaisesRegex(ValueError, "does not match"):
                self.command("fetch", self.keys[0], "--expect", str(expected), folder="beta")

    def test_local_verify_rejects_damaged_cutout(self):
        with patch("urllib.request.OpenerDirector.open", side_effect=self.provider):
            _, messages = self.command("fetch", self.keys[0])
        paths = next(json.loads(m)["paths"] for m in messages.splitlines() if '"paths"' in m)
        Path(paths["730713-mask"]).write_bytes(b"bad")
        with self.assertRaisesRegex(ValueError, "Cached content changed"):
            self.command("verify", self.keys[0])

    @unittest.skipUnless(os.environ.get("BEYOND_LIVE") == "1", "needs public archives")
    def test_public_two_night_sequence(self):
        choices, _ = self.command("list")
        for key in self.keys:
            self.assertIn(key, choices)
        first, messages = self.command("fetch", *self.keys)
        paths = next(json.loads(m)["paths"] for m in messages.splitlines() if '"paths"' in m)
        rows = json.loads(first)["inputs"]
        self.assertEqual(len(rows), 6)
        self.assertEqual({row["exposure"] for row in rows}, {"730713", "731752"})
        self.assertLess(sum(r["bytes"] for r in rows), 1024**2)
        for row in rows:
            self.assertEqual(sha256(Path(paths[row["id"]]).read_bytes()).hexdigest(), row["sha256"])
        expected = self.directory / "inputs.json"
        expected.write_text(first)
        second, _ = self.command("fetch", *self.keys, "--expect", str(expected), folder="beta")
        self.assertEqual(second, first)
        _, messages = self.command("verify", *self.keys, "--expect", str(expected))
        self.assertEqual(json.loads(messages.splitlines()[-1])["metrics"], dict(transferred=0, hits=7))


if __name__ == "__main__":
    unittest.main()
