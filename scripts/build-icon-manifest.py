#!/usr/bin/env python3
"""Build img/icons/manifest.json — per-set listing of every icon in the
project's icon libraries. Re-run after adding/removing icons."""
import json, os, glob

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICONS = os.path.join(ROOT, 'img', 'icons')
IMG = os.path.join(ROOT, 'img')

# (set_name, base_dir, glob_pattern). base_dir is relative to img/ — most
# sets live under img/icons/, but cursors are vendored separately under
# img/cursors/ so the Glyphs app can surface them without conflating
# icons and cursors in the same tree.
SETS = [
    ('pixelarticons',           'icons',   'pixelarticons/*.svg'),
    ('pixelarticons-pro',       'icons',   'pixelarticons-pro/*.picon'),
    ('pixelarticons-v1',        'icons',   'pixelarticons/v1/*.svg'),
    ('hackernoon-brands',       'icons',   'hackernoon/brands/*.svg'),
    ('hackernoon-regular',      'icons',   'hackernoon/regular/*.svg'),
    ('hackernoon-solid',        'icons',   'hackernoon/solid/*.svg'),
    ('hackernoon-purcats',      'icons',   'hackernoon/purcats/*.svg'),
    ('noun-project',            'icons',   'noun-project/*.svg'),
    ('yore',                    'icons',   'yore/*.svg'),
    ('yoremoji',                'icons',   'yore/yoremoji/*.svg'),
    ('pixelarticons-cursors',   'cursors', 'pixelarticons/svg/*.svg'),
]

manifest = {}
for set_name, base, pattern in SETS:
    full = sorted(glob.glob(os.path.join(IMG, base, pattern)))
    names = [os.path.basename(p) for p in full]
    manifest[set_name] = names
    print(f"  {set_name}: {len(names)}")

out = os.path.join(ICONS, 'manifest.json')
with open(out, 'w') as f:
    json.dump(manifest, f, ensure_ascii=False, indent=2)
print(f"\nwrote {out} ({sum(len(v) for v in manifest.values())} total)")
