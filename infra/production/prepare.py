"""Stage tracked site files and content-addressed R2 blobs for one Worker version."""

import hashlib
import json
import mimetypes
import os
import shutil
import subprocess
import sys
from pathlib import Path

here = Path(__file__).resolve().parent
root = here.parents[1]
release = Path(sys.argv[1]).resolve()
assets = release / "assets"
blobs = release / "blobs"
assets.mkdir(parents=True)
blobs.mkdir()

# Include the public app, media and documentation from the existing Pages site.
public = {
    ".screenshots", "apps", "blog", "boot.js", "data", "docs", "documents",
    "fonts", "img", "index.html", "music", "notes", "research", "roms",
    "scripts", "sdk", "shell", "soundfonts", "test-fixtures",
    "sw.js", "templates", "tracker-check.html", "vendor", "web", "README.md",
}
manifest = {}
tracked = subprocess.check_output(["git", "ls-files", "-z"], cwd=root)
for name in os.fsdecode(tracked).split("\0"):
    if not name or name.split("/", 1)[0] not in public:
        continue
    source = root / name
    if source.is_symlink():
        raise ValueError(f"Review symlink before publishing: {name}")
    size = source.stat().st_size
    if size > 25 * 1024**2:
        with source.open("rb") as stream:
            checksum = hashlib.sha256()
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                checksum.update(chunk)
            digest = checksum.hexdigest()
        dest = blobs / digest
        manifest["/" + name] = {
            "key": "production/blobs/" + digest,
            "size": size,
            "type": mimetypes.guess_type(name)[0] or "application/octet-stream",
        }
    else:
        dest = assets / name
        dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, dest)

(release / "large-assets.json").write_text(json.dumps(manifest, sort_keys=True))
for name in ("worker.js", "package-route.js", "range.js", "wrangler.toml"):
    shutil.copyfile(here / name, release / name)
# Cloudflare can inject a Web Analytics script into HTML on the custom domain.
# Cover the clean URLs served by Static Assets as well as literal .html paths.
with (assets / "_headers").open("w") as headers:
    headers.write((here / "_headers").read_text())
    html_paths = {"/*.html"}
    for page in assets.rglob("*.html"):
        path = "/" + page.relative_to(assets).as_posix()
        if page.name == "index.html":
            html_paths.add(path.removesuffix("index.html"))
        else:
            html_paths.add(path.removesuffix(".html"))
    for path in sorted(html_paths):
        headers.write(f"\n{path}\n  Cache-Control: public, max-age=0, no-transform\n")
