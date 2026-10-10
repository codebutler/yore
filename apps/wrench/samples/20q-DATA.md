# 20Q catalogue

The source is [AllenAI's Twenty Questions v1.0 data](https://github.com/allenai/twentyquestions),
from its [published archive](https://storage.googleapis.com/ai2-mosaic-public/projects/twentyquestions/v1.0/data/v1.0.twentyquestions.tar.gz).
The archive's SHA-256 is
`5e670110357f45064b82183896385bba0c9cddae3c404125387d864ad5dcb78f`.
The source repository carries the Apache 2.0 license; its text is included in
[`20q-LICENSE.txt`](./20q-LICENSE.txt). The archive README
describes the question, subject, and answer fields and explains that some
answers were collected separately from games.

Run `python3 scripts/build-wrench-20q-catalog.py <archive>` to rebuild the
embedded resources. `20q-catalog.json` retains all 8,806 distinct subjects, all 24,924
distinct source questions, and all 78,890 subject/question/majority-answer
rows. It omits the crowd quality metadata, which the interactive index uses
while building. `20q-play.json` includes every subject and 160 questions with
enough high-quality answers to be useful during play. Unknown answers remain
unknown; the game does not pretend the source has a full yes/no matrix. Both
resources are inside `20q.wrench`, so a saved or moved project keeps them.
