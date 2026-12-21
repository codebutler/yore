"""Palette and validation for one-off revisions of Yoremoji."""

from pathlib import Path

from people import skin, tones
from scenes import colors, paint_grid


def palette(emoji):
    result = colors.copy()
    if emoji == "🇹🇩":
        result["T"] = "002664"  # Navy, distinct from the brighter blue of Romania.
    modifiers = [skin[tones.index(c) + 1] for c in emoji if c in tones]
    if modifiers:
        result.update(zip("123", modifiers[0]))
        if len(modifiers) > 1:
            result.update(zip("456", modifiers[1]))
    return result


def paint_revision(emoji, rows):
    paints = palette(emoji)
    if len(rows) != 14 or any(
        len(row) != 14 or set(row) - set(paints) - {"."} for row in rows
    ):
        raise ValueError(f"Malformed revision for {emoji}")
    paint_grid(rows, paints)


def revisions(path):
    if not path.exists():
        return {}
    drawings = {}
    for block in path.read_text().strip().split("\n\n"):
        if not block:
            continue
        key, *rows = block.splitlines()
        if key in drawings:
            raise ValueError(f"Repeated revision for {key}")
        drawings[key] = rows
    return drawings


SOURCE = Path(__file__).with_name("revisions.txt")
