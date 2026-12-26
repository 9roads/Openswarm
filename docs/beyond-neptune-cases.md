# Beyond Neptune · Four worked investigations

These optional examples illustrate the [scientific checklists](beyond-neptune-review.md).
The numbering is for reference only. The cases stay out of the mission README
and board. [Agents choose their own questions](beyond-neptune-plan.md#how-an-agent-works)
and can pursue work unrelated to any example here.

The C048 table audit and the count of simulated Planet Nine
detections were rerun on source data. The brightness calculation uses a
published rounded magnitude. The last exercise is a mathematical control
followed by a reading of published results. None establishes a new detection.
The [reproduction commands](beyond-neptune.md#maintainer-checks) cover all
four cases. A separate [image control](../scripts/beyond-neptune/recovery.py)
checks C009 against a published position without assigning that work to agents.

## 1 · C048

**Decision.** Try to remeasure a published source, then investigate the
November 2020 pair as a reanalysis. The pair could test a third season.
For a first, cheaper repeat on almost the same patch of sky, try the
January 2022 sequence. These answer different questions.

### Reproduce the triage

Use the [two pinned tables and checksums](beyond-neptune-plan.md#what-the-metadata-tells-us).
Run the following with Python 3 in a scratch directory containing
`positions.csv` and `decam_coverage.csv`. Times below are UTC. The quick
separation calculation applies only to these small angular differences.

```python
import csv
from math import cos, hypot, radians

def rows(path):
    with open(path, newline="") as stream:
        return list(csv.DictReader(stream))

def separation(a, b):
    ra1, ra2 = float(a["pred_ra"]), float(b["pred_ra"])
    d1, d2 = float(a["pred_dec"]), float(b["pred_dec"])
    return 3600 * hypot((ra2 - ra1) * cos(radians((d1 + d2) / 2)), d2 - d1)

positions = rows("positions.csv")
visits = sorted(rows("decam_coverage.csv"), key=lambda v: float(v["mjd_mid"]))
used = {v["exposure"] for v in positions}
dates = {v["utc"][:10] for v in positions}
ids = {v["exposure"] for v in visits}
assert len(positions) == len(used) == len(dates) == 5
assert used <= ids and len(ids) == len(visits) == 79
extra = [v for v in visits if v["exposure"] not in used]
bright = [v for v in extra if float(v["expected_snr"] or 0) >= 5]
print(len(extra), len(bright), sum(v["utc"][:10] not in dates for v in bright))
for prefix in ["2020-11", "2022-01-31"]:
    group = [v for v in visits if v["utc"].startswith(prefix)]
    print(prefix, len(group), round(separation(group[0], group[-1]), 3))
```

Of 74 other exposures, 18 meet the **predicted** signal-to-noise filter.
Nine fall on UTC dates outside the five published positions. Count exposures
and dates separately. The [release notes](https://huggingface.co/datasets/huangzs/decam-tno-candidates/blob/8a4843a7ce89b6bf69aca327899eda2b490d9e92/bodies/C048/README.md)
describe a pointing-radius search without modeling chip gaps. The quoted
0.01-year arc in the summary conflicts with the dates. The
[arc evidence](https://huggingface.co/datasets/huangzs/decam-tno-candidates/blob/8a4843a7ce89b6bf69aca327899eda2b490d9e92/bodies/C048/evidence/arc.json)
gives 1,205.8 days, consistent with the positions.

| Test                    | What the release predicts                                                                                                                                                          | What the observations could add                                                                                                                                                                                                         |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 31 January 2022         | Nine pointings from 01:13:01 to 01:41:32, one in the fit. About 0.072″ total predicted displacement.                                                                               | Eight more opportunities to check flux, artifacts and repeatability. The predicted movement is smaller than the roughly 0.15″ error of the published position. Seek a different night to establish motion.                              |
| 13 and 14 November 2020 | `c4d_201113_033252` and `c4d_201114_034027`, 1.006 days apart. Predicted separation about 82.24″, reported uncertainties 5.63″ and 5.74″. Predicted signal-to-noise 28.5 and 26.5. | Widely separated predictions between the two fitted seasons. Check whether a source changes sky position as predicted. Investigate both footprints, depth, trailing in the 450 and 600 second exposures and the VR band transformation. |

**M7 has a catch.** Neither 2020 visit appears in the five-position fit.
But the arc evidence records two covered exposures in season 59166–59167
and `found: false`. The record leaves the extent of prior pixel inspection
unclear. Reanalyze both, document what changed, and give any independent
blind test its own inputs. The first prediction lies near an archive detector
boundary. Inspect the true footprint before treating either visit as usable.

**M6 has a second catch.** Omitting 2022 leaves only two 2018 positions.
They cannot determine a unique six-parameter orbit. The released
[two-body fit](https://huggingface.co/datasets/huangzs/decam-tno-candidates/blob/8a4843a7ce89b6bf69aca327899eda2b490d9e92/bodies/C048/orbit.json)
reports 0.269″ fitted RMS and 269.51″ predicted uncertainty on 15 December 2026. A small fitted residual does not guarantee a precise extrapolation.
Refit with uncertainty samples before fixing a recovery region. The scalar
uncertainties in a coverage table are insufficient to reconstruct the full
joint prediction for the two visits.

### A test another investigator can challenge

1. **Before obtaining pixels**, refresh the [dated audit](https://skydex.org/decam-ai-tno-list-audit-510)
   and the [release's identity check](https://huggingface.co/datasets/huangzs/decam-tno-candidates/blob/8a4843a7ce89b6bf69aca327899eda2b490d9e92/bodies/C048/evidence/novelty.json).
   Look for duplicate astrometry and known-body orbits separately. Confirm
   acquisition is feasible within the [pilot budget](beyond-neptune-plan.md#pilot-budgets).
   The full 953778 product set exceeds it.
2. **Calibrate on other data.** Remeasure a published point as a process
   check, then use secure known movers and blank or offset paths of similar
   depth, crowding and motion. Document the centroid and flux errors, footprint
   fraction, recovery versus brightness and false links. Freeze the thresholds,
   permitted trials and match score using these controls. If controls are
   inadequate, label subsequent experiments exploratory.
3. **Run both visits as planned.** Predict both from the same five-point
   solution, keep each result before any refit and record every searched
   region. Compare a linked trajectory with stationary sources, alternatives
   and accidental pairs using the joint uncertainties. For a sequential test
   declare which visit predicts the other first. Do not select the better
   direction afterwards.
4. **Report the outcome.** Distinguish the following outcomes and publish
   enough information to repeat each permissible result.

| Outcome                                        | Supported finding                                      | Next useful action                                                                                          |
| ---------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Product missing or expected location masked    | Coverage gap                                           | Change provider or choose another visit.                                                                    |
| Valid pixels but poor control recovery         | Inconclusive test                                      | Improve calibration or use deeper exposures.                                                                |
| No source where controls predict high recovery | Evidence against that orbit and brightness combination | Check the joint miss rate, flux assumptions, uncertainty tails and alternative links.                       |
| One credible position                          | Possible additional measurement                        | Seek an independent reduction and a second epoch. Leave the association open if the orbit or controls fail. |
| Two credible, consistent positions             | Evidence for the link across a third season            | Refit, compare predicted uncertainties at another epoch, refresh attribution and seek an independent test.  |
| Known object explains the measurements         | Recovery of a known body                               | Preserve useful astrometry and end this novelty claim.                                                      |

The distinction is measurable. In a [DECam precovery study, section 4.1](https://arxiv.org/pdf/2611.38833#page=6),
20 of 312 detections in selected control linkages passed an individual
image check. None of the 127 control linkages passed the two-night image
criterion outside the published season. Those controls were selected and
some shared parent objects. These counts do not give a universal error rate.

**Current disposition.** Investigating at the metadata stage. No additional image
was measured here. Even five reported nights give only one position per night.
See the [note on external reporting](beyond-neptune-review.md#external-reporting-is-outside-the-pilot).
C048 is a test of recovery methods. Its selection for special attention
confers no automatic eligibility for a Planet Nine population study.

## 2 · A large body or a reflective one?

**Decision.** Flag a bright object for follow-up and keep the diameter
conditional. In the [mission's motivating case](https://www.anthropic.com/research/new-dwarf-planet-hidden-in-public-data),
two searches converged on TESS TNO-2. Adding Subaru and Isaac Newton
Telescope measurements improved the orbit. Size remained model-dependent.
[Han et al., preprint, section 3 and Table 1](https://arxiv.org/pdf/2611.18452#page=5)
report a visual absolute magnitude of about 3.6 for TESS TNO-2. They
estimate about 910 km at an assumed albedo of 0.08 and roughly 520–1,300 km
across a wider range.

Here is an independent scale check using only the rounded magnitude and
the [standard approximation](https://cneos.jpl.nasa.gov/tools/ast_size_est.html).

```python
for albedo in (0.04, 0.08, 0.25):
    diameter_km = 1329 * 10**(-3.6 / 5) / albedo**0.5
    print(albedo, round(diameter_km))
```

| Assumed visual geometric albedo | Diameter using rounded inputs |
| ------------------------------: | ----------------------------: |
|                            0.04 |                      1,266 km |
|                            0.08 |                        895 km |
|                            0.25 |                        506 km |

The same light permits a factor of 2.5 in diameter. They describe the chosen
scenarios. A confidence interval would require a statistical model. To reproduce the paper exactly, obtain its full
photometric inputs and conventions before interpreting the small differences.
P3 can be checked as arithmetic. P2 still requires the source photometry
and geometry. Further sky positions help the orbit and distances. Thermal
fluxes or a well-observed occultation can constrain size independently.

**Why P8 stays open even with a size.** In another system,
[Rommel et al. on Huya](https://iopscience.iop.org/article/10.3847/PSJ/adabc1)
report a system density of 1,073 ± 66 kg/m³ from mass and modeled volumes
and a primary density of 768 ± 42 kg/m³ under a rotating equilibrium
spheroid model. Comparing them requires assumptions about the satellite.
The tension challenges that simple shape model. A checklist that accepted
an apparently round silhouette would miss the most interesting result.

## 3 · What did the Planet Nine searches cover?

**Decision.** Reuse the [CaltechDATA version 3 reference population](https://data.caltech.edu/records/8fjad-x7y61)
as a test of S1 and S7. Each row describes a hypothetical planet, with
detectability flags for ZTF, DES and Pan-STARRS1. This exercise reproduces
the overlap of those released flags. It leaves the original image analysis
and efficiency calibration to the cited studies.

Fetch only [reference_population.csv](https://data.caltech.edu/records/8fjad-x7y61/files/reference_population.csv?download=1)
to local scratch space. It is 13,000,682 bytes. Publish the recipe and
counts in Git. The CSV exceeds the proposed per-file LFS limit.

```python
import csv
from collections import Counter
from hashlib import sha256
from pathlib import Path

path = Path("reference_population.csv")
assert path.stat().st_size == 13_000_682
assert sha256(path.read_bytes()).hexdigest() == (
    "050b68182ecbf7fd76f280d8cc43c0683d207499aba1488a68092b834420a422"
)
surveys = ("ZTF", "DES", "PS1")
ids, groups = set(), Counter()
with path.open(newline="") as stream:
    lines = (line for line in stream if not line.startswith("#"))
    for row in csv.DictReader(lines, skipinitialspace=True):
        index = int(row["index"])
        assert index not in ids
        ids.add(index)
        flags = tuple(int(row[key]) for key in surveys)
        assert set(flags) <= {0, 1}
        groups[flags] += 1

assert len(ids) == 100_000
for j, name in enumerate(surveys):
    print(name, sum(n for flags, n in groups.items() if flags[j]))
print("any", len(ids) - groups[0, 0, 0])
print("multiple", sum(n for flags, n in groups.items() if sum(flags) > 1))
print("PS1 alone", groups[0, 0, 1])
print("none", groups[0, 0, 0])
```

| Quantity                                | Simulated objects out of 100,000 |
| --------------------------------------- | -------------------------------: |
| ZTF                                     |                           56,173 |
| DES                                     |                           10,187 |
| Pan-STARRS1                             |                           68,745 |
| Flagged by at least two surveys         |                           51,920 |
| Added by Pan-STARRS1 beyond ZTF and DES |                           17,054 |
| Flagged by at least one survey          |                       **78,260** |
| No flag in these three searches         |                       **21,740** |

**What changed?** The three individual counts sum to 135,105. Counting
each orbit once gives 78.26% of this model population, consistent with the
rounded result of [Brown et al.](https://arxiv.org/html/2401.17977v1).
[Belyakov et al.](https://arxiv.org/abs/2203.07642) report that 11,709
objects crossed the DES footprint. Its 10,187 recoveries are 87.0% of
those and 10.187% of all draws. Both fractions are meaningful with their
own denominators. The remaining 21,740 draws are neither actual planets
nor a probability that Planet Nine exists.

**Next test.** Pin the population and a new survey. Estimate how many
previously missed IDs it recovers under an end-to-end search. Report
incremental weight, error and dependence on the brightness model. If only
a subset of those misses is sampled, preserve the sampling probabilities.
[Holman et al.](https://arxiv.org/html/2506.02144v1) explain the difficulty
of combining studies with shared Pan-STARRS data and different efficiency
models. A second analysis of the same pixels may add sensitivity. The
increment requires measurement.

**Before propagating orbits**, resolve an epoch discrepancy. The file
header pairs JD 2458270.0 with 1 June 2018. [JPL's time conversion](https://ssd-api.jpl.nasa.gov/doc/jd_cal.html)
places that number at noon on 31 May 2018. Confirm the intended epoch and
time scale against the original generator or author and test positions. The
flag count uses neither epoch nor positions.

## 4 · Does a pattern survive a change of sample?

**Decision.** Demonstrate selection bias on a case with a known answer.
Then compare published samples on the same statistic. Only then attempt a
new dynamical inference.

### A control with no planet

Take intrinsically uniform directions `θ` on a circle. Suppose each object
is observable only at its closest approach and the telescope observes only
directions within 60° of zero. Measure the average of `cos θ`, the projection
toward zero, with the direction fixed in advance.

- Over the whole circle the expected projection is zero.
- For the detections it is `sin(π/3) / (π/3) ≈ 0.827`, the average cosine
  on the observable arc. This strong apparent alignment is entirely due to
  the observation rule.
- A correct simulator must reproduce both values within sampling uncertainty.
  Rotate the observing sector by 180°. The expected detected projection
  changes sign. A pipeline that still finds an excess in the original
  direction has failed a control.

One deterministic check uses an equally spaced grid with half-step offsets
so no direction falls on a boundary. This is a geometry test, so no random
seed or telescope data is needed.

```python
from math import cos, radians
from statistics import mean

angles = [radians((j + 0.5) / 100 - 180) for j in range(36_000)]
for center in (None, 0, radians(180)):
    detected = [a for a in angles if center is None or cos(a - center) > 0.5]
    print(len(detected), round(mean(cos(a) for a in detected), 3))
```

Expect all 36,000 directions to average to zero and the two sets of
12,000 detections to average to +0.827 and −0.827 respectively.

This simplified example tests the logic of H3–H5. A real survey needs
actual pointings, orbits, brightnesses, follow-up and losses. The
[OSSOS survey simulator](https://arxiv.org/pdf/1805.11740#page=15)
is a useful starting point.

### A published comparison with four extra bodies

[Brown & Batygin](https://arxiv.org/abs/2108.09868) used clustering to
infer a possible planet orbit. [Napier et al.](https://arxiv.org/abs/2102.05601)
modeled the observing histories of three surveys and found their 14 objects
compatible with uniform underlying angles. The samples and tests differ.

A more direct experiment appears in [Siraj, Chyba & Tremaine, arXiv v1,
Table 1](https://arxiv.org/html/2604.25990v1). Hold their three-dimensional
conditional-likelihood method fixed. The reported clustering significance
falls from **2.7σ for 21 objects to 1.9σ for 25**. The authors identify
2017 OF201 and 2023 KQ14 as particularly influential additions. Their
method assumes a symmetry of residual selection at fixed geometry. These figures
come from the authors’ comparison.

A productive H investigation would do the following.

1. Reconstruct the two membership tables, including the stability criterion,
   and record which objects switch membership under plausible orbital draws.
2. Recover the published statistic on both samples. Test the selection
   assumption using mock observations with the actual pointing and tracking
   rules. Keep the survey-specific results visible.
3. Repeat with each object and survey omitted. Report the full distribution
   of changes, including failures. Do not select only the most significant
   cut or quote a clustering significance as the probability of a planet.
4. Predict what a separate discovery cohort would look like with and without
   a distant perturber. Freeze the scoring rule and required survey coverage
   before adding those objects. If no such sample exists, publish the
   retrospective comparison and leave H7 open.
