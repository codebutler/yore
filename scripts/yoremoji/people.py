"""People at three scales. Skin, hair, clothing and accessories are separate layers."""

import pixel as p
from characters import hand
from drawing import draw, picture, ramps, recipes

tones = "🏻🏼🏽🏾🏿"
skin = [
    p.Y,
    *[
        row.split()
        for row in (
            "df987e ffddbc fff3db",
            "cb795d f3b285 ffdbac",
            "a55647 cb8556 f9b274",
            "713c38 99533c c7835d",
            "412435 663a34 955744",
        )
    ],
]


def group(e, left, right):
    # Couples, teams and family portraits
    couples = {"👫": "👩👨", "👭": "👩👩", "👬": "👨👨", "💏": "🧑🧑", "💑": "🧑🧑"}
    members = [x for x in e if x in "👩👨🧑👧👦🧒"]
    activity = ""
    if e in couples:
        members = couples[e]
        activity = "💋" if e == "💏" else "❤" if e == "💑" else "🤝"
    elif e[0] in "👯🤼":
        members = ("👩" if "♀" in e else "👨" if "♂" in e else "🧑") * 2
        activity = "🐰" if e[0] == "👯" else "🫯"
    elif e == "👪":
        members = "👨👩🧒"
    else:
        activity = next((x for x in "💋❤🐰🫯🤝" if x in e), "")
    if len(members) < 2:
        return False
    adults = [m for m in members if m in "👩👨🧑"]
    kids = [m for m in members if m not in adults]
    for row, people in enumerate((adults, kids)):
        for i, m in enumerate(people):
            x = 4 + 7 * i if len(people) == 2 else 7
            y = 11 if row else 7 if activity else 4
            tone = right if i else left
            cut = "👨🧑👩".index(m) if not row else "👦🧒👧".index(m)
            jacket = (p.B, p.G, p.V)[cut]
            if not row:
                p.paint(jacket, p.rounded(x - 3, y + 3, x + 2, y + (5 if kids else 7)))
                if activity == "🐰":
                    for k in (-2, 1):
                        p.paint(p.D, p.rect(x + k, 1, x + k, 4))
            p.paint(p.N, p.rounded(x - 3, y - 3, x + 2, y + cut))
            p.paint(tone, p.rounded(x - 2, y - 1, x + 1, y + 2))
            p.eyes(x - 2, y, 3)
            p.box(jacket[1], x - 2, y - 3, x - 2 + cut, y - 3)
            if cut == 2:
                p.dot(p.P[1], x + 2, y - 2)
    if activity in ("❤", "💋"):
        p.love(7, 2)
        if activity == "💋":
            draw("ro8921 pl678999")
    elif activity == "🤝":
        p.line(left[1], (4, 11), (7, 12), width=2)
        p.line(right[1], (8, 12), (11, 11), width=2)
    elif activity == "🫯":
        draw("Ys734 kt4dba rt4abd")
    elif activity == "🐰":
        draw("pd4cbb wd4dbd")
    return True


def person(e):
    modifiers = [tones.index(c) + 1 for c in e if c in tones]
    bare = "".join(c for c in e if c not in tones)
    a = skin[modifiers[0] if modifiers else 0]
    b = skin[modifiers[-1] if modifiers else 0]
    if not bare:
        p.paint(a, p.rounded(3, 2, 12, 13))
        p.line(a[2], (4, 6), (7, 3))
        return True
    if bare in ("🤝", "🫱‍🫲"):
        draw(
            "Yp1665785a3c19 Gpe6a598abccda Yt489b Gta576 kl599c",
            {**ramps, "Y": a, "G": b},
        )
        return True
    if bare == "👎" or bare == "🤜":
        if bare == "👎":
            hand("👍")
        else:
            picture("🤛")
        p.transform(
            (lambda x, y: (x, 15 - y)) if bare == "👎" else (lambda x, y: (15 - x, y))
        )
    elif hand(bare) or picture(bare):
        pass
    elif group(bare, a, b):
        return True
    else:
        gender = (
            2
            if "♀" in bare or bare[0] in "👩👧👵👸🤰🤶💃"
            else 1
            if "♂" in bare or bare[0] in "👨👦👴🤴🫃🎅🕺"
            else 0
        )
        role = next((x for x in bare[1:] if x not in "‍♂♀➡"), bare[0])
        jacket = (p.G, p.B, p.V)[gender]
        palette = {**ramps, "H": a, "J": jacket}
        if "pose" + role in recipes:
            draw("Ja579a " + ("@pose" + role), palette)
            p.ball(a, 7, 4, 2)
            p.eyes(6, 4, 2)
            draw(["nl534293b4", "nb5393", "nt5283 nta3ba"][gender], palette)
            if role == "🤸":
                p.transform(lambda x, y: (15 - x, 15 - y))
            if "➡" in bare:
                p.transform(lambda x, y: (15 - x, y))
            return True
        assert "role" + role in recipes, repr(e)
        hair = (
            p.Y
            if role == "👱"
            else p.R
            if role == "🦰"
            else p.A
            if role in "🦳👴🧓👵"
            else p.N
            if not modifiers or modifiers[0] < 3
            else p.D
        )
        if role in "🧒👧👦👶":
            draw("Ja4bbd", palette)
        else:
            draw("Ja3bcd wl5b7c9b", palette)
        if role not in "👶🦲👴":
            p.paint(hair, p.rounded(2, 2, 13, [10, 8, 12][gender]))
        p.paint(a, p.rounded(3, 4, 12, 11))
        p.eyes(5, 7, 5)
        p.box(p.K, 7, 10, 8, 10)
        p.dot(a[0], 4, 9)
        p.dot(a[0], 11, 9)
        if role not in "👶🦲👴":
            draw(
                ["Fp3542b2d493667446", "Fa32c4 fb3545", "Fp3662a2d4c79375"][gender],
                {**palette, "F": hair},
            )
        draw(recipes["role" + role], palette)
        return True
    colors = dict(zip(p.Y, a))
    for xy, c in p.pixels.items():
        p.pixels[xy] = colors.get(c, c)
    return True
