# MacinTalk RE — prior art & tooling survey

Research sweep for the "live MacinTalk voices in Butler" project. Headline:
**this is far more tractable than feared** — there's a near-exact precedent
(AmigaNarrator) and the engine is a known *formant* synth, so two credible
paths to Phase 6 exist. Details below.

---

## The single most important finding: AmigaNarrator

**nicodex/AmigaNarrator** (GPLv3, ~96% C) runs the **original Amiga
`narrator.device` + `translator.library` 68k binaries** under the **Musashi
680x0 CPU emulator**, trapping `exec.library` calls and faking just enough OS
to make them run. Pipeline: English text → phonemes (translator.library) →
PCM (narrator.device), output **signed 8-bit mono @ 22200 Hz**.

Why this is huge for us:
- **`narrator.device` is the same SoftVoice formant engine lineage as
  MacinTalk** (both Mark Barton / Joseph Katz / SoftVoice; narrator ≈ the
  original MacinTalk). Someone has already done our exact task for the sibling
  product.
- It proves the **"emulate the original m68k binary" path** works end-to-end
  and produces bit-exact audio — no need to understand the DSP at all.
- **Musashi is C and compiles to wasm** trivially (emulators-to-wasm is a
  well-trodden path; see 8bitworkshop). So the same trick — run MacinTalk 3's
  extracted `CODE` resources under Musashi-in-wasm, trap the Mac Toolbox calls
  it needs — is a realistic route to a browser engine.

This reframes the plan: **Phase 6 has two viable strategies, and emulation is
the lower-risk one.**

### Path A — Emulate the original binary (recommended primary)
Run MacinTalk 3's 68k code under Musashi/wasm, trap its Toolbox/Sound Manager
calls, capture the PCM it generates. Pros: bit-exact, no DSP RE, AmigaNarrator
is a working template. Cons: must implement the Mac OS call shims MacinTalk
uses (fewer than a full OS — narrator only needed exec.library); ships the
original copyrighted binary (abandonware, but a real distribution question).

### Path B — Clean-room Klatt reimplementation (fallback / fidelity)
Decode the voice tables (Ghidra) and drive an open formant synth. Pros: ships
only our code + extracted data; fully understood. Cons: weeks of DSP +
front-end RE; "close" is hard on these distinctive voices. This is the
original Phase 6 — keep as fallback and for understanding.

The two compose: use Path A to get voices shipping AND as the perfect oracle
for validating a Path B reimplementation later.

---

## Confirmed: it's a FORMANT synthesizer (not diphone)
Multiple sources agree the SoftVoice/MacinTalk/narrator family is **formant
synthesis** — "translator library converts text → phonetic codes; narrator
device implements a formant model." (Pre-V37 Amiga narrator = 3 formants;
V37 = 5.) Important nuance:
- The **MacinTalk 3 novelty voices we want (Zarvox/Trinoids/Cellos/Pipe
  Organ/Whisper)** are **formant** — reproducible by a Klatt-class synth, and
  the singing voices imply a flexible pitch/formant driver.
- Apple's *later* PlainTalk "diphone" voices (the more natural Victoria/Bruce
  etc.) are **concatenative** — different, larger, not our target.

So a **Klatt formant core is the correct substrate for Path B**, and the
formant nature is why Path A's audio will be small/simple to capture.

---

## Commercial proof it can be done: Plogue chipspeech "CiderTalk'84"
Plogue licensed the **SoftVoice engine (Copyright 1984–2015)** and recreated
MacinTalk 1.0 as the *CiderTalk'84* voice, built by **Hubert Lamontagne**
(phonetics + DSP). Confirms the engine is reproducible by someone who
understands formant synthesis — but it's proprietary/licensed, so it's a
feasibility proof, not a code source.

---

## Tooling library (by phase)

### Extraction — get files off the disk with forks intact
- **python-rsrcfork** (dgelessus) — pure-Python resource-fork reader; the
  workhorse for enumerating/dumping resources. PyPI: `rsrcfork`.
- **macresources** (elliotnunn) — `SimpleRez`/`SimpleDeRez`, Rez↔raw fork
  conversion; pairs with…
- **machfs** (elliotnunn) — mount/read HFS disk images in pure Python (copy
  files out programmatically). `hfsutils` (`hmount`/`hcopy`) is the C classic.
- **rsrcdump** (jorio) and **ResForge** (andrews05, macOS GUI) — cross-check
  the dumps.
- **unar/lsar** (The Unarchiver) — unpack `.sit`/`.cpt`/`.img`, preserves forks.

### Disassembly — read the 68k engine
- **resource_dasm** (fuzziqersoftware) — *the* classic-Mac RE toolkit.
  Disassembles 68k `CODE` resources, **parses the `CODE 0` jump table to find
  exported functions**, decodes 100+ resource types, and has MACE3/6 / IMA4 /
  µ-law audio decoders. No speech-specific tool, but the best starting point
  for both resource census *and* code disassembly — may obviate hand-loading
  into Ghidra for first passes.
- **classic-mac-utils** (Hopper262, Perl) — extract `CODE` resources to raw
  binaries for Ghidra import.
- **Ghidra** (M68000 processor) — deep analysis. Practical notes from 68kMLA:
  load CODE resources as raw 68k, fix the jump table by hand, **annotate
  A-line traps** (`$Axxx` = Toolbox calls) — those are the breadcrumbs to the
  voice-loading and synthesis routines.
- **RetroGhidra** (hippietrail) — community Ghidra loaders/filesystems for
  retro platforms incl. a basic Classic Mac loader.
- **mpw-emu** (Ninji / wuffs.org) — runs vintage Mac compilers under emulation;
  Ninji's writeups are a strong reference for classic-Mac RE technique.

### Synthesis cores — for Path B (and to understand Path A's output)
- **chdh/klatt-syn** — **Klatt cascade/parallel formant synth in TypeScript,
  MIT, runs in browser + Node, published on npm.** This is the ideal Path B /
  fallback core: arbitrary text, drop straight into Butler's
  `render()→{pcm,sampleRate}` contract. Already aligned with our stack.
- **espeak-ng/klatt** + `libespeak-ng/klatt.c` — the canonical C Klatt
  (Klatt→Iles/Ing-Simmons→R.H. Dunn lineage). eSpeak is already vendored here.
- **NVSpeechPlayer** (nvaccess) — C++ Klatt engine, well-documented params.
- **rhdunn/klatt**, **crispinprojects/klatt-synthesizer** — more references.

### Emulation — for Path A and the validation oracle
- **Musashi** — 68k CPU core in C, the engine behind AmigaNarrator;
  wasm-compilable. Core of Path A.
- **AmigaNarrator** (nicodex) — the working template for "emulate the original
  speech binary + trap OS calls." GPLv3 (license caveat for direct reuse —
  we'd reimplement the technique, and Musashi has its own permissive license).
- **Mini vMac / Basilisk II / SheepShaver** — full classic-Mac emulators to
  run real MacinTalk for ground-truth capture (oracle), and to confirm
  behavior. SheepShaver for any PPC MacinTalk Pro voices.
- **Retro68** (autc04) — GCC cross-compiler for 68k/PPC Mac; useful to build a
  tiny in-emulator harness that calls the Speech Manager and dumps PCM for the
  oracle, or to build test stubs.

### Validation — prove fidelity
- **librosa** / **Praat** — spectrogram + formant-track extraction for the
  per-frame comparator against the oracle.

---

## Format/doc references
- Apple **Speech Manager** chapter (Inside Macintosh: Sound) + the modern
  **Speech Synthesis Manager** docs — public structs `VoiceSpec`,
  `VoiceDescription`, `VoiceFileInfo`, and `kTextToSpeechVoiceFileType`
  confirm a defined voice-file type. Outer envelope is documented; the
  SoftVoice table layout inside is what RE recovers.
- **Mac OS Runtime Architectures** (Apple PDF) — CODE/segment/jump-table and
  CFM/PEF details for loading binaries correctly.

---

## What nobody seems to have done (the actual gap)
- **No public RE of the MacinTalk 3/Pro voice table format specifically**, and
  **no browser/wasm port** of the engine. AmigaNarrator did the *Amiga sibling*
  via emulation; nobody's pointed that technique at the Mac novelty voices.
- So our contribution is real, but the **hard parts are largely solved by
  analogy**: emulation harness (AmigaNarrator), CPU core (Musashi/wasm),
  formant core for fallback (klatt-syn), extraction + disassembly
  (rsrcfork + resource_dasm + Ghidra).

## Revised risk read
- **Path A (emulate) is the new primary** — lower risk, AmigaNarrator proves
  it, output is tiny 8-bit/22 kHz PCM. Main work: the Toolbox/Sound Manager
  call shims MacinTalk needs, and compiling Musashi+shims to wasm.
- **License is the sharpest open question**, not feasibility: Path A ships
  Apple/SoftVoice's original binary; Path B ships their voice *data*. Both are
  abandonware-era but neither is cleanly ours. Worth an explicit decision
  before shipping (vs. the recorded-sample easter-egg, which is the most
  defensible).

## Suggested next concrete steps
1. Clone & study **AmigaNarrator** to internalize the trap-and-emulate harness.
2. Pull the **PlainTalk installer**, extract `MacinTalk 3` + `Voices/` with
   **rsrcfork**, run a **resource_dasm** census + first 68k disassembly.
3. Stand up an **oracle** (MacinTalk in Basilisk II) capturing Zarvox.
4. Prototype **klatt-syn in Butler** now as the guaranteed-shippable fallback
   while Path A is investigated.
