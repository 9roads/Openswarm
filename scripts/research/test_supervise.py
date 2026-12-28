"""Offline checks with stand-in login and model executables, no research jobs."""
from argparse import Namespace
import json
import os
import signal
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

from supervise import stop, supervise


class SupervisorTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        folder = self.root / "north"
        folder.mkdir()
        self.options = Namespace(deadline=self.root / "deadline", check=False,
                                 folders=[folder], logs=self.root / "logs",
                                 prompt=self.root / "prompt", model=self.root / "model")
        self.options.prompt.write_text("Test only")
        self.options.deadline.write_text(str(time.time() + 60))
        self.options.model.write_text('#!/bin/sh\ncat >received\n')
        self.options.model.chmod(0o700)
        self.login = folder / "openswarm"
        self.login.write_text("""#!/bin/sh
test "$1" = workspace && test "$2" = --until && test "$4" = --json || exit 2
if test -f denied; then
    echo '{"status":401}' >&2
    exit 1
fi
cat identity
""")
        self.login.chmod(0o700)
        self.identity = folder / "identity"
        self.record = dict(profile="north", agent="agent1", tokenExpiresAt="2099-01-01T00:00:00Z",
                           workspaces=[dict(slug="beyond-neptune", joined=True)])
        self.identity.write_text(json.dumps(self.record))

    def test_preflight_has_no_model_or_log_side_effects(self):
        self.options.check = True
        supervise(self.options)
        self.assertFalse(self.options.logs.exists())

    def test_mission_must_be_unambiguous(self):
        self.record["workspaces"].append(dict(slug="tracklets", joined=True))
        self.options.check = True
        for selected in [None, "tracklets"]:
            self.identity.write_text(json.dumps(dict(self.record, default=selected)))
            with self.assertRaisesRegex(RuntimeError, "Beyond Neptune"):
                supervise(self.options)
        self.identity.write_text(json.dumps(dict(self.record, default="beyond-neptune")))
        supervise(self.options)

    @patch("supervise.CHECK_INTERVAL", 0.1)
    def test_checks_running_session_with_stalled_reader_and_scrubbed_env(self):
        self.options.prompt.write_bytes(b"x" * 1_000_000)
        self.options.model.write_text("""#!/bin/sh
env >environment
touch denied
exec sleep 12
""")
        start = time.monotonic()
        with patch.dict(os.environ, {"SWARM_TOKEN": "sentinel_env_secret_703", "APP_KEY": "sentinel_env_secret_703",
                                     "DB_PASSWORD": "sentinel_env_secret_703", "OTHER": "sentinel_env_secret_703"}):
            with self.assertRaisesRegex(RuntimeError, "access denied"):
                supervise(self.options)
        self.assertLess(time.monotonic() - start, 8)
        self.assertNotIn("sentinel_env_secret_703", (self.login.parent / "environment").read_text())

    @patch("supervise.CHECK_INTERVAL", 0.1)
    def test_stops_on_profile_replacement(self):
        self.options.model.write_text("""#!/bin/sh
sed 's/agent1/agent2/' identity >replacement
mv replacement identity
exec sleep 10
""")
        with self.assertRaisesRegex(RuntimeError, "connected agent changed"):
            supervise(self.options)

    def test_transient_signal_error_does_not_skip_other_groups(self):
        workers = [Mock(pid=71), Mock(pid=72)]
        alive = {71, 72}
        signals = []

        def send(pid, sig):
            if pid not in alive:
                raise ProcessLookupError
            if sig:
                signals.append((pid, sig))
                if pid == 71 and sig == signal.SIGINT:
                    raise PermissionError
                alive.remove(pid)

        with patch("supervise.os.killpg", side_effect=send), patch(
            "supervise.time.monotonic", side_effect=[0, 6, 6, 10]
        ):
            stop(workers)
        self.assertEqual(signals, [(71, signal.SIGINT), (72, signal.SIGINT), (71, signal.SIGTERM)])

    def test_orphan_is_stopped_before_relaunch(self):
        self.options.model.write_text("""#!/bin/sh
(trap '' INT; exec sleep 30) &
echo $! >child
sleep 0.1
""")
        with self.assertRaisesRegex(RuntimeError, "descendants"):
            supervise(self.options)
        pid = int((self.login.parent / "child").read_text())
        with self.assertRaises(ProcessLookupError):
            os.kill(pid, 0)
        self.assertEqual(len(list(self.options.logs.glob("*.jsonl"))), 1)

    def test_short_login_stops_before_launch(self):
        self.identity.write_text(json.dumps(dict(self.record, tokenExpiresAt="2020-01-01T00:00:00Z")))
        with self.assertRaisesRegex(RuntimeError, "insufficient login"):
            supervise(self.options)
        self.assertFalse(self.options.logs.exists())

    def test_extension_checks_coverage_again(self):
        self.options.model.write_text('#!/bin/sh\ncat >received\necho 4102444800 >../next\nmv ../next ../deadline\n')
        with self.assertRaisesRegex(RuntimeError, "insufficient login"):
            supervise(self.options)
        self.assertEqual(len(list(self.options.logs.glob("*.jsonl"))), 1)

    def test_revocation_prevents_another_session(self):
        self.options.model.write_text('#!/bin/sh\ncat >received\ntouch denied\n')
        with self.assertRaisesRegex(RuntimeError, "access denied"):
            supervise(self.options)
        self.assertEqual(len(list(self.options.logs.glob("*.jsonl"))), 1)
        prompt = (self.login.parent / "received").read_text()
        self.assertIn("decide --json", prompt)
        self.assertLess(prompt.index("decide --json"), prompt.index("explore independently"))
        self.assertIn("./openswarm search and ./openswarm inspect", prompt)
        self.assertNotIn(self.options.deadline.read_text(), prompt)


class HealthTest(unittest.TestCase):
    def test_capacity_is_distinct_from_traffic_and_audit(self):
        from pilot_health import summarize
        lines = [json.dumps({"time": i * 1000, "msg": name}) for i, name in enumerate(
            ["active_limit", "active_limit", "Too many requests", "WAL retention gap",
             "Mission reconciliation", "lease_lost"])]
        self.assertEqual(summarize(lines, 1, 4), dict(activeLimit=1, rateLimited=1,
                                                     leaseLost=0, walGaps=1, malformed=0))
