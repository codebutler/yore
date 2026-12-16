"""Tiny bitmap lettering shared with the direction signs."""

import pixel as p
from marks import font

letters = {
    **font,
    "0": font["O"],
    "2": "111/001/111/100/111",
    "3": "111/001/111/001/111",
    "4": "101/101/111/001/001",
    "5": font["S"],
    "6": "111/100/111/101/111",
    "7": "111/001/010/010/010",
    "9": "111/101/111/001/111",
    "#": "101/111/101/111/101",
    "*": "010/111/010/101/000",
    "I": "111/010/010/010/111",
    "L": "100/100/100/100/111",
    "G": "111/100/101/101/111",
    "U": "101/101/101/101/111",
    "V": "101/101/101/101/010",
    "R": "110/101/110/101/101",
    "a": "000/000/111/011/111",
    "b": "100/100/110/101/110",
    "c": "000/000/111/100/111",
    "d": "001/001/011/101/011",
}
labels = dict(
    zip(
        "🔟🔠🔡🔢🔤🅰🆎🅱🆑🆒🆓ℹ🆔Ⓜ🆕🆖🅾🆗🅿🆘🆙🆚",
        "10 ABCD abcd 1234 abc A AB B CL COOL FREE I ID M NEW NG O OK P SOS UP VS".split(),
    )
)


def keycap(e):
    if e.endswith("\u20e3"):
        label = e[0]
    elif e in labels:
        label = labels[e]
    else:
        return False
    ramp = p.R if e in "🅰🆎🅱🆑🅾🆘" else p.V if e == "🆔" else p.O if e == "🆚" else p.B
    p.paint(ramp, p.oval(7.5, 7.5, 6) if e == "Ⓜ" else p.rounded(1, 1, 14, 14))
    rows = [label[:2], label[2:]] if len(label) > 3 else [label]
    for j, row in enumerate(rows):
        scale = 2 if len(label) == 1 else 1
        y = 3 if scale == 2 else 2 + j * 6 if len(rows) == 2 else 5
        for i, ch in enumerate(row):
            x = 5 if scale == 2 else 8 - 2 * len(row) + i * 4
            for v, mask in enumerate(letters[ch].split("/")):
                for u, val in enumerate(mask):
                    if val == "1":
                        a, b = x + u * scale, y + v * scale
                        p.box(p.W, a, b, a + scale - 1, b + scale - 1)
    return True
