# Clipart bundle

This is the starter set Write's clipart picker ships with. The shapes
in this directory are hand-drawn placeholders — they exist so the
feature works end-to-end without a live API.

## Replacing with real openclipart.org assets

The bundle is meant to be curated from https://openclipart.org/ — all
its content is public domain (CC0). To swap in a real asset:

1. Pick an SVG from openclipart.org and download it.
2. Drop it into this directory (e.g. `cat.svg`).
3. Add a row to `ITEMS` in `build.py` with the file's id, title, and
   search tags, then `python3 vendor/clipart/build.py` to refresh
   `manifest.json`.

Or skip the build script entirely and hand-edit `manifest.json` —
`clipart.js` only reads the JSON, not `build.py`.

## License

All starter SVGs in this directory are released to the public domain
(CC0). Replacements sourced from openclipart.org carry the same license.
