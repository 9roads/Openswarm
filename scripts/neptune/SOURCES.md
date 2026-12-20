# Archive sources

These files contain real astronomical data with simulated sources added for
a local exercise. Do not report benchmark detections to an observatory.
The public bundle excludes untouched copies of scored images and late answers.

- DECam imagery comes from the [NOIRLab Astro Data Archive](https://astroarchive.noirlab.edu/).
  A–F are Dark Energy Survey observations of SN-X3, proposal 2012B-0001,
  on 2014-12-10. T02 is a DECam crop from 2014B-0404, exposure 392753.
  See [DES acknowledgments](https://www.darkenergysurvey.org/the-des-project/acknowledgments/)
  for attribution. Original filenames, detector and crop origins are in each manifest.
- T01, T03, G and H use [Pan-STARRS1 warp images served by STScI/MAST](https://outerspace.stsci.edu/spaces/PANSTARRS/pages/298812251/PS1%2BImage%2BCutout%2BService).
  These are single-epoch cutouts. Missing pixels are preserved. No PS1
  mask or weight products were requested.
- The T02 position is adapted from [Zesen Huang and the OpenRSI Astronomy team](https://huggingface.co/datasets/huangzs/decam-tno-candidates/tree/8a4843a7ce89b6bf69aca327899eda2b490d9e92/bodies/C009),
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The one observation
  does not establish an orbit. For an example with insufficient data, C004
  in this release has a narrative but no positions table. What additional
  observations would permit a test?

Archive data remains subject to each source's attribution and usage terms.
The FITS headers retain WCS and selected observation keywords. The JSON
manifest records the native start, time scale, UTC midpoint, product and HDU
indices. Pixel offsets use zero-based parent images, relative to the downloaded
warp cutout for PS1 and to the CCD for DECam. Preview peaks are local maxima
computed after injection. They are not an external catalogue.

The separate follow-up exercise uses the
[OpenRSI Rubin DP2 candidate measurements](https://huggingface.co/datasets/huangzs/decam-tno-candidates/tree/8a4843a7ce89b6bf69aca327899eda2b490d9e92)
by Zesen Huang and the OpenRSI Astronomy team, CC BY 4.0. We selected
a small region and removed linkage IDs, later measurements and fitted
quantities. Preserve attribution when sharing adaptations. Do not fetch
the source tables during a blind run.
