# Core renderer font assets

The CPU renderer deliberately uses the existing production DOM fonts. These are
local Latin subsets mirrored from Google Fonts by the original font import
(`css/fonts.css`, issue #72). They are not taken from v2's canvas backend and are
not fetched at runtime. The original subset download URLs were not recorded;
this document does not claim to reconstruct those exact historical responses.

| Roles | Asset | Embedded family/version | License notice |
| --- | --- | --- | --- |
| UI, monospace primary; display secondary | `gf-22.woff2` | VT323, Version 2.000 | `licenses/VT323-OFL.txt` |
| Display primary | `gf-02.woff2` | Bitcount Single Ink, Version 1.002 | `licenses/Bitcount-Single-Ink-OFL.txt` |
| UI, monospace and display symbol fallback | `NotoSansSymbols-Regular.ttf` | Noto Sans Symbols, Version 2.003 | `licenses/Noto-Sans-Symbols-OFL.txt` |

`core-renderer-metadata.json` records SHA-256 and the embedded OpenType name
records read from the actual checked-in font bytes. The two original WOFF2
subsets point to the license in name record 14 and do not embed the notice in
name record 13. Their complete notices were retrieved from Google Fonts:

- https://github.com/google/fonts/blob/main/ofl/vt323/OFL.txt
- https://github.com/google/fonts/blob/main/ofl/bitcountsingleink/OFL.txt

Noto Sans Symbols comes from the primary `notofonts/symbols`
`NotoSansSymbols-v2.003` release archive, not from the Google Fonts CSS import:

- release: https://github.com/notofonts/symbols/releases/tag/NotoSansSymbols-v2.003
- archive SHA-256: `0c113cdcf6c31d050b80dac39fba2d804a6985281012e76e9220c0a00da007f3`
- unhinted Regular TTF SHA-256: `6eea9cb4cd39269ea9f95ba5c2735f80ae74049dfc9e1a7c932a5cfc8f0c3030`
- archive OFL SHA-256: `b118dd41337806a5d4797052c77caf3bd096aed783e5eb21b4d11154351e1ac0`

The Noto TTF embeds its complete OFL notice in name record 13 and the OFL URL
in name record 14. The copied notice is byte-identical to the release archive.

The Bitcount font embeds “Copyright 2024 The Bitcount Project Authors
(https://github.com/petrvanblokland/TYPETR-Bitcount)”; the current upstream notice
says 1980. Both notices are preserved, without rewriting either source. VT323's
embedded copyright matches the accompanying notice.

To inspect the embedded metadata independently, use FontTools with WOFF support
(`uv run --with 'fonttools[woff]' python`) and read
`TTFont(path)['name'].getDebugName(id)` for IDs 0, 1, 5, 13 and 14. Inspection is a
development operation; FontTools is not a runtime or test dependency.

The core role stacks are ordered explicitly in `sdk/platform/font-assets.ts`
and mirrored by DOM CSS and the private native font collection. The renderer font test verifies asset hashes and DOM face mapping. The actual
CanvasKit text tests verify required calculator glyphs, fractional advances,
measurement/paint consistency and color glyph rasterization. Text baseline and
clipping comparison against DOM remain separate conformance requirements.

A future font refresh must update the DOM and CPU assets together, preserve the
matching license notices, record new metadata/hashes, and rerun geometry and text
raster comparisons. Replacing only the canvas face would invalidate the shared
layout contract. This inventory covers the two core renderer faces, not every
font mirrored in this directory.
