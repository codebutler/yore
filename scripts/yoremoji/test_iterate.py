"""Offline tests for redrawing and independently retesting blind misses."""

import hashlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import iterate
from blind_review import ART, card
from revisions import revisions
from scenes import scenes
from test_blind_review import answer


class Retest(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.dest = Path(work.name)
        (self.dest / "reviews").mkdir()
        (self.dest / "cards").mkdir()
        svg = (ART / "bridge_at_night.svg").read_bytes()
        key = iterate.sprite_key("🚁", svg)
        self.item = {
            "emoji": "🚁",
            "key": key,
            "file": "test.svg",
            "label": "helicopter",
            "group": "travel",
            "sha256": hashlib.sha256(svg).hexdigest(),
        }
        (self.dest / "test.svg").write_bytes(svg)
        (self.dest / "cards" / (key + ".png")).write_bytes(card(svg))
        self.source = self.dest / "revisions.txt"
        for key, value in [("SOURCE", self.source), ("ART", self.dest)]:
            stub = patch.object(iterate, key, value)
            stub.start()
            self.addCleanup(stub.stop)

    def batch(self):
        return iterate.Round(self.dest, [self.item])

    def test_wrong_guess_is_revised_before_retest(self):
        wrong = answer("reader-one")
        wrong["review"]["guess"] = "🛸"
        draft = {"agent": "artist", "review": {"rows": scenes["🚁"]}}
        with patch.object(
            iterate, "evaluate", side_effect=[wrong, draft, answer("reader-two")]
        ) as ask:
            self.batch().run()
            read, draw, retest = ask.call_args_list
            self.assertEqual(len(read.args), 1)
            self.assertIn("🚁", draw.args[1])
            self.assertEqual(len(retest.args), 1)
            self.assertNotEqual(read.args[0], retest.args[0])
            batch = self.batch()
            self.assertEqual(batch.states["🚁"], "recognized")
            batch.run()
            self.assertEqual(ask.call_count, 3)
            batch.publish()
            self.assertEqual(revisions(self.source), {"🚁": scenes["🚁"]})

    def test_pause_after_render_preserves_unreviewed_candidate(self):
        wrong = answer("reader")
        wrong["review"]["guess"] = "?"
        draft = {"agent": "artist", "review": {"rows": scenes["🚁"]}}
        with (
            patch.object(
                iterate,
                "evaluate",
                side_effect=[wrong, draft, RuntimeError("usage limit")],
            ),
            self.assertRaisesRegex(RuntimeError, "usage limit"),
        ):
            self.batch().run()
        batch = self.batch()
        batch.publish()
        self.assertFalse(self.source.exists())
        with patch.object(iterate, "evaluate", return_value=answer("other")) as ask:
            batch.run()
            self.assertEqual(ask.call_count, 1)
            self.assertEqual(len(ask.call_args.args), 1)

    def test_invalid_and_repeated_grids_are_never_retested(self):
        wrong = answer("reader")
        wrong["review"]["guess"] = "?"
        batch = self.batch()
        with patch.object(
            iterate,
            "evaluate",
            side_effect=[
                wrong,
                {"agent": "bad", "review": {"rows": ["."]}},
                {"agent": "copy", "review": {"rows": scenes["🌉"]}},
            ],
        ) as ask:
            for _ in range(3):
                batch.step(batch.next_item(False))
            self.assertEqual([len(call.args) for call in ask.call_args_list], [1, 3, 3])
            self.assertEqual(batch.states["🚁"], "retry")

    def test_tone_template_preserves_shape_and_does_not_share_identity(self):
        rows = ["..YoyY........"] * 14
        light = iterate.recolor("👋🏻", rows)
        dark = iterate.recolor("👋🏿", rows)
        self.assertEqual(light, dark)
        self.assertNotEqual(iterate.render("👋🏻", light), iterate.render("👋🏿", dark))
        self.assertIsNone(iterate.recolor("👋", rows))
        self.assertIsNone(iterate.recolor("🫱🏿‍🫲🏻", rows))
        pair = ["..222...555..."] * 14
        self.assertEqual(iterate.recolor("🫱🏿‍🫲🏻", pair), pair)
        self.assertNotEqual(
            iterate.render("🫱🏿‍🫲🏻", pair), iterate.render("🫱🏻‍🫲🏿", pair)
        )
        self.assertIsNone(iterate.recolor("👱🏻", rows))
        self.assertEqual(iterate.base("✌🏻"), iterate.base("✌️"))

    def test_spaces_are_not_filled_in_as_pixels(self):
        self.assertEqual(iterate.clean(["....... ......."]), [".............."])
        with self.assertRaises(ValueError):
            iterate.render("🚁", iterate.clean(["....... ......"] * 14))

    def test_no_relaxation_for_tone_confidence_or_redraw(self):
        result = answer("reader")["review"]
        for guess in ["👋", "👋🏿"]:
            self.assertEqual(
                iterate.outcome("👋🏻", {**result, "guess": guess}), "retry"
            )
        self.assertEqual(
            iterate.outcome("🚁", {**result, "confidence": "low"}), "retry"
        )
        self.assertEqual(iterate.outcome("🚁", {**result, "craft": "redraw"}), "retry")
        self.assertEqual(
            iterate.outcome("🇺🇲", {**result, "guess": "🇺🇸"}), "shared flag"
        )
        self.assertEqual(iterate.outcome("☃️", {**result, "guess": "☃"}), "recognized")


if __name__ == "__main__":
    unittest.main()
