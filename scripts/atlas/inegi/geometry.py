"""Read projected INEGI shapefile layers from product ZIPs."""

import io
import itertools

import shapefile


def layer(archive, member):
    stem = member[:-4].casefold()
    members = {n.casefold(): n for n in archive.namelist()}
    files = {
        ext: io.BytesIO(archive.read(members[stem + "." + ext]))
        for ext in ("shp", "dbf", "shx")
        if ext != "shx" or stem + ".shx" in members
    }
    return shapefile.Reader(**files, encoding="latin1")


def lines(feature, transform):
    starts = list(feature.shape.parts) + [len(feature.shape.points)]
    for start, end in itertools.pairwise(starts):
        if end - start >= 2:
            xs, ys = transform.transform(
                *zip(*feature.shape.points[start:end]), errcheck=True
            )
            yield list(zip(xs, ys))
