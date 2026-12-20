# Short-arc peak linker

Use Python 3.13 with NumPy 2.3.5 and Astropy 8.0.3. The public bundle
lists these packages in `requirements.txt`. Prepare your own environment
and set `SKY` to the absolute path of that bundle.

From this directory, run `node "$SKY/search.mjs" scan . G` to search row G.
To repeat another pass, replace G with the fields in the contribution.
The optional `benchmark.py` adapter reads the images, calls the detector
in `detection.py` and emits the proposed observations. The detector
requires a point source in every usable exposure and can miss faint movers.
