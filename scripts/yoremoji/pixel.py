"""Integer drawing tools for Yoremoji. Coordinates include both endpoints."""

from itertools import groupby
from math import cos, pi, sin

# Candy Buttons palette. Each ramp has a shade, fill and highlight.
K = "30213e"
W = "ffffff"
Y = "dc7538 ffba36 fff078".split()
O = "cc3953 dc7538 ffae78".split()
R = "cc3953 ff6458 ffae78".split()
P = "cc3953 ff91af ffcad8".split()
V = "8e59c1 e095f7 ffcaff".split()
B = "5163c4 639dfa 94efff".split()
C = "639dfa 94efff ffffff".split()
G = "148280 44dbb6 95ffbd".split()
L = "148280 89df67 fff078".split()
N = "83404a bd6c48 ffae78".split()
S = "9280ac ceb7c6 fff5d4".split()
D = "30213e 56466b 9280ac".split()
A = "ceb7c6 fff5d4 ffffff".split()
pixels = {}


def dot(c, x, y):
    x, y = round(x), round(y)
    if 0 <= x < 16 and 0 <= y < 16:
        if c:
            pixels[x, y] = c
        else:
            pixels.pop((x, y), None)


def rect(x, y, u, v):
    return {(i, j) for i in range(x, u + 1) for j in range(y, v + 1)}


def oval(x, y, a, b=None):
    b = a if b is None else b
    return {
        (i, j)
        for i in range(int(x - a), int(x + a) + 1)
        for j in range(int(y - b), int(y + b) + 1)
        if ((i - x) / (a + 0.27)) ** 2 + ((j - y) / (b + 0.27)) ** 2 <= 1
    }


def path(*points, width=1):
    cells = set()
    for (x, y), (u, v) in zip(points, points[1:]):
        n = max(abs(x - u), abs(y - v), 1)
        for step in range(n + 1):
            i = round(x + (u - x) * step / n)
            j = round(y + (v - y) * step / n)
            cells.add((i, j))
    if width == 1:
        return cells
    return (
        grow(cells, (width - 1) // 2)
        if width % 2
        else {(x + i, y + j) for x, y in cells for i in range(2) for j in range(2)}
    )


def poly(*points):
    cells = path(*points, points[0])
    for y in range(min(j for _, j in points), max(j for _, j in points)):
        edges = sorted(
            x + (u - x) * (y - j) / (v - j)
            for (x, j), (u, v) in zip(points, points[1:] + points[:1])
            if min(j, v) <= y < max(j, v)
        )
        for i in range(0, len(edges), 2):
            cells |= rect(round(edges[i]), y, round(edges[i + 1]), y)
    return cells


def shift(cells, x, y):
    return {(i + x, j + y) for i, j in cells}


def grow(cells, n=1):
    for _ in range(n):
        cells = (
            cells
            | shift(cells, 0, 1)
            | shift(cells, 0, -1)
            | shift(cells, 1, 0)
            | shift(cells, -1, 0)
        )
    return cells


def fill(c, cells):
    for x, y in cells:
        dot(c, x, y)


def box(c, *args):
    fill(c, rect(*args))


def disc(c, *args):
    fill(c, oval(*args))


def line(c, *points, width=1):
    fill(c, path(*points, width=width))


def paint(ramp, cells, outline=K):
    if outline:
        fill(outline, grow(cells))
    fill(ramp[1], cells)
    top = cells - shift(cells, 0, 1)
    left = cells - shift(cells, 1, 0)
    bottom = cells - shift(cells, 0, -1)
    fill(ramp[2], top | (left & shift(left | top, 0, 1)))
    fill(ramp[0], bottom)


def ball(ramp, x, y, a, b=None, outline=K):
    paint(ramp, oval(x, y, a, b), outline)


def rounded(x, y, u, v):
    return rect(x + 1, y, u - 1, v) | rect(x, y + 1, u, v - 1)


def eyes(x, y, sep=3):
    for i in [x, x + sep]:
        box(K, i, y, i, y + 1)


def transform(fn):
    old = dict(pixels)
    pixels.clear()
    for (x, y), c in old.items():
        dot(c, *fn(x, y))


def twinkle(x, y, r=2, c=W):
    line(c, (x - r, y), (x + r, y))
    line(c, (x, y - r), (x, y + r))


def star(x, y, r, n=5):
    return poly(
        *[
            (
                round(x + sin(i * pi / n) * r * (0.49 if i % 2 else 1)),
                round(y - cos(i * pi / n) * r * (0.49 if i % 2 else 1)),
            )
            for i in range(2 * n)
        ]
    )


def stamp(c, x, y, rows):
    for j, row in enumerate(rows.split("/")):
        for i, mark in enumerate(row):
            if mark != ".":
                dot(c, x + i, y + j)


def drop(x, y):
    paint(B, rect(x - 1, y, x + 1, y + 1) | rect(x, y - 2, x, y - 1))
    dot(W, x, y)


def love(x, y):
    stamp(R[0], x - 2, y - 1, "##.##/#####/.###./..#..")
    stamp(R[1], x - 2, y - 1, "##.##/#####/..#..")
    dot(P[2], x - 1, y - 1)


def svg():
    # Horizontal strips keep the files small and every pixel on-grid.
    layers = {}
    for y in range(16):
        for color, run in groupby(range(16), lambda x: pixels.get((x, y))):
            if color:
                xs = list(run)
                layers.setdefault(color, []).append(
                    f"M{xs[0]} {y}h{len(xs)}v1H{xs[0]}z"
                )
    result = [
        '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" shape-rendering="crispEdges">'
    ]
    for color, runs in layers.items():
        result.append(f'<path fill="#{color}" d="{"".join(runs)}"/>')
    return "\n".join(result + ["</svg>", ""])
