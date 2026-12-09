# /// script
# requires-python = ">=3.10"
# dependencies = ["fonttools==4.60.1", "skia-pathops==0.8.0.post2"]
# ///
"""Build fonts/DottoEmoji.ttf, a COLRv0 colour emoji font, from the Dotto
pixel-art emoji under img/icons/dotto/ (16×16 SVGs of 1×1 rects) and
img/icons/dotto/emoji-map.json (emoji → file).

    uv run scripts/build-dotto-emoji-font.py [--only 😀,❤️,…] [--out PATH]

One art pixel is 100 font units and the em is 1400 units, so at the UI's
14px one art pixel is one CSS pixel. The vertical metrics are VT323's
proportions (ascent 0.8 em, descent 0.2 em), so a line holding an emoji
is no taller than one without. The 16-pixel art sits 12 pixels above the
baseline and 4 below (overhanging that box by under a pixel each way), so
at 14px every art pixel edge lands on a whole pixel from the baseline.

Each colour of an emoji is one COLRv0 layer. Every layer also covers the
pixels of the layers drawn above it, so a pixel edge that lands between
device pixels never shows the background through an antialiased seam.

Sequences (flags, ZWJ sequences) are `ccmp` ligatures: `ccmp` is always
on, where `liga` is turned off by letter-spacing. HarfBuzz skips FE0F
when it matches, so the map's keys match with or without it. A component
Dotto has no art for on its own (a regional indicator, 🌈 in 🏳‍🌈), and
a ZWJ, becomes .notdef when no ligature took it, so the shaper falls back
to another font (the system's emoji) for a flag or sequence Dotto lacks.

Text-presentation characters (❤ ↔ ☀ …: Emoji_Presentation=No) are drawn
only with FE0F: a cmap format 14 variation sequence picks the colour
glyph before GSUB, and the bare base becomes .notdef, so it falls back
to the text face after this one in the stack.

It goes second in a stack, after the text face: a Skia strut and an
empty line take the first face's metrics, and a text face's line metrics
are its own. The font has no space glyph.

The output is deterministic: fixed timestamps, sorted inputs.
"""
import argparse
import json
import os
import re
import sys

import pathops
from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOTTO = os.path.join(ROOT, "img", "icons", "dotto")
FONT = os.path.join(ROOT, "fonts", "DottoEmoji.ttf")
FONTS_CSS = os.path.join(ROOT, "sdk", "platform", "renderer", "dom", "styles", "fonts.css")
CSS_BEGIN = "/* dotto-emoji:begin (scripts/build-dotto-emoji-font.py writes this block) */"
CSS_END = "/* dotto-emoji:end */"

PIXEL = 100
GRID = 16
UPEM = 1400
ASCENT = 1120  # 0.8 em, VT323's
DESCENT = 280  # 0.2 em
TOP = 1200  # y of the art's top edge: 12 art pixels above the baseline
ADVANCE = GRID * PIXEL

FE0F = 0xFE0F
ZWJ = 0x200D
RI = range(0x1F1E6, 0x1F200)

# Emoji_Presentation=No characters among Dotto's (Unicode emoji-data.txt,
# Emoji 16.0): text presentation by default, so only base+FE0F is drawn
# from this font.
TEXT_DEFAULT = set(
    map(
        ord,
        "‼⁉↔↕↖↗↘↙↩↪⏏⏭⏮⏯⏱⏲⏸⏹⏺▪▫▶◀◻◼☀☁☝☠☢☣☦☪☮☯☸☹☺♀♂♥♻♾⚛⚠⚧⛈✌✖✝✡❤➡⤴⤵⬅⬆⬇〰"
        "🈂🈷🌦🌧🌩🏛🏳🕉🕰🕳🖐🗨🗯🛰",
    )
)

RECT = re.compile(
    r'<rect x="(\d+)" y="(\d+)" width="1" height="1" fill="#([0-9A-Fa-f]{6})" />'
)


def read_art(path):
    """{(x, y): 'rrggbb'} for one Dotto SVG; refuses anything but 1×1 rects."""
    pixels = {}
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("<?xml") or line.startswith("<svg") or line == "</svg>":
                continue
            m = RECT.fullmatch(line)
            if not m:
                sys.exit(f"{path}: not a 1×1 rect: {line}")
            x, y, color = int(m[1]), int(m[2]), m[3].upper()
            if not (0 <= x < GRID and 0 <= y < GRID):
                sys.exit(f"{path}: pixel outside the grid: {line}")
            pixels[(x, y)] = color
    if not pixels:
        sys.exit(f"{path}: no pixels")
    return pixels


def outline(cells):
    """A TrueType glyph covering the given art cells, as one unioned path."""
    path = pathops.Path()
    for x, y in sorted(cells):
        x0, y1 = x * PIXEL, TOP - y * PIXEL
        x1, y0 = x0 + PIXEL, y1 - PIXEL
        path.moveTo(x0, y0)
        path.lineTo(x0, y1)
        path.lineTo(x1, y1)
        path.lineTo(x1, y0)
        path.close()
    path.simplify(fix_winding=True)
    pen = TTGlyphPen(None)
    path.draw(pen)
    return pen.glyph()


def glyph_name(cps):
    return "_".join(f"u{cp:04X}" for cp in cps)


def unicode_range(code_points):
    """CSS unicode-range for a set of code points, as merged ranges."""
    out = []
    cps = sorted(code_points)
    start = prev = cps[0]
    for cp in cps[1:] + [None]:
        if cp is not None and cp == prev + 1:
            prev = cp
            continue
        out.append(f"U+{start:X}" if start == prev else f"U+{start:X}-{prev:X}")
        if cp is not None:
            start = prev = cp
    return ", ".join(out)


def write_css(code_points):
    """The @font-face in fonts.css. Its unicode-range means the browser
    fetches the file only for text that has an emoji in it."""
    block = "\n".join(
        [
            CSS_BEGIN,
            "/* Dotto Emoji: pixel-art colour emoji (COLRv0), second in the text stacks. */",
            "@font-face {",
            "  font-family: 'Dotto Emoji';",
            "  font-style: normal;",
            "  font-weight: 400;",
            "  font-display: swap;",
            "  src: url(../../../../../fonts/DottoEmoji.ttf) format('truetype');",
            f"  unicode-range: {unicode_range(code_points)};",
            "}",
            CSS_END,
        ]
    )
    with open(FONTS_CSS, encoding="utf-8") as f:
        css = f.read()
    if CSS_BEGIN in css:
        a = css.index(CSS_BEGIN)
        b = css.index(CSS_END) + len(CSS_END)
        css = css[:a] + block + css[b:]
    else:
        css = css.rstrip("\n") + "\n\n" + block + "\n"
    with open(FONTS_CSS, "w", encoding="utf-8") as f:
        f.write(css)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", help="comma-separated emoji to include (a test build)")
    ap.add_argument("--out", default=FONT)
    args = ap.parse_args()

    with open(os.path.join(DOTTO, "emoji-map.json"), encoding="utf-8") as f:
        emoji_map = json.load(f)
    if args.only:
        wanted = {e.replace("️", "") for e in args.only.split(",")}
        emoji_map = {k: v for k, v in emoji_map.items() if k.replace("️", "") in wanted}

    # One entry per sequence, FE0F stripped (the ccmp deletes it first).
    entries = {}
    for key, file in sorted(emoji_map.items()):
        cps = tuple(ord(c) for c in key if ord(c) != FE0F)
        if cps in entries and entries[cps] != file:
            sys.exit(f"{key!r} maps to both {entries[cps]} and {file}")
        entries[cps] = file

    glyphs = {".notdef": TTGlyphPen(None).glyph()}
    metrics = {".notdef": (ADVANCE, 0)}
    cmap = {}
    layers = {}
    palette = []
    palette_index = {}

    def color_index(color):
        if color not in palette_index:
            palette_index[color] = len(palette)
            palette.append(color)
        return palette_index[color]

    def add_color_glyph(name, pixels):
        by_color = {}
        for cell, color in pixels.items():
            by_color.setdefault(color, set()).add(cell)
        # Bottom layer first: the most-used colour, so the underlay is the
        # whole figure and the detail sits on top.
        order = sorted(by_color, key=lambda c: (-len(by_color[c]), c))
        glyphs[name] = TTGlyphPen(None).glyph()
        metrics[name] = (ADVANCE, 0)
        layer_list = []
        for i, color in enumerate(order):
            cells = set().union(*(by_color[c] for c in order[i:]))
            layer = f"{name}.l{i}"
            glyphs[layer] = outline(cells)
            metrics[layer] = (ADVANCE, 0)
            layer_list.append((layer, color_index(color)))
        layers[name] = layer_list

    sequences = []  # (component code points, ligature glyph name)
    uvs = []  # cmap format 14: (base, selector, glyph name or None for the cmap default)
    used = set()
    for cps, file in entries.items():
        pixels = read_art(os.path.join(DOTTO, file))
        name = glyph_name(cps)
        if len(cps) == 1 and cps[0] in TEXT_DEFAULT:
            # Only base+FE0F is ours; the bare base is left to the text
            # faces (the blank added below becomes .notdef).
            add_color_glyph(name + ".emoji", pixels)
            uvs.append((cps[0], FE0F, name + ".emoji"))
        else:
            add_color_glyph(name, pixels)
            if len(cps) == 1:
                cmap[cps[0]] = name
            else:
                sequences.append((cps, name))
        used.update(cps)

    # Every component of a sequence needs a glyph to ligate; one Dotto has
    # no art for (🌈 inside 🏳‍🌈) is a blank that the last lookup turns to
    # .notdef when no ligature took it, so the shaper falls back. So is a
    # ZWJ no ligature took: a sequence Dotto lacks (😮‍💨) goes to the
    # system's emoji whole, not drawn as Dotto's parts.
    fallback_only = []
    for cp in sorted(used | {u[0] for u in uvs} | {ZWJ}):
        if cp not in cmap:
            name = glyph_name((cp,))
            glyphs[name] = TTGlyphPen(None).glyph()
            metrics[name] = (0, 0)
            cmap[cp] = name
            fallback_only.append(name)
    name = glyph_name((FE0F,))
    glyphs[name] = TTGlyphPen(None).glyph()
    metrics[name] = (0, 0)
    cmap[FE0F] = name

    # A text-default component reaches GSUB as either glyph (FE0F picks the
    # .emoji one in the cmap, before GSUB), so each sequence lists both.
    # HarfBuzz skips FE0F itself when matching, so no rule names it.
    def variants(cp):
        base = glyph_name((cp,))
        return [base, base + ".emoji"] if base + ".emoji" in glyphs else [base]

    fea = ["languagesystem DFLT dflt;", "feature ccmp {"]
    if sequences:
        fea.append("  lookup sequences {")
        for cps, lig in sorted(sequences, key=lambda s: (-len(s[0]), s[1])):
            comps = " ".join(
                "[" + " ".join(v) + "]" if len(v) > 1 else v[0] for v in map(variants, cps)
            )
            fea.append(f"    sub {comps} by {lig};")
        fea.append("  } sequences;")
    if fallback_only:
        fea.append("  lookup unmatched {")
        for name in fallback_only:
            fea.append(f"    sub {name} by .notdef;")
        fea.append("  } unmatched;")
    fea.append("} ccmp;")

    order = [".notdef"] + sorted(n for n in glyphs if n != ".notdef")
    fb = FontBuilder(UPEM, isTTF=True)
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap(cmap, uvs=sorted(uvs, key=lambda u: (u[0], u[1])))
    fb.setupGlyf(glyphs)
    # The left side bearing must be each glyph's own xMin: a renderer that
    # places outlines by lsb would otherwise shift every layer differently.
    glyf = fb.font["glyf"]
    lsb = {}
    for n in order:
        g = glyf[n]
        g.recalcBounds(glyf)
        lsb[n] = getattr(g, "xMin", 0) if g.numberOfContours else 0
    fb.setupHorizontalMetrics({n: (metrics[n][0], lsb[n]) for n in order})
    fb.setupHorizontalHeader(ascent=ASCENT, descent=-DESCENT, lineGap=0)
    fb.setupNameTable(
        {
            "familyName": "Dotto Emoji",
            "styleName": "Regular",
            "uniqueFontIdentifier": "Dotto Emoji Regular (Yore build)",
            "fullName": "Dotto Emoji Regular",
            "psName": "DottoEmoji-Regular",
            "version": "Version 1.000",
            "copyright": "Dotto Emoji by Meritite Union",
            "licenseDescription": "Creative Commons Attribution-ShareAlike 4.0 International",
            "licenseInfoURL": "https://creativecommons.org/licenses/by-sa/4.0/",
        }
    )
    fb.setupOS2(
        sTypoAscender=ASCENT,
        sTypoDescender=-DESCENT,
        sTypoLineGap=0,
        usWinAscent=ASCENT,
        usWinDescent=DESCENT,
        fsType=0,
        achVendID="YORE",
    )
    fb.setupPost()
    fb.setupHead(unitsPerEm=UPEM)
    rgba = [tuple(int(c[i : i + 2], 16) / 255 for i in (0, 2, 4)) + (1.0,) for c in palette]
    fb.setupCPAL([rgba])
    fb.setupCOLR(layers, version=0)
    addOpenTypeFeaturesFromString(fb.font, "\n".join(fea))
    fb.font["head"].created = 0
    fb.font["head"].modified = 0
    fb.save(args.out)
    if not args.only and os.path.abspath(args.out) == FONT:
        write_css(set(cmap) | {u[0] for u in uvs})
    print(
        f"wrote {os.path.relpath(args.out, ROOT)}: {len(entries)} emoji, "
        f"{len(order)} glyphs, {len(palette)} colours, {os.path.getsize(args.out)} bytes"
    )


if __name__ == "__main__":
    main()
