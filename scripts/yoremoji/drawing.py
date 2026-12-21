"""Small grid drawing language for the sprite recipe files.

Each line starts with a sequence or reusable motif, then layers back to front.
The first letter picks a palette ramp. Uppercase paints a shaded shape with
plum outline, lowercase is flat. + and - select highlight and shadow.
Each hex digit is one coordinate, 0 to f. Examples:
  Ro775   red oval at 7,7 with radius 5 (optional second radius)
  Bb35cd  blue box from 3,5 to 12,13. 'a' rounds the corners.
  Lp1d71dd  lime polygon. 'l' strokes a line, 't' a thick line.
  wd3456  white dots at 3,4 and 5,6. 's' is a star with a radius.
@name inserts a motif. A colon replaces ramp letters in pairs, e.g. @apple:RL.
"""

from pathlib import Path

import pixel as p
from scenes import scene

ramps = {x: getattr(p, x) for x in "YORPVBCGLNSDA"}
ramps.update(W=[p.W] * 3, K=[p.K] * 3, X=[None] * 3)
recipes = {}


def load():
    for file in sorted(Path(__file__).parent.glob("*.art")):
        for line in file.read_text().splitlines():
            if not line or line.startswith("//"):
                continue
            key, *layers = line.split()
            assert key not in recipes, key
            recipes[key] = " ".join(layers)


load()


def draw(layers, palette=None):
    palette = palette or ramps
    for layer in layers.split():
        if layer.startswith("@"):
            name, _, swaps = layer[1:].partition(":")
            assert len(swaps) % 2 == 0, layer
            draw(
                recipes[name],
                {**palette, **{a: palette[b] for a, b in zip(swaps[::2], swaps[1::2])}},
            )
            continue
        c, op = layer[:2]
        ramp = palette[c.upper()]
        shade = 1
        if op in "+-":
            shade = 2 if op == "+" else 0
            op = layer[2]
            layer = layer[1:]
        args = [int(n, 16) for n in layer[2:]]
        points = list(zip(args[::2], args[1::2]))
        if op == "o":
            cells = p.oval(*args)
        elif op == "s":
            cells = p.star(*args)
        elif op == "b":
            cells = p.rect(*args)
        elif op == "a":
            cells = p.rounded(*args)
        else:
            assert len(args) % 2 == 0, layer
            if op == "p":
                cells = p.poly(*points)
            elif op == "d":
                cells = set(points)
            else:
                assert op in "lt", layer
                cells = p.path(*points, width=2 if op == "t" else 1)
        assert cells, layer
        if c.isupper():
            p.paint(ramp, cells)
        else:
            p.fill(ramp[shade], cells)


def picture(e):
    if scene(e):
        return True
    if e not in recipes:
        return False
    draw(recipes[e])
    return True
