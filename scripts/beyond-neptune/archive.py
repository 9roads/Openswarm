"""Read reviewed public products into a bounded, participant-local cache. No app access."""
import argparse
from contextlib import contextmanager
import csv
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request

ROOT = Path(__file__).resolve().parents[2]
SOURCES = json.loads((ROOT / "missions/beyond-neptune/sources.json").read_text())
PRODUCTS = {name: (source, product) for source in (SOURCES["catalogue"], SOURCES["decam"],
                                                    SOURCES["population"])
            for name, product in source["products"].items()}


def load_index():
    provider = SOURCES["catalogue"]
    data = (ROOT / "missions/beyond-neptune/catalogue.tsv").read_bytes()
    if (hashlib.sha256(data).hexdigest() != provider["index"]["sha256"] or
            len(data.splitlines()) != provider["index"]["count"]):
        raise ValueError("Inconsistent catalogue index")
    for line in data.decode("ascii").splitlines():
        key, size, blob = line.split("\t")
        name = key.removeprefix("bodies/").rsplit(".", 1)[0].replace("/", "-").replace("_", "-").lower()
        name = name.replace("-decam-coverage", "-coverage")
        if name in PRODUCTS:
            raise ValueError("Ambiguous catalogue product")
        PRODUCTS[name] = (provider, {"product": key, "bytes": int(size), "blob": blob,
                                     "providerChecksum": "git-blob-sha1:" + blob})


load_index()
MAX_TRANSFER = 256 * 1024**2
MAX_CACHE = 2 * 1024**3


class LocalRedirects(HTTPRedirectHandler):
    """Only the release cache and the pinned Caltech file's storage location."""
    max_redirections = 2

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        dest = urlsplit(newurl)
        hf = (req.host == dest.netloc == "huggingface.co"
              and dest.path.startswith("/api/resolve-cache/datasets/"))
        population = (req.host == "data.caltech.edu" and dest.netloc == "caltech2.osn.mghpcc.org"
                      and dest.path == "/caltechdata/bb/36/6548-3132-4242-9e88-13333985bb41/data")
        if dest.scheme != "https" or not (hf or population):
            raise ValueError("Unexpected provider redirect")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def endpoint(source, product):
    if source is SOURCES["catalogue"]:
        return (f"https://huggingface.co/datasets/{source['source']}/resolve/"
                f"{source['release']}/{product['product']}")
    if source is SOURCES["population"]:
        return f"https://data.caltech.edu/records/{source['release']}/files/{product['product']}?download=1"
    return ("https://datalab.noirlab.edu/svc/cutout?col="
            f"&siaRef={product['product']}&extn={product['extension']}"
            f"&pos={product['ra']},{product['dec']}&size={product['width']},{product['width']}")


def recipe(name, path=None):
    source, product = PRODUCTS[name]
    entry = {key: source[key] for key in ("source", "release", "attribution", "terms")}
    entry.update(id=name, product=product["product"], bytes=product["bytes"],
                 sha256=product.get("sha256") or verify(path, product), tool="openswarm-archive-v1")
    if "providerChecksum" in product:
        entry["providerChecksum"] = product["providerChecksum"]
    if "plane" not in product:
        plane = "record" if product["product"].endswith(".json") else "table"
        return dict(entry, planes=[plane], selection="complete " + plane, transform="none")
    entry.update({key: product[key] for key in ("exposure", "detector", "providerChecksum")})
    return dict(entry, reduction=entry["release"], planes=[product["plane"]],
                selection=f"extn={product['extension']} ICRS {product['ra']},{product['dec']} deg "
                          f"square width {product['width']} deg", transform="Data Lab FITS cutout")


def verify(path, product):
    if path.is_symlink() or not path.is_file() or path.stat().st_size != product["bytes"]:
        raise ValueError(f"Missing or incomplete product {product['product']}")
    sha = hashlib.sha256()
    # The release index stores the provider's Git blob identifier. Compute
    # SHA-256 separately over the actual downloaded bytes for the research record.
    blob = hashlib.sha1(f"blob {product['bytes']}\0".encode(), usedforsecurity=False) if "blob" in product else None
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(65536), b""):
            sha.update(chunk)
            if blob:
                blob.update(chunk)
    if ((blob and blob.hexdigest() != product["blob"]) or
            ("sha256" in product and sha.hexdigest() != product["sha256"])):
        raise ValueError(f"Content changed for {product['product']}. Exact repeat unavailable.")
    if "rows" in product:
        with path.open(newline="") as stream:
            lines = (line for line in stream if not line.startswith("#"))
            if sum(1 for _ in csv.DictReader(lines)) != product["rows"]:
                raise ValueError("Unexpected catalogue length")
    return sha.hexdigest()


@contextmanager
def download(url, directory, bound, meter, deadline, *, name, exact=False):
    if time.monotonic() >= deadline:
        raise TimeoutError("Transfer deadline exceeded")
    request = Request(url, headers={"Accept-Encoding": "identity",
                                    "User-Agent": "OpenSwarm/1 (bounded research reader)"})
    # One try. A throttled request ends the investigation's fetch. No retry loop.
    # Report the reviewed destination and product, never a provider's response text or query.
    source = f"{name} at {urlsplit(url).hostname}"
    try:
        stream = build_opener(LocalRedirects).open(request, timeout=min(45, deadline-time.monotonic()))
    except HTTPError as exc:
        exc.close()
        raise OSError(f"{source} returned HTTP {exc.code}") from None
    except (TimeoutError, URLError) as exc:
        if isinstance(getattr(exc, "reason", exc), TimeoutError):
            raise TimeoutError(f"{source} timed out") from None
        raise OSError(f"{source} was unreachable") from None
    with stream as response:
        length = response.getheader("Content-Length")
        if (response.status != 200 or response.getheader("Content-Encoding", "identity") != "identity"
                or (length and (int(length) > bound or (exact and int(length) != bound)))):
            raise ValueError("Unexpected archive response or changed product size")
        with tempfile.NamedTemporaryFile(dir=directory, delete=False) as output:
            temp = Path(output.name)
            try:
                received = 0
                while True:
                    if time.monotonic() >= deadline:
                        raise TimeoutError("Transfer deadline exceeded")
                    try:
                        block = response.read1(min(65536, bound + 1 - received))
                    except TimeoutError:
                        raise TimeoutError(f"{source} timed out") from None
                    if not block:
                        break
                    received += len(block)
                    meter["transferred"] += len(block)
                    if received > bound:
                        raise ValueError("Product exceeded its bound")
                    output.write(block)
                output.close()
                if length and received != int(length):
                    raise ValueError("Incomplete response")
                yield temp
            finally:
                temp.unlink(missing_ok=True)


@contextmanager
def cache_lock(directory, fetch, investigation):
    if fetch and not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", investigation or ""):
        raise ValueError("Use --investigation with your local investigation ID")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (directory / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


@contextmanager
def reserve(directory, investigation, needed, requests, meter):
    total = sum(p.stat().st_size for p in directory.iterdir() if p.is_file())
    print(f"Estimated transfer {needed} bytes, disk {total+needed} bytes", file=sys.stderr, flush=True)
    if total + needed > MAX_CACHE:
        raise ValueError("Cache full. Remove unpinned products before retrying.")
    if not needed:
        yield
        return
    budget = directory / (".bytes-" + investigation)
    used = int(budget.read_text()) if budget.exists() else 0
    if used + needed + requests > MAX_TRANSFER:
        raise ValueError("Investigation transfer budget exceeded")
    # Reserve one extra byte per request to detect oversize streams, even on interruption.
    before = meter["transferred"]
    budget.write_text(str(used + needed + requests))
    try:
        yield
    finally:
        budget.write_text(str(used + meter["transferred"] - before))


def read_products(directory, ids, fetch, investigation=None):
    if not ids or len(ids) > 8 or len(set(ids)) != len(ids) or set(ids) - PRODUCTS.keys():
        raise ValueError("Select one to eight distinct IDs from list")
    paths = {i: directory / (PRODUCTS[i][1].get("sha256") or "git-" + PRODUCTS[i][1]["blob"])
             for i in ids}
    meter = {"transferred": 0, "hits": 0}
    deadline = time.monotonic() + 180
    with cache_lock(directory, fetch, investigation):
        missing = {}
        for name, path in paths.items():
            product = PRODUCTS[name][1]
            if not path.exists() and fetch:
                missing[name] = path
                continue
            verify(path, product)
            meter["hits"] += 1
        needed = sum(PRODUCTS[name][1]["bytes"] for name in missing)
        with reserve(directory, investigation, needed, len(missing), meter):
            for name, path in missing.items():
                source, product = PRODUCTS[name]
                with download(endpoint(source, product), directory, product["bytes"],
                              meter, deadline, name=name, exact=True) as temp:
                    verify(temp, product)
                    os.replace(temp, path)
    return paths, meter


def check_recipe(rows, path):
    if not path:
        return
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 16384:
        raise ValueError("Expected a small, regular inputs.json")
    requested = json.loads(path.read_bytes())
    if not isinstance(requested, dict) or not isinstance(requested.get("inputs"), list):
        raise ValueError("Malformed input recipe")
    for row in rows:
        expected = [r for r in requested["inputs"] if isinstance(r, dict) and r.get("id") == row["id"]]
        if len(expected) != 1 or any(expected[0].get(k) != v for k, v in row.items()):
            raise ValueError("Published input does not match the reviewed product")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["list", "fetch", "verify", "measure"])
    parser.add_argument("ids", nargs="*")
    parser.add_argument("--cache", type=Path, default=Path.home()/".cache"/"openswarm"/"beyond-neptune")
    parser.add_argument("--investigation")
    parser.add_argument("--match", default="", help="filter the product index by ID or path")
    parser.add_argument("--all", action="store_true", help="show every product in the release index")
    parser.add_argument("--expect", type=Path, help="check the selected IDs against a published inputs.json")
    args = parser.parse_args()
    if args.action == "list":
        for name, (source, p) in PRODUCTS.items():
            if "blob" in p and not (args.match or args.all):
                continue
            if args.match.lower() in f"{name} {p['product']}".lower():
                print(name, p["bytes"], "bytes", p["product"], source["attribution"], source["terms"])
        return
    if args.action == "measure":
        from recovery import control
        paths, _ = read_products(args.cache, ["c009-positions", "392753-science", "392753-mask",
                                             "392753-weight"], False)
        print(json.dumps(control(paths), indent=2))
        return
    paths, meter = read_products(args.cache, args.ids, args.action == "fetch", args.investigation)
    print(json.dumps(dict(metrics=meter, paths={k: str(v) for k, v in paths.items()})), file=sys.stderr)
    rows = [recipe(i, paths[i]) for i in args.ids]
    check_recipe(rows, args.expect)
    print(json.dumps({"inputs": rows}, indent=2))


def timed_out(_signal, _frame):
    raise TimeoutError("Reader deadline exceeded")


if __name__ == "__main__":
    signal.signal(signal.SIGALRM, timed_out)
    signal.alarm(180)
    try:
        main()
    except (ValueError, OSError) as exc:
        sys.exit(f"Gap (no scientific inference): {exc}")
