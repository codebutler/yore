"""A set of expressions. Features are drawn at integer anchors on the same head."""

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
    ball,
    box,
    disc,
    dot,
    drop,
    fill,
    line,
    love,
    oval,
    paint,
    path,
    pixels,
    poly,
    rect,
    rounded,
    stamp,
    transform,
    twinkle,
)

# Brows and mouths are separate so a worried face reads differently from a sad one.
expressions = {
    "😀😺": "dot grin",
    "😃": "wide grin",
    "😄😸": "happy grin",
    "😁": "happy beam",
    "😆": "squint grin",
    "😅": "happy grin",
    "😂😹": "happy laugh",
    "🤣": "squint laugh",
    "🥲": "wet smile",
    "🥹": "wet shy",
    "😊": "happy smile",
    "☺": "happy shy",
    "🙂🙃": "dot smile",
    "😇": "happy shy",
    "🥰": "rest smile",
    "😍😻": "love grin",
    "🤩": "star grin",
    "😘": "wink kiss",
    "😗": "dot kiss",
    "😙": "happy kiss",
    "😚😽": "rest kiss",
    "😉": "wink smile",
    "😋": "happy lick",
    "😛": "dot tongue",
    "😜": "wink tongue",
    "🤪": "crazy tongue",
    "😝": "squint tongue",
    "🤑": "money tongue",
    "🤗": "happy beam",
    "🤭": "happy smirk",
    "🫢": "wide oh",
    "🫣": "squint oh",
    "🤫": "dot kiss",
    "🤔": "arch think",
    "🫡": "dot flat",
    "🤐": "dot zip",
    "🤨": "arch flat",
    "😐": "dot flat",
    "😑": "flat flat",
    "😶🫥": "dot none",
    "😏😼": "side smirk",
    "😒": "side sad",
    "🙄": "roll flat",
    "😬": "dot teeth",
    "🫤": "dot slant",
    "😌": "rest smile",
    "😔": "rest sad",
    "😪": "rest oh",
    "🤤": "rest grin",
    "😴": "rest open",
    "😷": "rest flat",
    "🤒": "tired sad",
    "🤕": "tired slant",
    "🤢": "tired wave",
    "🤮": "squint open",
    "🤧": "squint sad",
    "🥵": "tired tongue",
    "🥶": "wide teeth",
    "🥴": "odd wave",
    "😵": "cross open",
    "🤯": "wide open",
    "🤠": "dot grin",
    "🥳": "rest kiss",
    "🤥": "dot flat",
    "🥸": "dot flat",
    "😎": "shades smile",
    "🤓": "dot buck",
    "🧐": "arch oh",
    "😕": "dot think",
    "😟": "worried sad",
    "🙁": "dot sad",
    "☹": "dot frown",
    "😮": "dot open",
    "😯": "worried oh",
    "😲": "wide gasp",
    "😳": "wide flat",
    "🥺": "wet sad",
    "😦": "dot gasp",
    "😧": "worried gasp",
    "😨": "wide sad",
    "😰": "worried frown",
    "😥": "rest frown",
    "😢😿": "worried sad",
    "😭": "rest cry",
    "😱🙀": "blank cry",
    "😖": "squint wave",
    "😣": "squint sad",
    "😞": "rest frown",
    "😓": "rest flat",
    "😩": "tired cry",
    "😫": "squint cry",
    "🥱": "rest cry",
    "😤": "angry frown",
    "😡😠👿😾": "angry sad",
    "🤬": "angry teeth",
    "😈": "angry grin",
    "🫠": "dot smile",
    "🫨": "wide wave",
    "🤡": "happy grin",
    "🐱": "dot cat",
}
parts = {
    c: pair.split() for group, pair in expressions.items() for c in group if c != "‍"
}
parts.update(
    {
        "🙂‍↔": ["dot", "smile"],
        "🙂‍↕": ["dot", "smile"],
        "😶‍🌫": ["dot", "none"],
        "😵‍💫": ["spiral", "open"],
    }
)


def eye(x, style, left):
    def mark(rows, c=K, y=5):
        stamp(
            c,
            x - len(rows.split("/")[0]) // 2,
            y,
            rows if left else "/".join(s[::-1] for s in rows.split("/")),
        )

    if style == "wink":
        style = "happy" if left else "dot"
    if style == "odd":
        style = "rest" if left else "wide"
    if style == "crazy":
        style = "dot" if left else "roll"
    if style in ("dot", "arch", "angry", "worried"):
        box(K, x, 6, x, 7)
        if style == "arch":
            mark(".##/#.." if left else "###", y=4)
        if style == "angry":
            mark("#../.##", y=4)
        if style == "worried":
            mark("..#/##.", y=4)
    elif style == "happy":
        mark(".#./#.#", y=6)
    elif style == "flat":
        mark("###", y=7)
    elif style == "rest":
        mark("#.#/.#.", y=6)
    elif style == "squint":
        mark("#../.##/#..")
    elif style == "cross":
        mark("#.#/.#./#.#")
    elif style == "side":
        mark("###/..#", y=6)
    elif style == "tired":
        mark("..#/.#./###")
    elif style == "love":
        love(x, 6)
    elif style == "star":
        stamp(R[0], x - 2 if left else x - 1, 4, ".#../####/.##./#..#")
    elif style == "money":
        mark(".##/##./.##/##.", G[0])
        dot(K, x, 4)
    elif style == "spiral":
        mark(".###./#...#/#.#.#/#..#./.##..", y=4)
    elif style == "wet":
        box(K, x - 1, 5, x + 1, 8)
        dot(W, x - 1, 5)
        dot(W, x + 1, 6)
        box(C[0], x - 1, 8, x + 1, 8)
        dot(C[1], x, 8)
    else:
        disc(K, x, 6, 2)
        box(W, x - 1, 5, x + 1, 7)
        if style != "blank":
            box(K, x, 5 if style == "roll" else 6, x, 6 if style == "roll" else 7)


def mouth(kind):
    if kind in ("grin", "laugh", "beam", "buck", "teeth"):
        height = 12 if kind == "laugh" else 11
        fill(K, rect(4, 9, 11, height) | rect(5, height + 1, 10, height + 1))
        box(W, 5, 9, 10, 10 if kind in ("beam", "teeth") else 9)
        if kind == "teeth":
            box(W, 5, 11, 10, 11)
            for x in [6, 9]:
                box(S[1], x, 9, x, 11)
        elif kind == "buck":
            box(W, 7, 10, 8, 11)
        elif kind != "beam":
            box(R[1], 6, height, 9, height)
    elif kind in ("smile", "shy", "smirk", "tongue", "lick"):
        if kind == "shy":
            stamp(K, 6, 9, "#..#/.##.")
        elif kind == "smirk":
            stamp(K, 6, 9, "....#/####.")
        else:
            stamp(K, 5, 9, "#....#/.####.")
        if kind in ("tongue", "lick"):
            x = 8 if kind == "tongue" else 10
            paint(P, rect(x - 1, 10, x + 1, 11) | {(x, 12)}, R[0])
            dot(R[0], x, 10)
    elif kind == "sad":
        stamp(K, 6, 9, ".##./#..#")
    elif kind == "frown":
        stamp(K, 5, 9, "..##../.#..#./#....#")
    elif kind in ("open", "oh", "gasp", "cry"):
        if kind == "oh":
            box(K, 7, 9, 8, 10)
        elif kind == "open":
            fill(K, rounded(6, 9, 9, 12))
            box(R[0], 7, 11, 8, 11)
        elif kind == "gasp":
            box(K, 5, 9, 10, 11)
            box(W, 6, 9, 9, 9)
        else:
            fill(K, rounded(5, 9, 10, 12))
            box(R[1], 7, 11, 8, 11)
    elif kind == "kiss":
        stamp(K, 7, 8, "##/..#/##/..#/##")
    elif kind == "wave":
        stamp(K, 4, 9, ".##..##./#..##..#")
    elif kind == "think":
        stamp(K, 5, 9, ".###/#...")
    elif kind == "flat":
        box(K, 5, 10, 10, 10)
    elif kind == "slant":
        stamp(K, 5, 9, "....##/..##../##....")
    elif kind == "zip":
        box(K, 4, 9, 11, 10)
        for x in range(5, 12, 2):
            dot(W, x, 9)
        paint(S, rect(11, 10, 12, 12))
    elif kind == "cat":
        stamp(K, 5, 9, "#.##.#/.#..#.")


def head(e):
    if e in "🐱😸😹😺😻😼😽😾😿🙀":
        paint(
            Y,
            rounded(2, 5, 13, 11)
            | rect(4, 4, 11, 12)
            | rect(5, 13, 10, 13)
            | poly((2, 2), (2, 7), (6, 5))
            | poly((13, 2), (13, 7), (9, 5)),
        )
        for x in [3, 12]:
            dot(R[1], x, 4)
        for x in [0, 13]:
            for y in (8, 10):
                box(K, x, y, x + 2, y)
        box(O[0], 7, 4, 8, 5)
        dot(R[0], 7, 8)
        dot(R[0], 8, 8)
        return
    ramp = Y
    if e in "😈👿":
        ramp = V
        for x, s in [(1, 1), (14, -1)]:
            paint(D, poly((x, 1), (x + 4 * s, 3), (x + s, 6)))
    elif e in "😡🤬":
        ramp = R
    elif e == "🥵":
        ramp = O
    elif e in "🤢🤮":
        ramp = G
    elif e == "🥶":
        ramp = C
    elif e == "🤡":
        ramp = A
        for x in (1, 14):
            ball(R, x, 8, 1, 3)
    shape = rect(5, 2, 10, 13) | rect(3, 3, 12, 12) | rect(2, 5, 13, 10)
    if e == "🫠":
        shape |= rect(2, 11, 12, 13) | rect(1, 13, 14, 13)
    paint(ramp, shape)
    box(ramp[2], 3, 4, 4, 4)
    dot(W, 4, 3)
    dot(W, 3, 4)
    if e in "😨😱😰":
        for x, y in shape:
            if y < 6:
                dot(B[0 if y < 4 else 1 if y == 4 else 2], x, y)
    if e == "🫥":
        for (x, y), c in list(pixels.items()):
            if c == K and (x + y) % 3 == 1:
                dot(None, x, y)
    if e in "😚😙🥵😍🥰🥲🥹🤗😳😊☺🤭😌😋🤡😇":
        for x in (3, 11):
            box(R[1], x, 8, x + 1, 8)


def face(e):
    if e not in parts:
        return False
    eyes, lips = parts[e]
    head(e)
    if eyes == "shades":
        box(K, 2, 5, 13, 5)
        for x in [3, 9]:
            box(K, x, 5, x + 3, 7)
            box(K, x + 1, 8, x + 2, 8)
            dot(C[1], x + 1, 6)
    else:
        for x in [5, 10]:
            eye(x, eyes, x == 5)
    mouth(lips)
    if e in "🤓🥸🧐":
        for x in [10] if e == "🧐" else [5, 10]:
            fill(K, oval(x, 6, 2) - rect(x - 1, 5, x + 1, 7))
            dot(W, x - 1, 5)
        if e == "🧐":
            line(K, (12, 7), (13, 11), (12, 13))
        else:
            box(K, 7, 6, 8, 6)
    if e == "🥸":
        box(O[1], 7, 7, 8, 9)
        stamp(K, 4, 9, ".######./###..###")
        for x in (3, 9):
            box(K, x, 4, x + 3, 4)
    if e in "😅😓😥😰🥵🤒":
        drop(13, 4)
    if e in "😿😢🥲":
        drop(3, 10)
    if e == "🤤":
        drop(10, 12)
    if e == "😪":
        drop(11, 11)
    if e in "😂😹🤣":
        drop(2, 10)
        drop(13, 10)
    if e == "😭":
        for x in (4, 11):
            box(B[1], x, 8, x + 1, 13)
            box(C[1], x, 8, x, 12)
    if e == "🥰":
        love(2, 3)
        love(11, 2)
        love(13, 11)
    if e == "😘":
        love(12, 10)
    if e == "😇":
        paint(C, rounded(2, 1, 13, 3) - rect(4, 2, 11, 2), B[0])
    if e == "🤠":
        paint(N, rounded(4, 1, 11, 4) | rect(1, 4, 14, 4))
        box(R[0], 4, 3, 11, 3)
    if e == "🥳":
        paint(V, poly((1, 1), (8, 2), (3, 6)))
        twinkle(3, 2, 1)
        line(G[0], (9, 10), (13, 12), (14, 10), width=2)
        for x, y in [(2, 12), (12, 2), (14, 7)]:
            twinkle(x, y, 1, R[1])
    if e == "🤡":
        ball(R, 7.5, 8, 1.5, 1)
    if e == "🤑":
        paint(G, rect(6, 10, 9, 13))
        stamp(K, 7, 10, "##/#./.#/##")
    if e in "🫢🤭🥱":
        paint(Y, rounded(5, 9, 11, 13))
        line(O[1], (6, 10), (9, 11))
        box(O[1], 6, 12, 8, 12)
    if e == "🤔":
        paint(Y, rect(5, 12, 9, 13) | path((5, 12), (4, 10)) | path((6, 12), (10, 10)))
    if e == "🤫":
        paint(Y, rect(7, 7, 8, 13) | rect(9, 11, 10, 13))
    if e == "🫡":
        paint(Y, poly((1, 6), (6, 3), (8, 3), (4, 6), (1, 8)))
    if e in "🤗😱🫣":
        for x, s in [(2, 1), (13, -1)]:
            h = 8 if e == "🫣" else 11
            paint(
                Y, rect(x - 1, h - 3, x + 1, h + 2) | path((x, h), (x + s * 3, h - 2))
            )
            box(O[1], x, h - 3, x, h - 1)
        if e == "🫣":
            box(K, 10, 6, 13, 6)
            dot(W, 11, 6)
    if e == "🤕":
        paint(A, poly((2, 4), (5, 1), (12, 2), (13, 4)))
        line(S[0], (6, 2), (8, 4))
    if e == "😷":
        line(S[0], (2, 8), (6, 10), (11, 10), (13, 8))
        paint(A, rounded(4, 8, 11, 12))
        box(C[1], 5, 10, 10, 10)
    if e == "🤒":
        line(K, (9, 10), (14, 14), width=2)
        line(W, (9, 10), (13, 13))
        dot(R[1], 14, 14)
    if e == "🤥":
        paint(Y, rect(7, 8, 14, 9))
    if e == "🤧":
        paint(A, poly((4, 12), (7, 8), (11, 10), (14, 14), (10, 13), (8, 14)))
    if e == "🤮":
        paint(G, rect(6, 10, 9, 13) | rect(3, 13, 12, 13))
        box(G[2], 7, 10, 7, 13)
    if e == "😤":
        for x, s in [(2, 1), (13, -1)]:
            paint(
                A, oval(x, 11, 1) | oval(x + s, 12, 1) | path((x, 11), (x + s * 4, 9))
            )
    if e == "🤯":
        paint(R, poly((3, 5), (1, 1), (6, 3), (7, 1), (9, 4), (14, 1), (12, 5)))
        paint(A, rounded(4, 0, 10, 2))
        box(Y[2], 6, 3, 9, 3)
    if e == "🥶":
        for x in (5, 8, 11):
            box(C[1], x, 11, x, 14)
    if e == "😴":
        for x, y in [(9, 3), (12, 0)]:
            stamp(B[0], x, y, "###/.#./###")
    if e == "🤬":
        paint(D, rect(3, 9, 12, 11))
        stamp(W, 4, 9, "#..##..#/.##..#../#..##..#")
    if e == "😶‍🌫":
        for x, y in [(4, 11), (11, 10), (4, 3)]:
            paint(A, oval(x, y, 3, 1) | oval(x, y - 1, 1))
    if e == "🙃":
        transform(lambda x, y: (15 - x, 15 - y))
    if e == "🤣":
        transform(lambda x, y: (y, 15 - x))
    if e in ("🫨", "🙂‍↔", "🙂‍↕"):
        for s in (0, 15):
            if e != "🙂‍↕":
                box(B[0], s, 5, s, 10)
            if e != "🙂‍↔":
                box(B[0], 5, s, 10, s)
    return True
