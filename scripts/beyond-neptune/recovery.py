"""Check bounded primary FITS cutouts and run a local control for a published position."""
import csv
from pathlib import Path
import sys
import warnings

import numpy as np
from astropy.coordinates import SkyCoord
from astropy.io import fits
from astropy.time import Time, TimeDelta
from astropy.wcs import WCS, FITSFixedWarning

# Import only the reviewed peak finder beside this reader, never a participant's code.
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "neptune/baseline"))
from detection import peaks


def planes(paths, exposure):
    hdus = []
    for plane, product in [("science", "image"), ("mask", "dqmask"), ("weight", "wtmap")]:
        path = paths[f"{exposure}-{plane}"]
        with path.open("rb") as stream:
            if stream.read(10) != b"SIMPLE  = ":
                raise ValueError("Expected uncompressed primary FITS")
        with fits.open(path, memmap=False, disable_image_compression=True) as hdul:
            hdu = hdul[0]
            hdr = hdu.header
            if (hdr["NAXIS"] != 2 or not (1 <= hdr["NAXIS1"] <= 512)
                    or not (1 <= hdr["NAXIS2"] <= 512) or hdr["BITPIX"] not in (-32, 32)
                    or hdr["PRODTYPE"] != product or hdr["EXPNUM"] != exposure
                    or not (1 <= hdr["CCDNUM"] <= 62) or hdr.get("WCSAXES", 2) != 2
                    or hdr.get("BSCALE", 1) != 1 or hdr.get("BZERO", 0) != 0
                    or hdr.get("PCOUNT", 0) != 0 or hdr.get("GCOUNT", 1) != 1):
                raise ValueError("Unexpected product or detector")
            size = hdr["NAXIS1"] * hdr["NAXIS2"] * 4
            if hdul.fileinfo(0)["datLoc"] + ((size + 2879) // 2880) * 2880 != path.stat().st_size:
                raise ValueError("Expected one complete FITS plane")
            if hdus and any(hdr[key] != hdus[0].header[key] for key in
                            ("NAXIS1", "NAXIS2", "FILTER", "MJD-OBS", "TIMESYS", "EXPTIME",
                             "PROPID", "CCDNUM", "CTYPE1", "CTYPE2",
                             "CRPIX1", "CRPIX2", "CRVAL1", "CRVAL2", "CD1_1", "CD1_2", "CD2_1", "CD2_2")):
                raise ValueError("Mismatched image, mask or weight")
            hdus.append(hdu.copy())
    header = hdus[0].header
    start = Time(header["MJD-OBS"], format="mjd", scale=header["TIMESYS"].lower())
    mid = start + TimeDelta(float(header["EXPTIME"]) / 2, format="sec")
    good = np.isfinite(hdus[0].data) & (hdus[1].data == 0) & (hdus[2].data > 0) & np.isfinite(hdus[2].data)
    if not good.any():
        raise ValueError("No usable pixels")
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", FITSFixedWarning)
        wcs = WCS(header, naxis=2)
    return wcs, good, hdus, mid.utc.isot + "Z"


def decam(paths):
    wcs, good, hdus, utc = planes(paths, 392753)
    if hdus[0].header["CCDNUM"] != 52:
        raise ValueError("Unexpected control detector")
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", FITSFixedWarning)
        xy = peaks({"hdus": hdus}, {"science": 0, "mask": 1, "weight": 2})
    return wcs, good, SkyCoord(*xy.T, unit="deg"), utc


def measure(wcs, good, detections, position, radius=1.0):
    x, y = wcs.world_to_pixel(position)
    if not np.isfinite([x, y]).all() or not (0 <= x < good.shape[1] and 0 <= y < good.shape[0]):
        return {"result": "off chip"}
    i, j = round(float(x)), round(float(y))
    if (i < 5 or j < 5 or i + 5 >= good.shape[1] or j + 5 >= good.shape[0]
            or not good[j-5:j+6, i-5:i+6].all()):
        return {"result": "incomplete footprint"}
    distances = position.separation(detections).arcsec
    if not len(distances) or distances.min() > radius:
        return {"result": "no peak within control radius"}
    best = detections[distances.argmin()]
    return {"result": "peak", "ra": float(best.ra.deg), "dec": float(best.dec.deg),
            "offsetArcsec": float(distances.min())}


def control(paths):
    with paths["c009-positions"].open(newline="") as stream:
        row, = [r for r in csv.DictReader(stream) if r["exposure"] == "c4d_141229_045156"]
    wcs, good, sources, utc = decam(paths)
    comparison = SkyCoord(float(row["ra"]), float(row["dec"]), unit="deg")
    return {"control": "Published C009 position, not a blind test", "utc": utc, "radiusArcsec": 1,
            "position": measure(wcs, good, sources, comparison),
            "offset": measure(wcs, good, sources, wcs.pixel_to_world(30, 30)),
            "outside": measure(wcs, good, sources, wcs.pixel_to_world(-50, 30))}
