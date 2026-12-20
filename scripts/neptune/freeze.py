"""Offline operator tool. Freeze verified detector crops and an operator-only answer key."""
import base64
import csv
import gzip
from functools import cache
import hashlib
import io
import json
from pathlib import Path
import sys
import warnings

import numpy as np
from astropy.io import fits
from astropy.time import Time
from astropy.wcs import WCS, FITSFixedWarning
from astropy.utils.exceptions import AstropyWarning

warnings.filterwarnings("ignore", category=FITSFixedWarning)
warnings.filterwarnings("ignore", message="The following header keyword is invalid", category=AstropyWarning)
SIZE = 160
STRIDE = 128
RAW, DEST = map(Path, sys.argv[1:])
DEST.mkdir(exist_ok=True, parents=True)
files = json.loads(Path(__file__).with_name("sources.json").read_text())
index = {"fields": {}, "catalogue": [], "sources": files}


def digest(data):
    return hashlib.sha256(data).hexdigest()


@cache
def source(name):
    path = RAW / name
    with path.open("rb") as stream:
        checksum = hashlib.file_digest(stream, "sha256").hexdigest()
    if path.stat().st_size != files[name]["bytes"] or checksum != files[name]["sha256"]:
        raise ValueError(f"Unverified archive product {name}")
    return path


def visit(path, detector, offset=(0, 0)):
    decam = path.name.startswith("c4d")
    planes = {}
    kinds = {"science": "ooi", "mask": "ood", "weight": "oow"} if decam else {"science": ""}
    for kind, token in kinds.items():
        name = path.name.replace("_ooi_", f"_{token}_")
        with fits.open(source(str(path.with_name(name).relative_to(RAW)))) as hdus:
            primary = hdus[0].header
            hdu = hdus[detector] if len(hdus) > 1 else hdus[0]
            x, y = offset
            planes[kind] = hdu.section[y:y+768, x:x+768].copy() if len(hdus)>1 else hdu.data.copy()
            if kind != "science":
                if primary["EXPNUM"] != exp or hdu.header["CCDNUM"] != ccd:
                    raise ValueError("Mismatched detector or exposure")
                continue
            h = hdu.header
            w = WCS(h, naxis=2)
            w.wcs.crpix -= offset
            dur = float(primary["EXPTIME"])
            scale = primary.get("TIMESYS", "UTC")
            start = float(primary["MJD-OBS"])
            mid = Time(start, format="mjd", scale=scale.lower()).utc.mjd + dur / 172800
            if decam:
                exp = primary["EXPNUM"]
                ccd = h["CCDNUM"]
                band = primary["FILTER"].split()[0]
                reduction = path.name.split(".")[0].split("_")[-1]
                width = np.clip(float(h.get("FWHM", 4)) / 2.355, 1.15, 2.8)
            else:
                exp = path.name.split(".wrp.")[1].removesuffix(".fits")
                band = h["FPA.FILTER"].split(".")[0]
                reduction = "warp"
                width = 1.9
    good = np.isfinite(planes["science"])
    if decam:
        good &= (planes["mask"] == 0) & (planes["weight"] > 0)
    meta = dict(product=f"{exp}-{reduction}", exposure=str(exp), detector=detector,
                reduction=reduction, name=path.name, band=band, seconds=dur,
                mjd=float(mid), timeScale=scale, start=start)
    return dict(meta=meta, wcs=w, planes=planes, good=good, width=width, offset=offset)


def noise(a):
    background = np.median(a)
    return background, max(1e-6, float(1.4826 * np.median(np.abs(a - background))))


def measurement(frame, ra, dec):
    return dict(product=frame["meta"]["product"], kind="detection",
                ra=round(float(ra), 9), dec=round(float(dec), 9), sigma=0.1)


def inject(visits, origin, family, rng, overlap=False):
    # Work in sky coordinates on the parent detector, before slicing any regions.
    speed, peak = {"bright": (3.4, 8), "faint": (3.0, 1.45), "slow": (1.3, 5),
                   "intermittent": (3.6, 3.8)}[family]
    angle = rng.uniform(-0.45, 0.45)
    t0 = visits[0]["meta"]["mjd"]
    for _ in range(500):
        x, y = rng.uniform(32, SIZE - 32, 2)
        if overlap:
            x = SIZE - 16
        ra, dec = visits[0]["wcs"].all_pix2world([np.array(origin) + [x, y]], 0)[0]
        hits = []
        for v in visits:
            dt = (v["meta"]["mjd"] - t0) * 24
            r = ra - speed * dt * np.cos(angle) / (3600 * np.cos(np.radians(dec)))
            d = dec + speed * dt * np.sin(angle) / 3600
            u, z = v["wcs"].all_world2pix([[r, d]], 0)[0]
            if not (6 < u-origin[0] < SIZE-6 and 6 < z-origin[1] < SIZE-6):
                continue
            if v["good"][round(z)-2:round(z)+3, round(u)-2:round(u)+3].all():
                hits.append((v, u, z, measurement(v, r, d)))
        unique = {v["meta"]["exposure"] for v, *_ in hits}
        if len(unique) >= 4 and hits[-1][0]["meta"]["mjd"] - hits[0][0]["meta"]["mjd"] >= 0.024:
            break
    else:
        raise ValueError(f"No observable trajectory at {origin}")
    times = sorted({v["meta"]["mjd"] for v, *_ in hits})
    omitted = {times[1]} if family == "intermittent" else set()
    points = []
    for v, x, y, point in hits:
        m = v["meta"]
        if m["mjd"] in omitted:
            continue
        a = v["planes"]["science"]
        i, j = round(x), round(y)
        patch = np.s_[j-12:j+13, i-12:i+13]
        sigma = noise(a[patch][v["good"][patch]])[1]
        yy, xx = np.mgrid[j-12:j+13, i-12:i+13]
        profile = np.exp(-((xx-x)**2 + (yy-y)**2) / (2 * v["width"]**2))
        a[patch] += np.where(v["good"][patch], profile * peak * sigma * (0.78 if m["band"] == "g" else 1), 0)
        points.append(point)
    return points


def projection(w, size):
    # Compact local inverse WCS for the browser and checker. Validate away from fit points.
    def samples(n):
        xy = np.array(np.meshgrid(*([np.linspace(0, size-1, n)]*2))).reshape(2, -1).T
        a, b = ((w.all_pix2world(xy, 0) - centre)*3600).T
        return xy, np.stack([np.ones(len(a)), a, b, a*a, a*b, b*b], axis=1)
    centre = w.all_pix2world([[size/2, size/2]], 0)[0]
    xy, design = samples(5)
    inv = np.linalg.lstsq(design, xy, rcond=None)[0]
    xy, design = samples(13)
    if np.max(abs(design @ inv - xy)) > 0.01:
        raise ValueError("WCS distortion exceeds preview tolerance")
    return dict(centre=centre.tolist(), inverse=inv.T.tolist())


def freeze(field, visits, origin, size=SIZE, lead=None):
    hdus = fits.HDUList([fits.PrimaryHDU()])
    frames, previews = [], []
    x, y = origin
    crop = np.s_[y:y+size, x:x+size]
    for v in visits:
        m = v["meta"].copy()
        w = v["wcs"].deepcopy()
        w.wcs.crpix -= origin
        m.update(projection(w, size))
        m["offset"] = [v["offset"][0]+x, v["offset"][1]+y]
        h = w.to_header(relax=True)
        h.update({"EXPTIME": m["seconds"], "FILTER": m["band"], "TIMESYS": m["timeScale"],
                  "MJD-OBS": m["start"], "PRODUCT": m["product"], "DETECTOR": m["detector"]})
        for kind, plane in v["planes"].items():
            m[kind] = len(hdus)
            hdus.append(fits.ImageHDU(plane[crop], h, name=kind))
        a = v["planes"]["science"][crop]
        good = v["good"][crop]
        m["usable"] = int(good.sum())
        m["valid"] = base64.b64encode(np.packbits(good, bitorder="little")).decode()
        frames.append(m)
        bg, sd = noise(a[good]) if good.any() else (0, 1)
        display = np.where(good, np.clip(49 + (a-bg)*8/sd, 1, 255), 0).astype("u1")
        peaks = (display > 89)
        for axis in (0, 1):
            for shift in (-1, 1):
                peaks &= display >= np.roll(display, shift, axis)
        previews.append(dict(pixels=base64.b64encode(display).decode(),
                             sources=np.argwhere(peaks)[:200, ::-1].tolist()))
    data = io.BytesIO()
    hdus.writeto(data)
    packed = gzip.compress(data.getvalue(), compresslevel=5, mtime=0)
    preview = gzip.compress(json.dumps(previews).encode(), mtime=0)
    (DEST / f"{field}.fits.gz").write_bytes(packed)
    (DEST / f"{field}.preview.gz").write_bytes(preview)
    index["fields"][field] = dict(id=field, size=size, frames=frames, lead=lead,
        archive="DECam" if "mask" in frames[0] else "PS1", bytes=len(packed),
        sha256=digest(packed), preview=digest(preview))


def label(field, family, points):
    key = digest(json.dumps(points).encode())[:5]
    scopes = ["planet-nine"] if family == "slow" else ["icy-bodies"]
    if family == "bright":
        scopes.append("dwarf-planets")
    index["catalogue"].append(dict(id=f"{field}-{key}", field=field, family=family,
                                  measurements=points, scopes=scopes))


def area(row, visits, objects, leads):
    visits.sort(key=lambda v: v["meta"]["mjd"])
    rng = np.random.default_rng(1289 + ord(row))
    def origin(col):
        return (112 + (col-1) % 4 * STRIDE, 240 + (col-1)//4 * STRIDE)
    # Paired negative controls have exactly the same masks, stars and cadence.
    if row in ("I", "J"):
        for col in range(1, 9):
            freeze(f"control-{row}{col:02}", visits, origin(col))
    for col, family in objects:
        field = f"{row}{col:02}"
        points = inject(visits, origin(col), family, rng, row == "B" and col == 2)
        label(field, family, points)
        if col in leads:
            leads[col] = [p for p in points if not p["product"].endswith("ls9")][:2]
    for col in range(1, 9):
        if col in leads and not leads[col]:
            leads[col] = [measurement(v, *v["wcs"].all_pix2world([np.array(origin(col)) + [62+i*2, 70]], 0)[0])
                          for i, v in enumerate([v for v in visits if v["good"].any()][:2])]
        freeze(f"{row}{col:02}", visits, origin(col), lead=leads.get(col))


def practice():
    def ps(names):
        return sorted([visit(source(name), "1790.071") for name in names], key=lambda v: v["meta"]["mjd"])
    visits = ps(n for n in files if n.startswith("practice/exercise/"))
    freeze("T01", visits, (0, 0), 192)
    answers = {r["file"]: r for r in csv.DictReader(source("practice/answers.csv").open())}
    label("T01", "bright", [measurement(v, float(a["ra_deg"]), float(a["dec_deg"]))
        for v in visits if (a := answers.get(v["meta"]["name"]))])
    real = visit(source(next(n for n in files if n.startswith("practice/decam/") and "_ooi_" in n)), "N21")
    row = next(csv.DictReader(source("practice/openrsi/C009/positions.csv").open()))
    real["offset"] = (638, 520)  # Original N21 origin, already applied to the practice WCS.
    freeze("T02", [real], (0, 0), 384, [measurement(real, float(row["ra"]), float(row["dec"]))])
    visits = ps(n for n in files if n.startswith("practice/ps1/"))
    freeze("T03", visits, (0, 0), 192)


def followup():
    # A common cutoff prevents other leads or the background rows leaking a later position.
    cutoff = 60831
    targets = ["R-m11_50-1126", "R-m12_48-1428", "R-m12_49-1453",
               "R-m12_49-1498", "R-m12_49-1511", "R-m12_49-1513"]
    with source("rubin_detections.csv").open() as stream:
        entries = sorted(csv.DictReader(stream), key=lambda r: float(r["mjd_utc"]))
    tracks, nearby = {}, []
    for r in entries:
        point = dict(mjd=float(r["mjd_utc"]), ra=float(r["ra_deg"]), dec=float(r["dec_deg"]),
                     sigma=float(r["sigma_arcsec"]), band=r["band"], visit=r["visit"])
        if r["rubin_id"] in targets:
            tracks.setdefault(r["rubin_id"], []).append(point)
        elif point["mjd"] < cutoff and 220 < point["ra"] < 230 and -42 < point["dec"] < -35:
            nearby.append(point)
    leads, withheld = [], {}
    for i, target in enumerate(targets, 1):
        key = f"R{i:02}"
        points = tracks[target]
        early = [p for p in points if p["mjd"] < cutoff]
        late = next(p for p in points if p["mjd"] >= cutoff)
        if len(early) < 2:
            raise ValueError("Insufficient early astrometry")
        leads.append(dict(id=key, observations=early, predictMjd=late["mjd"]))
        withheld[key] = dict(source=target, measurement=late)
    return dict(prompt=dict(site="X05", cutoffMjd=cutoff, leads=leads, nearby=nearby), withheld=withheld)


index["followup"] = followup()
practice()

for row, night, objects, leads in [
    ("G", 55191, [(3, "faint"), (7, "bright")], {3: None}),
    ("H", 56088, [(5, "bright")], {1: None}),
    ("I", 55665, [(4, "bright"), (8, "faint")], {}),
    ("J", 55631, [(5, "intermittent"), (2, "slow")], {}),
]:
    names = [name for name in files if f".{night}_" in name]
    area(row, [visit(RAW / n, ".".join(n.split(".")[3:5])) for n in names], objects, leads)

for row, detector, objects, leads in [
    ("A", "S25", [(4, "bright"), (4, "slow")], {4: None}),
    ("B", "N12", [(2, "intermittent")], {6: None}),
    ("C", "S1", [(1, "bright"), (6, "faint")], {1: None}),
    ("D", "N24", [(3, "slow")], {}),
    ("E", "S14", [(8, "intermittent"), (1, "faint")], {8: None}),
    ("F", "N6", [(5, "bright")], {}),
]:
    names = [name for name in files if name.startswith("raw/c4d") and "_ooi_" in name]
    if len(names) != 9:
        raise ValueError("Incomplete DECam series")
    area(row, [visit(RAW / n, detector, (640, 1664)) for n in names], objects, leads)

(DEST / "index.json").write_text(json.dumps(index, sort_keys=True, allow_nan=False) + "\n")
