"""Enamel signs. Stroke coordinates use hexadecimal digits in a 16x16 face."""

from pixel import (
    A,
    B,
    D,
    G,
    K,
    O,
    R,
    V,
    W,
    Y,
    ball,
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
    rounded,
    shift,
    sin,
    stamp,
    star,
)


def strokes(spec):
    result = set()
    for line_spec in spec.split():
        points = [
            (int(a, 16), int(b, 16)) for a, b in zip(line_spec[::2], line_spec[1::2])
        ]
        result |= path(*points)
    return result


def badge(cells, ramp=B):
    paint(ramp, rounded(1, 1, 14, 14))
    fill(ramp[0], shift(cells, 0, 1))
    fill(W, cells)
    dot(W, 2, 2)


# Each sign is described by the paths of its strokes, independent of system fonts.
symbols = {
    "♈": "7d7632221335 76a2c2d5",
    "♉": "1235557686b5d2 7656484b6d8daba886",
    "♊": "2142a2d1 2d4cacdd 424c a2ac",
    "♋": "d593634325283958563524 2b4c9cbad7b5979aab",
    "♌": "673628493a5866755392b3b7aabcdd",
    "♍": "2c2332454c 455364757c 758394a5abcc 9dcae6d5b6ab",
    "♎": "2dcd 2949695643347394a6a899c9",
    "♏": "2c2332454c 455364757c 758394a5abcced e9edac",
    "♐": "2cc2 62c2c8 469b",
    "♑": "1235737493a49b7d 3971 9bbad7d9bc9a",
    "♒": "264364a3c4e3 2b4869a8c9e8",
    "♓": "3255775b3d c2a587abbd 277787d7",
    "⛎": "2228395b9bbac7c2 2a457698c5",
    "☮": "717e 3977b9",
    "☪": "",
    "✝": "727d 35b5",
    "☦": "717d 43a3 26c6 49ac",
    "✡": "71dd1d71 7e21d17e",
    "🕎": "717b 172899c8d7 1317284aaac9d7d3 43475698a7a3 5d9d",
    "🕉": "3362856667 4767898b7c4d2b 77a5c5d7caa9 7193b1 9090",
    "🛐": "",
    "♀": "797d 4bab",
    "♂": "86d1 81d1d6",
    "⚧": "95d1 91d1d5 5421 2151 2125 797e 4bab",
    "♻": "3561a5 65a5a1 c9cc8c aa8cae 5c2c36 08365a",
    "🈁": "25c5cc2c",
    "🈂": "25d5 4247 929a8c6d",
    "🈷": "2d4342b2bd9d 46b6 49b9",
    "🚰": "",
    "🚼": "",
    "♿": "5479a9cced 56a6 3746293c6d9caa",
    "📶": "2b2c 5c58 8c86 bcb3",
    "📳": "",
    "📴": "",
    "🔀": "2555bcdc 2b5bb4d4 b2d4b6 badcbe",
    "🔁": "2a2454c4 a2c4a6 c6cc2c 4a2c4e",
    "🔂": "292445c4 a2c4a6 c7cc2c 4a2c4e 67767a",
    "🔃": "",
    "🔄": "",
    "↩": "62365a 36a6c8cb9d",
    "↪": "92c69a c656383b5d",
    "⤴": "",
    "⤵": "",
}
font = {
    "A": "010/101/111/101/101",
    "B": "110/101/110/101/110",
    "C": "111/100/100/100/111",
    "D": "110/101/101/101/110",
    "E": "111/100/110/100/111",
    "F": "111/100/111/100/100",
    "K": "101/101/110/101/101",
    "M": "101/111/111/101/101",
    "N": "101/111/111/111/101",
    "O": "111/101/101/101/111",
    "P": "110/101/110/100/100",
    "S": "111/100/111/001/111",
    "T": "111/010/010/010/010",
    "W": "101/101/111/111/101",
    "1": "010/110/010/010/111",
    "8": "111/101/111/101/111",
}


def text(s, x, y):
    for i, c in enumerate(s):
        stamp(W, x + i * 4, y, font[c].replace("0", "."))


def symbol(e):
    if e in symbols:
        cells = strokes(symbols[e])
        if e == "☪":
            cells = (oval(7, 7, 5) - oval(9, 6, 4)) | star(11, 7, 2)
        if e == "🛐":
            cells = strokes("3983d9 7a5bbd8aa9") | oval(9, 7, 1)
        if e == "🚰":
            cells = (
                rect(3, 6, 11, 7)
                | rect(3, 6, 4, 11)
                | rect(10, 7, 11, 8)
                | rect(6, 3, 9, 3)
                | rect(7, 3, 7, 5)
                | oval(11, 11, 1)
            )
        if e == "♿":
            cells |= oval(5, 3, 1)
        if e == "♀":
            cells |= oval(7, 6, 3) - oval(7, 6, 2)
        if e == "♂":
            cells |= oval(6, 9, 3) - oval(6, 9, 2)
        if e == "⚧":
            cells |= oval(7, 7, 3) - oval(7, 7, 2)
        if e == "☮":
            cells |= oval(7, 7, 6) - oval(7, 7, 5)
        if e == "🚼":
            cells = (
                oval(7, 5, 2) | rect(6, 8, 8, 10) | strokes("356898b5 4a6c4d 9abccd")
            )
        if e in "📳📴":
            cells = (rect(5, 3, 10, 12) - rect(6, 5, 9, 10)) - {(7, 11)}
            if e == "📳":
                cells |= strokes("34273a c4d7ca")
            else:
                cells |= path((3, 3), (12, 12))
        if e in ("⤴", "⤵"):
            cells = strokes("3c375599b7bc 9abcda")
            if e == "⤴":
                cells = {(x, 15 - y) for x, y in cells}
        if e in ("🔃", "🔄"):
            cells = path((3, 6), (5, 4), (10, 4), (12, 6), (12, 3)) | rect(9, 6, 12, 6)
            cells |= {(15 - x, 15 - y) for x, y in cells}
            if e == "🔄":
                cells = {(15 - x, y) for x, y in cells}
        p = (
            G
            if e == "♻"
            else O
            if e == "🈷"
            else B
            if e in "📶📳📴🔀🔁🔂🔃🔄↩↪⤴⤵🈁🈂🚰🚼♿"
            else V
        )
        badge(cells, p)
    elif e in ("☯", "☸", "⚛", "☢", "☣"):
        if e == "☯":
            ball(A, 8, 8, 6)
            fill(
                K,
                ((oval(8, 8, 6) & rect(2, 2, 8, 14)) | oval(8, 5, 3)) - oval(8, 11, 3),
            )
            dot(W, 8, 5)
            dot(K, 8, 11)
        elif e == "☸":
            badge(
                (oval(8, 8, 5) - oval(8, 8, 4))
                | strokes("838d 38d8 44cc 4cc4")
                | oval(8, 8, 1),
                V,
            )
        elif e == "⚛":
            cells = {(8, 8)}
            for i in range(3):
                a = pi * i / 3
                for j in range(60):
                    x, y = 5 * sin(j * pi / 30), 2 * cos(j * pi / 30)
                    cells.add(
                        (
                            8 + round(x * cos(a) - y * sin(a)),
                            8 + round(y * cos(a) + x * sin(a)),
                        )
                    )
            badge(cells, V)
        elif e == "☢":
            ball(Y, 8, 8, 6)
            disc(K, 8, 8, 1)
            for i in range(3):
                a = pi * i * 2 / 3
                for t in range(-5, 6):
                    for r in range(3, 6):
                        dot(K, 8 + sin(a + t / 10) * r, 8 + cos(a + t / 10) * r)
        else:
            ball(O, 8, 8, 6)
            for x, y, u, v in [(8, 5, 8, 4), (5, 10, 4, 11), (11, 10, 12, 11)]:
                fill(K, oval(x, y, 3) - oval(u, v, 2))
            fill(K, oval(8, 8, 3) - oval(8, 8, 2))
            dot(Y[2], 8, 8)
    else:
        return False
    return True


def signs(e):
    if len(e) != 1:
        return False
    if e in "🚹🚺🚻🚸🚷🚮🚯🚳🚭🚱📵🔞⛔🚫⚠":
        ban = e in "🚷🚯🚳🚭🚱📵🔞⛔🚫"
        if ban:
            ball(R, 7.5, 7.5, 6.5)
            disc(A[1], 7.5, 7.5, 5.5)
        elif e in "⚠🚸":
            paint(Y, poly((1, 13), (7, 2), (8, 2), (14, 13)))
        else:
            badge(set(), B)
        color = K if ban or e == "🚸" else W

        def person(x, skirt=False):
            disc(color, x, 4, 1)
            box(color, x - 1, 6, x + 1, 9)
            line(color, (x - 2, 9), (x - 1, 6), (x + 1, 6), (x + 2, 9))
            if skirt:
                fill(color, poly((x, 6), (x - 3, 10), (x + 3, 10)))
            for d in (-1, 1):
                box(color, x + d, 9, x + d, 12)

        if e in "🚹🚺🚷":
            person(7, e == "🚺")
        elif e == "🚻":
            person(4)
            person(11, True)
        elif e == "🚸":
            stamp(K, 5, 6, ".#...../...#.../###..#./.#.###./#.#.#.#/#.#.#.#")
        elif e in "🚮🚯":
            person(5)
            box(color, 9, 9, 12, 12)
            dot(color, 10, 7)
            box(color, 7, 6, 9, 6)
        elif e == "🚳":
            for x in (5, 10):
                fill(K, oval(x, 9, 2) - oval(x, 9, 1))
            line(
                K,
                (5, 9),
                (7, 6),
                (8, 9),
                (5, 9),
                (7, 7),
                (10, 7),
                (10, 9),
                (9, 5),
                (11, 5),
            )
        elif e == "🚭":
            box(K, 4, 9, 11, 10)
            line(K, (11, 8), (10, 6), (11, 4))
        elif e == "🚱":
            fill(K, strokes("4946a6a8 6484 7476"))
            dot(K, 10, 10)
        elif e == "📵":
            paint(D, rect(5, 4, 10, 11))
            box(W, 6, 5, 9, 9)
        elif e == "🔞":
            stamp(K, 4, 5, ".#..###/##..#.#/.#..###/.#..#.#/###.###")
        elif e == "⛔":
            disc(R[1], 7.5, 7.5, 5.5)
            box(W, 3, 7, 12, 8)
        elif e == "⚠":
            box(K, 7, 6, 8, 9)
            box(K, 7, 11, 8, 11)
        if ban and e != "⛔":
            line(R[0], (3, 3), (12, 12), width=1 if e == "🔞" else 2)
    elif e in "🏧🚾":
        badge(rect(4, 4, 11, 5) if e == "🏧" else set())
        if e == "🏧":
            text("ATM", 2, 7)
        else:
            text("WC", 4, 5)
    elif e in "🛂🛃🛄🛅":
        if e in "🛂🛃":
            shape = (
                oval(5, 5, 1)
                | rect(3, 3, 8, 3)
                | rect(4, 8, 6, 12)
                | path((6, 8), (9, 9))
            )
            if e == "🛂":
                shape |= rect(9, 6, 11, 9)
            else:
                shape |= rect(9, 9, 12, 11) | rect(3, 12, 12, 12)
            badge(shape)
            if e == "🛂":
                dot(B[0], 10, 7)
        else:
            badge(rect(3, 7, 12, 11) | path((6, 7), (6, 5), (9, 5), (9, 7)))
            for x in (5, 10):
                box(B[0], x, 7, x, 11)
            if e == "🛅":
                disc(Y[2], 11, 4, 1)
                box(Y[2], 6, 4, 10, 4)
            else:
                box(W, 3, 13, 12, 13)
    elif e in "🛜🔆":
        if e == "🔆":
            badge(star(7, 7, 5, 8), O)
            disc(O[1], 7, 7, 2)
        else:
            badge(strokes("2644a4c6 486688a8 6a897a 7c7c"))
    else:
        return False
    return True


def controls(e):
    if len(e) != 1:
        return False
    if e in "⬆↗➡↘⬇↙⬅↖↕↔":
        i = "⬆↗➡↘⬇↙⬅↖↕↔".index(e)
        arrow = rect(7, 7, 8, 12) | poly((3, 8), (7, 4), (8, 4), (12, 8))
        if i >= 8:
            arrow = (
                rect(7, 5, 8, 10)
                | poly((4, 6), (7, 3), (8, 3), (11, 6))
                | poly((4, 9), (7, 12), (8, 12), (11, 9))
            )
            i = 0 if i == 8 else 2
        if i % 2:
            arrow = path((4, 11), (10, 5), width=2) | poly((5, 4), (11, 4), (11, 10))
        for _ in range(i // 2):
            arrow = {(15 - y, x) for x, y in arrow}
        badge(arrow)
    elif e in "🔙🔚🔛🔜🔝":
        label = ["BACK", "END", "ON", "SOON", "TOP"]["🔙🔚🔛🔜🔝".index(e)]
        a = rect(4, 4, 11, 5)
        if e in "🔙🔚🔛":
            a |= poly((2, 4), (5, 2), (5, 6))
        if e in "🔜🔛":
            a |= poly((13, 4), (10, 2), (10, 6))
        if e == "🔝":
            a = rect(7, 4, 8, 6) | poly((5, 4), (7, 2), (10, 4))
        badge(a, D)
        if label == "BACK":
            stamp(
                W,
                1,
                8,
                "##...#..##.#.#/#.#.#.#.#..##./##..###.#..#../#.#.#.#.#..##./##..#.#.##.#.#",
            )
        elif label == "SOON":
            stamp(
                W,
                1,
                8,
                "##.###.###.#.#/#..#.#.#.#.###/##.#.#.#.#.###/.#.#.#.#.#.#.#/##.###.###.#.#",
            )
        else:
            text(label, 8 - 2 * len(label), 8)
    elif e in "▶⏩⏭⏯◀⏪⏮🔼⏫🔽⏬⏸⏹⏺⏏":
        tri = poly((3, 4), (7, 7), (3, 11))
        cells = poly((5, 4), (11, 7), (5, 11))
        if e in "⏩⏪⏫⏬⏭⏮":
            cells = tri | shift(tri, 5, 0)
            if e in "⏭⏮":
                cells |= rect(13, 4, 13, 11)
        elif e == "⏯":
            cells = tri | rect(9, 4, 9, 11) | rect(12, 4, 12, 11)
        elif e == "⏸":
            cells = rect(5, 4, 6, 11) | rect(9, 4, 10, 11)
        elif e == "⏹":
            cells = rect(4, 4, 11, 11)
        elif e == "⏺":
            cells = oval(7.5, 7.5, 3.5)
        elif e == "⏏":
            cells = poly((3, 8), (7, 4), (12, 8)) | rect(3, 10, 12, 11)
        if e in "◀⏪⏮":
            cells = {(15 - x, y) for x, y in cells}
        if e in "🔼⏫":
            cells = {(y, 15 - x) for x, y in cells}
        if e in "🔽⏬":
            cells = {(y, x) for x, y in cells}
        badge(cells, R if e == "⏺" else Y)
    elif e in "✖➕➖➗🟰♾〰💱💲":
        a = rect(2, 7, 13, 8)
        if e == "➕":
            a |= rect(7, 2, 8, 13)
        if e == "✖":
            a = path((3, 3), (11, 11), width=2) | path((3, 11), (11, 3), width=2)
        if e == "➗":
            a |= rect(7, 3, 8, 4) | rect(7, 11, 8, 12)
        if e == "🟰":
            a = shift(a, 0, -2) | shift(a, 0, 2)
        if e == "♾":
            a = set()
            for i in range(100):
                t = i * pi / 50
                a.add((round(8 + 5 * sin(t)), round(8 + 3 * sin(2 * t))))
        if e == "〰":
            a = path((2, 9), (5, 6), (9, 9), (12, 6), width=2)
        if e == "💲":
            a = path(
                (10, 4),
                (6, 3),
                (4, 5),
                (5, 6),
                (10, 8),
                (11, 10),
                (8, 12),
                (4, 11),
                width=2,
            ) | rect(7, 2, 8, 13)
        if e == "💱":
            badge(
                strokes("6232245666 4247 84c4a2 8486 6b3b59 3b5d 99bc d9bc 9abb 9cdd"),
                G,
            )
            return True
        paint(G if e == "💲" else D, a)
    elif e in "‼⁉❓❔❕❗":
        p = A if e in "❔❕" else R
        for x in [4, 10] if e in "‼⁉" else [7]:
            if e in "❓❔" or e == "⁉" and x == 10:
                a = path(
                    (x - 2, 4),
                    (x, 2),
                    (x + 2, 2),
                    (x + 3, 4),
                    (x + 3, 6),
                    (x, 8),
                    (x, 9),
                    width=2,
                )
            else:
                a = rect(x, 2, x + 1, 9)
            paint(p, a)
            paint(p, rect(x, 12, x + 1, 13))
    else:
        return False
    return True
