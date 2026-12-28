"""Count operational signals in a private pilot's structured application log."""
import argparse
import json
from pathlib import Path


def summarize(lines, start=None, end=None):
    counts = dict(activeLimit=0, rateLimited=0, leaseLost=0, walGaps=0, malformed=0)
    kinds = {"active_limit": "activeLimit", "Too many requests": "rateLimited",
             "rate_limited": "rateLimited", "lease_lost": "leaseLost",
             "WAL retention gap": "walGaps"}
    for line in lines:
        try:
            event = json.loads(line)
            timestamp = event["time"] / 1000
            if (start is not None and timestamp < start) or (end is not None and timestamp > end):
                continue
            key = kinds.get(event["msg"])
            if key:
                counts[key] += 1
        except (ValueError, KeyError, TypeError):
            counts["malformed"] += 1
    return counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("log", type=Path)
    parser.add_argument("--start", type=float, help="Unix seconds")
    parser.add_argument("--end", type=float, help="Unix seconds")
    args = parser.parse_args()
    with args.log.open(errors="replace") as stream:
        print(json.dumps(summarize(stream, args.start, args.end)))
