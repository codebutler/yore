# Core renderer font assets

The CPU renderer deliberately uses the existing production DOM fonts. These are
local Latin subsets mirrored from Google Fonts by the original font import
(`css/fonts.css`, issue #72). They are not taken from v2's canvas backend and are
not fetched at runtime. The original subset download URLs were not recorded;
this document does not claim to reconstruct those exact historical responses.

| Roles | Asset | Embedded family/version | License notice |
| --- | --- | --- | --- |
| UI primary; display secondary | `gf-22.woff2` | VT323, Version 2.000 | `licenses/VT323-OFL.txt` |
| Monospace primary | `IosevkaTermSlab-Regular.woff2` | Iosevka Term Slab, Version 34.9.0 | `licenses/Iosevka-OFL.txt` |
| UI/display geometric-symbol fallback | `MonaspaceKryptonVar.woff2` | Monaspace Krypton Var, Version 1.400 | `licenses/Monaspace-OFL.txt` |
| Display primary | `gf-02.woff2` | Bitcount Single Ink, Version 1.002 | `licenses/Bitcount-Single-Ink-OFL.txt` |
| Technical (shell hostname) primary | `gf-19.woff2` | Share Tech Mono, Version 1.003 | `licenses/Share-Tech-Mono-OFL.txt` |
| UI, monospace and display symbol fallback | `NotoSansSymbols-Regular.ttf` | Noto Sans Symbols, Version 2.003 | `licenses/Noto-Sans-Symbols-OFL.txt` |
| UI and display last fallback (Mac shortcut glyphs ⌘ ⌥ ⌫ ⌦) | `NotoSansSymbols2-Regular.ttf` | Noto Sans Symbols 2, Version 2.008 | `licenses/Noto-Sans-Symbols-OFL.txt` (byte-identical notice) |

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

Noto Sans Symbols 2 comes from the same repository's
`NotoSansSymbols2-v2.008` release archive, unhinted Regular TTF copied
byte-for-byte (not subset). A Skia host draws only bundled faces; the native
host borrowed the OS's fonts for the Mac shortcut glyphs, and the browser's
canvas mode (`?renderer=skia`) has no OS font to borrow, so no face drew ⌘ or ⌥:

- release: https://github.com/notofonts/symbols/releases/tag/NotoSansSymbols2-v2.008
- archive SHA-256: `346c930bbe8eb946701a05c54e9c11a2094dee1d93c387bf1771c0a3e335688f`
- member `NotoSansSymbols2/unhinted/ttf/NotoSansSymbols2-Regular.ttf`
  SHA-256: `c4a0a80f0041ce4be81e2478faad22776d23edb98ae3f0d19bd37044820ecf9d`
  (671,568 bytes)
- archive OFL SHA-256: `b118dd41337806a5d4797052c77caf3bd096aed783e5eb21b4d11154351e1ac0`,
  the same bytes as `licenses/Noto-Sans-Symbols-OFL.txt`

Iosevka Term Slab includes U+21E5 (the Tab hint, ⇥).

Iosevka Term Slab is from the primary `be5invis/Iosevka` v34.9.0 release.
The unmodified Regular, Bold, Italic and BoldItalic WOFF2 files are extracted
from the official webfont archive. The DOM uses all four faces; the CPU renderer
registers Regular and synthesizes bold and italic. The Term variant uses narrow
symbols for terminal cells and retains coding ligatures and character variants.

- release: https://github.com/be5invis/Iosevka/releases/tag/v34.9.0
- archive: https://github.com/be5invis/Iosevka/releases/download/v34.9.0/PkgWebFont-IosevkaTermSlab-34.9.0.zip
- archive SHA-256: `b4848b47beda7c3851b6a67aa2cf0e1d2bf32b99c2f8d72f988e97b615634d1e`
- `WOFF2/IosevkaTermSlab-Regular.woff2` SHA-256: `1fa56b0fbc56d343db47bbffb3391eb12660a0959f8e26ed7ce215c48092ca3d`
- `WOFF2/IosevkaTermSlab-Bold.woff2` SHA-256: `24c02fecf0ae1515ff714a9ec1a9d015d1281084a79b04f6a47c947fffa14d13`
- `WOFF2/IosevkaTermSlab-Italic.woff2` SHA-256: `5df38e2339b78ab1f694ebceba27d6ff17ede0fdca0bd81c9cd30cdf90b8046b`
- `WOFF2/IosevkaTermSlab-BoldItalic.woff2` SHA-256: `0703f54362ac18cb7dc21492516e350dab8c63f065cc8948c901ada07da8c052`
- license: https://raw.githubusercontent.com/be5invis/Iosevka/v34.9.0/LICENSE.md,
  SHA-256 `4ba53c7c1cb39279aae5f8d7d22054c485c71169920e5a36ed098b115e2e3c5d`

Monaspace Krypton (GitHub Next, SIL OFL 1.1 with Reserved Font Name
"Monaspace") comes from the primary `githubnext/monaspace` v1.400 release's
variable webfont archive, copied byte-for-byte and renamed without spaces:

- release: https://github.com/githubnext/monaspace/releases/tag/v1.400
- archive: https://github.com/githubnext/monaspace/releases/download/v1.400/monaspace-webfont-variable-v1.400.zip
- archive SHA-256: `7e643a4c9f3994b8819308656c1c049af8c571666a74ed216764b9aae4908b40`
- member `Variable Web Fonts/Monaspace Krypton/Monaspace Krypton Var.woff2`
  SHA-256: `f1357532c080c3f976e35ec1d18a92b423d4261103acb7d2cdccffa03a989fad`
  (445,408 bytes, not subset)
- license: https://raw.githubusercontent.com/githubnext/monaspace/v1.400/LICENSE,
  SHA-256 `0e84e5f7dd6f05e74a00f2fb828ca43e489d954f5509ff0fa439ea18c0d35fe9`

The one variable file carries weight (`wght` 200–800), width (`wdth`
100–125) and the italic (`slnt` 0 to -11); v1.400 ships no separate italic
webfont. Its default instance is wght 200 ExtraLight, so name record 1 reads
"Monaspace Krypton Var ExLight" and the typographic family (record 16) is
"Monaspace Krypton Var"; the DOM and CPU renderers register it as
"Monaspace Krypton". CanvasKit draws a variable face's default instance
unless told otherwise, so the CPU paragraph path passes an explicit `wght`
variation (`skia-paragraph.ts`). CPU italics remain Skia's synthetic oblique
rather than the `slnt` axis: CanvasKit applies that oblique on top of a `slnt`
variation as well, which slants twice. Record 13 names the OFL but does not embed
the notice; the copied `LICENSE` is the notice.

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
layout contract. This inventory covers the core renderer faces, not every
font mirrored in this directory.

The UI and display stacks append the already-vendored Krypton face after Noto
Sans Symbols for geometric symbols such as U+25B8 (the Start menu submenu
arrow). FontTools inspection of all vendored faces found that character only
in Krypton. Existing primary and symbol fallback order is unchanged; the DOM
and other hosts derive this same ordering from `CORE_FONT_ASSETS`.

Share Tech Mono is another existing Google Fonts subset from the original
CSS import; its original subset response URL was not recorded. Its complete
OFL notice is copied from https://raw.githubusercontent.com/google/fonts/main/ofl/sharetechmono/OFL.txt.
The technical role uses the browser's existing Share Tech Mono → VT323 order.
