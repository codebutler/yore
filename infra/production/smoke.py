"""Verify a deployed release, including the exact bytes behind its R2 binding."""

import json
import sys
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, build_opener

origin = sys.argv[1].rstrip("/")
release = Path(sys.argv[2])
client = build_opener()
client.addheaders = [("User-Agent", "Yore-Deploy/1.0")]
for name in ("index.html", "sw.js", "shell/main.ts"):
    path = "/" if name == "index.html" else "/" + name
    with client.open(origin + path, timeout=30) as response:
        assert response.headers["Cross-Origin-Opener-Policy"] == "same-origin", path
        assert response.headers["Cross-Origin-Embedder-Policy"] == "require-corp", path
        assert response.read() == (release / "assets" / name).read_bytes(), path

for path, blob in json.loads((release / "large-assets.json").read_text()).items():
    request = Request(origin + quote(path), headers={"Range": "bytes=0-31"})
    with client.open(request, timeout=30) as response:
        assert response.status == 206, path
        assert response.headers["Content-Range"] == f"bytes 0-31/{blob['size']}", path
        with (release / "blobs" / Path(blob["key"]).name).open("rb") as source:
            assert response.read(33) == source.read(32), path

try:
    client.open(origin + "/__yore_missing_asset__.ts", timeout=30)
except HTTPError as error:
    if error.code != 404:
        raise
else:
    raise RuntimeError("Missing module did not return 404")
print("Site bytes, isolation headers, R2 ranges and missing-module response verified")
