"""Run python3 scripts/yoremoji/build.py [--check] from the repository root."""

import argparse
import json
from pathlib import Path

from characters import animal, creature
from drawing import picture
from faces import face
from flags import flag
from keycaps import keycap
from marks import controls, signs, symbol
from objects import object_icon
from people import person
from pixel import pixels, svg
from regions import region, shared
from revisions import SOURCE, paint_revision, revisions
from tokens import effects, gem, timepiece, weather

ROOT = Path(__file__).resolve().parents[2] / "img/icons/yore/yoremoji"


def build(check=False):
    missing = []
    seen = {}
    files = json.loads((ROOT / "emoji-map.json").read_text())
    revised = revisions(SOURCE)
    if revised.keys() - files.keys():
        raise ValueError("Unknown emoji in revisions.txt")
    groups = json.loads((ROOT.parents[3] / "data/macos-emoji.json").read_text())[
        "groups"
    ]
    people = {
        e.replace("\ufe0f", "")
        for group in ("People & Body", "Component")
        for e, _ in groups[group]
    }
    expected = {e for entries in groups.values() for e, _ in entries}
    if expected != set(files) or len(set(files.values())) != len(expected):
        raise ValueError("Inventory and SVG map disagree")
    for emoji, name in files.items():
        pixels.clear()
        e = emoji.replace("\ufe0f", "")
        if emoji in revised:
            paint_revision(emoji, revised[emoji])
            drawn = True
        elif e in people:
            drawn = person(e)
        else:
            drawn = any(
                draw(e)
                for draw in [
                    picture,
                    keycap,
                    face,
                    creature,
                    animal,
                    gem,
                    effects,
                    timepiece,
                    weather,
                    object_icon,
                    symbol,
                    signs,
                    controls,
                    flag,
                    region,
                ]
            )
        if not drawn:
            missing.append(e)
            continue
        assert len(pixels) > 10, e
        data = svg()
        if data in seen and not shared(emoji, seen[data]):
            raise ValueError(f"Duplicate artwork for {e} and {seen[data]}")
        seen[data] = e
        if check:
            assert (ROOT / name).read_text() == data, name
        else:
            (ROOT / name).write_text(data)
    print(f"{len(seen)} unique drawings / {len(files)} emoji")
    if missing:
        raise SystemExit("Missing: " + " ".join(missing))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    build(parser.parse_args().check)
