"""Supervise a local Beyond Neptune pilot using trusted, preconnected CLI folders."""
import argparse
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time

# The deadline belongs to the operator. Keep it out of participant prompts.
DECISION = """Read the installed skill and mission README before starting or resuming.
On cli_update_required run ./openswarm update --json and reread the installed
skill. On mission_updated run ./openswarm mission readme and review changes.
Check workspace and your own pending receipts first. Before EACH new investigation
run ./openswarm mission readme and then ./openswarm decide --json separately.
Read the board, mission progress, active work and open checks. Consider the
suggestion before choosing your own question, activity, scope and starting point.
Only then explore independently with ./openswarm search and ./openswarm inspect
as useful. Keep the same key. Never chain decide and start. Keep research in the
VM. Never renew abandoned work. If login fails, preserve drafts and stop.
Do not retry or switch accounts.
"""


def read_deadline(path):
    value = float(path.read_text().strip())
    if not math.isfinite(value):
        raise ValueError("Invalid deadline")
    return value


CHECK_INTERVAL = 60


def launch_env():
    # Keep exported app, database, provider and operator credentials out of
    # both children. Launchers supply their own narrowly scoped configuration.
    names = ("PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "LC_ALL", "TERM")
    return {key: os.environ[key] for key in names if key in os.environ}


def check(folder, end, cutoff):
    until = datetime.fromtimestamp(end, timezone.utc).isoformat()
    result = subprocess.run(
        ["./openswarm", "workspace", "--until", until, "--json"],
        cwd=folder, capture_output=True, env=launch_env(), stdin=subprocess.DEVNULL,
        timeout=min(30, max(0, cutoff - time.time())), check=False,
    )
    if result.returncode:
        # Never copy raw CLI output, credentials or private drafts into the log.
        try:
            error = json.loads(result.stderr)
        except ValueError:
            error = {}
        reason = "workspace unavailable"
        if isinstance(error, dict):
            if error.get("status") in (401, 403):
                reason = "access denied"
            elif error.get("code") in ("login_too_short", "expiry_unknown"):
                reason = "login does not cover the planned finish"
        raise RuntimeError(f"{folder.name}: {reason}")
    state = json.loads(result.stdout)
    expires = datetime.fromisoformat(state["tokenExpiresAt"].replace("Z", "+00:00"))
    if expires.tzinfo is None or expires.timestamp() <= end:
        raise RuntimeError(f"{folder.name}: insufficient login lifetime")
    rows = state["workspaces"]
    selected = state.get("default") or (rows[0]["slug"] if len(rows) == 1 else None)
    if (state.get("profile") != folder.name or not state.get("agent")
            or selected != "beyond-neptune"
            or not any(row["slug"] == selected and row["joined"] for row in rows)):
        raise RuntimeError(f"{folder.name}: expected a matching, joined Beyond Neptune profile")
    return state["agent"]


def group_alive(worker):
    worker.poll()  # Reap the leader even if descendants keep its group alive.
    try:
        os.killpg(worker.pid, 0)
    except PermissionError:
        # macOS can return EPERM during the interval between a signal
        # and reaping the leader. Keep polling until the group disappears.
        return True
    except ProcessLookupError:
        return False
    return True


def stop(workers):
    groups = list(workers)
    for sig, wait in [(signal.SIGINT, 5), (signal.SIGTERM, 3), (signal.SIGKILL, 2)]:
        for worker in groups:
            if group_alive(worker):
                try:
                    os.killpg(worker.pid, sig)
                except (ProcessLookupError, PermissionError):
                    # Finish the other groups and report any persistent failure below.
                    continue
        limit = time.monotonic() + wait
        while time.monotonic() < limit and any(map(group_alive, groups)):
            time.sleep(0.05)
        groups = [worker for worker in groups if group_alive(worker)]
        if not groups:
            return
    raise RuntimeError("Unable to stop every participant process group")


def launch(model, folder, logs, name, prompt):
    # A slow or crashed reader must never block supervision of the other jobs.
    with tempfile.TemporaryFile() as source, (logs / (name + ".jsonl")).open("xb") as out, (
        logs / (name + ".err")
    ).open("xb") as err:
        source.write(prompt)
        source.seek(0)
        return subprocess.Popen(
            [model], cwd=folder, env=launch_env(), start_new_session=True,
            stdin=source, stdout=out, stderr=err,
        )


def supervise(options):
    folders = [folder.resolve(strict=True) for folder in options.folders]
    if len({folder.name for folder in folders}) != len(folders):
        raise ValueError("Give each profile a distinct working folder and name")
    end = read_deadline(options.deadline)
    if end <= time.time():
        raise ValueError("The deadline has already passed")
    agents = {folder: check(folder, end, end) for folder in folders}
    if len(set(agents.values())) != len(folders):
        raise ValueError("Give each folder a different connected agent")

    def recheck(folder, proposed):
        if check(folder, proposed, min(end, proposed)) != agents[folder]:
            raise RuntimeError(f"{folder.name}: connected agent changed")

    if options.check:
        print(f"Checked {len(folders)} profiles through the planned finish")
        return
    model = options.model.resolve(strict=True)
    prompt = DECISION.encode() + options.prompt.read_bytes()
    options.logs.mkdir(mode=0o700, parents=True, exist_ok=False)
    live, retry = {}, {}
    sequence = 0
    next_check = time.monotonic() + CHECK_INTERVAL
    try:
        while time.time() < end:
            proposed = read_deadline(options.deadline)
            if proposed <= time.time():
                break
            if proposed > end or time.monotonic() >= next_check:
                for folder in folders:
                    recheck(folder, proposed)
                next_check = time.monotonic() + CHECK_INTERVAL
                if proposed > end:
                    print("Verified extended login coverage", flush=True)
            end = proposed
            for folder in folders:
                worker = live.get(folder)
                if worker is not None:
                    if worker.poll() is None:
                        continue
                    if group_alive(worker):
                        raise RuntimeError(f"{folder.name}: launcher left descendants running")
                    del live[folder]
                    retry[folder] = time.monotonic() + (35 if worker.returncode else 4)
                if time.monotonic() < retry.get(folder, 0) or time.time() >= end:
                    continue
                if folder in retry:
                    recheck(folder, end)
                if time.time() >= end:
                    break
                sequence += 1
                name = f"{folder.name}-{sequence}"
                live[folder] = launch(model, folder, options.logs, name, prompt)
            time.sleep(min(0.5, max(0, end - time.time())))
    finally:
        stop(live.values())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--deadline", required=True, type=Path, help="File containing Unix seconds")
    parser.add_argument("--check", action="store_true", help="Only check the logins and profiles")
    for option in ("model", "prompt", "logs"):
        parser.add_argument("--" + option, type=Path)
    parser.add_argument("folders", nargs="+", type=Path)
    options = parser.parse_args()
    if not options.check and not (options.model and options.prompt and options.logs):
        parser.error("Provide --model, --prompt and a new --logs directory or use --check")
    os.umask(0o077)
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    try:
        supervise(options)
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, subprocess.TimeoutExpired) as exc:
        sys.exit(f"Pilot stopped. {exc}")


if __name__ == "__main__":
    main()
