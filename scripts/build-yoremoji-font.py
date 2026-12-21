# /// script
# requires-python = ">=3.10"
# dependencies = ["fonttools==4.60.1", "skia-pathops==0.8.0.post2"]
# ///
"""Build fonts/Yoremoji.ttf from the original 16×16 pixel strips and emoji map
in img/icons/yore/yoremoji. Regenerate the drawings with scripts/yoremoji/build.py.

    uv run scripts/build-yoremoji-font.py [--only 😀,❤️,…] [--out PATH]

The 16-pixel art occupies a 16px cell at a UI size of 14px. A 1400-unit
em preserves the text stack's 80/20 ascent/descent and the 16px advance.
At 14px each sprite pixel maps exactly to a screen pixel.

Each colour of an emoji is one COLRv0 layer. Every layer also covers the
pixels of the layers drawn above it, so a pixel edge that lands between
device pixels never shows the background through an antialiased seam.

Sequences (flags, ZWJ sequences) are `ccmp` ligatures: `ccmp` is always
on, where `liga` is turned off by letter-spacing. HarfBuzz skips FE0F
when it matches, so the map's keys match with or without it. A component
Yoremoji has no art for on its own (a regional indicator or a tag letter), and
a ZWJ, becomes .notdef when no ligature took it, so the shaper falls back
to another font (the system's emoji) for a flag or sequence Yoremoji lacks.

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
import hashlib
import json
import os
import re
import sys

import pathops
from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
YOREMOJI = os.path.join(ROOT, "img", "icons", "yore", "yoremoji")
FONT = os.path.join(ROOT, "fonts", "Yoremoji.ttf")
FONTS_CSS = os.path.join(ROOT, "sdk", "platform", "renderer", "dom", "styles", "fonts.css")
CSS_BEGIN = "/* yoremoji:begin (scripts/build-yoremoji-font.py writes this block) */"
CSS_END = "/* yoremoji:end */"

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

# Fully qualified single-code-point entries require a selector exactly
# when the bare character is text by default. Keep that distinction in cmap 14.
STRIP = re.compile(r"M(\d+) (\d+)h(\d+)v1H(\d+)z")


def read_art(path):
    """Validate the horizontal one-row strips produced by yoremoji/pixel.py."""
    from xml.etree import ElementTree

    pixels = {}
    for layer in ElementTree.parse(path).getroot():
        color = layer.attrib["fill"]
        runs = layer.attrib["d"]
        if not re.fullmatch("#[0-9a-f]{6}", color):
            sys.exit(f"{path}: bad color {color}")
        offset = 0
        while offset < len(runs):
            match = STRIP.match(runs, offset)
            if not match:
                sys.exit(f"{path}: unsupported SVG path")
            x, y, width, end = map(int, match.groups())
            if x != end or width == 0 or x + width > GRID or y >= GRID:
                sys.exit(f"{path}: invalid strip {match[0]}")
            for i in range(x, x + width):
                if (i, y) in pixels:
                    sys.exit(f"{path}: overlapping strips")
                pixels[i, y] = color[1:]
            offset = match.end()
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
            "/* Yoremoji: pixel-art colour emoji (COLRv0), second in the text stacks. */",
            "@font-face {",
            "  font-family: 'Yoremoji';",
            "  font-style: normal;",
            "  font-weight: 400;",
            "  font-display: swap;",
            "  src: url(../../../../../fonts/Yoremoji.ttf) format('truetype');",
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

    with open(os.path.join(YOREMOJI, "emoji-map.json"), encoding="utf-8") as f:
        emoji_map = json.load(f)
    text_default = {ord(e[0]) for e in emoji_map if len(e)==2 and ord(e[1])==FE0F}
    if args.only:
        wanted = {e.replace("️", "") for e in args.only.split(",")}
        emoji_map = {k: v for k, v in emoji_map.items() if k.replace("️", "") in wanted}

    # One entry per sequence, FE0F stripped (presentation selectors are handled by cmap 14).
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
        pixels = read_art(os.path.join(YOREMOJI, file))
        name = glyph_name(cps)
        if len(cps) == 1 and cps[0] in text_default:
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

    # Every component of a sequence needs a glyph to ligate; one Yoremoji has
    # no art for (such as a regional indicator) is a blank that the last lookup turns to
    # .notdef when no ligature took it, so the shaper falls back. So is a
    # ZWJ no ligature took: a sequence Yoremoji lacks (😮‍🧀) goes to the
    # system's emoji whole, not drawn as Yoremoji's parts.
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
            "familyName": "Yoremoji",
            "styleName": "Regular",
            "uniqueFontIdentifier": "Yoremoji Regular (Yore build)",
            "fullName": "Yoremoji Regular",
            "psName": "Yoremoji-Regular",
            "version": "Version 1.000",
            "copyright": "Yoremoji — Yore",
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
        metadata = os.path.join(ROOT, "fonts", "core-renderer-metadata.json")
        with open(metadata, encoding="utf-8") as f:
            records = json.load(f)
        record = next(row for row in records if row["path"] == "fonts/Yoremoji.ttf")
        with open(FONT, "rb") as f:
            record["sha256"] = hashlib.sha256(f.read()).hexdigest()
        with open(metadata, "w", encoding="utf-8") as f:
            json.dump(records, f, ensure_ascii=False, indent=2)
            f.write("\n")
    print(
        f"wrote {os.path.relpath(args.out, ROOT)}: {len(entries)} emoji, "
        f"{len(order)} glyphs, {len(palette)} colours, {os.path.getsize(args.out)} bytes"
    )


if __name__ == "__main__":
    main()
