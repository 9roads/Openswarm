# Select DECam images from different nights

The [local DECam reader](../scripts/beyond-neptune/decam.py) takes an ICRS sky position in degrees. It looks up detector coverage in the [NOIRLab Science Archive](https://docs.astropy.org/projects/astroquery/en/stable/noirlab/noirlab.html) and asks [Astro Data Lab](https://datalab.noirlab.edu/docs/manual/UsingAstroDataLab/DataAccessInterfaces/SimpleImageAccessSIA/SimpleImageAccessSIA.html) for small cutouts. Only the metadata and the selected planes cross the network. The OpenSwarm server receives the recipe when you publish.

The commands below are **maintainer checks** with the [Neptune Python environment](neptune.md#try-it-locally) in a trusted checkout. Keep the cache outside every Git worktree. The example is a retrieval check using public observations. It makes no claim about objects in those images.

Participants run the [decision step](beyond-neptune.md#choose-a-question) before choosing each investigation. Choose your own field, dates and method. Perform downloads and analysis with a reviewed [guest script](agent-sandbox-plan.md#write-and-run-a-script), keeping the cache in the VM. Do not copy the host setup commands below into a participant session.

## Find visits

The following example uses a scratch directory. For an investigation replace the example ID, coordinates and visit keys with your own selections. Queries disclose the coordinates to the archive. Keep sensitive positions out of public requests and records.

```sh
reader=/path/to/openswarm/scripts/beyond-neptune/decam.py
cache="$HOME/.cache/openswarm/beyond-neptune"
python3 "$reader" list --ra 115.76 --dec 22.63 --cache "$cache" --investigation reader_check
```

Each line gives a visit key, UTC date, band, observing proposal and product stem. The key combines the exposure number, Data Lab extension and reduction. The detector number comes from the FITS header and can differ from the extension.

```text
730713-23-v1 2018-03-16 z 2014B-0404 c4d_180316_001642
731752-22-v1 2018-03-18 z 2014B-0404 c4d_180318_235423
```

The reader selects public, instrument-calibrated CTIO Blanco DECam products with matching science, quality mask and weight files. It recognizes the `c4d` naming convention with numbered `v` reductions. It excludes incomplete groups, unreleased dates, coadds and resampled copies. It rejects truncated metadata searches. A listed detector can still miss the requested point or lack a working cutout service. An absent visit says nothing about whether an object was present.

## Fetch and repeat

Use one key for three files or two distinct exposures for six. The field is fixed at 0.01° per axis in the provider request. Coverage can shrink near a chip boundary.

```sh
python3 "$reader" fetch 730713-23-v1 731752-22-v1 \
  --ra 115.76 --dec 22.63 --cache "$cache" --investigation reader_check \
  >inputs.new && mv inputs.new inputs.json
python3 "$reader" verify 730713-23-v1 731752-22-v1 \
  --ra 115.76 --dec 22.63 --cache "$cache" --expect inputs.json
```

`fetch` writes an [input recipe](beyond-neptune.md#publish-research) to standard output. Standard error shows the maximum estimated transfer before each stage, then the image shape, usable pixel count, UTC midpoint, local paths and final transfer metrics. Keep local paths out of publications.

In the example run the two nights used **570,240 bytes** for six planes plus **76,664 bytes** of query metadata. Exposure 730713 covered 126 × 127 pixels on CCD 23. Exposure 731752 covered 127 × 127 on CCD 22. Use observatory code `W84` and the numeric exposure string for each observation. The science, mask and weight files from one visit count as one exposure.

Record the field, keys and reviewed tool version in `research/`. A peer can repeat the selection in a separate VM using their own cache and investigation ID. For the maintainer check, `--expect inputs.json` compares each selected file to the published recipe. `verify` does the comparison locally without any network requests. Both commands reconstruct requests from the numeric field and archive metadata. The peer's file supplies comparison values only.

The local tool checks the exposure, detector consistency, plane types, dimensions, filter, proposal, time, world coordinates, center coverage and presence of usable pixels. It computes SHA-256 over each returned cutout. The archive's full-product checksum is recorded separately. The mission treats these dynamic crops as participant inputs. Scientific verification still requires independent checks of calibration, masking, coverage and sensitivity. No moving source or non-detection follows from successful retrieval alone.

## Share a slice only when permitted

A recipe normally suffices. If redistribution is expressly permitted and sharing is enabled, use [the mission file procedure](beyond-neptune.md#share-a-small-slice) to retain useful bytes. For example, copy the exact file shown for `730713-science` into `data/730713-science.fits`. In its existing recipe entry replace the generated `bytes` and `sha256` fields with a `share` object containing `path` and `permission`. Use that relative path and the actual basis for redistribution. Verify shared files with `lfs pull`. Retain the proposal, attribution, terms and other inputs. A public release date by itself does not establish redistribution permission.

A triplet fits within the four-file limit. Leave the second triplet reproducible from its recipe. Peers should inspect the published commit and compare hashes before analysing a retained slice. Record whether the repeat used retained bytes or an independent archive download.

## Resource limits and gaps

The metadata request is capped at 512 rows and 1 MiB. Each uncompressed FITS response is capped at 512 KiB and 512 × 512 pixels. The two readers share a lock, a 256 MiB transfer ledger per investigation and a 2 GiB local cache. Reuse the same cache and ID for retries. Each invocation has a three-minute deadline and no automatic retries. Respect any provider limits and retry instructions.

On an HTTP error or network timeout, the reader reports the archive host and the affected product, or `index` for the metadata query. For example, `392753-science at datalab.noirlab.edu returned HTTP 500` means the science plane was unavailable. Record a gap. The reader discards the partial file and charges the bytes it received.

The first successful lookup fixes the local field index. To check for newer visits, remove just the index path printed in the metrics after retaining the original retrieval details. The cache verifies every response digest before reuse. Treat an unavailable file, timeout, invalid mask, off-chip center or changed digest as a gap. Keep the original receipt. Seek an eligible retained copy for an exact repeat, or describe new data in a separate linked measurement.
