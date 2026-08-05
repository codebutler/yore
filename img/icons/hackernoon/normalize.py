#!/usr/bin/env python3
"""Normalize an upstream HackerNoon Pixel Icon Library SVG for vendoring.

Upstream ships two authoring styles side by side (Illustrator exports with an
`<?xml?>` prolog and a Title-Case `id`, and Figma exports carrying
`width`/`height`/`fill="none"` on the root plus `fill="black"` on every shape).
Both render as a solid black glyph, which is wrong for us: `css/icons.css`
paints these as CSS masks, so a baked-in fill defeats theming.

This collapses both styles onto one shape:
  - always an `<?xml version="1.0" encoding="UTF-8"?>` prolog
  - root is `<svg id="<filename stem>" xmlns=… viewBox=…>` — nothing else
  - background `<rect fill="none"/>` (and its wrapper `<g>`) dropped
  - presentational `fill="black"` stripped from shapes
  - no whitespace between elements

Run via build.sh; not meant to be called by hand.
"""

import os
import re
import sys


def normalize(src: str, stem: str) -> str:
    s = src
    m = re.match(r'\s*(<\?xml[^>]*\?>)', s)
    if m:
        s = s[m.end() :]

    def fix_root(mo: "re.Match[str]") -> str:
        attrs = mo.group(1)
        vb = re.search(r'viewBox="([^"]*)"', attrs)
        keep = [f'id="{stem}"', 'xmlns="http://www.w3.org/2000/svg"']
        if vb:
            keep.append(f'viewBox="{vb.group(1)}"')
        return "<svg " + " ".join(keep) + ">"

    s = re.sub(r"<svg([^>]*)>", fix_root, s, count=1)
    # Background canvas rects (sometimes wrapped in their own <g>).
    s = re.sub(r'<g[^>]*>\s*<rect[^>]*fill="none"[^>]*/>\s*</g>', "", s)
    s = re.sub(r'<rect[^>]*fill="none"[^>]*/>', "", s)
    # Presentational fills — we recolor via CSS mask, so these must go.
    s = re.sub(r'\s+fill="(black|#000|#000000)"', "", s)
    s = re.sub(r">\s+<", "><", s)
    return ('<?xml version="1.0" encoding="UTF-8"?>' + s).strip()


def main() -> None:
    src_root, dest_root = sys.argv[1], sys.argv[2]
    total = 0
    for group in sorted(os.listdir(src_root)):
        src_dir = os.path.join(src_root, group)
        if not os.path.isdir(src_dir):
            continue
        dest_dir = os.path.join(dest_root, group)
        os.makedirs(dest_dir, exist_ok=True)
        for name in sorted(os.listdir(src_dir)):
            if not name.endswith(".svg"):
                continue
            with open(os.path.join(src_dir, name), encoding="utf-8") as f:
                out = normalize(f.read(), name[:-4])
            with open(os.path.join(dest_dir, name), "w", encoding="utf-8") as f:
                f.write(out)
            total += 1
        print(f"  {group}: {len(os.listdir(dest_dir))}")
    print(f"normalized {total} SVGs")


if __name__ == "__main__":
    main()
