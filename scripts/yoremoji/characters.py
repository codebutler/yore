"""Front-facing character portraits and hand gestures."""

from pixel import (
    A,
    B,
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
    shift,
    stamp,
    transform,
)


def animal(e):
    if e not in "🐶🦊🐷🐰🐻🐼🐧🐸":
        return False
    ramp = {"🐶": A, "🦊": O, "🐷": P, "🐰": A, "🐻": N, "🐼": A, "🐧": D, "🐸": L}[e]
    for x, s in [(3, 1), (12, -1)]:
        if e in "🐻🐼":
            paint(N if e == "🐻" else D, rounded(x - 2, 2, x + 2, 5))
        if e in "🐷🦊":
            paint(ramp, poly((x - s, 2), (x + 4 * s, 5), (x - s, 7)))
            box(R[0] if e == "🐷" else K, x, 4, x, 5)
        if e == "🐰":
            paint(A, rect(x + 2 * s - 1, 1, x + 2 * s + 1, 7))
            box(P[1], x + 2 * s, 2, x + 2 * s, 5)
    if e == "🐸":
        paint(L, rounded(2, 6, 13, 12) | rect(5, 13, 10, 13))
        for x in (4, 11):
            paint(L, rounded(x - 2, 3, x + 2, 7))
            box(W, x - 1, 4, x + 1, 6)
            box(K, x, 5, x, 6)
            box(R[2], x - 1, 8, x, 8)
        stamp(K, 4, 9, "#......#/.######.")
        return True
    if e == "🐧":
        paint(D, rounded(2, 4, 13, 12) | rect(4, 2, 11, 13))
        fill(A[1], rounded(3, 6, 12, 12) | rect(4, 5, 6, 6) | rect(9, 5, 11, 6))
    elif e == "🐰":
        paint(A, rounded(3, 6, 12, 12) | rect(5, 13, 10, 13))
    else:
        paint(ramp, rounded(2, 4, 13, 12) | rect(5, 3, 10, 13))
    for x, s in [(5, 1), (10, -1)]:
        if e == "🐶":
            paint(
                N,
                poly(
                    (x - s, 4),
                    (x - 2 * s, 3),
                    (x - 4 * s, 5),
                    (x - 4 * s, 9),
                    (x - 2 * s, 8),
                ),
            )
        if e == "🐼":
            fill(D[1], rounded(x - 2, 6, x + 2, 9))
            dot(W, x, 7)
        if e == "🦊":
            fill(
                A[1],
                poly((x - 3 * s, 9), (x + s, 11), (x + 2 * s, 13), (x - 2 * s, 11)),
            )
            dot(K, x - s, 6)
        if e == "🐰":
            dot(P[1], x - s, 10)
    eyes(5, 8 if e == "🐰" else 7, 5)
    if e == "🐼":
        for x in (5, 10):
            dot(W, x, 7)
            dot(S[1], x + 1, 8)
    if e == "🐷":
        paint(P, rect(5, 9, 10, 11), R[0])
        dot(K, 6, 10)
        dot(K, 9, 10)
    elif e == "🐧":
        box(Y[1], 6, 9, 9, 9)
        box(Y[0], 7, 10, 8, 10)
    else:
        if e in "🐶🐻🐼":
            fill(A[1], rounded(4, 9, 11, 12))
        if e == "🐶":
            box(R[1], 7, 11, 8, 13)
        y = 10 if e in "🐰🦊" else 9
        box(R[0] if e == "🐰" else K, 7, y, 8, y)
        if e != "🦊":
            stamp(K, 5, y + 1, "#.##.#/.#..#.")
    return True


def creature(e):
    if e == "🤖":
        box(K, 7, 2, 8, 5)
        paint(R, rect(7, 1, 8, 2))
        paint(R, rect(1, 7, 14, 10))
        paint(S, rounded(3, 5, 12, 13))
        box(K, 4, 7, 11, 10)
        for x in (6, 9):
            box(G[2], x, 8, x, 9)
        for x in (5, 7, 9):
            dot(K, x, 12)
    elif e == "👾":
        for x, s in [(3, 1), (12, -1)]:
            line(K, (x, 2), (x + 3 * s, 5))
            ball(G, x, 2, 1)
            line(K, (x + 2 * s, 11), (x + 2 * s, 13), (x, 13), width=2)
        paint(V, rounded(2, 5, 13, 11) | rect(5, 4, 10, 4) | rect(1, 7, 14, 9))
        eyes(5, 7, 5)
        box(K, 7, 10, 8, 10)
    elif e in "💀☠":
        if e == "☠":
            for x, u in [(1, 14), (14, 1)]:
                paint(A, path((x, 2), (u, 13)) | oval(x, 2, 1) | oval(u, 13, 1))
        paint(A, rounded(3, 3, 12, 10) | rect(5, 2, 10, 13))
        for x in (5, 10):
            disc(K, x, 7, 1)
        for x in (6, 9):
            box(K, x, 12, x, 13)
        box(K, 7, 9, 8, 9)
    elif e == "👽":
        paint(G, rounded(2, 3, 13, 9) | rect(4, 2, 11, 11) | rect(6, 12, 9, 13))
        stamp(K, 3, 6, "##......##/###....###/.##....##.")
        box(K, 7, 11, 8, 11)
    elif e == "👻":
        paint(
            A,
            rounded(3, 2, 12, 12)
            | path((1, 6), (3, 9), width=2)
            | path((12, 8), (13, 5), width=2)
            | {(3, 13), (7, 13), (12, 13)},
        )
        eyes(6, 5)
        box(K, 6, 8, 9, 10)
        box(R[1], 7, 9, 8, 11)
    elif e == "💩":
        paint(N, poly((7, 1), (11, 5), (4, 5)))
        for x, y in [(4, 5), (3, 8), (2, 11)]:
            paint(N, rounded(x, y, 15 - x, y + 2))
        for x in (5, 10):
            box(W, x - 1, 7, x + 1, 9)
            box(K, x, 7, x, 8)
        box(W, 6, 11, 9, 11)
    elif e in "👹👺":
        for x in (3, 12):
            paint(D, rect(x - 1, 3, x + 1, 9))
            if e == "👹":
                paint(Y, poly((x, 1), (x - 1, 5), (x + 1, 5)))
        paint(R, rounded(3, 4, 12, 12) | rect(5, 3, 10, 13))
        stamp(K, 4, 5, "#......#/.##..##.")
        for x in (5, 10):
            box(Y[2], x, 7, x, 8)
        box(K, 5, 10, 10, 11)
        if e == "👺":
            paint(R, rect(7, 8, 14, 9))
        else:
            dot(W, 6, 10)
            dot(W, 9, 10)
    else:
        return False
    return True


def hand(e):
    if e not in "👋🤚🖐✋🫱🫲🫳🫴🫷🫸👌🤏✌👈👉🖕👇☝👍👏🙌🤲":
        return False
    if e in "🙌🤲":
        for x, s in [(3, 1), (12, -1)]:
            paint(
                Y,
                rounded(x - 2, 5, x + 2, 11)
                | rect(x - 1, 10, x + 1, 13)
                | path((x, 9), (x + s * 3, 7)),
            )
            for i in [-1, 1]:
                box(Y[0], x + i, 5, x + i, 7)
        if e == "🙌":
            for x in (5, 8, 11):
                line(B[0], (x, 1), (x, 3))
        else:
            box(Y[1], 5, 9, 10, 11)
            box(K, 7, 7, 7, 12)
            line(Y[0], (4, 8), (6, 9))
            line(Y[0], (11, 8), (9, 9))
    elif e in "👈👉👇☝🖕✌":
        i = 7 if e == "🖕" else 5
        finger = rect(i, 1, i + 1, 8)
        if e == "✌":
            finger = path((6, 8), (4, 1), width=2) | path((8, 8), (11, 2), width=2)
        paint(Y, rounded(3, 7, 12, 12) | rect(5, 12, 10, 13) | finger)
        for x in (8, 10):
            if e == "🖕" and x == 8:
                continue
            box(K, x, 7, x, 9)
        line(Y[0], (4, 10), (6, 9), (8, 10))
        if e == "👈":
            transform(lambda x, y: (y, 15 - x))
        if e == "👉":
            transform(lambda x, y: (15 - y, 15 - x))
        if e == "👇":
            transform(lambda x, y: (x, 15 - y))
    elif e == "👍":
        paint(Y, rect(5, 7, 12, 12) | poly((4, 8), (7, 5), (8, 1), (10, 2), (9, 7)))
        paint(B, rect(2, 7, 4, 13))
        dot(W, 3, 11)
        for y in (7, 9, 11):
            box(Y[0], 10, y, 12, y)
    elif e == "👌":
        paint(
            Y,
            (oval(6, 9, 4) - oval(6, 9, 2))
            | rect(9, 6, 12, 13)
            | path((10, 8), (7, 2), width=2)
            | rect(10, 1, 11, 8)
            | rect(12, 4, 13, 9),
        )
        box(Y[0], 10, 4, 10, 7)
    elif e == "🤏":
        paint(
            Y,
            poly(
                (2, 4),
                (6, 2),
                (11, 6),
                (14, 6),
                (14, 11),
                (8, 12),
                (2, 9),
                (2, 8),
                (8, 9),
                (9, 7),
                (6, 5),
                (2, 6),
            ),
        )
        box(Y[0], 9, 8, 12, 8)
        box(Y[0], 8, 10, 11, 10)
    elif e in "🫱🫲🫳🫴":
        paint(
            Y, rect(1, 7, 7, 10) | rounded(5, 5, 14, 12) | path((5, 5), (9, 2), width=2)
        )
        for y in (6, 8, 10):
            box(Y[0], 10, y, 14, y)
        if e in "🫳🫴":
            transform(lambda x, y: (x, y + (x - 7) // 4))
            if e == "🫳":
                transform(lambda x, y: (x, 15 - y))
        if e == "🫲":
            transform(lambda x, y: (15 - x, y))
    elif e in "🫷🫸":
        paint(
            Y,
            rounded(3, 2, 9, 11) | rect(8, 8, 14, 12) | path((5, 10), (1, 7), width=2),
        )
        for x in (4, 6, 8):
            box(Y[0], x, 3, x, 6)
        if e == "🫸":
            transform(lambda x, y: (15 - x, y))
    else:
        palm = (
            rounded(5, 3, 12, 12) | rect(7, 11, 10, 13) | path((5, 10), (2, 7), width=2)
        )
        for i, y in enumerate((2, 1, 2, 4)):
            x = 5 + i * 2
            if e in "🖐👋":
                palm |= path((x, 7), (x + i - 1, y), width=2)
            else:
                palm |= rect(x, y, x + 1, 7)
        if e == "👏":
            paint(O, shift(palm, -2, 0))
        paint(Y, palm)
        for x in (6, 8, 10):
            box(Y[0], x, 3 if x != 10 else 4, x, 6)
        if e != "🤚":
            line(Y[0], (5, 8), (7, 9), (8, 11))
        else:
            for x in (5, 7, 9, 11):
                dot(W, x, 5)
        if e in "👋👏":
            transform(lambda x, y: (x + (y - 8) // 5, y))
            line(B[0], (1, 11), (3, 13))
            line(B[1], (11, 1), (14, 4))
    return True
