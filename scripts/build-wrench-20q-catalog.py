#!/usr/bin/env python3
"""Build Wrench's offline 20Q resources from AllenAI's v1.0 archive.

Usage: python3 scripts/build-wrench-20q-catalog.py /path/to/v1.0.twentyquestions.tar.gz
The archive is available from the source URL in the 20q-DATA.md project resource.
"""

import collections
import base64
import hashlib
import json
import re
import sys
import tarfile
from pathlib import Path

SOURCE_HASH = "5e670110357f45064b82183896385bba0c9cddae3c404125387d864ad5dcb78f"
OUTPUT = Path(__file__).resolve().parents[1] / "apps/wrench/samples"

ALIASES = {
    "is it living": "is it alive",
    "is it a living thing": "is it alive",
    "is it manmade": "is it man made",
    "is it human": "is it a person",
    "is it a human": "is it a person",
    "is it a job": "is it a profession",
    "is it an occupation": "is it a profession",
    "can you eat it": "is it edible",
    "is it a food": "is it edible",
    "can i touch it": "can you touch it",
    "is it tangible": "can you touch it",
    "is it a physical object": "can you touch it",
    "does it fly": "can it fly",
    "is it metal": "is it made of metal",
}


def canonical(question: str) -> str:
    words = re.sub(r"[^a-z0-9 ]", "", question.lower())
    words = re.sub(r"\s+", " ", words).strip()
    return ALIASES.get(words, words)


def encode(data: dict) -> str:
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n"
    return base64.b64encode(text.encode()).decode()


def main(archive_path: str) -> None:
    archive = Path(archive_path)
    actual_hash = hashlib.sha256(archive.read_bytes()).hexdigest()
    if actual_hash != SOURCE_HASH:
        raise SystemExit(f"Unexpected archive hash: {actual_hash}")
    with tarfile.open(archive, "r:gz") as package:
        source = package.extractfile("twentyquestions/twentyquestions-all.jsonl")
        assert source is not None
        rows = [json.loads(line) for line in source]

    subjects = sorted({row["subject"] for row in rows})
    questions = sorted({row["question"] for row in rows})
    subject_id = {word: i for i, word in enumerate(subjects)}
    question_id = {word: i for i, word in enumerate(questions)}
    # The complete catalogue retains every source subject and every source
    # question/answer pair. 1=yes, -1=no, 0=no majority assessment.
    evidence = [
        [subject_id[row["subject"]], question_id[row["question"]],
         0 if row["majority"] is None else (1 if row["majority"] else -1)]
        for row in rows
    ]
    catalogue = encode({
        "subjects": subjects,
        "questions": questions,
        "evidence": evidence,
    })

    # Repeated, high-quality question/subject judgements make a much smaller
    # index for the interactive game. The complete catalogue above remains
    # beside the Wrench project for inspection and further experiments.
    counts = collections.Counter(row["subject"] for row in rows)
    votes = collections.defaultdict(lambda: collections.Counter())
    for row in rows:
        if not row["high_quality"] or row["is_bad"] or row["majority"] is None:
            continue
        key = canonical(row["question"])
        if len(key) < 6:
            continue
        votes[(key, row["subject"])][bool(row["majority"])] += 1

    by_question = collections.defaultdict(lambda: [[], []])
    for (key, subject), tally in votes.items():
        if tally[True] == tally[False]:
            continue
        by_question[key][0 if tally[True] > tally[False] else 1].append(subject_id[subject])
    useful = [
        (key, sorted(yes), sorted(no))
        for key, (yes, no) in by_question.items()
        if len(yes) >= 10 and len(no) >= 10 and len(yes) + len(no) >= 40
    ]
    useful.sort(key=lambda item: (-(len(item[1]) + len(item[2])), item[0]))
    useful = useful[:160]
    playing = encode({
        "subjects": [[word, counts[word]] for word in subjects],
        "questions": [[key[0].upper() + key[1:] + "?", yes, no] for key, yes, no in useful],
    })
    project = OUTPUT / "20q.wrench"
    current = project.read_text()
    body = current.split("resources:\n", 1)[0]
    documents = []
    for name in ("20q-DATA.md", "20q-LICENSE.txt"):
        match = re.search(rf'^  - name: "{re.escape(name)}"\n    base64: ([A-Za-z0-9+/=]+)$',
                          current, re.MULTILINE)
        if match is None:
            raise SystemExit(f"Missing {name} resource in {project}")
        documents.append(f'  - name: "{name}"\n    base64: {match.group(1)}\n')
    project.write_text(body + "resources:\n"
                       + '  - name: "20q-catalog.json"\n'
                       + f"    base64: {catalogue}\n"
                       + '  - name: "20q-play.json"\n'
                       + f"    base64: {playing}\n"
                       + "".join(documents))
    print(f"{len(rows)} source rows; {len(subjects)} subjects; {len(questions)} questions; "
          f"{len(useful)} playable questions")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(sys.argv[1])
