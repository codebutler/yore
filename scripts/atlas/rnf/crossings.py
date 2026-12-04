"""Inspect shared endpoints on Highway 401 in Toronto at Atlas' tile precision."""

import json
import sys
from collections import defaultdict
from pathlib import Path

directory = Path(sys.argv[1])
streets = {"Bathurst ST", "Avenue RD", "Yonge ST"}
ends = defaultdict(set)
for i in range(int((directory / "count").read_text())):
    batch = (directory / f"roads-{i}.json").read_bytes()
    if b'"401 HWY"' not in batch and not any(
        json.dumps(s).encode() in batch for s in streets
    ):
        continue
    for row in json.loads(batch):
        for lon, lat in (row["points"][0], row["points"][-1]):
            if -79.45 < lon < -79.40 and 43.73 < lat < 43.76:
                ends[round(lon, 6), round(lat, 6)].update(row["names"])

for coordinate, names in sorted(ends.items()):
    if "401 HWY" in names and names & streets:
        print(coordinate, ", ".join(sorted(names)))
    elif "401 HWY" in names and any("RAMP" in name for name in names):
        print("Ramp connection", coordinate, ", ".join(sorted(names)))
