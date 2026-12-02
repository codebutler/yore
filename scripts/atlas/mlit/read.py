"""Convert pinned MLIT archives to dated lines in Atlas longitude/latitude order."""
import json
import sys
import xml.etree.ElementTree as ET
from pathlib import Path, PureWindowsPath
from zipfile import ZipFile

from pyproj import Transformer

G = "{http://www.opengis.net/gml/3.2}"
K = "{http://nlftp.mlit.go.jp/ksj/schemas/ksj-app}"
HREF = "{http://www.w3.org/1999/xlink}href"
# N03's historical survey predates the annual municipal series.
SNAPSHOTS = (1920, 1950, 1955, 1960, 1965, 1970, 1975, 1980, 1985, 1995, 2000, 2006, 2007, *range(2009, 2024))
LAYERS = {K + "RailroadSection2": "rail", K + "Station2": "station",
          K + "HighwaySection": "interstate"}


def gml_namespace(root):
    # The 2022 N03 edition uses the schema document URL as its namespace.
    return G if G + "id" in root.attrib else "{http://schemas.opengis.net/gml/3.2.1/gml.xsd}"


def dataset(archive, boundary):
    with ZipFile(archive) as z:
        member, = [n for n in z.namelist() if n.endswith(".xml") and
                   (PureWindowsPath(n).name.startswith("N03-") if boundary else n.startswith("UTF-8/"))]
        with z.open(member) as xml:
            root = ET.parse(xml).getroot()
    crs = root.find(".//" + gml_namespace(root) + "EnvelopeWithTimePeriod").attrib["srsName"]
    epsg = {"JGD2000 / (B, L)": 4612, "JGD2011 / (B, L)": 6668}[crs]
    return root, Transformer.from_crs(epsg, 4326, always_xy=True, allow_ballpark=False)


def geometries(root, transform):
    ns = gml_namespace(root)
    for obj in root:
        if obj.tag not in (ns + "Point", ns + "Curve"):
            continue
        nodes = obj.findall(".//" + ns + ("pos" if obj.tag == ns + "Point" else "posList"))
        coords = []
        for node in nodes:
            ordinates = list(map(float, node.text.split()))
            lat, lon = ordinates[::2], ordinates[1::2]
            x, y = transform.transform(lon, lat, errcheck=True)
            coords.extend((round(a * 1e6), round(b * 1e6)) for a, b in zip(x, y, strict=True))
        if not coords:
            raise ValueError(f"Empty geometry {obj.attrib}")
        yield obj.attrib[ns + "id"], tuple(coords)


def record(layer, coords, start, until):
    return {"layer": layer, "line": coords, "building": None, "from": start, "until": until}


def transport(archive):
    root, transform = dataset(archive, False)
    geometry = dict(geometries(root, transform))
    for obj in root:
        layer = LAYERS.get(obj.tag)
        if not layer:
            continue
        if layer == "rail" and obj.findtext(K + "int") == "1":
            layer = "shinkansen"
        start = int(obj.findtext(".//" + G + "beginPosition"))
        end = int(obj.findtext(".//" + G + "endPosition"))
        # MLIT 999 means unknown at either end. 9999 means still present.
        if 999 in (start, end):
            continue
        start, end = max(1950, start), min(2022, end)
        if start <= end:
            coords = geometry[obj.find(K + "loc").attrib[HREF][1:]]
            # ATH1 retains both endpoints. A station has coincident endpoints.
            yield record(layer, coords * 2 if layer == "station" else coords, start, end + 1)


def snapshot(archive):
    date = archive.name.split("_")[0][4:]
    if len(date) == 8:
        return int(date[:4])
    # The fiscal 2006 file represents 2 April 2006. The archive names for
    # 1920 and 2000 each use only two year digits.
    if date == "06":
        return 2006
    year = int(date[:2])
    return (1900 if 20 <= year else 2000) + year


def boundaries(archives):
    # The GML stores shared boundary arcs once. Merge an identical arc across
    # adjacent surveys only. A missing prefecture-year leaves a real gap.
    active = {}
    previous_end = None
    for archive in sorted(archives, key=snapshot):
        year = snapshot(archive)
        root, transform = dataset(archive, True)
        current = {}
        for _, line in geometries(root, transform):
            if line[-1] < line[0]:
                line = line[::-1]
            start = active.pop(line, year) if previous_end == year else year
            current.setdefault(line, start)
        for line, start in active.items():
            yield record("county", line, start, previous_end)
        active = current
        previous_end = (SNAPSHOTS + (2024,))[SNAPSHOTS.index(year) + 1]
    for line, start in active.items():
        yield record("county", line, start, previous_end)


if __name__ == "__main__":
    paths = list(map(Path, sys.argv[1:]))
    features = boundaries(paths) if paths[0].name.startswith("N03") else transport(paths[0])
    for feature in features:
        print(json.dumps(feature, separators=(",", ":")))
