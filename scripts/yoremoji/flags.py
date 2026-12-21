"""Flags on a short brass staff, with a shadow at each fold."""

from pixel import (
    A,
    B,
    C,
    D,
    G,
    K,
    N,
    O,
    P,
    R,
    S,
    V,
    W,
    Y,
    box,
    cos,
    disc,
    dot,
    fill,
    line,
    oval,
    paint,
    path,
    pi,
    poly,
    rect,
    sin,
    star,
    transform,
)

patterns = {
    "🏳": [A],
    "🏴": [D],
    "🏴‍☠": [D],
    "🏁": [A],
    "🏳‍🌈": [R, O, Y, G, B, V],
    "🏳‍⚧": [C, P, A, P, C],
    "🇦🇪": [G, A, D],
    "🇦🇬": [D, B, A],
    "🇦🇮": [B],
    "🇦🇲": [R, B, O],
    "🇦🇴": [R, D],
    "🇦🇶": [C],
    "🇦🇸": [B],
    "🇦🇹": [R, A, R],
    "🇦🇼": [C],
    "🇪🇺": [B],
    "🇦🇩": [B, Y, R],
    "🇦🇫": [D, R, G],
}


def flag(e):
    if e == "🎌":
        for _ in range(2):
            paint(N, path((3, 13), (11, 2)))
            paint(A, poly((8, 5), (12, 8), (14, 5), (11, 2)))
            disc(R[1], 11, 5, 1)
            transform(lambda x, y: (15 - x, y))
        return True
    if e != "🚩" and e not in patterns:
        return False
    paint(N, rect(1, 2, 1, 14))
    dot(Y[2], 1, 1)
    if e == "🚩":
        paint(R, poly((3, 2), (14, 6), (3, 10)))
        return True
    ramps = patterns[e]
    paint(S, rect(3, 3, 14, 11))
    for x in range(3, 15):
        for y in range(3, 12):
            idx = (
                (x - 3) * len(ramps) // 12
                if e in ("🇦🇩", "🇦🇫")
                else (y - 3) * len(ramps) // 9
            )
            p = ramps[idx]
            if e == "🏁" and ((x - 3) // 2 + (y - 3) // 2) % 2:
                p = D
            if e == "🇦🇪" and x < 6:
                p = R
            dot(p[2 if x == 4 else 0 if x == 11 else 1], x, y)
    if e == "🏴‍☠":
        line(W, (6, 5), (11, 9))
        line(W, (11, 5), (6, 9))
        disc(W, 9, 6, 2)
        dot(K, 8, 6)
        dot(K, 10, 6)
    elif e == "🇦🇩":
        box(N[1], 8, 6, 9, 8)
        dot(R[1], 8, 7)
    elif e == "🇦🇫":
        disc(W, 8, 7, 1)
    elif e == "🇦🇬":
        fill(Y[1], star(8, 6, 2, 6) & rect(5, 3, 12, 6))
        for i in range(9):
            box(R[1], 3, 3 + i, 3 + int(0.65 * i), 3 + i)
            box(R[1], 14 - int(0.65 * i), 3 + i, 14, 3 + i)
    elif e == "🇦🇮":
        line(W, (3, 3), (8, 6))
        line(W, (3, 6), (8, 3))
        box(R[1], 5, 3, 5, 6)
        box(R[1], 3, 4, 8, 4)
        disc(W, 12, 8, 1)
        dot(O[1], 12, 8)
    elif e == "🇦🇴":
        fill(Y[1], (oval(9, 7, 3) - oval(9, 7, 2)) & rect(8, 6, 13, 11))
        line(Y[1], (6, 6), (11, 9))
        dot(Y[2], 7, 5)
    elif e == "🇦🇶":
        fill(W, poly((5, 4), (8, 6), (11, 5), (12, 8), (9, 9), (6, 8)))
    elif e == "🇦🇸":
        fill(R[1], poly((3, 7), (14, 3), (14, 11)))
        fill(W, poly((4, 7), (14, 4), (14, 10)))
        fill(N[1], poly((9, 7), (13, 5), (11, 8)))
        dot(Y[1], 10, 8)
    elif e == "🇦🇼":
        for y in (9, 11):
            box(Y[1], 3, y, 14, y)
        disc(R[1], 5, 5, 1)
    elif e == "🇪🇺":
        for i in range(12):
            dot(Y[1], 9 + round(3 * cos(i * pi / 6)), 7 + round(3 * sin(i * pi / 6)))
    transform(lambda x, y: (x, y - (1 if 4 <= x <= 7 else 0)))
    return True
