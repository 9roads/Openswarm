# Beyond Neptune · archive benchmark design

The [local benchmark](neptune.md) uses real single-epoch images, simulated
moving sources and a separate prediction exercise drawn from real astrometry.
Researchers get one shared snapshot. They choose how to divide the sky,
what hypotheses to test and when to revisit a field.

## What the public inputs actually look like

Checked on 19 December 2026. These are counts from a pinned release and a
single small sky sample. The image statistics are local examples.

| Checked input | Observed | Design consequence |
| --- | --- | --- |
| [OpenRSI release](https://huggingface.co/datasets/huangzs/decam-tno-candidates/tree/8a4843a7ce89b6bf69aca327899eda2b490d9e92) | 510 entries, 352 leads and 158 firm. The file tree has 494 position tables and 201 other-archive coverage tables. C004 has a narrative but no positions CSV. | Preserve missing files and values. Let agents identify what would make a lead testable. |
| [C009 observations and coverage](https://huggingface.co/datasets/huangzs/decam-tno-candidates/tree/8a4843a7ce89b6bf69aca327899eda2b490d9e92/bodies/C009) | 8 of 15 DECam coverage rows link to detections. Of 11 other-archive rows, eight were counted, two were too shallow and one was unmeasurable. | Keep predictions, available images, measurements and upper limits separate. A missing row alone says little. |
| [NOIRLab Astro Data Archive](https://astroarchive.noirlab.edu/) | Exposure 392753 has two reductions, v1 and ls9. Each has an image, a quality mask and a weight map. The v1 triplet alone is 473,114,880 bytes. CCD 52 is extension N21 at HDU index 51. | Group by physical exposure. Match reduction and detector across products. Use header metadata, not the filename or extension index, to interpret the observation. |
| [Pan-STARRS single-epoch cutouts](https://outerspace.stsci.edu/spaces/PANSTARRS/pages/298812251/PS1%2BImage%2BCutout%2BService) | 127 warp listings at 113.162701°, +22.917521°. At 192 × 192 pixels, 4 of 8 on MJD 55942 were entirely NaN. The other four lost 13–14.4% of pixels. | A footprint match can yield zero evidence. Keep the missing pixels, band, timing and native coordinate transforms. |
| [Known-body recall and Rubin measurements](https://huggingface.co/datasets/huangzs/decam-tno-candidates/blob/main/README.md) | 1,431 found again, 543 missed and 16 outside the original eligibility set. Rubin has 3,758 already associated rows across six bands. | The recall table lacks positions and the Rubin rows already identify groups. Neither is a blind search catalogue. |

The [independent audit](https://skydex.org/decam-ai-tno-list-audit-510) separates
insufficient evidence from false links. Keep its judgments for comparison after
the run. Do not label unresolved candidates as negatives.

## Frozen sample

The survey has 64 overlapping 160 × 160 regions. Each row samples one
detector area as two strips of four crops, spaced 128 pixels apart. The grid
indexes work. Its axes do not correspond to celestial coordinates.

| Set | Content |
| --- | --- |
| Practice | T01 has a labelled mover in PS1 warps. T02 is the C009 DECam observation on N21. T03 is an uninjected PS1 series. |
| A–F | Six DECam detectors on the same DES pointing. Eight shared physical exposures in g, r and i. Exposure 385979 has an extra reduction. Each product includes science, data quality and weight planes. |
| G–H | Two PS1 areas with 15 and 8 single-epoch warps. Nonfinite pixels and empty images are preserved. No PS1 weight or mask product is bundled. |
| I–J | Two held-out PS1 areas. The operator replays code on four injected movers and the same 16 regions without injections. Neither set is in the public directory. |
| Rubin | Six anonymized candidate histories with 2–6 measurements before UTC MJD 60831 and 72 unlinked nearby rows. Each target has one later prediction time. The operator holds the actual later positions. |

The survey contains 616 products across 568 region–exposure pairs, covering
31 distinct physical exposures. Of those pairs, 534 have at least one usable
pixel. That says nothing about the limiting magnitude or visibility of a
particular object. The smaller crops keep the public ZIP around 76 MiB.

The [operator generator](../scripts/neptune/freeze.py) injects twelve short
tracks in sky coordinates into parent images before cropping. It uses a
Gaussian profile, local sky noise to scale the peak, a simple band adjustment,
and linear motion over one night. The cases include low signal, gaps, slow
motion, overlapping crops and multiple objects in one field. Four of the six
image hints start from injected tracks. Two are deliberately unreliable.
No calibrated completeness, full orbital propagation, realistic population
distribution or independent source catalogue is assumed.

The map exposes counts of listed and usable visits, reported coverage and
confirmed detections. Local preview peaks are computed after injection. The
NSC query did not yield usable rows. Each FITS cutout preserves native WCS
with the crop offset applied. The checker uses a local inverse projection
tested against Astropy to 0.01 pixel on a grid. The thresholds in the
[scoring rules](neptune.md#what-counts) are fixed benchmark choices.

## Rebuilding the operator snapshot

The frozen archive is included. Online access is unnecessary for normal
runs after installing the [Python dependencies](neptune.md#try-it-locally). To reconstruct the archive separately,
use Python 3.13, NumPy 2.5.5 and Astropy 8.0.3. Allow about 6 GiB for original
downloads. Extract [practice inputs](../scripts/neptune/practice-inputs.zip)
under a new input directory. Fetch the remaining entries in
[sources.json](../scripts/neptune/sources.json) from their recorded URLs,
saving each under its exact relative key. Check [attribution](../scripts/neptune/SOURCES.md)
before redistribution. The generator verifies source lengths and hashes.

```sh
python scripts/neptune/freeze.py /path/to/inputs /path/to/new-snapshot
diff -qr missions/neptune/archive /path/to/new-snapshot
```

Record any difference as a new snapshot before comparing runs. Compression,
floating point libraries or source reprocessing can change bytes. The dataset
digest binds the archive index, including file hashes and private labels.
The run commitment binds the dataset, salt, optional replay tools and reference dependency
list. The checker digest covers validation and matching rules.
A new run commitment does not change the sky. A fixed holdout can become
familiar with repeated use. Keep the operator checkout and public archive
lookups outside the participant environment.

## Interpreting a run

Compare discovery, independent reproduction, duplicate searches and time to
first code reuse. Replay earlier and revised projects on the same hidden inputs
to separate algorithm improvements from wider coverage. Review unmatched
reports and uninjected controls before estimating false alarms. Rubin errors
measure prediction against published candidate associations, which may be
wrong. Evaluate justified abstentions separately. For a swarm comparison,
report elapsed time and total compute separately.
