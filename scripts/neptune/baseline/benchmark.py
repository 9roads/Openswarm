"""Optional adapter for local practice and blind replay."""
import json
import sys
from pathlib import Path

from astropy.io import fits
from detection import search


results = {}
for field in sys.argv[1:]:
    tile = json.loads(Path(f"sky/{field}.json").read_text())
    with fits.open(f"sky/{field}.fits.gz", memmap=False) as hdus:
        tile["hdus"] = hdus
        results[field] = list(search(tile))
print(json.dumps(results, allow_nan=False))
