"""Rebuild the small CSV index from a reviewed Hugging Face revision response.

The input is the JSON response to /api/datasets/{source}/revision/{release}?blobs=true.
No network reads. Send stdout to a temporary file before comparing with the pinned index.
"""
import json
from pathlib import Path
import re
import sys


def index(response, provider):
    if (response["id"], response["sha"], response["hashAlgorithm"]) != (
            provider["source"], provider["release"], "sha1"):
        raise ValueError("Unexpected provider release")
    names = {"ephemerides.csv", "rubin_bodies.csv", "rubin_detections.csv", "rubin_ephemerides.csv"}
    known = {value["product"] for value in provider["products"].values()}
    rows = {}
    for entry in response["siblings"]:
        key = entry["rfilename"]
        if key in known:
            continue
        if key not in names and not re.fullmatch(
                r"bodies/C[0-9]{3,4}/(?:(?:positions|decam_coverage|ephemeris|other_archive_coverage)\.csv"
                r"|(?:orbit|search_region|evidence/arc)\.json)", key):
            continue
        if (key in rows or not 1 <= entry["size"] <= 8 * 1024**2 or entry.get("lfs")
                or not re.fullmatch("[a-f0-9]{40}", entry["blobId"])):
            raise ValueError("Unreviewed product type, size or ID")
        rows[key] = (str(entry["size"]), entry["blobId"])
    for key in sorted(rows):
        print("\t".join((key, *rows[key])))


if __name__ == "__main__":
    source = Path(__file__).resolve().parents[2] / "missions/beyond-neptune/sources.json"
    index(json.loads(Path(sys.argv[1]).read_text()), json.loads(source.read_text())["catalogue"])
