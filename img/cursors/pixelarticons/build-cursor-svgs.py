#!/usr/bin/env python3
"""Generate the cursor-sized SVGs used by css/cursors.css.

Reads the vendored SVGs in `svg/` (mixed 24x24 and 32x32 viewBoxes — the
upstream pack is inconsistent) and writes new ones to `svg-cursor/` with
`width`/`height` attributes capped at 20, aspect ratio preserved. The
viewBox is untouched, so the browser scales the original pixel art down
to fit the declared box. CSS cursor URLs reference `svg-cursor/`; the
declared natural size determines how big the cursor draws on screen,
since `cursor: url(...)` ignores any author-side sizing override.

Re-run when the vendored SVGs change. Cursors-css hotspots in
`css/cursors.css` are in the output (20-cap) coordinate space — adjust
them there if you change the cap.
"""

import os, re, math, sys

HERE   = os.path.dirname(os.path.abspath(__file__))
SRC    = os.path.join(HERE, 'svg')
DST    = os.path.join(HERE, 'svg-cursor')
MAX    = 20

os.makedirs(DST, exist_ok=True)

# Extract width="N" / height="N" from the opening <svg ...> tag.
DIM_RE = re.compile(r'(<svg\b[^>]*?)\bwidth="([^"]+)"([^>]*?)\bheight="([^"]+)"', re.I)
# Some upstream SVGs declare width before height, others height before width.
DIM_RE_ALT = re.compile(r'(<svg\b[^>]*?)\bheight="([^"]+)"([^>]*?)\bwidth="([^"]+)"', re.I)

def cap(w, h):
    """Return (w', h') with max(w', h') == MAX, aspect preserved."""
    w, h = float(w), float(h)
    s = MAX / max(w, h)
    return (round(w * s), round(h * s))

written = 0
for name in sorted(os.listdir(SRC)):
    if not name.endswith('.svg'):
        continue
    src_path = os.path.join(SRC, name)
    with open(src_path, 'r', encoding='utf-8') as f:
        text = f.read()
    m = DIM_RE.search(text)
    order = 'wh'
    if not m:
        m = DIM_RE_ALT.search(text)
        order = 'hw'
    if not m:
        print(f'  skip (no width/height): {name}', file=sys.stderr)
        continue
    if order == 'wh':
        prefix, w, mid, h = m.group(1), m.group(2), m.group(3), m.group(4)
    else:
        prefix, h, mid, w = m.group(1), m.group(2), m.group(3), m.group(4)
    w2, h2 = cap(w, h)
    if order == 'wh':
        new_open = f'{prefix}width="{w2}"{mid}height="{h2}"'
    else:
        new_open = f'{prefix}height="{h2}"{mid}width="{w2}"'
    out = text[:m.start()] + new_open + text[m.end():]
    out_path = os.path.join(DST, name)
    with open(out_path, 'w', encoding='utf-8') as f:
        f.write(out)
    written += 1

print(f'wrote {written} cursor SVGs to {os.path.relpath(DST, os.path.dirname(HERE))}')
