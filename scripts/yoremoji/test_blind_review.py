"""Offline checks for the one-image review workflow."""

import csv
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import blind_review as review


def answer(agent):
    return {
        "agent": agent,
        "review": {
            "guess": "🚁",
            "seen": "helicopter",
            "confidence": "high",
            "craft": "keep",
            "critique": "clear rotor",
        },
    }


class BlindReviewTest(unittest.TestCase):
    def setUp(self):
        review.reference.cache_clear()
        self.addCleanup(review.reference.cache_clear)
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.dest = Path(work.name)
        self.svg = (review.ART / "helicopter.svg").read_bytes()
        (self.dest / "one.svg").write_bytes(self.svg)
        (self.dest / "two.svg").write_bytes(self.svg)
        entries = [
            ("🚁", "helicopter", "travel", "one.svg"),
            ("🌉", "bridge", "travel", "two.svg"),
        ]
        for name, value in [("ART", self.dest), ("inventory", lambda: iter(entries))]:
            stub = patch.object(review, name, value)
            stub.start()
            self.addCleanup(stub.stop)
        self.rows = review.prepare(self.dest)

    def test_same_image_separate_sessions_and_resume_after_edit(self):
        with patch.object(
            review, "evaluate", side_effect=[answer("a"), answer("b"), answer("c")]
        ) as ask:
            review.run(self.dest, self.rows, 2, 1, [])
            self.assertEqual(ask.call_count, 2)
            self.assertEqual(ask.call_args_list[0].args, ask.call_args_list[1].args)
            with (self.dest / "report.csv").open() as csv_file:
                self.assertEqual(
                    [r["status"] for r in csv.DictReader(csv_file)],
                    ["keep", "check identity"],
                )
            review.run(self.dest, self.rows, 2, 1, [])
            self.assertEqual(ask.call_count, 2)
            (self.dest / "one.svg").write_bytes(self.svg + b"\n")
            review.run(self.dest, review.prepare(self.dest), 2, 1, [])
            self.assertEqual(ask.call_count, 3)
            self.assertEqual(len(list((self.dest / "reviews").glob("*.json"))), 3)

    def test_limit_stops_queue(self):
        with patch.object(
            review, "evaluate", side_effect=RuntimeError("usage limit")
        ) as ask:
            with self.assertRaisesRegex(SystemExit, "usage limit"):
                review.run(self.dest, self.rows, 2, 1, [])
            self.assertEqual(ask.call_count, 1)
            self.assertEqual(list((self.dest / "reviews").iterdir()), [])

    def test_duplicate_reviewer_rejected(self):
        for item in self.rows:
            review.save(self.dest / "reviews" / (item["key"] + ".json"), answer("same"))
        with self.assertRaisesRegex(ValueError, "reused"):
            review.report(self.dest, self.rows)

    def test_blind_session(self):
        self.assertIn("🚁 helicopter", review.reference())
        self.assertIn("🌉 bridge", review.reference())

        def execute(command, cwd, **options):
            self.assertIn("--ephemeral", command)
            self.assertEqual(command[command.index("--sandbox") + 1], "read-only")
            self.assertEqual(
                {p.name for p in cwd.iterdir()}, {"sprite.png", "schema.json"}
            )
            self.assertEqual(command[-1], review.PROMPT + "\n\n" + review.reference())
            self.assertNotIn("helicopter", str(command[:-1]))
            self.assertNotIn("🚁", str(command[:-1]))
            result = answer("new")
            events = [
                {"type": "thread.started", "thread_id": result["agent"]},
                {
                    "type": "item.completed",
                    "item": {
                        "type": "agent_message",
                        "text": json.dumps(result["review"]),
                    },
                },
                {"type": "turn.completed", "usage": {}},
            ]
            return review.subprocess.CompletedProcess(
                command, 0, stdout="\n".join(map(json.dumps, events))
            )

        with patch.object(review.subprocess, "run", side_effect=execute):
            self.assertEqual(review.evaluate(review.card(self.svg))["agent"], "new")


if __name__ == "__main__":
    unittest.main()
