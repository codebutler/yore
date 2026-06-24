# MacinTalk voices for Butler — research

Investigation into bringing the classic Mac MacinTalk 3 novelty voices
(Zarvox, Trinoids, Cellos, …) into Butler as real, arbitrary-text voice
engines. This dir is the paper trail + verified spikes; no app code yet.

## The two paths (see 00-plan.md)
- **Path A — emulate the original 68k binary** under Musashi-in-wasm, trapping
  the Mac Toolbox calls (à la AmigaNarrator for the sibling engine). Bit-exact,
  no DSP reverse-engineering. Lower risk. See `02-pathA-harness-port.md`.
- **Path B — clean-room Klatt** reimplementation: decode the voice tables
  (Ghidra) and drive an open formant synth (klatt-syn). Ships only our code;
  more work (DSP + English front-end).

They compose: Path A is also the perfect oracle for validating Path B.

## Files
- `00-plan.md` — full phased plan (extract → disassemble → spec → resynth).
- `01-prior-art-and-tools.md` — prior art + tooling survey. Key find:
  **AmigaNarrator** already did Path A for `narrator.device` (same SoftVoice
  formant engine lineage as MacinTalk).
- `02-pathA-harness-port.md` — concrete Amiga→Mac port guide, read off
  AmigaNarrator's actual source (trap dispatch, loader, Toolbox subset).
- `census.py` — rsrcfork resource census/diff tool. Run on extracted
  `MacinTalk 3` + `Voices/*`; diff outputs to find the format. **Verified**
  against a synthesized resource fork. Usage: `python3 census.py FILE…`
  (`pip install rsrcfork` first).
- `klatt-spike.mjs` — proves klatt-syn renders formant audio in plain JS at
  ~420× realtime, output maps to Butler's `render()→{pcm,sampleRate}`.
- `klatt-frontend-spike.mjs` — text→phoneme→Klatt-frame end-to-end toy
  (hand-built phoneme table + tiny lexicon). Proves the front-end seam; NOT a
  real voice. Setup: `bun add klatt-syn` in this dir, then
  `node klatt-frontend-spike.mjs "the macintosh" out.wav`.

## Status / what's verified here vs. off-box
Verified in this environment: klatt-syn renders audio (fast); the full
text→audio seam works as a skeleton; census.py parses real resource forks.

Off-box (needs Ghidra + a classic-Mac emulator + the PlainTalk installer,
which the sandbox can't fetch): obtaining the real MacinTalk 3 + voice files,
disassembly, and the ground-truth audio oracle.

## Next steps
1. On a real machine: grab the PlainTalk installer, extract `MacinTalk 3` +
   `Voices/*` (fork-safe), run `census.py`, commit the JSON here → makes the
   cross-voice diff real.
2. Disassemble the engine; enumerate its A-traps → the exact Toolbox subset
   for the Path A harness.
3. Build the klatt-syn front-end up from the spike (eSpeak phonemizer → Klatt
   frames) as the guaranteed-shippable arbitrary-text fallback.

## License caveat (the real open question)
Path A ships the original MacinTalk binary; Path B ships its voice data.
Both abandonware-era, neither cleanly ours. The recorded-sample easter egg
(capture `say -v Zarvox` clips) remains the most defensible option if shipping
the genuine article matters more than arbitrary text.
