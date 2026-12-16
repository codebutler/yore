# /// script
# requires-python = ">=3.12"
# dependencies = ["resvg-py==0.5.0", "opencv-python-headless==5.1.0.95", "numpy"]
# ///
"""Retest only changed sprites. Run after blind_review.py, using its output directory."""

import argparse
import hashlib
import json
import threading
from collections import Counter, deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pixel as p
from blind_review import ART, card, evaluate, prepare, report, save, status, validate
from people import tones
from regions import shared
from revisions import SOURCE, paint_revision, palette, revisions

GRID = {
    "type": "object",
    "properties": {"rows": {"type": "array", "items": {"type": "string"}}},
    "required": ["rows"],
    "additionalProperties": False,
}
PROMPT = """You are coding one original icon in the Candy Buttons style for the Yoremoji pixel font. The attachment is a FAILED earlier design. Create a more easily recognized design for {emoji} ({label}). Pay close attention to the specific expression, pose, view and variant. No text captions or added letters to give away the answer. Use only this image. No tools or file access.

Recent blind guesses of this sprite, for diagnosis only: {guesses}. Recompose the silhouette so a reader can name the intended emoji at 16px. Use negative space, decisive chunky shapes, dark plum features, small upper-left highlights and bottom shadows. Simplify instead of packing in details. Give the main subject most of the space.

Output a grid of exactly 14 strings of exactly 14 characters each. Each character paints one pixel. Use . for transparent space. The engine automatically adds a single dark-plum outline around every nontransparent area, making 16×16 overall. Do NOT draw a second outer border. K is dark plum for eyes and internal lines, W white, A cream. Highlight-to-shadow ramps are yYo (gold), ORr (coral red), CBb (blue), lGg (mint), S s D (silver, muted purple, dark slate), Nn brown, Pp pink, Vv purple, L lime. Palette {palette}. {tone}
Use no spaces and only the listed ASCII palette letters, dots and applicable skin digits. Provide just the rows. Match this row length: .............."""


def outcome(emoji, review):
    if not review:
        return "pending"
    state = status(emoji, review)
    if state in ("keep", "refine"):
        return "recognized"
    if (
        shared(emoji, review["guess"].strip())
        and review["confidence"] != "low"
        and review["craft"] != "redraw"
    ):
        return "shared flag"
    return "retry"


def prompt(item, guesses):
    emoji = item["emoji"]
    colors = palette(emoji)
    tone = ""
    if "1" in colors:
        tone = (
            "Skin must use the specified skin ramp 1 (shadow), 2 (base), 3 (highlight)."
        )
    if "4" in colors:
        tone += (
            " Right-hand person's skin must use 4 (shadow), 5 (base), 6 (highlight)."
        )
    if item["group"] == "People & Body":
        tone += " Keep the gesture distinct from the face. When the pose is the issue use a side profile or full body and reserve space for the hands and props."
        if "🧑" in emoji or "person" in item["label"]:
            tone += " For a neutral adult, use a rounded unisex haircut, plain youthful features and mint clothing. Avoid gender-specific details."
        elif "♂" in emoji or emoji[0] in "👨👴":
            tone += " The previous art was mistaken for the gender-neutral variant. Make the adult male face visibly different. Reserve a prominent head and give it a clearly visible contrasting brown beard or moustache that extends across the lower face, separate from short hair and black eyes. Use an angular jaw. For a pair do this on BOTH adult men. Focus on the head and the defining gesture or equipment. Short hair and a blue shirt alone are ambiguous at 16px. Use high contrast and a full beard to distinguish the jaw from the neck and clothing. If the male variant still reads as neutral, reserve an EMPTY corner to integrate a small blue Mars sign as part of the design. Do not cover the face, props or any gesture."
        elif "♀" in emoji or emoji[0] in "👩👵":
            tone += (
                " Give the female variant a distinctive hairstyle and violet clothing."
            )
        if "🏽" in emoji:
            tone += " In the medium skin areas allow ample highlights. Keep shadow pixels sparse."
        if "🏿" in emoji:
            tone += " In the dark skin areas use a rich dark base and a small highlight, making sure eyes stay legible."
        if "🫯" in emoji:
            tone += " Show two wrestlers grappling face to face with locked arms, contrasting singlets and bent legs."
        if "🤝" in emoji and base(emoji) != "🤝":
            tone += " Show both figures standing side by side holding hands with a distinct connection and negative space above and below it."
    guidance = {
        "🤼‍♂": "The action reads correctly. Draw two muscular adult male wrestlers grappled together with strong contrasting facial hair and bare shoulders.",
        "👨‍🫯‍👨": "The action reads correctly. Draw two muscular adult male wrestlers grappled together with bold contrasting facial hair and bare shoulders.",
        "🤝": "A close-up diagonal handshake with two clasped hands in the same tone and bright cuffs at top left and top right. Fill the frame with hands. No people or faces.",
        "🫵": "A foreshortened index finger pointing DIRECTLY at viewer. Large fingertip in pale highlight using 3 with a small warm glint, darker curled knuckles underneath. Maximize contrast with a bright blue cuff below.",
        "🚓": "The face-on design means the separate oncoming variant. Use a long SIDE profile of a patrol sedan with wheels far apart, a low hood and trunk, white door with a gold badge, dark fenders and a red and blue light bar.",
        "🚃": "Use a side-on passenger railway carriage without engine or front cab, symmetrical ends, many windows, small couplers at both ends and flanged wheels on tracks. No overhead wire.",
        "🚈": "Show the leading end of a modern light rail vehicle in close side profile, continuing off the right edge. Short, slightly slanted cab on the left, tall glazed doors, deep blue wraparound side window and a blue skirt along the bottom. No overhead beam, pointed nose or tram pole.",
        "🫔": "Show an open pale corn husk fanned beneath a golden cylinder of masa. Expose a narrow streak of red filling down the middle. No twisted candy wrapper ends.",
        "🔲": "A broad solid BLACK outer square button surrounding a smaller clean white inset square. Keep the outside dark and the center white.",
        "🦲": "Standalone hair component. Crop closely to a smooth scalp dome with specular highlights and ears. No face, eyes, body or shoulders.",
        "👪": "Use a universal family pictogram with simple featureless silhouettes, adults embracing a little child. Suggest a warm group under a heart. Avoid assigning a specific gender to any figure.",
        "🚴‍♂": "Keep the bike in the lower six rows, rider leaning forward with head at upper right. Integrate a clear cyan Mars symbol in the top left seven pixels square. Keep it separate from the profile.",
        "🚵‍♂": "Dynamic cycling pose on rocky slanted ground. Fit the rider on the right and the bike below. Integrate a clear blue Mars sign in the spare upper left seven pixels square.",
        "🤸‍♂": "Use an asymmetrical cartwheel with one leg straight up and the other horizontal to the left. Use the empty upper right corner for a cyan Mars symbol with an open ring and arrow.",
        "🇹🇩": "The first band needs deep navy blue, visibly darker than the Romanian tricolor but unmistakably blue. Use T for a flat field of genuine navy occupying one third of the flag. No pole, no waves, three vertical bands.",
        "👨‍🦼": "Make room for a bearded adult in side profile. Include the joystick and motor housing above compact wheels.",
    }
    tone += " " + guidance.get(base(emoji), "")
    if item["group"] == "Component" and emoji in tones:
        tone += " Standalone skin component. Show only a solid skin-tone swatch with a small highlight, no hand, face or other emoji."
    return PROMPT.format(
        emoji=emoji,
        label=item["label"],
        guesses=json.dumps(guesses[-4:], ensure_ascii=False),
        palette=" ".join(k + "=#" + v for k, v in colors.items()),
        tone=tone,
    )


def clean(rows):
    # Strip separators only where the artist supplied all fourteen pixels.
    return [
        row.replace(" ", "") if len(row.replace(" ", "")) == 14 else row for row in rows
    ]


def base(emoji):
    return "".join(c for c in emoji if c not in tones and c != "\ufe0f")


def recolor(emoji, source):
    """Use matching poses. Two-person grids require independent skin ramps."""
    count = sum(c in tones for c in emoji)
    pixels = "".join(source)
    if count == 2:
        return source if "2" in pixels and "5" in pixels else None
    if count != 1 or not base(emoji):
        return None
    if any(c in emoji for c in "👱👑👸🤴🫅🎓👷🦺🤠💂"):
        return None  # Gold may be hair, clothing or jewellery.
    if "2" in pixels and not set(pixels).intersection("456"):
        return source
    if pixels.count("Y") < 5:
        return None
    return [line.translate(str.maketrans("oYy", "123")) for line in source]


def render(emoji, rows):
    # Pixel drawing functions use a shared canvas, so this runs under the queue lock.
    p.pixels.clear()
    paint_revision(emoji, rows)
    if len(p.pixels) < 25 or len(set(p.pixels.values())) < 3:
        raise ValueError("Sparse or monochrome drawing")
    colors = palette(emoji)
    for base in ("2", "5"):
        if base in colors and colors[base] not in p.pixels.values():
            raise ValueError("Missing specified skin tone")
    return p.svg().encode()


def sprite_key(emoji, svg):
    return hashlib.sha256(emoji.encode() + b"\0" + svg).hexdigest()


def draft(item, guesses, image):
    result = evaluate(image, prompt(item, guesses), GRID)
    rows = result["review"]["rows"]
    return {"rows": clean(rows), "artist": result["agent"]}


class Round:
    """A snapshot of the active artwork plus a round-robin queue of misses."""

    def __init__(self, dest, records):
        self.dest = dest
        self.records = records
        self.lock = threading.Lock()
        self.stop = threading.Event()
        self.seen = {}
        self.agents = set()
        self.states = {}
        self.retry = deque()
        self.pending = deque()
        self.counter = 0
        self.history = {}
        self.last = {}
        self.templates = {}
        (dest / "rounds").mkdir(exist_ok=True)
        ordered = sorted(
            records, key=lambda r: any("🏻" <= c <= "🏿" for c in r["emoji"])
        )
        for item in ordered:
            e = item["emoji"]
            self.seen[item["sha256"]] = e
            path = self.trail(item)
            history = json.loads(path.read_text()) if path.is_file() else []
            self.history[e] = history
            for candidate in history:
                if "artist" in candidate:
                    self.register(candidate["artist"])
                if "key" in candidate:
                    self.seen[candidate["sha256"]] = e
            self.last[e] = item
            for version in [item, *history]:
                if "key" not in version:
                    continue
                self.last[e] = version
                path = self.response(version)
                if path.exists():
                    result = json.loads(path.read_text())
                    validate(result)
                    self.register(result["agent"])
            state = self.classify(item)
            if state == "pending" and not history:
                self.pending.append(item)
            elif state in ("retry", "pending"):
                self.retry.append(item)
        self.retry = deque(
            sorted(
                self.retry,
                key=lambda r: (
                    len(self.history[r["emoji"]])
                    if self.states[r["emoji"]] != "pending"
                    else -1,
                    r["group"] not in ("Travel & Places", "Animals & Nature"),
                ),
            )
        )

    def register(self, agent):
        if agent in self.agents:
            raise ValueError("Session reused: " + agent)
        self.agents.add(agent)

    def trail(self, item):
        return self.dest / "rounds" / (item["key"] + ".json")

    def response(self, version):
        return self.dest / "reviews" / (version["key"] + ".json")

    def read(self, version):
        path = self.response(version)
        return json.loads(path.read_text())["review"] if path.exists() else {}

    def classify(self, item):
        e = item["emoji"]
        state = outcome(e, self.read(self.last[e]))
        if state == "recognized" and "rows" in self.last[e]:
            template = self.last[e]
            self.templates.setdefault(base(e), {})[template["key"]] = template["rows"]
        self.states[e] = state
        return state

    def checkpoint(self):
        print("Blind review", dict(Counter(self.states.values())), flush=True)
        active = [
            {
                **r,
                "key": self.last[r["emoji"]]["key"],
                "sha256": self.last[r["emoji"]]["sha256"],
            }
            for r in self.records
        ]
        report(self.dest, active)
        save(self.dest / "progress.json", self.states)

    def next_item(self, first_only):
        if self.stop.is_set() or (self.dest / "pause").exists():
            return None
        # Keep two workers reviewing new sprites while the third retests misses.
        if self.pending and (first_only or not self.retry):
            return self.pending.popleft()
        if self.retry:
            return self.retry.popleft()
        return None

    def revision(self, item, image):
        e = item["emoji"]
        trail = self.history[e]
        feedback = []
        for attempt in [item, *trail[-4:]]:
            if "error" in attempt:
                feedback.append(attempt["error"])
            else:
                r = self.read(attempt)
                feedback.append([r["guess"], r["seen"], r["critique"]])
        candidate = None
        if trail and "error" in trail[-1]:
            rows = clean(trail[-1]["rows"])
            if rows != trail[-1]["rows"]:
                candidate = {"rows": rows, "repair": "spacing"}
        if not candidate and any(c in tones for c in e):
            with self.lock:
                # A recognizable pose may have arrived from another variant
                # since the previous attempt. Never ask twice about the same image.
                for template, grid in self.templates.get(base(e), {}).items():
                    rows = recolor(e, grid)
                    if (
                        rows
                        and hashlib.sha256(render(e, rows)).hexdigest() not in self.seen
                    ):
                        candidate = {"rows": rows, "template": template}
                        break
        if not candidate:
            candidate = draft(item, feedback, image)
        with self.lock:
            if "artist" in candidate:
                self.register(candidate["artist"])
            try:
                svg = render(e, candidate["rows"])
                sha = hashlib.sha256(svg).hexdigest()
                if sha in self.seen:
                    raise ValueError("Repeated artwork. Use a new composition.")
                key = sprite_key(e, svg)
                revised = card(svg)
                if revised == image:
                    raise ValueError("No visual change")
                (self.dest / "cards" / (key + ".png")).write_bytes(revised)
                candidate.update(key=key, sha256=sha)
                self.seen[sha] = e
                self.last[e] = candidate
            except ValueError as exc:
                candidate["error"] = str(exc)
            trail.append(candidate)
            save(self.trail(item), trail)
            return None if "error" in candidate else revised

    def step(self, item):
        e = item["emoji"]
        version = self.last[e]
        image = (self.dest / "cards" / (version["key"] + ".png")).read_bytes()
        if self.response(version).exists():
            image = self.revision(item, image)
        if (
            image is not None
            and not self.stop.is_set()
            and not (self.dest / "pause").exists()
        ):
            result = evaluate(image)
            validate(result)
            with self.lock:
                self.register(result["agent"])
                save(self.response(self.last[e]), result)
        with self.lock:
            state = self.classify(item)
            if state in ("retry", "pending"):
                self.retry.append(item)
            self.counter += 1
            review = self.read(self.last[e])
            print(e, len(self.history[e]), review.get("guess", "?"), state, flush=True)
            if self.counter % 25 == 0:
                self.checkpoint()

    def worker(self, first_only):
        try:
            while True:
                with self.lock:
                    item = self.next_item(first_only)
                if not item:
                    return
                self.step(item)
        except BaseException:
            self.stop.set()
            raise

    def run(self):
        self.checkpoint()
        try:
            with ThreadPoolExecutor(max_workers=3) as pool:
                threads = [pool.submit(self.worker, i != 0) for i in range(3)]
                for task in threads:
                    task.result()
        finally:
            self.checkpoint()

    def publish(self):
        # Never write a rejected grid into the artwork. A separate build rebuilds SVGs and font.
        source = revisions(SOURCE)
        for item in self.records:
            e = item["emoji"]
            best = self.last[e]
            if (
                self.states[e] not in ("recognized", "shared flag")
                or "rows" not in best
            ):
                continue
            if sprite_key(e, render(e, best["rows"])) != best["key"]:
                raise ValueError("Drawing differs from reviewed pixels")
            current = sprite_key(e, (ART / item["file"]).read_bytes())
            if current not in (item["key"], best["key"]):
                raise ValueError("Artwork changed during review for " + e)
            source[e] = best["rows"]
        if source:
            text = (
                "\n\n".join("\n".join([e, *rows]) for e, rows in sorted(source.items()))
                + "\n"
            )
            SOURCE.write_text(text)
        print("Total revised grids", len(source))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--run",
        action="store_true",
        help="Continue drafting and reviewing until recognized or paused",
    )
    mode.add_argument(
        "--publish",
        action="store_true",
        help="Write only recognized edits to revisions.txt",
    )
    args = parser.parse_args()
    dest = args.directory
    original = dest / "original.json"
    if not original.exists():
        save(original, prepare(dest))
    batch = Round(dest, json.loads(original.read_text()))
    if args.run:
        batch.run()
    if args.publish:
        batch.publish()
    elif not args.run:
        batch.checkpoint()


if __name__ == "__main__":
    main()
