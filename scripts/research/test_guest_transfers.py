"""Offline byte-transfer contracts for the trusted VM helper."""

from hashlib import sha1, sha256
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

HELPER = Path(__file__).resolve().parents[2] / "cli" / "transfer.py"


class Transfers(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base = Path(temp.name).resolve()
        self.root = base / "attempt"
        self.root.mkdir()
        self.data = bytes(range(256)) * 300
        self.oid = sha256(self.data).hexdigest()
        self.path = "data/field.bin"
        self.file = self.root / self.path
        self.file.parent.mkdir()
        self.pointer = b"reviewed pointer"
        self.file.write_bytes(self.pointer)
        self.expected = sha256(self.pointer).hexdigest()

    def invoke(self, action, path, *args, kind="file", content=b"", cwd=None):
        return subprocess.run(
            [sys.executable, "-IB", HELPER, action, self.root, kind, path, *map(str, args)],
            cwd=cwd or self.root, input=content, capture_output=True, timeout=5,
        )

    def download(self, content, expected=None):
        return self.invoke("receive", self.path, len(self.data), self.oid,
                           self.expected if expected is None else expected, content=content)

    def test_exact_bytes_and_host_confirmation_replace_only_selected_pointer(self):
        result = self.download(self.data + b"!")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.file.read_bytes(), self.data)
        self.assertEqual(json.loads(self.invoke("probe", self.path).stdout),
                         {"size": len(self.data), "oid": self.oid})

    def test_dropped_or_corrupt_transfer_preserves_original(self):
        for content in (self.data[:70], self.data, self.data + b"!!", self.data[::-1] + b"!"):
            with self.subTest(length=len(content)):
                self.assertNotEqual(self.download(content).returncode, 0)
                self.assertEqual(self.file.read_bytes(), self.pointer)
                self.assertEqual(list(self.file.parent.iterdir()), [self.file])

    def test_refuses_create_over_existing_or_stale_precondition(self):
        for expected in ("", "f" * 64):
            self.assertNotEqual(self.download(self.data + b"!", expected).returncode, 0)
            self.assertEqual(self.file.read_bytes(), self.pointer)

    def test_artifact_probe_checks_the_original_git_blob_even_if_index_is_stale(self):
        path = self.root / "evidence.json"
        path.write_bytes(self.data)
        blob = sha1(f"blob {len(self.data)}\0".encode() + self.data).hexdigest()
        self.assertEqual(self.invoke("probe", path.name, blob, kind="record").returncode, 0)
        path.write_bytes(self.data[::-1])
        self.assertNotEqual(self.invoke("probe", path.name, blob, kind="record").returncode, 0)

    def test_rejects_another_checkout_and_links_out_of_the_cache(self):
        self.assertNotEqual(self.invoke("probe", self.path, cwd=self.root.parent).returncode, 0)
        (self.root / ".git").symlink_to(self.root.parent)
        self.assertNotEqual(self.invoke("probe", self.oid, kind="lfs").returncode, 0)
        os.link(self.file, self.root.parent / "other")
        self.assertNotEqual(self.invoke("probe", self.path).returncode, 0)

    def test_lfs_upload_reads_only_a_bounded_range_of_one_object(self):
        path = self.root / ".git/lfs/objects" / self.oid[:2] / self.oid[2:4] / self.oid
        path.parent.mkdir(parents=True)
        path.write_bytes(self.data)
        size = len(self.data)
        frame = self.invoke("read", self.oid, 1024, 4096, size, kind="lfs")
        self.assertEqual(frame.stdout, self.data[1024:5120])
        for offsets in [(-1, 1, size), (0, 0, size), (size, 1, size), (1, 1, size - 1)]:
            rejected = self.invoke("read", self.oid, *offsets, kind="lfs")
            self.assertNotEqual(rejected.returncode, 0)
            self.assertEqual(rejected.stdout, b"")

    def test_download_will_not_write_outside_scratch_data_or_the_artifact_record(self):
        for kind, path in (("lfs", self.oid), ("file", "research/code.py"), ("record", "swarm.json"),
                           ("file", "scratch/AGENTS.md"), ("file", "scratch/../../unrelated")):
            with self.subTest(path=path):
                result = self.invoke("receive", path, len(self.data), self.oid, "", kind=kind,
                                     content=self.data + b"!")
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse((self.root / path).exists())
