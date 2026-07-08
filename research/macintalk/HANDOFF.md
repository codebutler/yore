# HANDOFF — MacinTalk voices for Butler

Read this first. It is the complete cold-start context for continuing the
"real MacinTalk voices in Butler" work. Everything an agent needs is in this
dir; this file is the index + current state + the immediate next action.

---

## 1. The goal (what Eric actually wants)

Bring the **real** classic-Mac **MacinTalk 3 novelty voices** (Zarvox,
Trinoids, Cellos, Bad News, Pipe Organ, Whisper, …) into **Butler** (pc's AI
chat companion, `js/apps/butler/`) as selectable, **arbitrary-text** voice
engines — the genuine article, not imitations.

Origin: the conversation started from a gist of the macOS `say` en_US voices
+ their demo phrases (reproduced in `04-decision-log.md`), as an easter-egg
idea, and escalated to "pull in the original voices for real."

**Hard requirement set by Eric:** the *real* voices, arbitrary text, in
Butler. Not recorded samples, not eSpeak imitations (both were considered and
explicitly rejected — see the decision log).

## 2. The decision (locked)

**Path A — emulate the original MacinTalk 68k binary** under the **Musashi**
CPU emulator compiled to **WebAssembly**, trapping the handful of Mac Toolbox
calls it makes, and capturing the PCM it generates.

Why Path A and not the alternatives:
- It produces the **actual voices, bit-exact** — no DSP to reverse-engineer.
- **Precedent exists:** `nicodex/AmigaNarrator` already does exactly this for
  the Amiga `narrator.device`, which is the **same SoftVoice formant-synth
  engine lineage** as MacinTalk (both by Mark Barton / Joseph Katz / SoftVoice).
- **Path B (clean-room Klatt resynthesis)** was the original plan but is a
  months-long research project AND only yields an *approximation*. Kept as a
  documented fallback in `00-plan.md`; the verified klatt-syn spikes
  (`klatt-spike.mjs`, `klatt-frontend-spike.mjs`) belong to it.
- **Recorded samples** (capture `say -v Zarvox`) = most defensible legally but
  fixed-phrase only → rejected (Butler speaks arbitrary LLM replies).
- **eSpeak imitation presets** were built, verified, and **deleted** at Eric's
  request (commits 5b916de → fcfb505). Do not re-add them.

## 3. The ONE thing blocking all progress

We need the **real MacinTalk binary + voice files**, with **resource forks
intact**. The sandbox cannot download them (see env constraints). This is a
hand-off to a human/agent who can supply them. Minimal set:
- `MacinTalk 3` (the engine extension)  — `System Folder/Extensions/`
- `Zarvox` (one voice, our end-to-end target) — `Extensions/Voices/`
- optional: `Speech Manager` (maps the synthesizer dispatch)

See `03-acquisition-and-transfer.md` for exactly how to obtain them and how to
transfer them WITHOUT destroying the resource fork (the #1 trap).

## 4. The moment the files arrive — do this (all runnable in-sandbox)

No Ghidra or emulator needed for the first pass; the tools below are verified
working in this environment (see §6).

1. **Census:** `python3 census.py "MacinTalk 3" Zarvox` → resource map +
   `census.json`. Diff the engine vs the voice; diff multiple voices later.
2. **A-trap sweep (capstone):** disassemble the engine's `CODE` resources and
   list every `0xAxxx` line-1010 trap → this IS the exact set of Toolbox calls
   to implement in the harness. (capstone M68K verified; it renders A-traps as
   `dc.w $aXXX`.) Write this as `atrap-sweep.py` building on `census.py`.
3. **Find the seams:** locate the `Get1Resource`/`GetResource` call that loads
   the voice data (where we feed Zarvox vs Trinoids) and the routine that
   emits samples (where we tap PCM out). These are the two hooks the harness
   needs.
4. **Build the harness** (the real work) — see `02-pathA-harness-port.md`:
   Musashi + a Mac `CODE`/A5-world loader + an A-line-trap dispatcher + the
   Toolbox subset from step 2. Reference AmigaNarrator's structure.
5. **Validate** against a ground-truth oracle: run real MacinTalk in Basilisk
   II, capture Zarvox saying a corpus, compare (the harness must match).
6. **Integrate** into Butler: new engine module in `js/apps/butler/voices/`,
   registered in `voices/index.js`, honoring the engine contract (§7).
   Compile Musashi+shims to wasm, vendor under `vendor/` per pc's no-CDN rules.

## 5. Repo / project specifics the next agent needs

- **Branch:** `claude/relaxed-keller-11wgbv` (this work). pc develops on
  feature branches; see CLAUDE.md.
- **pc is a no-build vanilla-ESM static SPA.** No bundler at runtime; deps are
  **vendored** under `vendor/<name>/` (ES modules bun-bundled to
  `vendor/<name>/<name>.mjs`; UMD via `<script>`). **No CDN imports ever** —
  the page runs under COOP/COEP cross-origin isolation. Musashi-wasm must be
  vendored locally. See CLAUDE.md "Vendored third-party code".
- **CI gates (all must pass on PR):** `bun run format:check`, `bun run lint`
  (oxlint, zero warnings), `bun run typecheck` (tsc on checked-JS), `bun test`.
  Run all four before pushing.
- **Butler voice engine plumbing:**
  - Registry: `js/apps/butler/voices/index.js` — `VOICE_ENGINES` array of
    `{ id, label, load: () => import(...), config? }`. The Settings picker is
    populated straight from this array.
  - Audio host: `js/apps/butler/tts.js` (`createButlerVoice`) — owns the Web
    Audio graph + mouth-waveform; calls `engine.render(text)`.
  - Each engine module default-exports `{ id, label, configure?(cfg),
    load?(), render(text) → { pcm, sampleRate, lowpass? } | null }`. `render`
    is async; `pcm` is a `Float32Array`. See `voices/sam.js`, `voices/espeak.js`.
- **No cross-app imports**; shared services get hoisted. A heavy engine like
  this is fine as an opt-in voice (lazy-loaded only when picked).
- **Licensing:** MacinTalk is Apple/SoftVoice proprietary (abandonware-era).
  Eric is OK using it, but keep the original binaries OUT of any public/shipped
  artifact — research branch / user-supplied only. AmigaNarrator's model
  (don't bundle the device; user provides it) is the precedent.

## 6. Environment constraints & verified tool inventory (this sandbox)

Discovered by probing; a future agent in the same sandbox can rely on these:
- **Works:** `pip3` (PyPI), `bun add` (npm), **GitHub *raw* fetches**
  (`raw.githubusercontent.com` → 200), `python3` 3.11, `bun` 1.3, `node` 22,
  Playwright + Chromium (`--no-sandbox`), `python3 dev-server.py <port>`.
- **Blocked:** `git clone` of arbitrary repos (proxy 403), `api.github.com`,
  large/abandonware downloads (macintoshrepository, archive.org binaries —
  403/503). So the engine files cannot be self-served here.
- **Installed & verified for this work:**
  - `rsrcfork` (pip) — resource-fork reader. ✔ parses a real fork.
  - `macresources` (pip) — build/parse forks (used to make a test fork).
  - `capstone` 5.0.9 (pip) — **M68K disassembly works**, flags A-traps. ✔
  - `klatt-syn` (npm) — Klatt formant synth, TS/JS, MIT. ✔ renders audio.
  - Playwright — used to verify Butler in-browser. ✔
- **GitHub MCP** is scoped to `codebutler/pc` only.

## 7. What's been verified (so you trust the spikes)

- **klatt-syn renders audio at ~420× realtime** in plain JS; returns
  `Float64Array` (coerce to Float32 for Butler). `klatt-spike.mjs`.
- **Full text→phoneme→Klatt-frame path works** as a skeleton: "the macintosh
  computer" → 1.6 s of speech via a hand-built phoneme table + toy lexicon.
  `klatt-frontend-spike.mjs`. (This is Path B substrate; needs a real
  phonemizer for arbitrary text.)
- **meSpeak (Butler's eSpeak) runs under node in raw mode**; its `speak()` does
  NOT expose eSpeak's phoneme trace (`option_phonemes` exists in the core but
  isn't wired through) — so "tap eSpeak for phonemes to feed Klatt" is not a
  cheap path. Documented so nobody re-investigates it.
- **capstone disassembles M68K + flags A-traps** here (`dc.w $a9c8`).
- The deleted eSpeak homage presets did render fine in-browser (all 5, distinct
  PCM, zero console errors) — removed only because Eric wants the real voices.

## 8. Files in this dir

- `HANDOFF.md` — you are here.
- `README.md` — short index.
- `00-plan.md` — full phased plan (extract→disassemble→spec→resynth); Path B
  detail + the original 6-phase structure.
- `01-prior-art-and-tools.md` — prior-art survey + tool library. The
  AmigaNarrator / Musashi / klatt-syn / resource_dasm findings.
- `02-pathA-harness-port.md` — concrete Amiga→Mac harness port guide, read off
  AmigaNarrator's actual source (trap dispatch, CODE/A5 loader, Toolbox subset).
- `03-acquisition-and-transfer.md` — how to obtain MacinTalk files and transfer
  them with resource forks intact. **The current blocker's instructions.**
- `04-decision-log.md` — full narrative: the gist origin, the en_US voice list,
  every option considered and why accepted/rejected, the homage detour.
- `census.py` — resource census/diff tool (verified). `pip install rsrcfork`.
- `klatt-spike.mjs`, `klatt-frontend-spike.mjs` — Path B substrate spikes.

## 9. Immediate next action for the receiving agent

If you have the files → run §4. If you don't → the task is to **obtain
`MacinTalk 3` + `Zarvox` with forks intact** (`03-acquisition-and-transfer.md`)
and get them into a sandbox; nothing downstream can start without them.
