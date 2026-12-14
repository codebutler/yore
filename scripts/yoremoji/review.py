# /// script
# requires-python = ">=3.12"
# dependencies = ["resvg-py==0.5.0", "opencv-python-headless==5.1.0.95", "numpy"]
# ///
"""Render and measure one sprite at a time. Run with uv run scripts/yoremoji/review.py."""

import argparse
import csv
import json
import sys
from pathlib import Path

import cv2
import numpy as np
import resvg_py
from regions import shared

ROOT = Path(__file__).resolve().parents[2] / "img/icons/yore/yoremoji"


def inspect(filename):
    png = resvg_py.svg_to_bytes(svg_path=str(ROOT / filename))
    rgba = cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_UNCHANGED)
    if rgba.shape != (16, 16, 4) or not np.isin(rgba[:, :, 3], [0, 255]).all():
        raise ValueError(f"{filename} has fractional pixels or incorrect dimensions")
    mask = rgba[:, :, 3].copy()
    x, y, w, h = cv2.boundingRect(mask)
    if not w or not h:
        raise ValueError(f"{filename} rendered blank")
    n, _, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    edge_pixels = np.count_nonzero(mask) - np.count_nonzero(mask[1:-1, 1:-1])
    isolated = int(np.count_nonzero(stats[1:, cv2.CC_STAT_AREA] == 1))
    opaque = rgba[mask != 0, :3]
    colors = len(np.unique(opaque, axis=0))
    # Compare internal luminance and edge strength in the native 16px text cell.
    gray = cv2.cvtColor(rgba, cv2.COLOR_BGRA2GRAY)
    lo, hi = np.percentile(gray[mask != 0], [5, 95])
    gray[mask == 0] = 246
    strength = cv2.Canny(gray, 55, 110)
    edges = np.count_nonzero(strength)
    return rgba, dict(
        width=w,
        height=h,
        pixels=len(opaque),
        colors=colors,
        components=n - 1,
        isolated=isolated,
        border=edge_pixels,
        luma_span=round(hi - lo),
        edges_at_16px=edges,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--previews",
        type=Path,
        help="Save individually rendered SVGs at 6× for visual review",
    )
    args = parser.parse_args()
    if args.previews:
        args.previews.mkdir(exist_ok=True, parents=True)
    mapping = json.loads((ROOT / "emoji-map.json").read_text())
    if set(mapping.values()) != {file.name for file in ROOT.glob("*.svg")}:
        raise ValueError("Stale or missing files in Yoremoji")
    rows = []
    images = []
    for index, (emoji, file) in enumerate(mapping.items(), 1):
        image, result = inspect(file)
        if args.previews:
            (args.previews / f"{index}.png").write_bytes(
                resvg_py.svg_to_bytes(svg_path=str(ROOT / file), width=96, height=96)
            )
        rows.append(dict(index=index, emoji=emoji, file=file, **result))
        images.append(image)
    writer = csv.writer(sys.stdout)
    writer.writerow([*rows[0], "nearest", "different_pixels", "review"])
    images = np.asarray(images).view(np.uint32).reshape(len(rows), 256)
    duplicate = False
    for i, row in enumerate(rows):
        # Exact changed pixels retain small but intentional differences such as a clock hand.
        distances = np.count_nonzero(images[i] != images, axis=1)
        distances[i] = 257
        j = int(np.argmin(distances))
        flags = []
        if distances[j] == 0:
            if shared(row["emoji"], rows[j]["emoji"]):
                flags.append("shared national flag")
            else:
                duplicate = True
        elif distances[j] < 12:
            flags.append("near match")
        if row["border"] >= 6:
            flags.append("check margins")
        if row["isolated"] >= 4:
            flags.append("detached dots")
        if row["luma_span"] < 60:
            flags.append("low internal contrast")
        if row["edges_at_16px"] < 24:
            flags.append("sparse at text size")
        writer.writerow(
            [*row.values(), rows[j]["emoji"], distances[j], "; ".join(flags)]
        )
    if duplicate:
        raise SystemExit("Identical glyphs detected")


if __name__ == "__main__":
    main()
