# Core renderer font assets

The CPU renderer deliberately uses the existing production DOM fonts. These are
local Latin subsets mirrored from Google Fonts by the original font import
(`css/fonts.css`, issue #72). They are not taken from v2's canvas backend and are
not fetched at runtime. The original subset download URLs were not recorded;
this document does not claim to reconstruct those exact historical responses.

| Roles | Asset | Embedded family/version | License notice |
| --- | --- | --- | --- |
| UI primary; display secondary | `gf-22.woff2` | VT323, Version 2.000 | `licenses/VT323-OFL.txt` |
| Monospace primary (default) | `Spleen-8x16.woff2` | Spleen 8x16, Version 2.2.0 | `licenses/Spleen-BSD-2-Clause.txt` |
| Monospace primary (Settings choice) | `DepartureMono-Regular.woff2` | Departure Mono, Version 1.500 | `licenses/Departure-Mono-OFL.txt` |
| Monospace primary (Settings choice) | `IosevkaTermSlab-Regular.woff2` | Iosevka Term Slab, Version 34.9.0 | `licenses/Iosevka-OFL.txt` |
| UI/display geometric-symbol fallback | `MonaspaceKryptonVar.woff2` | Monaspace Krypton Var, Version 1.400 | `licenses/Monaspace-OFL.txt` |
| Display primary | `gf-02.woff2` | Bitcount Single Ink, Version 1.002, colour tables removed (below) | `licenses/Bitcount-Single-Ink-OFL.txt` |
| Technical (shell hostname) primary | `gf-19.woff2` | Share Tech Mono, Version 1.003 | `licenses/Share-Tech-Mono-OFL.txt` |
| Handwriting (a note pad) primary | `gf-06.woff2` | Comic Neue, Version 2.003 | `licenses/Comic-Neue-OFL.txt` |
| UI, monospace and display symbol fallback | `NotoSansSymbols-Regular.ttf` | Noto Sans Symbols, Version 2.003 | `licenses/Noto-Sans-Symbols-OFL.txt` |
| UI and display last fallback (Mac shortcut glyphs ⌘ ⌥ ⌫ ⌦) | `NotoSansSymbols2-Regular.ttf` | Noto Sans Symbols 2, Version 2.008 | `licenses/Noto-Sans-Symbols-OFL.txt` (byte-identical notice) |
| Colour emoji, second in every text stack and the code stack (not mono, technical or classic-mono) | `Yoremoji.ttf` | Yoremoji, Version 1.000 | Project artwork, see below |
| Handwriting bold | `gf-07.woff2` | Comic Neue Bold, Version 2.003 | `licenses/Comic-Neue-OFL.txt` |
| Serif (latin, latin-ext) | `gf-15.woff2`, `gf-14.woff2` | Instrument Serif, Version 1.000 | `licenses/Instrument-Serif-OFL.txt` |
| Workbench (latin) | `gf-25.woff2` | Workbench, Version 2.001 | `licenses/Workbench-OFL.txt` |
| Chat and prose (latin, latin-ext, arabic; variable `wght`) | `gf-05.woff2`, `gf-04.woff2`, `gf-03.woff2` | Cairo, Version 3.130 | `licenses/Cairo-OFL.txt` |
| Document families on a host without system fonts (Times New Roman, Arial, Courier New) | `Liberation{Serif,Sans,Mono}-{Regular,Bold,Italic,BoldItalic}.ttf` | Liberation Serif/Sans/Mono, Version 2.1.5 (Windows-1252 subsets) | `licenses/Liberation-OFL.txt` |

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

Spleen 8x16 is the default system monospace face, from the primary
`fcambus/spleen` 2.2.0 release (BSD 2-Clause). The unmodified
`spleen-8x16.woff2` is renamed `Spleen-8x16.woff2`. It is a pixel face drawn
on an 8x16 grid: terminals use it at 16px, and bold in it is faux bold.

- release: https://github.com/fcambus/spleen/releases/tag/2.2.0
- archive: https://github.com/fcambus/spleen/releases/download/2.2.0/spleen-2.2.0.tar.gz
- archive SHA-256: `ec42925c6b56d2138c862b2f97147c872e472f674bf03423417d827a08d69a89`
- `spleen-8x16.woff2` SHA-256: `7062d0818b46b713b08ee78e457a3e78659a2b8d3107f609676cef4e5d38aa2c`
- license: the archive's `LICENSE`, SHA-256
  `f33fe8679d5b2abecc4f1313ce6c6bfa58262964de5f7bca146596a7318047af`

Departure Mono is a Settings choice, from the primary
`rektdeckard/departure-mono` v1.500 release (SIL OFL 1.1). The unmodified
`DepartureMono-Regular.woff2` is copied from the release archive. It is a pixel
face on an 11px grid: terminals use it at 11px, and bold in it is faux bold.

- release: https://github.com/rektdeckard/departure-mono/releases/tag/v1.500
- archive: https://github.com/rektdeckard/departure-mono/releases/download/v1.500/DepartureMono-1.500.zip
- archive SHA-256: `bf3e48059aeef4617ec585bdea81dcc3491c576b3e7a472f52faf40e09ee5c3a`
- `DepartureMono-Regular.woff2` SHA-256: `5b4fed1daa90708aa9c6ee1190abca9dc22164a1c1def0020386e46b61038cfb`
- license: the archive's `LICENSE`, SHA-256
  `b65e42750f3cb65437a97f4dfd781c58f199259949db2341012be60e32500e83`

Neither pixel face has U+21E5 (the Tab hint, ⇥); with Spleen or Departure Mono
selected it falls back to the next face in the stack.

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

`gf-02.woff2` is a modified version of the Google Fonts subset: its `COLR` and
`CPAL` tables are removed, so each glyph draws as its plain `glyf` outline in the
text colour. The colour glyphs ignored the text colour in both renderers, so
display text (Amp's readouts, Calc's display) could not follow the theme accent.
The outlines are the coverage of the colour glyphs: tinting the original glyphs
with the text colour gives the same shapes. The OFL permits modified versions,
and Bitcount declares no Reserved Font Name. The embedded name records are
unchanged. The DOM's latin-ext subset of the same face, `gf-01.woff2`, has the
same two tables removed. To derive either again from its original subset
(SHA-256 `b2d0d68bd20395b32515f7b1df336afb144dde0654313a1b52e6df4c8496e207` and
`b32cd97689542a99b0590a4c5375e82fd2fca0b1bee01d736fcd7f71b108bc53`, in git
history):

```sh
uv run --with 'fonttools[woff]' python -c "
from fontTools.ttLib import TTFont
f = TTFont('gf-02.woff2', recalcTimestamp=False)
del f['COLR']; del f['CPAL']
f.save('gf-02.woff2')"
```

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

Comic Neue (regular) is another existing Google Fonts Latin subset from the
original CSS import; its original subset response URL was not recorded. It
embeds "Copyright 2014 The Comic Neue Project Authors" and points to the OFL
in name record 14. Its complete notice is copied from
https://raw.githubusercontent.com/google/fonts/main/ofl/comicneue/OFL.txt
(SHA-256 `7c38a22e5878e60fe423360553e63dd7be23d29f1f60336034935dbfc96e8320`).
The handwriting role (a sticky note's ruled text) follows it with the UI
symbol faces; the DOM keeps its own `'Comic Neue','Comic Sans MS',cursive`.

## Every typography role on a Skia host

A Skia host draws only the faces it registers, so a role with no stack threw
(`Native font stack workbench is not registered`) the first time a widget
named it — Help, ScummVM and Omnia could not open under `?renderer=skia` or on
the native desktop. Every role in `TypographyState["family"]` now has a stack,
made of faces the DOM already serves from `fonts.css`:

- `serif` — Instrument Serif's latin (`gf-15`) and latin-ext (`gf-14`)
  subsets, as the DOM's `'Instrument Serif',serif`.
- `workbench` — Workbench's latin subset (`gf-25`), as the DOM's
  `'Workbench',monospace`. Its math and symbols subsets (`gf-23`, `gf-24`)
  carry almost nothing inside their own unicode-ranges — the symbols subset
  nothing, the math subset only U+2074 (⁴); the rest is Latin the latin
  subset already has — so the Skia stack leaves them out, and a superscript
  four in Workbench falls back to the symbol faces.
- `chat` and `prose` — Cairo's latin (`gf-05`), latin-ext (`gf-04`) and
  arabic (`gf-03`) subsets. Cairo is variable (`wght`), the one file serving
  the DOM's 400, 500 and 600, so the paragraph's `wght` variation picks the
  weight as it does for Krypton.
- `classic-mono` — the DOM asks for the OS's Courier / Courier New, which pc
  does not bundle; a Skia host draws it in Krypton, as the Painter worker
  (`sdk/platform/drawing/canvaskit-surface.ts`) already did.
- `handwriting` now registers Comic Neue Bold (`gf-07`, the DOM's weight 700
  face) beside the regular file, under one family, so bold handwriting is the
  real cut rather than a synthesized one.

Each subset is a face of its own in the stack, latin first (the strut's
metrics come from the first face), then the UI symbol faces. These Google
subsets come from the original CSS import (issue #72); their response URLs
were not recorded. `core-renderer-metadata.json` records their hashes and
name records, read from the checked-in bytes. Their complete OFL notices
were retrieved on 2026-10-14 from google/fonts `main`:
`ofl/instrumentserif/OFL.txt`, `ofl/workbench/OFL.txt` and `ofl/cairo/OFL.txt`.

## Document families (Liberation)

Page's body asks for Times New Roman by name, and its font menu for Arial and
Courier New. The native desktop resolves those through the OS. The browser's
canvas mode has no OS fonts to give CanvasKit, so it binds those names (and
Times, Helvetica, Courier) to the Liberation faces, which are metric-compatible
with them: the same advance widths, so a page breaks its lines where the DOM
does. Only the browser Skia host loads these (`loadCoreFontAssets(read, {
documentFamilies: true })`); a name outside the table is "not found", as an
uninstalled family is in the DOM.

The twelve files are copied byte-for-byte from
`vendor/berrry-wine/fonts/subset/` (Liberation 2.1.5, cut to the
Windows-1252 repertoire with hinting kept; provenance, the source archive's
SHA-256 and each file's hash are in `vendor/berrry-wine/fonts/README.md`).
They are copies rather than references because `vendor/berrry-wine/` is
replaced wholesale by its `fetch.sh`. Characters outside Windows-1252 fall
back as any missing glyph does. The notice is
`vendor/berrry-wine/fonts/liberation/LICENSE`, copied as
`licenses/Liberation-OFL.txt`. "Liberation" is a Reserved Font Name and these
are subsets; pc already deploys the same subset files for Wine.

## Lazy browser CJK fallback

`NotoSansCJKjp-Regular.otf` is the unmodified language-specific Japanese
OpenType face from the official Noto Sans CJK repository. It covers Han,
Hiragana, Katakana, and Hangul in one face. The browser Skia desktop fetches it
from this repository only after a CJK missing glyph is seen; the native host
continues to resolve system fonts. It is not part of the desktop's startup
font load.

- Source commit: `notofonts/noto-cjk@f8d157532fbfaeda587e826d4cd5b21a49186f7c`
- Source file: `Sans/OTF/Japanese/NotoSansCJKjp-Regular.otf`
- Source URL: https://raw.githubusercontent.com/notofonts/noto-cjk/f8d157532fbfaeda587e826d4cd5b21a49186f7c/Sans/OTF/Japanese/NotoSansCJKjp-Regular.otf
- SHA-256: `68a3fc98800b2a27b371f2fb79991daf3633bd89309d4ffaa6946fd587f375b5` (16,467,736 bytes)
- License: SIL Open Font License 1.1, copied unmodified from `Sans/LICENSE`
  at that commit into `licenses/NotoSansCJK-OFL.txt`.

## Yoremoji

[Yoremoji](../img/icons/yore/yoremoji/) is an original set of 16×16 sprites
in the Candy Buttons style of the Lagoon desktop icons.
The collection covers all 3,972 fully qualified sequences and standalone
components in the Emoji 18.0 inventory. Six groups of regions share national
flags, giving 3,964 distinct drawings. Dotto's SVGs remain separate for the
comparison page. The font builder reads only Yoremoji artwork and its map.

The [drawing programs](../scripts/yoremoji/) combine integer coordinates,
palette ramps and hand-authored motifs. The .art files use the stroke notation
described in [drawing.py](../scripts/yoremoji/drawing.py). Detailed scenes
use [14×14 pixel grids](../scripts/yoremoji/scenes.txt) with a one-pixel
plum outline added by [scenes.py](../scripts/yoremoji/scenes.py). Each
letter selects a colour and a dot leaves a cell transparent.
For a new sequence,
add a file name in emoji-map.json and a recipe for the code points with
variation selectors removed. The font preserves selectors for text symbols.
File names follow the English annotations in the [Unicode data](../data/UNICODE-LICENSE.txt).

Run these commands at the repository root to redraw, verify, and build the font.

```sh
python3 -B scripts/yoremoji/build.py
python3 scripts/build-icon-manifest.py
uv run scripts/build-yoremoji-font.py
uv run scripts/yoremoji/review.py --previews /tmp/yoremoji > /tmp/yoremoji.csv
```

Use `python3 -B scripts/yoremoji/build.py --check` to compare checked-in SVGs
with their recipes without rewriting them. The review renders each SVG with
resvg, checks bounds, components, contrast and edges at 16px with OpenCV, and
finds its nearest neighbor by changed pixels. A flag asks for inspection.
For instance, clock faces differ by a handful of pixels by design.

The [blind review guide](../scripts/yoremoji/blind-review.md) explains how
to test recognition on anonymous renders. Accepted redraws live in
[revisions.txt](../scripts/yoremoji/revisions.txt).

The COLRv0 font uses a 1400-unit em and a 1600-unit advance. At the usual
14px text size a sprite occupies 16px, with one CSS pixel per art pixel.
The build also updates the generated CSS unicode range and
the SHA-256 in `core-renderer-metadata.json`.

Open [Emoji coverage](../emoji.html) on the dev server to compare the current
map with Apple Color Emoji. The macOS reference is a snapshot. To update it
on another Mac, follow the commands in [build-macos-emoji.swift](../scripts/build-macos-emoji.swift).
The inventory stores names and sequences in groups and lists unsupported
sequences separately. By default the page counts only entries supported on
the reference Mac. Select “Include beyond macOS” to see all entries. System
previews use the viewing device's own font.
