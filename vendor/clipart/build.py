#!/usr/bin/env python3
# Generate the starter clipart bundle. Writes one .svg per item plus
# manifest.json next to this script. Re-run after edits — overwrites
# in place. Eric: replace these with real openclipart.org assets when
# curating; just keep manifest.json + the `id`/`file`/`title`/`tags`
# shape so clipart.js doesn't care where the SVGs came from.
#
# Usage: python3 vendor/clipart/build.py

import json
from pathlib import Path

HERE = Path(__file__).resolve().parent

# Each entry: (id, title, tags, svg_body). SVG body is the inner markup
# (no <svg> wrapper) — the wrapper is added below with a common viewBox
# of 0 0 100 100 so tiles letterbox uniformly.
ITEMS = [
    ('heart', 'Heart', ['love', 'valentine', 'red'], '''
        <path d="M50 86 C20 64 8 46 8 28 A20 20 0 0 1 50 22 A20 20 0 0 1 92 28 C92 46 80 64 50 86 Z" fill="#e23e57"/>'''),

    ('star', 'Star', ['favorite', 'rating', 'gold'], '''
        <path d="M50 6 L61 38 L95 38 L67 58 L78 90 L50 71 L22 90 L33 58 L5 38 L39 38 Z"
              fill="#f5b800" stroke="#7a5a00" stroke-width="2" stroke-linejoin="round"/>'''),

    ('sun', 'Sun', ['weather', 'sunny', 'sky'], '''
        <g stroke="#f5a700" stroke-width="6" stroke-linecap="round">
          <line x1="50" y1="6" x2="50" y2="22"/><line x1="50" y1="78" x2="50" y2="94"/>
          <line x1="6" y1="50" x2="22" y2="50"/><line x1="78" y1="50" x2="94" y2="50"/>
          <line x1="19" y1="19" x2="30" y2="30"/><line x1="70" y1="70" x2="81" y2="81"/>
          <line x1="81" y1="19" x2="70" y2="30"/><line x1="30" y1="70" x2="19" y2="81"/>
        </g>
        <circle cx="50" cy="50" r="20" fill="#ffd33a" stroke="#c47a00" stroke-width="2"/>'''),

    ('moon', 'Moon', ['night', 'sky', 'crescent'], '''
        <path d="M70 18 A38 38 0 1 0 70 82 A30 30 0 0 1 70 18 Z" fill="#e8d878" stroke="#7a5e10" stroke-width="2"/>'''),

    ('cloud', 'Cloud', ['weather', 'sky'], '''
        <path d="M28 70 A18 18 0 0 1 30 36 A20 20 0 0 1 68 30 A16 16 0 0 1 84 60 A14 14 0 0 1 74 78 L30 78 A14 14 0 0 1 28 70 Z"
              fill="#dfe7ee" stroke="#7a8a96" stroke-width="2"/>'''),

    ('lightning', 'Lightning Bolt', ['weather', 'storm', 'power'], '''
        <path d="M58 6 L22 56 L44 56 L36 94 L78 40 L54 40 L62 6 Z" fill="#ffd33a" stroke="#7a5a00" stroke-width="2" stroke-linejoin="round"/>'''),

    ('snowflake', 'Snowflake', ['weather', 'winter', 'cold'], '''
        <g stroke="#5aa8d4" stroke-width="4" stroke-linecap="round" fill="none">
          <line x1="50" y1="8" x2="50" y2="92"/>
          <line x1="14" y1="29" x2="86" y2="71"/>
          <line x1="86" y1="29" x2="14" y2="71"/>
          <path d="M50 14 L42 22 M50 14 L58 22 M50 86 L42 78 M50 86 L58 78"/>
          <path d="M18 31 L26 31 L22 24 M82 69 L74 69 L78 76"/>
          <path d="M82 31 L74 31 L78 24 M18 69 L26 69 L22 76"/>
        </g>'''),

    ('tree', 'Tree', ['nature', 'plant', 'forest'], '''
        <rect x="44" y="60" width="12" height="30" fill="#7a4a14"/>
        <circle cx="50" cy="42" r="30" fill="#3aa050" stroke="#1a5028" stroke-width="2"/>'''),

    ('leaf', 'Leaf', ['nature', 'plant', 'green'], '''
        <path d="M20 80 C20 40 50 14 84 14 C84 50 56 84 22 84 Z" fill="#5acb5a" stroke="#1a5028" stroke-width="2"/>
        <path d="M22 82 C40 64 60 44 80 26" fill="none" stroke="#1a5028" stroke-width="2"/>'''),

    ('flower', 'Flower', ['nature', 'plant', 'spring'], '''
        <g fill="#ff7aa8" stroke="#7a1c40" stroke-width="2">
          <circle cx="50" cy="22" r="14"/><circle cx="78" cy="50" r="14"/>
          <circle cx="50" cy="78" r="14"/><circle cx="22" cy="50" r="14"/>
        </g>
        <circle cx="50" cy="50" r="12" fill="#ffd33a" stroke="#7a5a00" stroke-width="2"/>'''),

    ('cat', 'Cat', ['animal', 'pet', 'feline'], '''
        <path d="M18 40 L28 18 L40 32 L60 32 L72 18 L82 40 L82 70 A10 10 0 0 1 72 80 L28 80 A10 10 0 0 1 18 70 Z"
              fill="#9a9a9a" stroke="#2a2a2a" stroke-width="2" stroke-linejoin="round"/>
        <circle cx="38" cy="54" r="4" fill="#1a1a1a"/><circle cx="62" cy="54" r="4" fill="#1a1a1a"/>
        <path d="M44 64 Q50 70 56 64" fill="none" stroke="#1a1a1a" stroke-width="2" stroke-linecap="round"/>
        <path d="M48 60 L52 60" stroke="#e85aa0" stroke-width="3" stroke-linecap="round"/>'''),

    ('dog', 'Dog', ['animal', 'pet', 'puppy'], '''
        <path d="M22 30 Q22 16 36 22 L40 36 L60 36 L64 22 Q78 16 78 30 L82 70 A10 10 0 0 1 72 80 L28 80 A10 10 0 0 1 18 70 Z"
              fill="#c89058" stroke="#3a2410" stroke-width="2" stroke-linejoin="round"/>
        <circle cx="40" cy="54" r="3.5" fill="#1a1a1a"/><circle cx="60" cy="54" r="3.5" fill="#1a1a1a"/>
        <ellipse cx="50" cy="66" rx="6" ry="4" fill="#1a1a1a"/>'''),

    ('fish', 'Fish', ['animal', 'sea', 'aquatic'], '''
        <path d="M14 50 L36 30 Q70 30 78 50 Q70 70 36 70 Z" fill="#5ac8e2" stroke="#1a5a6a" stroke-width="2" stroke-linejoin="round"/>
        <path d="M78 50 L94 36 L94 64 Z" fill="#5ac8e2" stroke="#1a5a6a" stroke-width="2" stroke-linejoin="round"/>
        <circle cx="64" cy="46" r="3.5" fill="#1a1a1a"/>
        <path d="M40 50 Q50 56 60 50" fill="none" stroke="#1a5a6a" stroke-width="1.5"/>'''),

    ('bird', 'Bird', ['animal', 'sky', 'wing'], '''
        <path d="M20 60 Q40 30 70 40 L86 30 L82 50 Q86 64 70 70 Q44 78 20 60 Z"
              fill="#5a9be2" stroke="#1a3a6a" stroke-width="2" stroke-linejoin="round"/>
        <circle cx="74" cy="44" r="2.5" fill="#1a1a1a"/>
        <path d="M82 50 L92 52 L86 56 Z" fill="#f5a700" stroke="#7a5a00" stroke-width="1.5" stroke-linejoin="round"/>'''),

    ('apple', 'Apple', ['food', 'fruit', 'red'], '''
        <path d="M50 24 C30 16 14 30 18 54 C20 78 38 90 50 84 C62 90 80 78 82 54 C86 30 70 16 50 24 Z"
              fill="#e23e3e" stroke="#5a0a0a" stroke-width="2"/>
        <path d="M50 24 Q56 14 66 12" fill="none" stroke="#3a5a14" stroke-width="3" stroke-linecap="round"/>
        <path d="M48 16 Q52 6 62 8 L60 18 Q54 22 48 16 Z" fill="#3a8a3a" stroke="#1a3a14" stroke-width="1.5"/>'''),

    ('coffee', 'Coffee', ['drink', 'cafe', 'morning'], '''
        <path d="M22 36 L74 36 L70 78 A8 8 0 0 1 62 86 L34 86 A8 8 0 0 1 26 78 Z"
              fill="#f4f0e8" stroke="#3a2410" stroke-width="2"/>
        <path d="M74 44 L86 44 A8 8 0 0 1 86 68 L72 68" fill="none" stroke="#3a2410" stroke-width="3"/>
        <path d="M36 28 Q36 20 42 22 M48 28 Q48 20 54 22 M60 28 Q60 20 66 22"
              fill="none" stroke="#7a5028" stroke-width="2.5" stroke-linecap="round"/>'''),

    ('arrow-right', 'Arrow Right', ['symbol', 'direction', 'next'], '''
        <path d="M10 40 L60 40 L60 22 L92 50 L60 78 L60 60 L10 60 Z"
              fill="#3a7adf" stroke="#0a2a5a" stroke-width="2" stroke-linejoin="round"/>'''),

    ('check', 'Checkmark', ['symbol', 'ok', 'done'], '''
        <path d="M14 52 L38 76 L86 22" fill="none" stroke="#3aa050" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/>'''),

    ('x-mark', 'X', ['symbol', 'no', 'cancel'], '''
        <g stroke="#e23e3e" stroke-width="12" stroke-linecap="round">
          <line x1="18" y1="18" x2="82" y2="82"/>
          <line x1="82" y1="18" x2="18" y2="82"/>
        </g>'''),

    ('gear', 'Gear', ['tool', 'settings', 'machine'], '''
        <path d="M50 8 L57 8 L60 22 A30 30 0 0 1 70 28 L82 22 L88 30 L82 42 A30 30 0 0 1 84 54 L94 60 L90 70 L78 68 A30 30 0 0 1 70 76 L74 88 L64 92 L58 80 A30 30 0 0 1 46 80 L40 92 L30 88 L34 76 A30 30 0 0 1 26 68 L14 70 L10 60 L20 54 A30 30 0 0 1 22 42 L16 30 L22 22 L34 28 A30 30 0 0 1 44 22 L47 8 Z"
              fill="#7a8a96" stroke="#1a2a36" stroke-width="2" stroke-linejoin="round"/>
        <circle cx="50" cy="50" r="14" fill="#1a2a36"/>'''),

    ('key', 'Key', ['tool', 'unlock', 'security'], '''
        <circle cx="28" cy="50" r="18" fill="none" stroke="#c89058" stroke-width="8"/>
        <line x1="46" y1="50" x2="90" y2="50" stroke="#c89058" stroke-width="8" stroke-linecap="round"/>
        <line x1="76" y1="50" x2="76" y2="68" stroke="#c89058" stroke-width="8" stroke-linecap="round"/>
        <line x1="62" y1="50" x2="62" y2="64" stroke="#c89058" stroke-width="8" stroke-linecap="round"/>
        <circle cx="28" cy="50" r="5" fill="#3a2410"/>'''),

    ('lock', 'Lock', ['tool', 'security', 'private'], '''
        <path d="M30 46 L30 32 A20 20 0 0 1 70 32 L70 46" fill="none" stroke="#3a2a14" stroke-width="6"/>
        <rect x="22" y="46" width="56" height="42" rx="4" fill="#f5b800" stroke="#3a2a14" stroke-width="2"/>
        <circle cx="50" cy="64" r="5" fill="#3a2a14"/>
        <rect x="48" y="64" width="4" height="14" fill="#3a2a14"/>'''),

    ('envelope', 'Envelope', ['mail', 'message', 'letter'], '''
        <rect x="10" y="26" width="80" height="50" rx="2" fill="#ffffff" stroke="#1a1a1a" stroke-width="2"/>
        <path d="M10 28 L50 58 L90 28" fill="none" stroke="#1a1a1a" stroke-width="2" stroke-linejoin="round"/>
        <path d="M10 76 L40 50 M90 76 L60 50" fill="none" stroke="#1a1a1a" stroke-width="2"/>'''),

    ('globe', 'Globe', ['earth', 'world', 'planet'], '''
        <circle cx="50" cy="50" r="40" fill="#5ac8e2" stroke="#0a3a5a" stroke-width="2"/>
        <path d="M50 10 Q26 50 50 90 M50 10 Q74 50 50 90" fill="none" stroke="#0a3a5a" stroke-width="2"/>
        <line x1="10" y1="50" x2="90" y2="50" stroke="#0a3a5a" stroke-width="2"/>
        <path d="M14 36 Q50 30 86 36 M14 64 Q50 70 86 64" fill="none" stroke="#0a3a5a" stroke-width="1.5"/>
        <path d="M22 36 Q30 46 26 56 Q22 64 28 70 Q34 64 38 58 L36 50 L42 44 Q36 38 28 38 Z" fill="#3aa050" stroke="#0a3a14" stroke-width="1"/>
        <path d="M58 24 Q66 30 70 38 Q74 46 68 50 Q62 46 60 40 Z" fill="#3aa050" stroke="#0a3a14" stroke-width="1"/>'''),
]


SVG_TEMPLATE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">{}</svg>\n'


def write_svg(item):
    item_id, _title, _tags, body = item
    path = HERE / f'{item_id}.svg'
    body_clean = ' '.join(body.split())  # collapse whitespace
    path.write_text(SVG_TEMPLATE.format(body_clean), encoding='utf-8')


def write_manifest():
    items = [
        {'id': i[0], 'file': f'{i[0]}.svg', 'title': i[1], 'tags': i[2]}
        for i in ITEMS
    ]
    manifest = {'version': 1, 'items': items}
    (HERE / 'manifest.json').write_text(
        json.dumps(manifest, indent=2) + '\n', encoding='utf-8'
    )


def write_credits():
    text = '''# Clipart bundle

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
'''
    (HERE / 'CREDITS.md').write_text(text, encoding='utf-8')


def main():
    for item in ITEMS:
        write_svg(item)
    write_manifest()
    write_credits()
    print(f'wrote {len(ITEMS)} svg files + manifest.json + CREDITS.md')


if __name__ == '__main__':
    main()
