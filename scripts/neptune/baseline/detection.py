"""Conservative short-arc peak linker. No catalogue or field-specific parameters."""
import numpy as np
from astropy.wcs import WCS


def peaks(tile, frame):
    hdus = tile["hdus"]
    hdu = hdus[frame["science"]]
    image = hdu.data.astype(float)
    if "mask" in frame:
        image[(hdus[frame["mask"]].data != 0) | (hdus[frame["weight"]].data <= 0)] = np.nan
    center = np.nanmedian(image)
    scale = 1.4826 * np.nanmedian(abs(image - center))
    smooth = np.nan_to_num((image - center) / max(scale, 1e-6))
    kernel = np.exp(-np.arange(-5, 6)**2 / 6)
    kernel /= np.linalg.norm(kernel)
    for axis in (0, 1):
        smooth = np.apply_along_axis(lambda line: np.convolve(line, kernel, "same"), axis, smooth)
    mask = (smooth > 8) & np.isfinite(image)
    for i in (-1, 0, 1):
        for j in (-1, 0, 1):
            mask &= smooth >= np.roll(smooth, (i, j), (0, 1))
    xy = np.argwhere(mask)[:, ::-1]
    if not len(xy):
        return np.empty((0, 2))
    order = np.argsort(-smooth[mask])[:60]
    return WCS(hdu.header).all_pix2world(xy[order], 0)


def search(tile):
    visits = {}
    for frame in tile["frames"]:
        if frame["usable"] and frame["exposure"] not in visits:
            visits[frame["exposure"]] = (frame, peaks(tile, frame))
    if len(visits) < 3:
        return []
    frames, positions = zip(*visits.values())
    times = np.array([f["mjd"] for f in frames])
    hours = (times - times[0]) * 24
    if hours[-1] < 1 / 3 or any(not len(p) for p in positions):
        return []
    factor = 3600 * np.array([np.cos(np.radians(frames[0]["centre"][1])), 1])
    tracks = []
    for p in positions[0]:
        for q in positions[-1]:
            speed = np.linalg.norm((q - p) * factor) / hours[-1]
            if not 1.6 < speed < 5:
                continue
            path = p + (q - p) * (hours[:, None] / hours[-1])
            sequence = []
            for frame, points, predicted in zip(frames, positions, path):
                errors = np.linalg.norm((points - predicted) * factor, axis=1)
                if errors.min() > 0.34:
                    break
                ra, dec = points[errors.argmin()]
                sequence.append(dict(product=frame["product"], kind="detection",
                                     ra=float(ra), dec=float(dec), sigma=0.15))
            else:
                tracks.append(sequence)
                if len(tracks) == 3:
                    return tracks
    return tracks
