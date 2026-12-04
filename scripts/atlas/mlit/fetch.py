"""Fetch and verify the pinned originals in an owner's local mirror."""
import hashlib
import sys
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import urlopen

BASE = "https://nlftp.mlit.go.jp/ksj/gml/data/"


def fetch(mirror, part):
    for row in Path(__file__).with_name("releases.sha256").read_text().splitlines():
        digest, release = row.split()
        name = release.split("/")[-1]
        code = name[:3]
        if (part == "transport" and code == "N03") or (part == "boundaries" and code != "N03"):
            continue
        target = mirror / name
        if target.exists() and hashlib.sha256(target.read_bytes()).hexdigest() == digest:
            continue
        with urlopen(BASE + release, timeout=120) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f"{name}: SHA-256 differs from the pinned release")
        with NamedTemporaryFile(dir=mirror, delete=False) as out:
            out.write(data)
        Path(out.name).replace(target)


if __name__ == "__main__":
    directory, part = sys.argv[1:]
    if part not in ("combined", "boundaries", "transport"):
        sys.exit("usage: python3 fetch.py MIRROR combined|boundaries|transport")
    mirror = Path(directory)
    mirror.mkdir(parents=True, exist_ok=True)
    fetch(mirror, part)
