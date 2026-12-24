"""Stage tracked site files and content-addressed R2 blobs for one Worker version."""

from collections.abc import Iterable
import hashlib
import json
import mimetypes
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]

# Cloudflare Workers Free caps static assets at 20,000 files per Worker version
# (error code 10304) and 25 MiB per individual asset.
MAX_STATIC_ASSETS = 20_000
LARGE_ASSET_BYTES = 25 * 1024**2

# Top-level entries that contain runtime web assets or public site/blog content.
# Dev-only trees (.screenshots, docs, research, scripts, templates, test-fixtures)
# are excluded by default; the few live paths inside them are allowlisted below.
PUBLIC_TOP = frozenset(
    {
        "apps",
        "blog",
        "boot.js",
        "data",
        "documents",
        "emoji.html",
        "fonts",
        "img",
        "index.html",
        "music",
        "roms",
        "sdk",
        "shell",
        "soundfonts",
        "sw.js",
        "tracker-check.html",
        "vendor",
        "web",
        "README.md",
    }
)

# Specific tracked files outside PUBLIC_TOP (or matching a build-source rule)
# that are fetched at runtime or linked from published blog/site pages.
EXACT_KEEP = frozenset(
    {
        # Legacy blog post screenshots (all other .screenshots/ files are retired PR captures).
        ".screenshots/claude/tts-system-service-4mfrd4/text-speak-menu.png",
        ".screenshots/claude/tts-system-service-4mfrd4/speech-voice.png",
        ".screenshots/claude/tts-system-service-4mfrd4/speech-alerts.png",
        ".screenshots/claude/github-issue-472-jo031b/filer-linux-mount.png",
        ".screenshots/claude/github-issue-472-jo031b/tray-menu-categories.png",
        ".screenshots/claude/github-issue-440-tnx9vw/440-calc-restored.png",
        # Target of the /emoji.html redirect (linked from blog/2026-12-13-yoremoji.md).
        "research/emoji.html",
        # Yoremoji inventory/map (emoji glyphs render from fonts/Yoremoji.ttf, not SVGs).
        "img/icons/yore/yoremoji/emoji-map.json",
        # Dotto emoji inventory/map and license (glyphs render from fonts/DottoEmoji.ttf, not SVGs).
        "img/icons/dotto/emoji-map.json",
        "img/icons/dotto/LICENSE",
        # Curated developer docs fetched at runtime by apps/help/store.ts (DEV_DOCS).
        "docs/cross-app-scripting.md",
        "docs/buzz-scripting.md",
        "docs/terminal.md",
        "docs/linux.md",
        "docs/dosbox-fs.md",
        # Tracked docs linked by relative URL from published blog posts.
        "docs/dom-css-boundary.md",
        "docs/wren-workers.md",
        "docs/wren-compile-check.md",
        "docs/skia-performance.md",
        "docs/repros/gecko-audio.html",
        "docs/superpowers/specs/2026-11-24-atlas-commercial-atlases.md",
        "docs/superpowers/specs/atlas-cdrom-catalogue/blaupunkt.md",
        "docs/superpowers/specs/atlas-cdrom-catalogue/delorme.md",
        "docs/superpowers/specs/atlas-cdrom-catalogue/mapsource.md",
        "docs/superpowers/specs/atlas-cdrom-catalogue/navtech.md",
        "docs/superpowers/specs/atlas-cdrom-catalogue/zenrin.md",
        # Fetched at runtime by Help (apps/help/wren-store.ts) and Wren language service.
        "vendor/wren-docs/src/wren_core.c",
    }
)

# Subtrees outside PUBLIC_TOP that are fetched at runtime.
KEEP_PREFIXES = (
    # Fetched at runtime by apps/help/wren-store.ts and sdk/wren/reference.ts.
    "docs/wren/",
)

# Non-web / offline build / native-desktop-only subtrees inside PUBLIC_TOP.
EXCLUDED_PREFIXES = (
    "data/omnia/",  # Offline source texts used to build the Omnia CD-ROM ISO
    "img/icons/dotto/",  # Source SVGs compiled into fonts/DottoEmoji.ttf (emoji-map.json and LICENSE are in EXACT_KEEP)
    "img/icons/yore/yoremoji/",  # Source SVGs compiled into fonts/Yoremoji.ttf (emoji-map.json is in EXACT_KEEP)
    "sdk/platform/native/yore-native/",  # Rust/C++ crate for compiled macOS/iOS app
    "sdk/wren/gen/",  # Offline Wren bindings generator
    "shell/platforms/macos-app/",  # Compiled macOS desktop root
    "shell/platforms/ios-app/",  # Compiled iOS desktop root
    "vendor/angle/",  # Native desktop ANGLE build config
    "vendor/bun/",  # Native desktop Bun build script
    "vendor/libdatachannel/",  # Native desktop libdatachannel build config
    "vendor/patches/",  # npm/bun patch files
    "vendor/skia/",  # Native desktop Skia build config
    "vendor/wren-docs/doc/",  # Upstream Wren markdown (Help serves docs/wren/ instead)
    "vendor/wren-testie/",  # Wren test runner fixtures
)

# Unit tests and test fixtures never loaded by the production browser runtime.
TEST_PATH_RE = re.compile(
    r"(?:^|/)(?:__tests__|fixtures)/|\.(?:test|spec|fixture)\.[^/]+$|_test\.[^/]+$"
)

VENDOR_BUILD_EXTS = frozenset(
    {
        ".c",
        ".cts",
        ".gn",
        ".go",
        ".h",
        ".lock",
        ".markdown",
        ".mod",
        ".mts",
        ".patch",
        ".py",
        ".rs",
        ".sh",
        ".sum",
        ".toml",
    }
)

VENDOR_BUILD_NAMES = frozenset(
    {
        "build.json",
        "build.mjs",
        "build.ts",
        "entry.mjs",
        "package.json",
        "Cargo.toml",
        "Cargo.lock",
        "Makefile",
        "SOURCE.md",
        "README.md",
        "CHANGELOG.md",
    }
)

NON_WEB_SOURCE_EXTS = frozenset({".c", ".cc", ".grammar", ".h", ".py", ".rs", ".sh"})
NON_WEB_META_NAMES = frozenset({"SOURCE.md", "SOURCES.md", "build-theme-colors.mjs"})


def should_stage(rel: str) -> bool:
    """Return True if a repo-relative tracked path belongs in the Cloudflare release."""
    if not rel:
        return False
    if rel in EXACT_KEEP:
        return True
    if rel.startswith(KEEP_PREFIXES):
        return not TEST_PATH_RE.search(rel)
    top = rel.split("/", 1)[0]
    if top not in PUBLIC_TOP:
        return False
    if rel.startswith(EXCLUDED_PREFIXES):
        return False
    if TEST_PATH_RE.search(rel):
        return False
    name = rel.rsplit("/", 1)[-1]
    if name == "tsconfig.json":
        return False
    if top == "vendor":
        if name.endswith((".d.ts", ".d.mts", ".d.cts")):
            return False
        if name in VENDOR_BUILD_NAMES or name.startswith(("build-", "patch-")):
            return False
        if Path(rel).suffix.lower() in VENDOR_BUILD_EXTS:
            return False
    elif top in {"apps", "img", "sdk"}:
        if Path(rel).suffix.lower() in NON_WEB_SOURCE_EXTS:
            return False
        if name in NON_WEB_META_NAMES:
            return False
    return True


def list_tracked_files(repo_root: Path = ROOT) -> list[str]:
    """Return all git-tracked repo-relative paths."""
    tracked = subprocess.check_output(["git", "ls-files", "-z"], cwd=repo_root)
    return [name for name in os.fsdecode(tracked).split("\0") if name]


def select_files(tracked: Iterable[str]) -> list[str]:
    """Filter tracked paths down to the files staged for production."""
    return [name for name in tracked if should_stage(name)]


def stage_release(
    release: Path,
    repo_root: Path = ROOT,
    tracked_files: Iterable[str] | None = None,
    max_static_assets: int = MAX_STATIC_ASSETS,
) -> dict[str, int]:
    """Stage static assets, R2 blobs, Worker files, and _headers into `release`."""
    release = release.resolve()
    assets = release / "assets"
    blobs = release / "blobs"
    assets.mkdir(parents=True)
    blobs.mkdir()

    tracked = list_tracked_files(repo_root) if tracked_files is None else tracked_files
    selected = select_files(tracked)

    manifest = {}
    asset_count = 0
    blob_count = 0
    for name in selected:
        source = repo_root / name
        if source.is_symlink():
            raise ValueError(f"Review symlink before publishing: {name}")
        size = source.stat().st_size
        if size > LARGE_ASSET_BYTES:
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
            blob_count += 1
        else:
            asset_count += 1
            if asset_count > max_static_assets:
                raise RuntimeError(
                    f"Staged static asset count exceeds Cloudflare Workers limit "
                    f"({max_static_assets} files per Worker version, code 10304)."
                )
            dest = assets / name
            dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, dest)

    # Which commit this is, for whoever reports something about it (shell/version.ts).
    commit = subprocess.run(
        ["git", "-C", str(repo_root), "rev-parse", "--verify", "-q", "HEAD"],
        capture_output=True,
        text=True,
    ).stdout.strip()
    (assets / "version.json").write_text(json.dumps({"commit": commit}))

    (release / "large-assets.json").write_text(json.dumps(manifest, sort_keys=True))
    for name in ("worker.js", "package-route.js", "range.js", "wrangler.toml"):
        shutil.copyfile(HERE / name, release / name)

    # Cloudflare can inject a Web Analytics script into HTML on the custom domain.
    # Cover the clean URLs served by Static Assets as well as literal .html paths.
    with (assets / "_headers").open("w") as headers:
        headers.write((HERE / "_headers").read_text())
        html_paths = {"/*.html"}
        for page in assets.rglob("*.html"):
            path = "/" + page.relative_to(assets).as_posix()
            if page.name == "index.html":
                html_paths.add(path.removesuffix("index.html"))
            else:
                html_paths.add(path.removesuffix(".html"))
        for path in sorted(html_paths):
            headers.write(f"\n{path}\n  Cache-Control: public, max-age=0, no-transform\n")

    return {"assets": asset_count, "blobs": blob_count}


def main(argv: list[str] | None = None) -> None:
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 1:
        raise SystemExit("Usage: prepare.py <release-dir>")
    counts = stage_release(Path(args[0]))
    print(
        f"Staged {counts['assets']} static assets "
        f"(limit {MAX_STATIC_ASSETS}) and {counts['blobs']} large blobs"
    )


if __name__ == "__main__":
    main()
