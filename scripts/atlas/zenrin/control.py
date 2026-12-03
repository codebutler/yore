"""Compare decoded Chizu station points to same-name MLIT N02 station lines."""
import hashlib
import math
import statistics
import sys
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict
from pathlib import Path

from pyproj import Transformer

from verify import files, require, stations


def compare(image, archive):
    members = {
        "7bd63f75dac91106720a4ebfe1630162e25b8166fdab0988bfe679c216ff27f7": "N02-05/N02-05-g.xml",
        "bc981fb8bf9fc39c5d13c919e4f30ff4642f5cb1c65222569a336c0e81d84bbf": "N02-07-g.xml",
        "c5e579faf17e268b9b9e2880b38d09297a95b0f7cfc9967df96ed4b61ed74840": "N02-08-g.xml",
    }
    member = members[hashlib.sha256(archive.read_bytes()).hexdigest()]
    with zipfile.ZipFile(archive) as control:
        root = ET.fromstring(control.read(member))
    curves = {}
    for curve in root.findall("{*}Curve"):
        coords = [float(x) for x in curve.find(".//{*}posList").text.split()]
        curves[curve.attrib["{http://www.opengis.net/gml/3.2}id"]] = (
            statistics.mean(coords[::2]), statistics.mean(coords[1::2]))
    locations = defaultdict(list)
    for station in root.findall("{*}Station"):
        ref = station.find("{*}location").attrib["{http://www.w3.org/1999/xlink}href"]
        locations[station.findtext("{*}stationName")].append(curves[ref[1:]])
    with image.open("rb") as source:
        _, start, size = next(row for row in files(source) if row[0].endswith("/eki_kensaku.dap"))
        source.seek(start * 2048)
        points = list(stations(source.read(size)))
    # Tokyo to JGD2000 (regional three-translation approximation, offline).
    transform = Transformer.from_pipeline(
        "+proj=pipeline +step +proj=unitconvert +xy_in=deg +xy_out=rad "
        "+step +proj=cart +ellps=bessel +step +proj=helmert +x=-146.414 +y=507.337 +z=680.507 "
        "+step +inv +proj=cart +ellps=GRS80 +step +proj=unitconvert +xy_in=rad +xy_out=deg")
    for label in ["raw", "Tokyo to JGD2000"]:
        distances = []
        for name, lon, lat in points:
            if name not in locations:
                continue
            if label != "raw":
                lon, lat = transform.transform(lon, lat)
            distances.append(min(111195 * math.hypot(lat - y, (lon - x) * math.cos(math.radians(lat)))
                                 for y, x in locations[name]))
        if label != "raw":
            expected = {9388: (9317, 9310), 9331: (9194, 9182), 9299: (9219, 9211), 9750: (9466, 9417)}
            require((len(distances), sum(d <= 250 for d in distances)) == expected[len(points)],
                    "station survey counts differ from qualification")
        print(f"{label}: {len(points)} station records, {len(distances)} exact-name matches, "
              f"{sum(d <= 250 for d in distances)} within 250 m, "
              f"{sum(d <= 1000 for d in distances)} within 1 km, median {statistics.median(distances):.1f} m")


if __name__ == "__main__":
    compare(Path(sys.argv[1]), Path(sys.argv[2]))
