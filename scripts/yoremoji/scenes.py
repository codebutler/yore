"""Small landscapes. Each row draws one strip of the framed 14×14 interior."""

from pathlib import Path

import pixel as p

colors = {
    "K": p.K,
    "W": p.W,
    "A": p.A[1],
    "S": p.S[1],
    "s": p.S[0],
    "D": p.D[1],
    "C": p.C[1],
    "B": p.B[1],
    "b": p.B[0],
    "V": p.V[1],
    "v": p.V[0],
    "P": p.P[1],
    "p": p.P[2],
    "R": p.R[1],
    "r": p.R[0],
    "O": p.R[2],
    "Y": p.Y[1],
    "y": p.Y[2],
    "o": p.Y[0],
    "N": p.N[1],
    "n": p.N[0],
    "G": p.G[1],
    "g": p.G[0],
    "L": p.L[1],
    "l": p.G[2],
}

scenes = {}
for block in Path(__file__).with_suffix(".txt").read_text().strip().split("\n\n"):
    key, *rows = block.splitlines()
    if len(rows) != 14 or key in scenes:
        raise ValueError(key)
    for row in rows:
        if len(row) != 14:
            raise ValueError((key, row, len(row)))
    scenes[key] = rows


def scene(e):
    if e in ("🌛", "🌜"):
        scene("🌙")
        p.eyes(2, 6, 2)
        p.line(p.K, (3, 9), (4, 10), (5, 10), (6, 9))
        if e == "🌜":
            p.transform(lambda x, y: (15 - x, y))
        return True
    if e in ("🌑", "🌒", "🌓", "🌔", "🌕", "🌖", "🌗", "🌘", "🌚", "🌝"):
        moon(e)
        return True
    if e == "☔":
        scene("☂")
        for x, y in ((1, 4), (3, 1), (12, 1), (14, 4)):
            p.dot(p.B[1], x, y)
            p.dot(p.B[0], x, y + 1)
        return True
    if e == "🩸":
        paint_grid(scenes["💧"], {**colors, "C": p.R[2], "B": p.R[1], "b": p.R[0]})
        return True
    if e not in scenes:
        return False
    paint_grid(scenes[e], colors)
    return True


def paint_grid(rows, palette):
    if any("." in row for row in rows):
        cells = {
            (x + 1, y + 1)
            for y, row in enumerate(rows)
            for x, c in enumerate(row)
            if c != "."
        }
    else:
        cells = p.rounded(1, 1, 14, 14)
    p.fill(p.K, p.grow(cells))
    for x, y in cells:
        p.dot(palette[rows[y - 1][x - 1]], x, y)


def moon(e):
    # Each phase uses the same limb and craters. The terminator is a
    # half ellipse projected onto the disc, lit from either side.
    i = "🌑🌒🌓🌔🌕🌖🌗🌘".index({"🌚": "🌑", "🌝": "🌕"}.get(e, e))
    disc = p.oval(7.5, 7.5, 6)
    p.fill(p.K, p.grow(disc))
    craters = {(4, 5), (5, 5), (4, 6), (10, 8), (10, 9), (11, 9), (6, 11)}
    for x, y in disc:
        reach = (6.3**2 - (y - 7.5) ** 2) ** 0.5
        offset = (x - 7.5) * (1 if i <= 4 else -1)
        lit = offset > reach * p.cos(i * p.pi / 4)
        if lit:
            shade = p.Y[2] if (x - 1, y - 1) not in disc else p.Y[1]
            if (x, y) in craters or (x, y + 1) not in disc:
                shade = p.Y[0]
        else:
            shade = p.D[2] if (x - 1, y - 1) not in disc else p.D[1]
            if (x, y) in craters:
                shade = p.K
        p.dot(shade, x, y)
    if e in ("🌚", "🌝"):
        ink = p.W if e == "🌚" else p.K
        p.fill(p.D[1] if e == "🌚" else p.Y[1], craters)
        for x in (5, 10):
            p.box(ink, x, 6, x, 7)
        p.line(ink, (6, 9), (7, 10), (8, 10), (9, 9))
