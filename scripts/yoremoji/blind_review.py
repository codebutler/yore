# /// script
# requires-python = ">=3.12"
# dependencies = ["resvg-py==0.5.0", "opencv-python-headless==5.1.0.95", "numpy"]
# ///
"""Blind recognition and art review. See blind-review.md for usage."""

import argparse
import csv
import hashlib
import json
import subprocess
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from functools import cache
from pathlib import Path

import cv2
import numpy as np
import resvg_py

ROOT = Path(__file__).resolve().parents[2]
ART = ROOT / "img/icons/yore/yoremoji"
PROMPT = """You are an independent pixel artist judging ONE unlabeled emoji. Use only the attached image. Do not run commands, read files, look things up, or ask questions. Same sprite shown at 16px, 32px and enlarged on light and dark. Guess the single most likely Unicode emoji (literal glyph or ? if unreadable) and name what you actually see. Give the most specific matching Unicode sequence, including any visible skin tones in left-to-right order, gender, direction, or activity. Use the unmodified emoji for default yellow skin. Describe what distinguishes this design. Judge 16px legibility and craft critically. Style goal is chunky retro pixel art with a dark plum outline, top-left highlights and simple shadows. Say 'redraw' if it reads as a blob or wrong subject, 'refine' for a specific flaw and 'keep' for strong art. Give a concrete visual observation and, if needed, a precise pixel art fix. No generic advice. Keep it under 55 words."""
FIELDS = {
    "guess": {"type": "string"},
    "seen": {"type": "string"},
    "confidence": {"type": "string", "enum": ["high", "medium", "low"]},
    "craft": {"type": "string", "enum": ["keep", "refine", "redraw"]},
    "critique": {"type": "string"},
}
SCHEMA = {
    "type": "object",
    "properties": FIELDS,
    "required": list(FIELDS),
    "additionalProperties": False,
}


def card(svg):
    png = resvg_py.svg_to_bytes(svg_string=svg.decode())
    pixels = cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_UNCHANGED)
    if pixels.shape != (16, 16, 4) or not np.isin(pixels[:, :, 3], [0, 255]).all():
        raise ValueError("Expected a 16px pixel-aligned SVG")
    board = np.empty((232, 384, 3), np.uint8)
    for side, bg in enumerate([(251, 249, 249), (48, 34, 32)]):
        column = board[:, side * 192 : (side + 1) * 192]
        column[:] = bg
        for x, y, n in [(60, 20, 16), (96, 12, 32), (16, 56, 160)]:
            rgba = cv2.resize(pixels, (n, n), interpolation=cv2.INTER_NEAREST)
            mask = rgba[:, :, 3] != 0
            column[y : y + n, x : x + n][mask] = rgba[:, :, :3][mask]
    return cv2.imencode(".png", board)[1].tobytes()


@cache
def reference():
    """Same reference for every card. No filtering on the intended answer or prior guesses."""
    lines = [
        "First identify the artwork from the image alone. Then encode your guess as one literal Unicode sequence. Use ? when unreadable.",
        "Shared Emoji 18 reference for spelling. All base names, components and mixed-tone sequence patterns in inventory order follow. No entry is selected or highlighted.",
        "For a visible modifier place the matching skin character after the person or hand, before any joiner, replacing FE0F there. Substitute actual visible skin tones in the mixed examples. Use the specific gender variant only where distinguishable.",
    ]
    mixed = set()
    for emoji, label, group, _ in inventory():
        tones = [c for c in emoji if "🏻" <= c <= "🏿"]
        if not tones or group == "Component":
            lines.append(emoji + " " + label)
        elif len(tones) == 2:
            form = "".join(c for c in emoji if c not in tones)
            if form not in mixed:
                lines.append(emoji + " " + label)
                mixed.add(form)
    return "\n".join(lines)


def evaluate(image, prompt=PROMPT, schema=SCHEMA):
    # The reviewer gets a fixed reference. The separate artist receives only the design brief.
    blind = prompt == PROMPT
    if blind:
        prompt += "\n\n" + reference()
    with tempfile.TemporaryDirectory(prefix="pixel-review-") as directory:
        work = Path(directory)
        (work / "sprite.png").write_bytes(image)
        (work / "schema.json").write_text(json.dumps(schema))
        proc = subprocess.run(
            [
                "codex",
                "exec",
                "--ephemeral",
                "--skip-git-repo-check",
                "--ignore-user-config",
                "--sandbox",
                "read-only",
                "--json",
                "--output-schema",
                "schema.json",
                "--image",
                "sprite.png",
                "--",
                prompt,
            ],
            check=False,
            cwd=work,
            stdin=subprocess.DEVNULL,
            text=True,
            capture_output=True,
            timeout=120,
        )
        if proc.returncode:
            raise RuntimeError((proc.stdout + proc.stderr)[-800:])
        events = [json.loads(line) for line in proc.stdout.splitlines()]
        items = [e["item"] for e in events if e["type"] == "item.completed"]
        if any(i["type"] not in ("agent_message", "reasoning") for i in items):
            raise RuntimeError("Reviewer used tools")
        reply = json.loads(
            next(i["text"] for i in reversed(items) if i["type"] == "agent_message")
        )
        return {
            "agent": next(
                e["thread_id"] for e in events if e["type"] == "thread.started"
            ),
            "usage": next(e["usage"] for e in events if e["type"] == "turn.completed"),
            "review": reply,
            "reference": "Emoji 18" if blind else None,
        }


def inventory():
    source = json.loads((ROOT / "data/macos-emoji.json").read_text())
    files = json.loads((ART / "emoji-map.json").read_text())
    for group, entries in source["groups"].items():
        for emoji, label in entries:
            yield emoji, label, group, files[emoji]


def validate(result):
    review = result["review"]
    if not result["agent"] or review.keys() != FIELDS.keys():
        raise ValueError("Missing reviewer or invalid response")
    for key, rule in FIELDS.items():
        value = review[key]
        if (
            not isinstance(value, str)
            or not value.strip()
            or ("enum" in rule and value not in rule["enum"])
        ):
            raise ValueError(f"Invalid review field {key}")


def save(path, data):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    temp.replace(path)


def prepare(dest):
    (dest / "cards").mkdir(exist_ok=True, parents=True)
    (dest / "reviews").mkdir(exist_ok=True)
    records = []
    for emoji, label, group, file in inventory():
        svg = (ART / file).read_bytes()
        sha = hashlib.sha256(svg).hexdigest()
        # Shared flag artwork still gets an independent reviewer for each sequence.
        key = hashlib.sha256(emoji.encode() + b"\0" + svg).hexdigest()
        image = dest / "cards" / (key + ".png")
        if not image.is_file():
            image.write_bytes(card(svg))
        records.append(
            {
                "key": key,
                "emoji": emoji,
                "label": label,
                "group": group,
                "file": file,
                "sha256": sha,
            }
        )
    save(dest / "inventory.json", records)
    return records


def status(emoji, review):
    if not review:
        return "pending"
    if review["guess"].strip().replace("\ufe0f", "") != emoji.replace("\ufe0f", ""):
        return "check identity"
    if review["craft"] != "redraw" and review["confidence"] == "low":
        return "check legibility"
    return review["craft"]


def report(dest, records):
    seen = set()
    counts = {}
    with (dest / "report.tmp").open("w", newline="") as out:
        writer = csv.DictWriter(
            out,
            fieldnames=[
                "status",
                "emoji",
                "label",
                "group",
                *FIELDS,
                "agent",
                "sha256",
                "key",
                "file",
            ],
        )
        writer.writeheader()
        for item in records:
            path = dest / "reviews" / (item["key"] + ".json")
            result = json.loads(path.read_text()) if path.exists() else {}
            if result:
                validate(result)
                if result["agent"] in seen:
                    raise ValueError("A reviewer was reused")
                seen.add(result["agent"])
            review = result.get("review", {})
            state = status(item["emoji"], review)
            counts[state] = counts.get(state, 0) + 1
            writer.writerow(
                dict(**item, **review, agent=result.get("agent", ""), status=state)
            )
    (dest / "report.tmp").replace(dest / "report.csv")
    print(f"{len(seen)}/{len(records)} independent reviews", counts, flush=True)


def run(dest, records, limit, jobs, priority):
    stop = threading.Event()
    lock = threading.Lock()
    pending = [
        item
        for item in records
        if not (dest / "reviews" / (item["key"] + ".json")).exists()
    ]
    order = {e: i for i, e in enumerate(priority)}
    # Review base drawings across the whole inventory before skin variations.
    pending.sort(
        key=lambda r: (
            order.get(r["emoji"], len(order)),
            any("🏻" <= c <= "🏿" for c in r["emoji"]),
        )
    )
    queue = iter(pending[:limit])
    errors = []
    completed = len(records) - len(pending)

    def worker():
        nonlocal completed
        while not stop.is_set():
            with lock:
                if stop.is_set() or (dest / "pause").exists():
                    return
                item = next(queue, None)
            if item is None:
                return
            key = item["key"]
            try:
                response = evaluate((dest / "cards" / (key + ".png")).read_bytes())
                validate(response)
                with lock:
                    save(dest / "reviews" / (key + ".json"), response)
                    completed += 1
                    if completed % 25 == 0:
                        report(dest, records)
                    r = response["review"]
                    print(item["emoji"], r["guess"], r["craft"], flush=True)
            except (
                OSError,
                ValueError,
                KeyError,
                TypeError,
                RuntimeError,
                StopIteration,
                subprocess.SubprocessError,
            ) as exc:
                stop.set()
                errors.append(str(exc))
                return

    with ThreadPoolExecutor(max_workers=jobs) as pool:
        threads = [pool.submit(worker) for _ in range(jobs)]
        for thread in threads:
            thread.result()
    report(dest, records)
    if errors:
        raise SystemExit(errors[0])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument(
        "--limit",
        type=int,
        default=0,
        help="Number of new Codex sessions. Zero only renders and reports.",
    )
    parser.add_argument("--jobs", type=int, choices=range(1, 4), default=1)
    parser.add_argument(
        "--first",
        nargs="*",
        default=[],
        help="Emoji to review first, separated by spaces",
    )
    args = parser.parse_args()
    if args.limit < 0:
        parser.error("Limit must be nonnegative")
    records = prepare(args.directory)
    report(args.directory, records)
    if args.limit:
        run(args.directory, records, args.limit, args.jobs, args.first)


if __name__ == "__main__":
    main()
