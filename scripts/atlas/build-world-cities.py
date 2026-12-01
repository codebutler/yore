"""Build the offline gazetteer from Natural Earth's public-domain 1:50m populated places.

Input: natural-earth-vector v5.1.2, geojson/ne_50m_populated_places_simple.geojson.
Usage: python3 scripts/atlas/build-world-cities.py path/to/download.geojson
"""
import json
from pathlib import Path
import sys

features = json.loads(Path(sys.argv[1]).read_text())["features"]
cities = []
for feature in features:
    p = feature["properties"]
    if p["adm0_a3"] == "USA":
        continue  # The built-in US map carries its own places.
    if not (p["adm0cap"] or p["worldcity"] or p["pop_max"] >= 500_000):
        continue
    lon, lat = feature["geometry"]["coordinates"]
    cities.append(dict(name=p["name"], country=p["adm0name"], lon=round(lon, 4),
                       lat=round(lat, 4), pop=p["pop_max"], cap=bool(p["adm0cap"])))
cities.sort(key=lambda c: -c["pop"])
output = Path(__file__).resolve().parents[2] / "apps/atlas/world-cities.json"
output.write_text(json.dumps(cities, ensure_ascii=False, separators=(",", ":")) + "\n")
