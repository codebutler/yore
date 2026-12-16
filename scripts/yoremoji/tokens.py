"""Gems, comic effects, timepieces, and weather."""

from pixel import (
    A,
    B,
    C,
    D,
    G,
    K,
    L,
    N,
    O,
    P,
    R,
    S,
    V,
    W,
    Y,
    ball,
    box,
    cos,
    disc,
    dot,
    drop,
    eyes,
    fill,
    grow,
    line,
    oval,
    paint,
    path,
    pi,
    poly,
    rect,
    rounded,
    sin,
    stamp,
    star,
    transform,
    twinkle,
)


def gem(e):
    if len(e) != 1:
        return False
    for row, colors in [
        ("❤🩷🧡💛💚💙🩵💜🤎🖤🩶🤍♥", [R, P, O, Y, L, B, C, V, N, D, S, A, R]),
        ("🔴🟠🟡🟢🔵🟣🟤⚫⚪", [R, O, Y, L, B, V, N, D, A]),
        ("🟥🟧🟨🟩🟦🟪🟫⬛⬜◼◻◾◽▪▫", [R, O, Y, L, B, V, N, D, A, D, A, D, A, D, A]),
    ]:
        if e not in row:
            continue
        i = row.index(e)
        ramp = colors[i]
        if row[0] == "❤":
            shape = (
                rounded(2, 3, 7, 8)
                | rounded(8, 3, 13, 8)
                | poly((2, 7), (13, 7), (8, 13), (7, 13))
            )
            shape -= rect(7, 3, 8, 4)
            if e == "♥":
                shape = (
                    rounded(3, 4, 12, 8) | poly((3, 8), (12, 8), (8, 12), (7, 12))
                ) - rect(7, 4, 8, 4)
            paint(ramp, shape)
            dot(W, 4, 5)
            dot(W, 5, 5)
            if e != "♥":
                dot(W, 3, 6)
        elif row[0] == "🔴":
            ball(ramp, 7.5, 7.5, 5.5)
            box(W, 4, 4, 5, 4)
            dot(W, 4, 5)
        else:
            n = 2 if i < 9 else [3, 4, 6][(i - 9) // 2]
            paint(ramp, rect(n, n, 15 - n, 15 - n))
            dot(W, n + 1, n + 1)
        return True
    if e in "🔶🔷🔸🔹💠":
        r = 3 if e in "🔸🔹" else 6
        p = O if e in "🔶🔸" else C if e == "💠" else B
        cells = poly((8, 8 - r), (8 + r, 8), (8, 8 + r), (8 - r, 8))
        paint(p, cells)
        fill(p[2], cells & rect(1, 1, 7, 8))
        fill(p[0], cells & rect(8, 8, 15, 15))
        dot(W, 7, 10 - r)
        if e == "💠":
            ball(P, 8, 8, 2)
    elif e in "🔺🔻":
        paint(R, poly((7, 3), (8, 3), (13, 12), (2, 12)))
        if e == "🔻":
            transform(lambda x, y: (x, 15 - y))
    elif e in "🔳🔲":
        paint(A if e == "🔳" else D, rounded(2, 2, 13, 13))
        paint(D if e == "🔳" else A, rect(5, 5, 10, 10))
    elif e == "🔘":
        ball(S, 7.5, 7.5, 5.5)
        disc(A[1], 7.5, 7.5, 4.5)
        ball(B, 7.5, 7.5, 2.5)
    else:
        return False
    return True


def effects(e):
    if e == "💋":
        paint(R, poly((1, 8), (5, 5), (7, 6), (10, 5), (14, 7), (10, 11), (5, 11)))
        line(K, (3, 8), (10, 8), (12, 7))
        box(R[2], 6, 10, 8, 10)
    elif e == "💯":
        stamp(
            R[0],
            1,
            3,
            ".#..###..###/##.#..#.#..#/.#.#..#.#..#/.#.#..#.#..#/.#.#..#.#..#/.#.###..###",
        )
        box(R[2], 5, 3, 6, 3)
        box(R[2], 10, 3, 11, 3)
        dot(R[2], 2, 3)
        line(R[0], (2, 11), (13, 10))
        line(R[1], (3, 13), (14, 12))
    elif e == "💢":
        for _ in range(4):
            paint(R, path((2, 6), (5, 5), (6, 2)))
            transform(lambda x, y: (15 - y, x))
    elif e == "💥":
        paint(R, star(8, 8, 6, 8))
        fill(Y[2], star(8, 8, 4))
        twinkle(8, 8, 2)
    elif e == "💫":
        paint(Y, oval(7, 8, 6, 3) - oval(7, 8, 5, 2))
        transform(lambda x, y: (x, y - round((x - 7) * 0.4)))
        paint(Y, star(10, 5, 4))
        dot(W, 9, 5)
    elif e == "💦":
        paint(B, oval(4, 9, 3) | poly((1, 9), (5, 3), (6, 9)))
        dot(W, 3, 8)
        drop(11, 5)
        drop(11, 12)
    elif e == "💨":
        paint(
            A,
            oval(5, 9, 4)
            | oval(8, 7, 3)
            | poly((6, 5), (14, 3), (8, 9), (13, 9), (6, 12)),
        )
        line(S[0], (2, 9), (4, 7), (6, 8), (5, 10))
    elif e == "🕳":
        ball(N, 7.5, 9, 6.5, 3)
        disc(K, 7.5, 9, 5.5, 2)
    elif e in ("💬", "👁‍🗨", "🗨", "🗯", "💭"):
        if e == "💭":
            paint(A, oval(4, 7, 3) | oval(8, 5, 3) | oval(11, 7, 3) | oval(8, 8, 3))
            disc(K, 4, 12, 1)
            dot(K, 2, 14)
        elif e == "🗯":
            paint(A, star(7, 7, 6, 8) | poly((6, 8), (13, 14), (11, 7)))
        else:
            paint(A, rounded(2, 3, 13, 10) | poly((4, 9), (3, 13), (9, 9)))
            if e == "💬":
                for x in (5, 8, 11):
                    dot(K, x, 7)
            if e == "👁‍🗨":
                paint(A, poly((3, 7), (6, 5), (9, 5), (12, 7), (9, 9), (6, 9)))
                disc(B[1], 8, 7, 1)
                dot(K, 8, 7)
    elif e == "💤":
        for x, y, n in [(1, 10, 3), (4, 6, 4), (9, 1, 5)]:
            fill(K, grow(path((x, y), (x + n, y), (x, y + n), (x + n, y + n))))
            line(B[2], (x, y), (x + n, y), (x, y + n), (x + n, y + n))
    else:
        return False
    return True


def timepiece(e):
    if e in ("⌛", "⏳"):
        paint(C, poly((4, 3), (11, 3), (8, 8), (11, 12), (4, 12), (7, 8)))
        if e == "⏳":
            fill(Y[1], poly((5, 5), (10, 5), (7, 8)))
            line(Y[1], (7, 8), (7, 11))
        fill(Y[1], poly((5, 11), (8, 10 if e == "⏳" else 8), (10, 11)))
        for y in (1, 13):
            paint(N, rect(3, y, 12, y + 1))
        return True
    if len(e) != 1 or not (0x1F550 <= ord(e) <= 0x1F567 or e in "⌚⏰⏱⏲🕰"):
        return False
    r = 6
    p = G
    if e == "⌚":
        paint(N, rect(5, 1, 10, 14))
        r = 5
        p = S
    if e == "⏰":
        for x in (3, 12):
            ball(R, x, 3, 2)
            paint(D, rect(x, 12, x, 14))
        p = R
        r = 5
    if e in "⏱⏲":
        paint(S, rect(7, 1, 9, 3) | rect(12, 3, 13, 4))
        r = 5
        p = B if e == "⏱" else Y
    if e == "🕰":
        paint(N, oval(8, 7, 6) | rect(2, 8, 13, 12) | rect(1, 12, 14, 13))
        p = Y
        r = 5
    y = 9 if e in "⏱⏲" else 8
    if e == "🕰":
        y = 7
    ball(p, 8, y, r)
    disc(A[1], 8, y, r - 1)

    def radial(t, n):
        return (8 + round(n * sin(t * pi / 6)), y - round(n * cos(t * pi / 6)))

    hour = (ord(e) - 0x1F550) % 12 + 1 if ord(e) >= 0x1F550 else 10
    minute = (6 if ord(e) >= 0x1F55C else 0) if ord(e) >= 0x1F550 else 2
    if e == "⏲":
        fill(O[2], poly((8, y), radial(0, 4), radial(1, 4), radial(2, 4)))
    line(B[0], (8, y), radial(minute, r - 2))
    line(K, (8, y), radial(hour + minute / 12, r - 3))
    dot(R[0], 8, y)
    return True


def weather(e):
    if e in ("☀", "☁", "⛅", "⛈", "🌦", "🌧", "🌩"):
        if e in "☀⛅🌦":
            x = 8 if e == "☀" else 4
            paint(Y, star(x, x, x - 2, 8))
            ball(Y, x, x, 3 if e == "☀" else 2)
        if e != "☀":
            y = 9 if e == "⛅" else 8 if e in "☁🌦" else 6
            summit = (
                rounded(7, y - 3, 11, y) if e in "⛅🌦" else rounded(4, y - 4, 10, y)
            )
            paint(S if e in "⛈🌩" else A, rounded(2, y - 1, 13, y + 3) | summit)
            if e == "☁":
                eyes(6, 8)
            line(C[1], (11, y), (12, y), (12, y + 1))
        if e in "⛈🌦🌧":
            for x in (4, 8, 12):
                line(B[0], (x, y + 4), (x - 1, min(15, y + 7)))
        if e in "⛈🌩":
            paint(
                Y, poly((8, 8), (10, 8), (8, 11), (10, 11), (6, 14), (7, 11), (6, 11))
            )
    elif e == "🔥":
        paint(
            R,
            oval(8, 10, 5, 4)
            | poly((3, 8), (3, 5), (5, 6), (9, 1), (10, 7), (12, 5), (13, 10)),
        )
        fill(Y[1], oval(8, 11, 3) | poly((6, 10), (8, 6), (10, 11)))
        fill(Y[2], oval(8, 12, 1, 2))
    elif e == "✨":
        paint(
            Y, poly((9, 1), (10, 5), (14, 7), (10, 9), (9, 13), (8, 9), (4, 7), (8, 5))
        )
        twinkle(9, 7, 1)
        for x, y in [(3, 3), (3, 12)]:
            paint(Y, star(x, y, 2, 4))
    else:
        return False
    return True
