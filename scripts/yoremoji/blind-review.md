# Blind review of Yoremoji

Run from the repository root. The default invocation renders every SVG into
its own anonymous card and refreshes a local CSV. It makes no model calls.

```sh
uv run scripts/yoremoji/blind_review.py /tmp/yore-reviews
```

To send up to ten unreviewed cards to Codex, with two concurrent reviews
and priority for a particular drawing, run the following command.

```sh
uv run scripts/yoremoji/blind_review.py /tmp/yore-reviews --limit 10 --jobs 2 --first 🚁
```

Each card costs one new Codex session on the signed-in account. Choose
the limit accordingly. The runner uses a fresh temporary directory for each
session, attaches one image named `sprite.png`, and rejects tool use.
The reviewer sees the same drawing against light and dark backgrounds at
16, 32 and 160 pixels. Only after it returns a guess and a critique does
the runner compare the answer with the intended emoji.

## Reading the results

- `report.csv` includes every sequence, including pending reviews. It refreshes
  after each 25 results and when the run ends. “Check identity” means the guess
  differed after removing emoji presentation selectors. Inspect the description
  and the pixels before acting. A related gesture, a missing modifier and an
  unrelated object all count as different guesses.
- `inventory.json` links the Unicode sequence and SVG digest to its key in
  `cards/` and `reviews/`. The key includes both the sequence and the SVG bytes.
  Shared national flags get separate reviews. Redrawing a sprite creates a
  new key and leaves the previous review intact.
- Each response records the reviewer ID and the raw assessment. The report
  rejects duplicate IDs. Check the silhouette and defining details when a
  reviewer recommends a change based on a mistaken identification.

## Pausing and resuming

Use a single runner per directory. Create an empty file named `pause` there
to stop after the current requests. Any reviewer error, including reaching
a usage limit, stops dispatch. Each finished review is saved immediately.
Once ready, clear the pause file if present and repeat the command. The
runner skips completed keys. Keep the directory to retain the evidence.

## Redrawing failed designs

After stopping the first runner, use the same directory to keep the reviews.
The following command continues first reviews and alternates new pixel grids
with fresh independent tests of those grids. It can consume many Codex
sessions. Use it only for an authorized ongoing run.

```sh
uv run scripts/yoremoji/iterate.py /tmp/yore-reviews --run
```

The artist gets the intended name and the earlier failed card. Each
reviewer gets just the new card. The runner rejects malformed grids,
missing skin colours, reused sessions and duplicate artwork. The history
in `rounds/` retains attempts. A retry goes to the back of the queue.
The initial inventory stays in `original.json` across restarts.

A drawing passes recognition when the guessed emoji matches the intended
sequence, ignoring U+FE0F, with medium or high confidence and no redraw
recommendation. A refinement may still be useful. `progress.json` distinguishes
recognition, retry, pending review and a separate shared flag result for
places that use the same flag. Check the design visually before accepting a
revision. Some emoji encode variants that are hard to distinguish at 16px.

The following commands copy only recognized grids into the local artwork
source and regenerate SVGs and the font. They do not upload or distribute
anything. Running the first command without either option just reports progress.

```sh
uv run scripts/yoremoji/iterate.py /tmp/yore-reviews --publish
python3 scripts/yoremoji/build.py
python3 scripts/yoremoji/build.py --check
uv run scripts/build-yoremoji-font.py
```

When a drawing is ambiguous, keep the blind description alongside the guess.
Later reviews include an identical spelling reference for every image, built
from all 1,927 base entries, the five standalone skin tones and one example
of every two-tone composition pattern. We added this after agents correctly
described new Emoji 18 artwork but could not type its code point. Sessions
with the reference record it in their result JSON. No reference is selected
using the subject of the card.

Recognized grids can supply the pose for another skin variant of the same
sequence. A two-person template needs distinct left and right colour ramps.
Each recoloured drawing still requires its own independent review.
