"""Offline contracts for the reviewed guest helpers. No VM, network or mission checkout."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import chdir
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

CLI = Path(__file__).resolve().parents[2] / "cli"
sys.path.insert(0, str(CLI))
import files
import runner


def digest(data):
    return sha256(data).hexdigest()


class Worktree(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base = Path(temp.name).resolve()
        self.root, self.home = base / "attempt", base / "home"
        self.root.mkdir()
        self.home.mkdir()
        self.file = self.root / "research/sample.txt"
        self.path = "research/sample.txt"
        self.options = {
            "home": str(self.home), "root": str(self.root),
            "records": ["swarm.json", "inputs.json"],
            "limits": {"inline": 1024 * 1024, "text": 128 * 1024, "record": 16384, "files": 24},
        }

    def invoke(self, action, data=b"", **flags):
        options = dict(self.options, inputSha256=digest(data))
        options.update(flags)
        return subprocess.run(
            [sys.executable, "-IB", CLI / "files.py", action, json.dumps(options)],
            input=data, capture_output=True, timeout=5, cwd=self.root,
        )

    def ok(self, action, data=b"", **flags):
        result = self.invoke(action, data, **flags)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def rejected(self, action, data=b"", **flags):
        result = self.invoke(action, data, **flags)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn(b"Traceback", result.stderr)
        return result.stderr

    def test_create_requires_parents_and_does_not_replace(self):
        self.rejected("write", b"first", path=self.path)
        self.assertFalse(self.file.parent.exists())
        self.ok("write", b"first", path=self.path, parents=True)
        self.assertIn(b"conflict", self.rejected("write", b"second", path=self.path))
        self.assertEqual(self.file.read_bytes(), b"first")

    def test_read_preserves_utf8_newlines_and_whole_file_digest(self):
        value = ("a" * 65535 + "🌌\nsecond\r\nthird\nfourth").encode()
        self.ok("write", value, path=self.path, parents=True)
        result = self.ok("read", path=self.path, lines="2-3")
        self.assertEqual(result, dict(path=self.path, bytes=len(value), sha256=digest(value),
                                      text="second\r\nthird\n", truncated=False))
        self.rejected("read", path=self.path, lines="3-2")
        self.rejected("read", path=self.path, lines="0-1")

    def test_truncation_cannot_split_a_utf8_character(self):
        data = b"x" * (256 * 1024 - 1) + "🔭\nlast".encode()
        self.ok("write", data, path="scratch/log", parents=True)
        result = self.ok("read", path="scratch/log")
        self.assertTrue(result["truncated"])
        self.assertEqual(len(result["text"]), 256 * 1024 - 1)
        self.assertEqual(result["sha256"], digest(data))
        self.assertEqual(self.ok("read", path="scratch/log", lines="2-2")["text"], "last")

    def test_edit_matches_exactly_once_and_honors_stale_digests(self):
        current = self.ok("write", b"aaa\n", path=self.path, parents=True)["sha256"]
        args = {"path": self.path, "expect": current}
        for old in ("", "aa", "unknown"):
            with self.subTest(old=old):
                self.rejected("edit", json.dumps({"old": old, "new": "b"}).encode(), **args)
        edited = self.ok("edit", b'{"old":"aaa","new":"one\\ntwo"}', **args)
        self.assertEqual(edited["sha256"], digest(b"one\ntwo\n"))
        self.rejected("edit", b'{"old":"one","new":"three"}', **args)
        self.assertEqual(self.file.read_bytes(), b"one\ntwo\n")

    def test_competing_replacements_have_one_winner(self):
        original = self.ok("write", b"base", path=self.path, parents=True)["sha256"]
        with ThreadPoolExecutor(2) as pool:
            writes = [pool.submit(self.invoke, "write", data, path=self.path, expect=original)
                      for data in (b"left", b"right")]
        results = [task.result() for task in writes]
        self.assertEqual(sum(r.returncode == 0 for r in results), 1)
        self.assertIn(b"conflict", b"".join(r.stderr for r in results))
        self.assertIn(self.file.read_bytes(), (b"left", b"right"))

    def test_interrupted_input_leaves_the_original_intact(self):
        self.file.parent.mkdir()
        self.file.write_bytes(b"base")
        self.rejected("write", b"frag", path=self.path,
                      inputSha256=digest(b"fragment"), expect=digest(b"base"))
        self.assertEqual(self.file.read_bytes(), b"base")

    def test_interrupted_transfer_leaves_no_temporary_file(self):
        self.file.parent.mkdir()
        self.file.write_bytes(b"base")

        def interrupted():
            yield b"partial"
            raise InterruptedError()

        with files.directory(self.file.parent) as fd, self.assertRaises(InterruptedError):
            files.store_chunks(fd, self.file.name, interrupted(), digest(b"base"))
        self.assertEqual(list(self.file.parent.iterdir()), [self.file])
        self.assertEqual(self.file.read_bytes(), b"base")

    def test_binary_scratch_and_data_are_distinct_from_research_text(self):
        binary = b"\0\xff\x91"
        for path in ("scratch/raw", "data/raw"):
            with self.subTest(path=path):
                self.assertEqual(self.ok("write", binary, path=path, parents=True)["sha256"], digest(binary))
                self.rejected("read", path=path)
        self.rejected("write", binary, path=self.path, parents=True)
        self.rejected("write", b"x" * (128 * 1024 + 1), path=self.path, parents=True)
        self.rejected("write", b"x" * 16385, path="swarm.json")
        self.assertFalse(self.file.exists())

    def test_invalid_or_protected_paths(self):
        for path in ("../escape", "/absolute", "research/../escape", ".git/config",
                     "research/AGENTS.override.md", "data/claude.MD", "research/x.py.lock",
                     "scratch/pyproject.toml", "research/uv.toml", ".gitattributes",
                     "research/nul.txt", "research/a\0b", "research/n/.git/config"):
            with self.subTest(path=path):
                self.rejected("write", b"x", path=path, parents=True)
        self.assertEqual(list(self.root.iterdir()), [])

    def test_links_and_fifos_never_become_inputs_or_destinations(self):
        outside = self.home / "note"
        outside.write_bytes(b"original")
        self.file.parent.mkdir()
        self.file.symlink_to(outside)
        os.link(outside, self.file.parent / "hardlink")
        os.mkfifo(self.file.parent / "fifo")
        (self.root / "scratch").symlink_to(self.home, target_is_directory=True)
        for path in (self.path, "research/hardlink", "research/fifo", "scratch/note"):
            with self.subTest(path=path):
                self.rejected("read", path=path)
                self.rejected("write", b"overwritten", path=path, expect=digest(b"original"))
        self.assertEqual(outside.read_bytes(), b"original")

    def test_sorted_nonrecursive_listing(self):
        self.file.parent.mkdir()
        self.file.write_bytes(b"hi")
        (self.file.parent / "folder").mkdir()
        (self.file.parent / "alias").symlink_to(self.home)
        result = self.ok("ls", path="research")
        self.assertEqual([(e["path"], e["kind"]) for e in result["entries"]],
                         [("research/alias", "blocked"), ("research/folder", "directory"),
                          (self.path, "file")])
        self.assertEqual(result["entries"][-1]["bytes"], 2)

    def test_multi_file_patch_is_staged_before_any_write(self):
        self.file.parent.mkdir()
        self.file.write_bytes(b"old\n")
        other = self.root / "swarm.json"
        other.write_bytes(b"{}\n")
        patch = (b"--- a/research/sample.txt\n+++ b/research/sample.txt\n@@ -1 +1 @@\n-old\n+new\n"
                 b"--- a/swarm.json\n+++ b/swarm.json\n@@ -1 +1 @@\n-wrong\n+[]\n")
        self.rejected("patch", patch)
        self.assertEqual(self.file.read_bytes(), b"old\n")
        self.assertEqual(other.read_bytes(), b"{}\n")
        self.ok("patch", patch.replace(b"wrong", b"{}"))
        self.assertEqual(self.file.read_bytes(), b"new\n")
        self.assertEqual(other.read_bytes(), b"[]\n")

    def test_interrupted_second_patch_write_restores_first_file(self):
        self.file.parent.mkdir()
        self.file.write_bytes(b"old\n")
        other = self.root / "swarm.json"
        other.write_bytes(b"{}\n")
        diff = (b"--- a/research/sample.txt\n+++ b/research/sample.txt\n@@ -1 +1 @@\n-old\n+new\n"
                b"--- a/swarm.json\n+++ b/swarm.json\n@@ -1 +1 @@\n-{}\n+[]\n")
        replace = os.replace

        def interrupted(src, dst, **kwargs):
            if dst == "swarm.json":
                self.assertEqual(self.file.read_bytes(), b"new\n")
                raise InterruptedError()
            return replace(src, dst, **kwargs)

        with chdir(self.root), patch.object(os, "replace", interrupted), self.assertRaises(InterruptedError):
            files.apply_patch(diff, self.options["records"], self.options["limits"])
        self.assertEqual(self.file.read_bytes(), b"old\n")
        self.assertEqual(other.read_bytes(), b"{}\n")
        self.assertEqual(list(self.file.parent.iterdir()), [self.file])

    def test_rename_checks_both_headers(self):
        self.file.parent.mkdir()
        self.file.write_bytes(b"original\n")
        patch = (b"diff --git a/research/sample.txt b/research/new.txt\nsimilarity index 100%\n"
                 b"rename from research/sample.txt\nrename to research/new.txt\n")
        self.rejected("patch", patch.replace(b"to research/new.txt", b"to .git/config"))
        self.rejected("patch", patch.replace(b"b/research/new.txt", b"b/research/CLAUDE.md"))
        self.assertTrue(self.file.exists())
        self.ok("patch", patch)
        self.assertFalse(self.file.exists())
        self.assertEqual((self.file.parent / "new.txt").read_bytes(), b"original\n")

    def test_clean_only_removes_cache_and_never_follows_its_links(self):
        self.file.parent.mkdir()
        self.file.write_bytes(b"draft")
        cache = self.home / "uv-cache"
        cache.symlink_to(self.root, target_is_directory=True)
        self.rejected("clean")
        cache.unlink()
        cache.mkdir()
        (cache / "link").symlink_to(self.root)
        self.ok("clean")
        self.assertFalse(cache.exists())
        self.assertEqual(self.file.read_bytes(), b"draft")


class Recipe(unittest.TestCase):
    def test_valid_metadata_for_current_python(self):
        version = f"{sys.version_info.major}.{sys.version_info.minor}"
        for requirement in (f"=={version}.*", f">={version},<4", f"~={version}"):
            with self.subTest(requirement=requirement):
                runner.check_recipe(('# /// script\n# requires-python = "' + requirement +
                                     '"\n# dependencies = ["numpy==2.3.5"]\n# ///\n').encode())
        runner.check_recipe(b"# /// script\n# dependencies = []\n# ///\n")

    def test_metadata_must_be_single_leading_and_exact(self):
        for recipe in ("", 'dependencies = ["name"]', 'dependencies = ["a==1.*"]',
                       'dependencies = ["a @ /tmp/x"]', 'dependencies = ["a @ https://example.org"]',
                       'dependencies = ["a-b==1", "A_B==2"]', "dependencies = []\n# [tool.uv]",
                       'dependencies = []\n# requires-python = "<3"',
                       "dependencies = []\n# ///\n# /// script\n# dependencies = []"):
            with self.subTest(recipe=recipe), self.assertRaises(ValueError):
                runner.check_recipe(("# /// script\n# " + recipe + "\n# ///\n").encode())
        with self.assertRaises(ValueError):
            runner.check_recipe(b"print(0)\n# /// script\n# dependencies = []\n# ///\n")

    def test_rejects_sidecars_and_links_before_running(self):
        with tempfile.TemporaryDirectory() as temp, chdir(temp):
            Path("research").mkdir()
            script = Path("research/replay.py")
            script.write_bytes(b"# /// script\n# dependencies = []\n# ///\n")
            lock = Path("research/replay.py.lock")
            lock.write_bytes(b"overrides")
            with self.assertRaisesRegex(ValueError, "locks"):
                runner.checked_script(str(script))
            lock.unlink()
            Path("research/alias.py").symlink_to(script.name)
            with self.assertRaisesRegex(ValueError, "without links"):
                runner.checked_script("research/alias.py")

    def test_report_omits_unknown_argument_values(self):
        args, seed = runner.arguments(
            ["--seed", "42", "--password", "private", "/home/user", "data/field"], {"data/field": ""}
        )
        self.assertEqual(seed, 42)
        self.assertEqual(args, ["--seed", "42", "[redacted]", "[redacted]", "[redacted]", "data/field"])


if __name__ == "__main__":
    unittest.main()
