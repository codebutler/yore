# Clean-room reimplementation of MacinTalk 3 for Butler

**Hard requirement: a working JS/wasm MacinTalk voice engine in Butler that
speaks arbitrary text** — the Zarvox/Trinoids/Cellos/etc. voices as
first-class entries in `js/apps/butler/voices/`, same
`{ id, label, render(text) → {pcm, sampleRate} }` contract as sam/espeak.

That makes this a clean-room reimplementation of a commercial formant TTS
engine, front-end included — a research-grade project, not a weekend hack.
The format decode (old Phases 1–4) is now just the on-ramp. The real work is
recovering and re-implementing **three** subsystems:

1. **Front-end** — English text → phonemes + prosody (letter-to-sound rules,
   stress, the per-voice pitch/gimmick logic).
2. **Voice data** — the formant/phoneme/prosody tables in each voice file.
3. **Synthesis core (DSP)** — the formant synthesizer that turns phoneme +
   formant frames into PCM, plus the novelty effects (Zarvox monotone,
   Cellos/Pipe-Organ melodic tracks).

Honest scope: weeks-to-months. Keep it clean-room — recover *behavior and
format*, reimplement from a spec; never transcribe their instructions.

---

## Phase 0 — Acquire & orient (½ day)
- PlainTalk / "English Text-to-Speech" installer (Macintosh Repository) +
  System 7.5.x image for the validation oracle.
- Read Apple's *Speech Manager* chapter (Inside Macintosh: Sound): the
  app→Speech Manager→synthesizer→Sound Manager path and the public structs
  (`VoiceSpec`, `VoiceDescription`, `VoiceFileInfo`) are documented — free
  scaffolding for the outer envelope and the synth-dispatch API.
- **Target MacinTalk 3 (68k)** — the novelty voices we want. MacinTalk Pro is
  likely PowerPC (PEF/CFM); defer it.

Deliverable: architecture note + transcribed public structs.

---

## Phase 1 — Extract with resource forks intact (½ day)
Classic-Mac code/data lives in the **resource fork**; naïve copies lose it.
- Mount HFS image: `machfs` / `hfsutils`. Unpack `.sit/.cpt`: `unar`/`lsar`.
- Dump resources: `rsrcfork` (py) as workhorse, `ResForge`/`DeRez` to cross-check.
- Pull: `Extensions/MacinTalk 3` (engine), `Extensions/Voices/*` (voice data),
  `Extensions/Speech Manager` (API reference).

Deliverable: `forks/` tree of named raw resource blobs.

---

## Phase 2 — Resource census + cross-voice diff (1 day)
- Per voice: tabulate `(type, id, name, size, attrs)`. Expect the public
  descriptor envelope + custom SoftVoice resource types holding the tables.
- **Diff voices against each other** — constant-size resources = fixed
  tables; the resource that varies by exactly the gimmick (Zarvox flat pitch,
  Cellos contour) = prosody/pitch params. Hash-compare to find shared vs
  per-voice tables. Teaches a lot pre-disassembly.

Deliverable: resource census + ranked hypothesis list.

---

## Phase 3 — Disassemble the engine in Ghidra, m68k (2–4 weeks, expanded)
Now the goal is total: not just "where is the format" but "what does every
number mean and how is it turned into sound." Three sub-targets:

**3a. Container/format parser (the on-ramp).**
- Load `CODE` resources as 68k big-endian (raw import + manual `CODE 0` jump
  table fixup, or a community classic-Mac resource loader if it's reliable).
- Ghidra script to annotate A-line traps (`$Axxx`) with names (Resource Mgr
  `Get1Resource`, Memory Mgr, Sound Mgr) — these are the breadcrumbs.
- Find the `Get1Resource` keyed by the custom voice type → follow the handle
  into the byte-walking loop → recover container structs. (= old Phase 4.)

**3b. Synthesis parameter semantics (what the numbers mean).**
- Trace how decoded tables feed the synth: which fields drive formant
  frequencies/bandwidths, amplitudes, phoneme durations, the pitch track.
- Recover units/scaling (fixed-point formats, sample-rate assumptions). This
  is the difference between "we can parse it" and "we can resynthesize it."

**3c. The DSP core + front-end (the hard part).**
- Disassemble the **inner synthesis loop**: identify the synthesizer topology
  (almost certainly a Klatt-style cascade/parallel formant synth — count the
  resonators, find the glottal source, the noise source, the per-frame
  update). Reconstruct the signal flow as a block diagram + difference eqs.
- Disassemble the **front-end**: the text→phoneme path. The letter-to-sound
  rules and exception dictionary may themselves be an encoded resource — if
  so, that's a nested decode (back to Phase 2 method on those resources).
- Disassemble the **novelty/prosody layer**: how Zarvox forces monotone, how
  Cellos/Pipe-Organ overlay a musical pitch track.

Deliverable: `macintalk-voice-format.md` (byte-level structs) **+**
`macintalk-synth-spec.md` (synth topology, difference equations, parameter
units, front-end rule format, prosody/gimmick logic). This spec is the ONLY
artifact that crosses into Butler — the clean-room firewall.

---

## Phase 4 — Independent parser, validate the data layer (2–3 days)
- Write `parse_voice.py` purely from the Phase 3a/3b spec; emit JSON
  (header, phoneme set, formant tables, prosody) per voice.
- Gate: it must explain every byte across all voices and the diffs must land
  where Phase 2 predicted. Can't account for a byte → back to Ghidra.

Deliverable: `parse_voice.py` + per-voice JSON. Data layer is now owned.

---

## Phase 5 — Build the validation oracle (½ day, do this early/parallel)
Required, not optional — frame-level ground truth is how we know the resynth
is *faithful*, not just plausible.
- Boot System 7.5 + PlainTalk in Mini vMac / Basilisk II; script renders of a
  fixed corpus (phoneme-coverage sentences + the classic demo phrases) per
  voice; capture WAV.
- Build an automated comparator: spectrogram + **formant-track** diff
  (librosa/Praat), per-frame error metric. This harness drives Phase 6.

Deliverable: `oracle/<voice>/<phrase>.wav` + `compare.py` (error score).

---

## Phase 6 — Reimplement the synthesizer (REQUIRED) (4–8 weeks)
The deliverable. Build bottom-up, validating each layer against the oracle
before stacking the next.

**6a. DSP core.** Implement the formant synthesizer from the Phase 3c spec:
glottal/noise sources → resonator bank → output, frame-driven. Language
choice:
- **Recommended: C compiled to wasm via emscripten**, vendored under
  `vendor/macintalk/` per the project's no-CDN/vendoring rules (eSpeak is
  already wasm here, so the toolchain + adapter pattern exist). A tight DSP
  loop is the classic wasm case.
- Pure-JS is acceptable only if the inner loop stays real-time in-browser;
  benchmark before committing.
- **Test in isolation:** feed hand-authored formant frames, compare output
  spectra to a reference synth. Lock this before adding the front-end.

**6b. Voice-data loader.** Port `parse_voice.py` → JS; load the real voice
tables (from Phase 4) into the core. Now a given phoneme sequence renders in
each voice's timbre. Validate vs oracle on phoneme-level inputs.

**6c. Front-end.** Implement text→phoneme from the Phase 3c rule spec
(letter-to-sound + exception dict + stress). Validate phonemization against
the engine's own output (instrument the emulator or compare audio).

**6d. Prosody + novelty layer.** Pitch contours, durations, and the gimmicks
(Zarvox monotone, Cellos/Pipe-Organ melody). These are what make the voices
*recognizable* — budget real time here.

**6e. Butler integration.** New engine module(s) in
`js/apps/butler/voices/`, registered in `voices/index.js` with per-voice
configs (Zarvox/Trinoids/Cellos/…) mirroring the existing sam-*/espeak-*
preset pattern. Honor the `render(text) → {pcm, sampleRate}` contract so the
mouth-waveform + energy-LUT reveal in `tts.js` work unchanged. Lazy-loaded
thunk like every other engine.

**6f. End-to-end validation.** Full corpus through the JS/wasm engine vs the
oracle, per-voice error budget. Eyeball + spectrogram sign-off. Then the
project's CI gates (tsc / oxlint / oxfmt / bun test) + a Playwright check that
Butler actually speaks in-browser, with before/after screenshots/audio.

Deliverable: shipped MacinTalk voices in Butler, arbitrary text, offline.

---

## Toolchain
| Job | Tool |
|---|---|
| Unpack archives | `unar`/`lsar` |
| HFS mount + fork-safe copy | `machfs`, `hfsutils` |
| Resource fork dump | `rsrcfork`, `ResForge`, `DeRez` |
| Disassembly | Ghidra (M68000) + A-trap annotation script |
| Run real engine (oracle) | Mini vMac / Basilisk II (SheepShaver for Pro/PPC) |
| Data validation | `parse_voice.py` |
| Audio validation | librosa / Praat formant-track diff |
| Synth core | C → wasm (emscripten), vendored under `vendor/macintalk/` |

## Effort & sequencing
- Critical path: 3c (DSP + front-end RE) → 6a → 6c. Everything else feeds it.
- Realistic total: **~2–3 months** of focused work; 3c and 6c are the risk
  sinks. Run Phase 5 (oracle) early so 6 is testable from day one.
- Order: 0→1→2 (fast on-ramp); start 5 in parallel; 3 is the long pole; 4
  gates the data layer; 6 builds on all of it.

## Risks (with Phase 6 mandatory)
- **Front-end is a second engine.** Letter-to-sound rules + exception dict may
  be encoded resources needing their own decode; English TTS rules are
  fiddly. This is co-equal with the DSP in effort, easy to under-budget.
- **DSP fidelity.** Matching a Klatt-style synth frame-for-frame (fixed-point
  quirks, exact resonator coefficients, source model) is exacting; "close"
  sounds wrong on these distinctive voices. The oracle comparator is what
  keeps it honest.
- **PPC detour.** If a target voice is Pro-only (PPC), add a CFM/PEF Ghidra
  track. Stick to 68k MacinTalk 3 voices to avoid it.
- **Real-time budget.** Must synthesize fast enough in-browser for a chat
  companion; favor wasm, benchmark 6a early.
- **Clean-room discipline.** Spec docs are the only bridge; keep Ghidra
  project and Butler code separated, no copied code paths.

## Fallbacks if a sub-phase stalls (so the requirement still degrades gracefully)
- DSP RE blocked → drive a generic open Klatt synth (e.g. a klatt/eSpeak
  formant core) with the *real extracted voice tables* — not bit-exact, but
  arbitrary-text and recognizably the voice.
- Front-end blocked → reuse eSpeak's phonemizer to feed our voice tables;
  swap in the native rules later.
Both keep "arbitrary text in MacinTalk voices" alive while fidelity improves.
