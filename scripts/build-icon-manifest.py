#!/usr/bin/env python3
"""Build img/icons/manifest.json — per-set listing of every icon in the
project's icon libraries. Re-run after adding/removing icons."""
import json, os, glob

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICONS = os.path.join(ROOT, 'img', 'icons')

SETS = [
    ('pixelarticons',      'pixelarticons/*.svg'),
    ('pixelarticons-v1',   'pixelarticons/v1/*.svg'),
    ('hackernoon-brands',  'hackernoon/brands/*.svg'),
    ('hackernoon-regular', 'hackernoon/regular/*.svg'),
    ('hackernoon-solid',   'hackernoon/solid/*.svg'),
    ('hackernoon-purcats', 'hackernoon/purcats/*.svg'),
    ('noun-project',       'noun-project/*.svg'),
    ('pc',                 'pc/*.svg'),
    ('dotto',              'dotto/*.svg'),
]

manifest = {}
for set_name, pattern in SETS:
    full = sorted(glob.glob(os.path.join(ICONS, pattern)))
    names = [os.path.basename(p) for p in full]
    manifest[set_name] = names
    print(f"  {set_name}: {len(names)}")

out = os.path.join(ICONS, 'manifest.json')
with open(out, 'w') as f:
    json.dump(manifest, f, ensure_ascii=False, indent=2)
print(f"\nwrote {out} ({sum(len(v) for v in manifest.values())} total)")
