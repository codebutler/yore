# MacinTalk voices for Butler — research

Goal: bring the **real** classic-Mac MacinTalk 3 novelty voices (Zarvox,
Trinoids, Cellos, …) into Butler as arbitrary-text voice engines.

## 👉 New here? Read `HANDOFF.md` first.
It is the complete cold-start: goal, the locked decision, current state, the
exact next action, environment notes, and verified tool inventory.

## Decision (locked)
**Path A — emulate the original MacinTalk 68k binary** under Musashi-in-wasm,
trapping the Mac Toolbox calls, capturing PCM. Only path that yields the *real*
voices (bit-exact). Precedent: AmigaNarrator does this for the sibling engine.

## Blocker — CLEARED (2026-06-27)
The real binaries arrived (user-supplied): all 27 voices + the **MacinTalk 2 &
MacinTalk 3 engines** (confirmed 68k components). Path A is **proven** — a
from-scratch Musashi harness runs the real MacinTalk 3 engine through `Version`
+ most of `Open` (loads synthesis tables, creates a Sound Manager channel with
the audio callback, schedules Time Manager tasks). Active work: finishing `Open`,
then the Time-Manager pump + PCM capture → `Speak` → WAV → wasm/Butler.
See **`05-emulation-harness.md`** and **`emulator/`**.

## Files
- `HANDOFF.md` — master cold-start doc (read first).
- `05-emulation-harness.md` — **the live RE record**: corpus, component dispatch
  map, Toolbox surface, the Sound+Time Manager PCM seam, current frontier.
- `emulator/` — the Musashi harness (`harness.c`), resource tooling, build README.
- `00-plan.md` — full phased plan; Path B (Klatt resynth) fallback detail.
- `01-prior-art-and-tools.md` — prior-art + tooling survey (AmigaNarrator,
  Musashi, klatt-syn, resource_dasm, rsrcfork, …).
- `02-pathA-harness-port.md` — concrete Amiga→Mac harness port guide, from
  AmigaNarrator's source.
- `03-acquisition-and-transfer.md` — how to obtain + transfer the files
  (fork-preservation is the trap). The blocker's instructions.
- `04-decision-log.md` — full narrative: gist origin, en_US voice list, every
  option + verdict, the homage detour, dead-ends.
- `census.py` — resource census/diff (verified). `pip install rsrcfork`.
- `klatt-spike.mjs` / `klatt-frontend-spike.mjs` — Path B substrate spikes
  (klatt-syn renders audio; text→phoneme→frame skeleton works).

## Verified in-sandbox (see HANDOFF §6–7)
pip / npm / GitHub-raw / Playwright / dev-server work; arbitrary downloads and
git clone are blocked. `rsrcfork`, `macresources`, `capstone` (M68K disasm +
A-trap detection), `klatt-syn` all installed & confirmed working. klatt-syn
renders at ~420× realtime; capstone flags A-traps; meSpeak can't expose
phonemes (front-end dead-end documented).

## Status
Path A locked; harness not started (blocked on files). eSpeak homage presets
were built then reverted (Butler is at baseline). Next: acquire files → run
HANDOFF §4.
