"""Miniature flags. Horizontal or vertical fields, Nordic crosses and cantons.
Small emblems are simplified to characteristic colour clusters at 12×9.
"""

from pathlib import Path

import pixel as p
from drawing import draw

palette = dict(zip("RGBYCAKOPN", [p.R, p.L, p.B, p.Y, p.C, p.A, p.D, p.O, p.P, p.N]))
patterns = {}
for line in Path(__file__).with_suffix(".txt").read_text().splitlines():
    if not line or line.startswith("//"):
        continue
    codes, spec, *detail = line.split()
    for code in codes.split(","):
        assert code not in patterns
        patterns[code] = (spec, " ".join(detail))


def region(e):
    if len(e) == 2 and all(0x1F1E6 <= ord(c) <= 0x1F1FF for c in e):
        code = "".join(chr(ord(c) - 0x1F1E6 + 65) for c in e)
    elif e.startswith("🏴") and len(e) > 2:
        code = "".join(chr(ord(c) - 0xE0000) for c in e[1:-1])
    else:
        return False
    mode, detail = patterns[code]
    p.paint(p.N, p.rect(1, 2, 1, 14))
    p.dot(p.Y[2], 1, 1)
    p.paint(p.S, p.rect(3, 3, 14, 11))
    kind = mode[0]
    colors = mode[1:]
    for x in range(3, 15):
        for y in range(3, 12):
            i = (
                (x - 3) * len(colors) // 12
                if kind == "v"
                else (y - 3) * len(colors) // 9
                if kind == "h"
                else 0
            )
            if kind == "n":
                dist = min(abs(x - 7), abs(y - 7))
                if dist <= len(colors) - 2:
                    i = len(colors) - 1 - dist
            ramp = palette[colors[i]]
            p.dot(ramp[2 if x == 4 else 0 if x == 11 else 1], x, y)
    if kind == "u":
        draw("wl3386 wl3683 rb5356 rb3484")
    if kind == "x":
        draw("wt33da wt3ad3 rb36e8 rb73ab")
    draw(detail)
    p.transform(lambda x, y: (x, y - (4 <= x <= 7)))
    return True


# Different Unicode regions can use the very same national flag.
shared_flags = [
    set(row.split())
    for row in (
        "🇦🇺 🇭🇲",
        "🇧🇻 🇳🇴 🇸🇯",
        "🇨🇵 🇫🇷 🇲🇫",
        "🇩🇬 🇮🇴",
        "🇪🇦 🇪🇸",
        "🇺🇲 🇺🇸",
    )
]


def shared(a, b):
    return any({a, b} <= group for group in shared_flags)
