"""Pocket-sized objects on the Lagoon grid."""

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
    R,
    S,
    W,
    Y,
    ball,
    box,
    disc,
    dot,
    eyes,
    fill,
    line,
    oval,
    paint,
    path,
    poly,
    rect,
    rounded,
    stamp,
    twinkle,
)


def object_icon(e):
    if e == "🌽":
        cob = path((5, 10), (11, 4), width=7)
        paint(Y, cob)
        for x, y in cob:
            if (x + y) % 3 == 0:
                dot(Y[0], x, y)
            if (x - y) % 3 == 0:
                dot(Y[2], x, y)
        paint(L, poly((1, 14), (2, 6), (6, 11), (12, 9), (8, 13)))
    elif e == "🍞":
        paint(N, rounded(3, 2, 13, 10) | rect(4, 5, 12, 12))
        paint(Y, rounded(2, 4, 11, 8) | rect(3, 7, 10, 13))
        fill(A[1], rounded(3, 5, 10, 8) | rect(4, 7, 9, 12))
        eyes(5, 8, 3)
    elif e == "🏺":
        for x in (4, 11):
            paint(O, oval(x, 6, 2) - oval(x, 6, 1))
        paint(O, rect(6, 3, 9, 9) | oval(7.5, 9, 4.5, 4) | rect(5, 12, 10, 14))
        paint(N, rect(5, 1, 10, 2))
        box(K, 4, 8, 11, 9)
        stamp(Y[2], 5, 8, "#.#.#./.#.#.#")
    elif e == "🏛":
        for x in range(3, 14, 3):
            paint(A, rect(x, 6, x + 1, 12))
        paint(S, rect(1, 12, 14, 13))
        paint(A, poly((1, 5), (7, 1), (14, 5), (14, 6), (1, 6)))
        box(S[0], 6, 4, 9, 4)
    elif e == "🪵":
        paint(N, path((4, 10), (10, 4), width=7))
        line(N[0], (6, 11), (12, 5))
        line(A[1], (4, 7), (8, 3))
        paint(N, oval(5, 10, 4))
        disc(Y[2], 5, 10, 3)
        disc(N[1], 5, 10, 1)
    elif e == "🕋":
        paint(D, poly((2, 4), (9, 2), (13, 4), (13, 12), (9, 14), (2, 12)))
        fill(D[0], poly((9, 6), (13, 4), (13, 12), (9, 14)))
        line(Y[1], (2, 6), (9, 8), (13, 6))
        box(Y[1], 5, 9, 7, 12)
    elif e == "🛰":
        for i in (0, 8):
            paint(
                B, poly((1 + i, 4 + i), (4 + i, 1 + i), (6 + i, 3 + i), (3 + i, 6 + i))
            )
            dot(C[1], i + 3, i + 3)
        paint(A, path((6, 9), (9, 6), width=5))
        paint(S, poly((8, 13), (2, 7), (2, 10), (5, 13)))
        line(K, (2, 13), (4, 11))
        dot(R[1], 2, 13)
    elif e == "🚀":
        paint(O, poly((2, 13), (3, 8), (7, 12)))
        dot(Y[2], 3, 12)
        paint(R, poly((1, 8), (3, 5), (9, 5), (10, 12), (7, 14), (7, 9)))
        hull = poly((3, 8), (9, 2), (14, 1), (13, 6), (7, 12))
        paint(A, hull)
        fill(R[1], hull & poly((9, 1), (14, 1), (14, 6)))
        line(K, (4, 8), (7, 11))
        ball(B, 9, 6, 1)
        dot(W, 9, 5)
        twinkle(3, 2, 1, Y[0])
    elif e == "🛸":
        ball(D, 8, 10, 4, 2)
        paint(G, rounded(4, 4, 11, 10))
        eyes(6, 6)
        paint(S, rounded(1, 9, 14, 11))
        for x in (3, 6, 9, 12):
            dot(Y[2], x, 10)
    elif e == "🎱":
        ball(D, 7.5, 7.5, 5.5)
        disc(A[1], 7, 7, 4)
        stamp(K, 6, 5, "###/#.#/###/#.#/###")
    elif e == "🎥":
        paint(D, rect(2, 7, 10, 12) | poly((10, 9), (14, 7), (14, 12), (10, 10)))
        for x in (4, 9):
            ball(B, x, 4, 2)
            dot(K, x, 4)
        box(R[1], 4, 9, 5, 10)
    elif e == "💵":
        paint(G, rect(1, 4, 14, 12))
        box(G[2], 3, 6, 12, 10)
        disc(G[0], 8, 8, 3)
        stamp(Y[2], 7, 6, "###/#../###/..#/###")
    elif e in ("💹", "📈", "📉"):
        paint(A, rect(2, 2, 13, 13))
        for i in (5, 9):
            box(S[1], i, 3, i, 12)
            box(S[1], 3, i, 12, i)
        if e == "📉":
            line(B[0], (3, 4), (6, 8), (8, 6), (12, 11), width=2)
        else:
            line(G[0] if e == "💹" else R[0], (3, 10), (6, 7), (8, 9), (12, 3), width=2)
        if e == "💹":
            ball(Y, 4, 4, 3)
            stamp(K, 3, 2, "#.#/.#./###/.#.")
    elif e == "📌":
        line(K, (2, 13), (9, 6))
        paint(R, poly((3, 6), (7, 5), (10, 2), (13, 5), (10, 8), (9, 12)))
        line(K, (9, 1), (14, 6))
        dot(W, 7, 6)
    elif e == "📎":
        wire = path(
            (2, 8),
            (9, 1),
            (12, 1),
            (14, 3),
            (14, 6),
            (6, 14),
            (3, 14),
            (1, 12),
            (1, 10),
            (9, 2),
            (11, 2),
            (13, 4),
            (13, 5),
            (6, 12),
            (4, 12),
            (3, 11),
            (9, 5),
        )
        fill(K, wire)
        line(S[1], (3, 10), (9, 4))
        line(S[0], (7, 12), (13, 6))
        line(W, (9, 2), (11, 2))
        line(S[1], (3, 13), (5, 13))
    elif e == "📐":
        paint(Y, poly((2, 2), (13, 13), (2, 13)) - poly((5, 8), (7, 10), (5, 10)))
        for i in (5, 8, 11):
            dot(K, 2, i)
    elif e in ("💊", "🩹"):
        shape = path((4, 11), (11, 4), width=7 if e == "💊" else 5)
        if e == "💊":
            paint(Y, shape)
            paint(R, {(x, y) for x, y in shape if x >= y}, None)
            line(K, (6, 6), (9, 9))
            line(W, (9, 4), (11, 2))
        else:
            paint(N, shape)
            paint(Y, poly((5, 8), (8, 5), (10, 7), (7, 10)))
            dot(K, 4, 11)
            dot(K, 11, 4)
    elif e == "🚿":
        paint(S, path((2, 14), (2, 5), (5, 2), (8, 2), (10, 4)))
        ball(B, 10, 5, 2)
        paint(S, path((7, 8), (13, 2)))
        for x in (8, 11, 14):
            line(B[1], (x, 17 - x), (x + 1, 18 - x))
    elif e == "🪒":
        paint(G, path((4, 13), (9, 6), width=2))
        paint(S, poly((5, 3), (7, 1), (14, 5), (12, 8)))
        line(K, (6, 3), (12, 6))
    elif e == "🧻":
        paint(A, rounded(3, 4, 11, 12))
        paint(A, oval(7, 4, 4, 2))
        box(K, 6, 4, 8, 4)
        paint(A, poly((7, 7), (11, 6), (11, 10), (14, 12), (9, 14), (7, 12)), S[0])
        dot(S[0], 9, 10)
        dot(S[0], 11, 10)
    elif e == "🧯":
        paint(D, path((2, 10), (2, 5), (6, 3), (11, 2)))
        paint(S, rect(7, 3, 9, 5))
        paint(R, rounded(5, 5, 12, 14))
        box(A[1], 7, 8, 10, 11)
        box(R[1], 8, 9, 9, 10)
    elif e == "🛒":
        line(K, (1, 3), (3, 3), (5, 11), (13, 11))
        paint(B, poly((4, 5), (14, 5), (12, 9), (5, 9)))
        for x in (7, 10):
            box(W, x, 6, x, 8)
        for x in (6, 12):
            disc(K, x, 13, 1)
    elif e == "🚬":
        paint(A, path((2, 10), (11, 7), width=2))
        box(O[1], 2, 10, 4, 11)
        dot(R[0], 12, 8)
        line(S[0], (12, 5), (11, 4), (13, 2))
    elif e == "🪦":
        paint(S, rounded(3, 3, 12, 13) | rect(5, 2, 10, 3))
        paint(D, rect(2, 12, 13, 13))
        stamp(K, 4, 5, "##..#.##/#.#.#.#./##..#.##/#.#.#.#.")
    elif e in ("🧿", "🪬"):
        if e == "🧿":
            ball(B, 8, 8, 6)
        else:
            paint(
                G,
                rounded(3, 6, 12, 13)
                | rect(7, 1, 8, 8)
                | rect(4, 3, 11, 7)
                | rect(1, 7, 14, 9),
            )
            for x in (6, 9):
                box(K, x, 3, x, 6)
        y = 8 if e == "🧿" else 9
        disc(W, 8, y, 4 if e == "🧿" else 3)
        disc(B[1], 8, y, 2)
        disc(K, 8, y, 1)
        dot(W, 7, y - 1)
    elif e == "🗿":
        paint(S, poly((4, 2), (12, 3), (11, 13), (3, 13), (4, 10), (2, 9), (4, 6)))
        box(S[0], 9, 4, 11, 12)
        box(K, 4, 6, 9, 7)
        paint(S, poly((6, 6), (6, 9), (3, 9)))
        box(K, 4, 11, 7, 11)
    elif e == "🪧":
        paint(N, rect(7, 7, 8, 14))
        paint(N, rect(1, 2, 14, 9))
        box(Y[2], 2, 3, 13, 7)
        box(N[0], 4, 4, 10, 4)
        box(N[0], 3, 6, 11, 6)
    elif e == "🪪":
        paint(G, rounded(1, 3, 14, 12))
        box(A[1], 2, 6, 13, 11)
        disc(B[0], 5, 8, 1)
        box(B[1], 3, 10, 6, 11)
        for y in (7, 9):
            box(S[0], 8, y, 12, y)
        box(K, 6, 4, 9, 4)
    else:
        return False
    return True
