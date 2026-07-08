# 05 — Emulation harness: the real MacinTalk 3 engine runs (Path A proven)

**Status (2026-06-27):** A from-scratch Musashi-based 68k harness loads the
**real MacinTalk 3 SoftVoice component** and executes it. `Version` + `Open` complete
cleanly; the full pipeline runs: **Set-Voice loads the real Zarvox voice** and **Speak
queues the utterance**. The remaining gap is triggering the timer/callback-driven
audio-chunk emission (see "Audio output" below). **`Open` completes cleanly** (`finished=1, result=noErr`): it loads all
synthesis tables, creates a Sound Manager channel with the audio callback, and
schedules the Time Manager tasks — full engine init under emulation. (The late
init fault was a harness bug: the `SysEnvirons` stub wrote an 18-byte record into
the engine's 16-byte `SysEnvRec` buffer, clobbering a saved `a6` — fixed.) This file is the authoritative record of what the engine
*is* and how it's driven, so the work can resume cold.

The acquired binaries live in `~/Downloads/*.zip` (user-supplied; kept OUT of the
repo for licensing). Extracted resources + the native build live in
`~/macintalk-re/` on the dev box. The harness source + tooling are committed
here under `emulator/`.

## The corpus (confirmed)

`speechvoicesexport.zip` (Compact Pro, `unar`-extractable) → **Speech Manager**
(PowerPC PEF; the API layer, not the synth) + **27 voices** (`ttvf` files): each
has a `ttvd` (714-byte per-voice formant/parameter block, with the demo phrase in
cleartext — e.g. Zarvox *"That looks like a peaceful planet."*) and the musical
voices also a `ttvw` waveform.

`macintalk2.zip` (Compact Pro) → **MacinTalk 2** and **MacinTalk 3** engines.
Both are **`thng` (Component Manager) components, 68k** (data fork empty, all code
in the resource fork — PPC would be a PEF data fork):

| Engine | code resource | data/segments |
|--------|---------------|---------------|
| MacinTalk 3 | `ttvi` id 10 (9416 B) | other `ttvi` (3–9, 11) = 350 KB of code+data segments |
| MacinTalk 2 | `Cecy` id 3 (21770 B) + `Cecy` id 1 (`t2be` back-end) | `ttsr`, `ttsd`, `ttss` |

(`macintalk.zip` was a truncated Compact Pro archive — superseded by `macintalk2.zip`.)

## Component dispatch (MacinTalk 3 `ttvi` 10)

Standard Component Manager entry: `link a6` / save regs / `a3 = $c(a6)` =
`ComponentParameters*` / `a4 = $8(a6)` = storage / `d7 = $2(a3)` = selector.
Result returned in `$10(a6)`. Negative selectors = standard component routines;
positive = synthesizer SPI.

- **Standard selectors** (jump table @0x36, handler = 0x34+entry):
  -1 Open @0x42, -2 Close @0x58, -3 CanDo @0x6e, -4 Version @0x88,
  -5 Register @0x98, -6 Target @0xa8.
- **Synthesizer SPI** (10 selectors 0–9; jump table @0xea, handler = 0xe8+entry):
  0 @0xfe, 1 @0x114, 2 @0x138, 3 @0x152, 4 @0x16c, 5 @0x180, 6 @0x1a0,
  7 @0x1c2 (4 args — the **likely Speak**), 8 @0x1e8, 9 @0x200. Each is a thin
  wrapper that unpacks args from `(a3)` (`$4/$8/$c/$10`) + storage and `jsr`s an
  internal routine.

## The Toolbox surface the engine actually uses (implemented in the harness)

- **Memory Manager** (register traps): `NewPtr`/`NewHandle` (+clear/sys variants
  `0xA51E` etc.), `DisposePtr`/`DisposeHandle`, `HLock`/`HUnlock`,
  `GetHandleSize`/`SetHandleSize`, `RecoverHandle`, `BlockMove`, `ReserveMem`.
- **Resource Manager** (stack/Pascal): `GetResource`/`Get1Resource`
  (`theType,theID → Handle`; caller reserves result, pushes type(4)+id(2)),
  `ReleaseResource`, `DetachResource`. Backed by the engine's own resource fork
  (so `GetResource('ttvi',N)` returns its code/data segments).
- **Component Manager** `_ComponentDispatch` (0xA82A), **selector in D0**:
  16 `GetComponentInstanceStorage(self)→Handle`, 17
  `SetComponentInstanceStorage(self,storage)`, 14 `(self)→long` and 24
  `(word)→word` and 13 `(long,long)→void` (exact semantics of 14/24/13 still TBD
  — see frontier).
- **Gestalt** (0xA1AD, register: D0=sel, A0=response): engine **requires
  `'proc' ≥ 68030`** (rejects 68000/010/020 with err -249); also checks `'snd '`.
- **SysEnvirons** (0xA090): engine requires **systemVersion ≥ 0x0700** (System 7).
- **Sound Manager** (stack): **`SndNewChannel`** (0xA807) —
  `(VAR chan, synth, init, userRoutine)`; the **userRoutine is the audio
  callback** (the PCM seam). Also `SndDisposeChannel`, `SndDoCommand`/
  `SndDoImmediate` (watch for **bufferCmd** = sampled-sound PCM).
- **Time Manager** (register, A0=&TMTask): `InsTime`/`InsXTime` (0xA058/0xA458),
  `RmvTime` (0xA059), `PrimeTime` (0xA05A). Open installs **8 time tasks** — the
  synthesis is **timer-driven**: tasks generate audio chunks fed to the Sound
  channel callback.

## CPU

Must emulate **≥68020** (`rtd`, `muls.l` long multiply) and report
`Gestalt('proc')`=68040 + `SysEnvirons` proc=68040 to pass the engine's gate. The
harness uses Musashi `M68K_CPU_TYPE_68040`.

## How audio comes out (the PCM seam)

No "fill the caller's buffer" path. Instead: `SndNewChannel` with a `userRoutine`
callback + a fleet of **Time Manager tasks**. The engine generates PCM
incrementally, driven by timer "ticks", and feeds the Sound Manager channel. To
capture audio **offline**, the harness must **pump the Time Manager**: when the
main thread blocks waiting on tick-driven progress, invoke each scheduled task's
`tmAddr` routine (re-enter the 68k via saved/restored context), let it produce a
chunk, and capture the bytes it hands the Sound channel (bufferCmd / the channel
buffers the callback drains). Repeat until the utterance completes.

## Speak — identified and driven (current frontier: speech channel)

Empirically mapped the synthesizer SPI (call each selector after Open, observe):
- **Selector 7 = Speak.** Its worker (`@0x11da`) takes the text as a **Handle**
  in `param1`, `HLock`s it, `GetHandleSize`s it, writes the size to `param0`
  (a VAR-out ptr), and calls the synthesis worker via a function pointer:
  `a1 = *(*(storage+0xb0) + 0xac); jsr (a1)` with `(ctx, param3, param2, textPtr,
  &size)`. `param2`/`param3` must be non-zero. The harness drives this
  (`./harness speak "Hello."`): the engine accepts the text handle, locks it,
  reports size 7 — then the worker `jsr` faults because `storage+0xb0` is null.
- **Selector 8 = Set Voice.** Opens the **voice file as a resource file**
  (`_SoundDispatch(0x0614000c)` to resolve a `'fref'` → FSSpec, then an
  `HOpenResFile`-style trap `0xA81A`), then reads `ttvd`/`ttvw`. Needs filesystem
  emulation (or a shortcut that registers the voice's resources + fakes the open).

**The blocker is the two-tier architecture.** Every selector dereferences
`storage+0xb0` (the synthesis backend: a method table with entries at +0x44,
+0xac, …) and `storage+0xac` (a large work area). The 46-byte component-instance
globals can't hold those — so the "storage" Speak operates on is a **speech
channel**, a big per-utterance struct whose backend (+0xb0) is populated when a
channel is created / a voice is loaded. Speak can't run until that exists.

### Next actions
1. Find the **channel-creation** path: which selector (or the Set-Voice flow)
   allocates the channel and populates `+0xb0` with the (default) voice backend.
   Likely requires Set-Voice (sel 8) → emulate the voice-file open by registering
   Zarvox's `ttvd`/`ttvw` in the Resource Manager and faking `HOpenResFile` +
   `_SoundDispatch(0x0614000c)`.
2. Create a channel, load Zarvox, then call **Speak (sel 7)** with the text handle.
3. Implement the **Time Manager pump** + **Sound Manager bufferCmd capture** to
   collect PCM as the timer-driven synthesis runs.
4. WAV + validate against Zarvox's embedded *"That looks like a peaceful planet."*
5. Port to **wasm**; wrap as a Butler voice engine.

## Audio output — the final mechanism (the remaining gap)

The full text→queue pipeline works: **Set-Voice loads the real Zarvox `ttvd`**
(715K instructions building the voice's synthesis tables), and **Speak** sets the
"speaking" flag (`ori.w #$20,(channel+0x5e46)`) and calls the synthesis front-end
`$1026a0` (queues the utterance). What's left is driving the **chunk-emit cycle**:

- The audio-output routine (ttvi 10, around 0x192e–0x19e0) calls **`PrimeTime`**
  (arms the 8 Time Manager tasks) and builds a **`bufferCmd` (cmd 81)** with the
  SoundHeader at `channel+0x20`, sending it via **`SndDoImmediate`**, then a
  `callBackCmd`. So PCM comes out as Sound Manager `bufferCmd`s, one chunk per
  timer tick, and the cycle re-arms itself.
- This routine is **never reached** in the harness yet: Speak queues but doesn't
  kick off the first chunk, and the installed Time Manager tasks have
  **`tmAddr == 0`** when sampled (the engine sets the callback elsewhere / only
  while actively speaking). The harness has the scaffolding ready — `call_sub`
  (run a bare 68k subroutine), a 400-tick pump firing the time tasks + the sound
  `userRoutine` (0x11a5e), `bufferCmd` SoundHeader capture, and an 8-bit WAV
  writer (`./harness say "Hello."` → `zarvox_hello.wav`) — but captures 0 bytes
  because the generation cycle isn't triggered.

### To finish (next session)
1. Find what kicks off the **first chunk emit** (the `PrimeTime`+`bufferCmd`
   routine): trace `$1026a0` (Speak's front-end) and the routine's callers; the
   trigger is likely a "begin synthesis" step between queue and emit, or the
   Sound Manager buffer-drain callback re-entering the engine.
2. Resolve the **`tmAddr==0`** puzzle — where the engine stores the live timer
   callback (or whether generation is purely callback-driven off the sound channel).
3. Once the first `bufferCmd` fires, the capture + WAV path is already wired;
   pump the cycle to completion and validate against Zarvox's demo phrase.

## COMPLETE synthesis pipeline map (where audio gets stuck)

The full MacinTalk 3 text→speech pipeline has been reverse-engineered and runs
under the harness up to the final real-time stage. The chain (all confirmed by
live trace):

1. **Speak (sel 7)** — `params[1]`=text Handle, `params[2]`=length, **`params[3]`
   =text data pointer** (the front-end reads text via `params[3]`, not the
   Handle). Runs ~7000 instructions, returns noErr. (`./harness say "Hi."`)
2. **Front-end `$1026a0`** (text→phonemes) — stores text start/length/end in the
   workarea (`$5de8`/`$5dec`/`$5df0`), runs the letter-to-sound rules
   (a bit-unpacking decompressor at `0x1014ca` that checks chars like `'A'`),
   queues phoneme records. Returns 0 on success (reached repeatedly).
3. **`$d8` begin-method `0x102760`** (phonemes→frames) — walks the phoneme records
   (232 bytes each at `$26(a3)`, indexed by `$5e48`/`$5e4a`), converting them to
   synthesis frames.
4. **Frames→PCM formant synthesis** — the actual DSP that fills the output sound
   buffers. **This is timer-interrupt-driven and never runs in the harness.**
5. **Emit routine `0x18a0`/`0x192e`** — builds an **extended SoundHeader (extSH,
   encode 0xFF)** at `channel+0x20` (samplePtr=`$9a`/`$92`, numFrames=`$9e`/`$96`,
   double-buffered, selected by `$a2`), sends a **`bufferCmd` (cmd 81)** via
   `SndDoImmediate`, then a `callBackCmd`. **PCM capture from this is wired and
   working** — but every emitted buffer has `frames=0` because stage 4 never ran.

### The exact blocker
Audio generation (stage 4) is driven by **Time Manager tasks** the engine installs
(`InsTime`, 8 tasks at `channel+0x102`) and a Sound Manager callback
(`SndNewChannel userRoutine=0x11a5e`). In the harness those tasks have
**`tmAddr == 0`** — the engine arms its real timer callback only inside the
interrupt-driven "begin playback" path, which is gated on a working Time Manager.
Driving generation by *forcing* `channel+0xf0` + calling sel 4 makes the emit
routine fire, but sel 4 *resets* per-chunk state (`$a2=1`) so it re-emits the
first empty buffer forever instead of advancing the double-buffer. The correct
fix is to **faithfully emulate the Time Manager** (Ins/Rmv/PrimeTime registering
real tasks the harness fires periodically) + the Sound Manager buffer-drain
callback, so the engine's real-time state machine runs stage 4 and fills buffers.
That is a self-contained but non-trivial subsystem — the documented next step.

### What's proven working (harness `say` mode)
Open → Set-Voice (real Zarvox `ttvd`, 715K-instruction table build) → Speak
(7000-instruction text processing) → phoneme/frame stages → emit routine →
`bufferCmd` capture → WAV writer. Everything except the interrupt-driven formant
stage that fills the buffers.

## Implemented Toolbox traps (running total)
Memory Mgr (NewPtr/NewHandle/+clear/sys variants, Dispose, HLock/HUnlock,
Get/SetHandleSize, RecoverHandle, BlockMove, ReserveMem, HGetState/HSetState),
Resource Mgr (GetResource/Get1Resource/ReleaseResource/DetachResource),
Component Mgr dispatch (Get/SetComponentInstanceStorage + sels 13/14/21/24),
Gestalt (proc→68040, snd), SysEnvirons (Sys 7.1), Sound Mgr (SndNewChannel +
stubs), Time Mgr (Ins/Rmv/PrimeTime). CPU: Musashi 68040.

## Build / run (native, on the dev box)

See `emulator/README.md`. Summary: fetch Musashi (curl), generate opcode tables
with `m68kmake`, extract the engine's resources to `res/` (via `resfork.py`),
`gcc harness.c musashi/*.c -lm`, run. The harness logs every trap, the dispatch
flow, and diagnostics for the frontier bug.

### Drive paths tried (all reach emit, none produce non-empty buffers)
- **sel 4** (generate `vtable+0x40` + emit `0x18a0`): runs the DSP but resets
  per-chunk state (`$a2=1`) each call, re-emitting the first empty buffer.
- **sel 0 / sel 1**: no emit, or reset+emit-empty.
- **Time Manager tasks**: the engine installs them with `tmAddr=0` *on purpose*
  (it uses the Time Manager for pacing/timing, not callbacks) — firing them is a
  no-op.
- **Sound callback chain** (`userRoutine 0x1a5e`): on each `callBackCmd` the
  harness replays the callback (it calls emit `0x18a0`) — but the callback only
  *emits*, it does not *generate*, so buffers stay empty.

Conclusion: the frames→PCM formant synthesis only runs inside the engine's
real-time loop, which expects a working Sound Manager that actually *plays*
buffers (advances a play position, drains, and re-enters the engine at the right
cadence). Stubbing `SndDoImmediate`/`SndDoCommand` as no-ops makes the engine
believe nothing ever drains, so it never advances past the priming/empty-buffer
state. **The remaining work is a faithful Sound Manager + Time Manager that model
buffer playback timing** so the engine's real-time state machine runs the formant
stage. The harness has all the seams (callback replay, bufferCmd capture, WAV
writer) ready for that.


## SESSION UPDATE — formant synthesizer found and triggered; gap = the per-frame sequencer

Big progress this pass:
- **Found the formant synthesizer**: `vtable+0x40` (`0x107bc0`). Gated on
  `workarea+$5c3c != 0 && $5e4e == 1`. When the gate is forced it runs ~50K
  instructions/chunk and writes the 8192-byte output buffer; the emit then sends a
  **non-empty bufferCmd (frames=112)** and the capture→WAV path produces a real
  file. The synth core is proven working end-to-end.
- **Front-end parses correctly**: "Hello world." → queued word records `HELLO`,
  `WORLD` (length-prefixed, uppercased) at `workarea+$26`.
- **Sound Manager handlers fixed**: `SndDoImmediate` has no `noWait` arg (only
  `SndDoCommand` does) — that misparse hid the bufferCmd; and parse the extended
  SoundHeader (extSH, encode 0xFF: numFrames@+0x16, sampleSize@+0x30).
- **`Microseconds` (0xA193)** now advances (the engine paces synthesis by it).

The exact remaining gap: the synth outputs **silence** because its per-frame
formant parameters stay at defaults — `F=0x240`, **amplitudes = 0**, and the word
index `$5e48` sits at `count` (all words consumed by Speak's conversion pass). The
**per-frame sequencer** — the routine that reads the converted phoneme stream and
loads `$5746`/amplitudes into the synth's target each chunk, setting the
`$5c3c`/`$5e4e` gate — only runs inside the engine's real-time loop and never fires
under external selector/callback driving. Forcing the gate, advancing time,
resetting the word index, and clearing buffers-in-flight all fail to make it load
real formant data. So:

**Two real stages remain, both real-time-loop-bound:** (1) the per-frame sequencer
feeding the formant synth, and (2) the Sound Manager buffer-playback handshake that
clocks it. The synth core, front-end, voice load, and emit/capture all work — the
missing piece is the real-time clocking that connects converted phonemes to the
working synthesizer.


## UPDATE 2 — the real-time loop is a deferred-task chain; sequencer still buried

Cracked more of the real-time structure:
- The sound callback **`userRoutine` (`0x11a5e`)** ends with **`_DTInstall` (0xA082)**
  — it schedules a **Deferred Task** whose `dtAddr` = `cb2` (`0x119ec`, at
  `channel+0x70`) and `dtParam` = channel. Implementing `_DTInstall` + firing that
  deferred task makes the cycle run: kickoff → bufferCmd+callBackCmd → userRoutine
  (emit + DTInstall) → **deferred task fires `cb2`** → `cb2`→`vtable+0x70`
  (formant-coefficient table lookups) → repeat. Confirmed `dtfires=1`/round with no
  crash. Also added `Microseconds` (0xA193, the pacing clock).
- But the cycle still emits **empty buffers**: `cb2`/`vtable+0x70` only does
  coefficient prep; it does **not** set the synth gate (`$5c3c`/`$5e4e`), load the
  formant params (`$5746` stays the default `0x240`), or reach the synth
  (`vtable+0x40`). Every vtable method is now mapped — +0x40 synth, +0x44 status,
  +0x6c voice-load, +0x70 coefficients, +0xac speak — and **none is the per-frame
  sequencer** that converts the next queued phoneme into formant targets and arms
  the gate. That routine is a deeper internal call inside the real-time loop; it
  never fires under external driving because synthesis stays parked on the leading
  silence frame and never advances to the queued word.

**Net:** synth core ✓, deferred-task scheduler ✓, front-end/word-parse ✓, voice
load ✓, emit/capture/WAV ✓ — the single missing component is the per-frame
sequencer (phoneme → formant target + gate), which only runs when the engine's
full interrupt/buffer state machine advances. Reproducing that faithfully (or
running the engine in a real Mac OS) is the remaining work.


## UPDATE 3 — COMPLETE pipeline map (static disasm of the runtime heap)

New asset: user supplied the **PlainTalk 1.2 Speech Manager** (fat 68k+PPC, 1994;
its `thng` registers the `mtk3` synth subtype; musician voices Bach…Mozart). Kept
in `~/macintalk-re/speechmgr/` (out of repo — licensing).

Method that cracked it: dump the live **heap** after Speak (`DUMPRAM` env → the
289KB region at `HEAP_BASE=0x100000` where the engine loads its real code) and
**capstone-disassemble it**, searching for the workarea-relative displacements
(`(d16,An)` — position-independent, so grep-able). The mtk3 component at
`CODE_BASE` (`ttvi 10`, 9416B) is just a **loader stub**; the real engine runs at
`0x102000–0x110000` in the heap, and the **actual formant DSP is voice code inside
the ttvd**, called through function pointers in the voice-state.

### The full synthesis pipeline (addresses are runtime heap PCs)

```
text →[Speak sel7 = vtable+0xac = 0x102a2a]
        └ jsr 0x1026a0: set text-input pointers ($5de8=start,$5dec=len,
          $5df0=end,$5df4=cursor) then RETURN.  (Speak branches OVER the
          conversion — the engine is fully ASYNC; nothing else runs sync.)

        ── real-time loop (interrupt/deferred, self-clocked by Sound Manager) ──
[Sound Mgr callback userRoutine 0x11a5e]  (fires when a buffer finishes playing)
   subq #1,$f2 (buffers-in-flight--); set $6e (generating); jsr 0x118a0 (emit);
   _DTInstall a deferred task: dtAddr=chan+$70=cb2(0x119ec), dtParam=chan
[deferred task cb2 0x119ec]
   if $8e==0: push chan+$ac(=workarea); call vtable+0x70 (0x10ece2) = GENERATE
   loops while pending flag $78 set
[GENERATE vtable+0x70 = 0x10ece2]
   jsr 0x10ec8c (per-buffer sample loop) ; voice+0x14 (param feed) ; 0x10ec60 (dbl-buf swap)
[per-buffer loop 0x10ec8c]  (runs up to 0x14=20 sub-steps)
   each step: jsr 0x10f0c2 (prep) ; if phase $5c36==3 → call vtable+0x10
   (VOICE sample-gen) & emit ; else jsr 0x10e022 (SEQUENCER) ; loop
[SEQUENCER 0x10e022]  — phase machine on $5c36:
   phase 1: jsr 0x10a928 LoadNextFrame (→ target formant $5746 from staging $5732,
            via ComputeFrame 0x1083cc table lookup $1162[]) ; $5c36=2 ; voice+0xc
   phase 2: interpolate (0x10acbc,0x10afac,0x108548) ; voice+0x8 ; $56b8++ (subframe);
            at frame bound $56b6++ ; at segment end → jsr 0x10d7e2 GET-NEXT-PHONEME
            (letter-to-sound, reads text cursor $5df4 via vtable+0xd8=0x102760) ;
            got one → $5c36=1 ; none → $5c36=3 (done)
[SYNTH vtable+0x40 = 0x107bc0]  gated $5c3c!=0 && $5e4e==1 → latch target $5746 →
   active $575a → jsr 0x10e0f8 (which sets $5c36=1 to (re)start the phase machine)
[emit 0x118a0] → extSH (encode 0xFF) at channel+0x20 from voice-state sample ptr
   $92/count $9e → bufferCmd (81) via SndDoImmediate  [PCM capture wired here]
```

Param banks (all workarea-relative): **staging `$5732` → target `$5746` → active
`$575a` → DSP**. Gate-open = `$5c3c=1,$5e4e=1` (set by `0x107b2c` TriggerSynth /
`0x107b0c`). Phase-start `$5c36=1` = `0x10e10c` inside `0x10e0f8`.

### Root cause of silence (finally precise)
After `Speak`, **all downstream buffers are zero** (word array `wa+$26`→all-zero,
phoneme buffer `wa+$962`→all-zero, phase `$5c36=0`, `$56a2`/`$56bc` frames/subframes
per segment = 0). The text pointers ARE set (`$5de8`=text, len 12), but the
**word→phoneme letter-to-sound never runs**, because it lives entirely in the
interrupt-driven loop and is clocked by **real Sound Manager buffer-playback
completion**. Hand-calling the internal functions can't reproduce it: the phase
machine races 1→2→3 in a single call (segment counters are 0 → "segment done"
immediately) and `0x10d7e2` finds an empty text/phoneme cursor state because the
utterance hasn't been "started" by a real buffer-play cycle.

### The definitive remaining work
A **faithful async driver** in the harness: model Sound-Manager buffer *playback*
(queue bufferCmd+callBackCmd; when a buffer "finishes," fire its `callBackCmd`
userRoutine `0x11a5e`) + Time Manager + deferred-task manager, maintaining the
`$f2`/`$6e`/`$78`/`$8e`/`$90`/`$f0` flag invariants, so the engine's OWN
utterance-start and real-time state machine run the letter-to-sound → sequencer →
formant DSP → buffer fill. Every seam (callback replay, cb2 fire, bufferCmd
capture, WAV writer, phase/gate/bank offsets, all 0x40 vtable methods, the DSP at
0x10e0f8, letter-to-sound 0x102760, get-next-phoneme 0x10d7e2) is now mapped and
instrumented in `harness.c`. Disasm tooling: `emulator/disasm/` (capstone scripts
+ heap-dump via `DUMPRAM`).

### Tokenizer chain mapped (final stage)
`0x10258e` get-words → `0x1020a2` init word-record[$5e48] → `0x100d7a` fill record
from text (reads cursor `$5df4`, accumulator `$5dfc`) → `0x10022e` advance cursor.
Word records live at `wa+$26` array (0xe8 bytes each). Confirmed empty after Speak
even though word-count `$5e48/$5e4a`=3 — Speak's scan pass counted words and left
the cursor at end-of-text without filling records; the async utterance-start that
resets the cursor and runs the tokenizer for real never fires under hand-driving.

**Verdict:** the whole chain (tokenize → letter-to-sound `0x102760` → get-next-
phoneme `0x10d7e2` → sequencer `0x10e022` → synth `0x107bc0`/`0x10e0f8` → emit
`0x118a0`) is present, correct, and instrumented — but strictly clocked by real
Sound-Manager buffer-playback. Hand-calling any stage hits an unfilled upstream
buffer because the engine's own orchestration (which resets cursors and runs
stages in order) only executes when driven by the interrupt/deferred cadence.
Actual audio therefore requires EITHER the faithful async driver (model buffer
playback→callback→deferred-task with correct flag invariants) OR running the real
Speech Manager + MacinTalk 3 inside a 68k Mac emulator. RE of the engine itself is
now complete.

## UPDATE 4 — utterance-start pinned; faithful-driver spec (path chosen)

Decision: **faithful async driver** (RE route, self-contained in the harness).

Found the start via the stub's selector dispatch (`0x10000` → positive selectors
jump at `0x100ca`, table at `0x100ea`). Selector map (synth component API):
`sel 4 → 0x109a2` is the **begin-playback / utterance-start**:

```
0x109a2 (sel 4), arg = channel a4:
  if $f0(a4)==0: return          ; GATED on $f0 = "start requested" (must set first)
  clr $6e/$78/$8e/$90/$f0 ; $a2=1 ; clr.l $fe ; clr $228   ; reset flag machine
  jsr 0x107ba                    ; clears the 8 Time-Mgr task records at $118 (NOT the gate)
  call Synth vtable+0x40 (0x107bc0)   ; only runs 0x10e0f8 (phase=1) IF gate $5c3c/$5e4e open
  Microseconds -> $f6            ; start timestamp
  jsr 0x118a0                    ; emit first buffer + callBackCmd
```

Key flags (channel-relative): `$f0` start-request, `$f2` buffers-in-flight,
`$6e` generating, `$78` pending-generate, `$8e`/`$90` phase, `$a2` double-buffer
select. The synth gate `$5c3c/$5e4e` is opened by **TriggerSynth (vtable+0x38 =
0x107b2c)**, called from the voice interpolation methods (voice-table +0x8/+0xc)
inside the sequencer — a real-time handshake.

### Driver build plan (next implementation step)
1. Convert the Sound Mgr `SndDoCommand`/`SndDoImmediate` handlers into a proper
   **FIFO command queue** (they currently execute/snapshot inline).
2. Speak (queues text) → set `$f0=1` → call sel 4 (`0x109a2`) ONCE to start.
3. **Playback pump** (no forcing): pop the FIFO in order; a `bufferCmd` (81) →
   capture its extSH PCM; a `callBackCmd` (13) → invoke userRoutine `0x11a5e`
   with (SndCmd*, chan) — this does `$f2--`, sets `$6e`, emits, and `_DTInstall`s
   cb2; then run the scheduled deferred task cb2 `0x119ec` (→ generate `0x10ece2`
   → 20× sequencer `0x10e022` → tokenize/letter-to-sound/frames → Synth → emit),
   which appends the next bufferCmd+callBackCmd to the FIFO.
4. Maintain the flag invariants exactly (`$f2/$6e/$78/$8e/$90/$f0`); stop when the
   engine sets the done flag or the FIFO drains with no new commands.
5. Debug the derail (earlier sel-4-in-a-loop ran away into low memory — a Toolbox
   return-value bug surfaced only once the state machine advances; fix as it
   appears). The gate/phase handshake should then close naturally instead of
   being forced.

The whole engine is now mapped and instrumented; this driver is the remaining
work to first audio.

### RESETCUR probe — letter-to-sound reached but yields nothing
Faithful utterance-reset (text cursor `$5df4`→start, `$569a=0`, wordIdx=1/count=0
to force re-tokenize) then drive: get-next-phoneme `0x10d7e2` now runs the
tokenizer (`0x102760`→`0x10258e`, since wordIdx>count), reads the text from the
start, **but still produces 0 frames** (`$56a2` stays 0) and sets done `$569a=1`.
So letter-to-sound is *reached* but converts nothing — it is missing its
pronunciation-rules input (candidate: the `ttss` "Phoneme Symbols" resource, 2270B,
not currently served to the engine; or a dictionary/rules table the voice expects)
or a specific internal text format. Serving `ttss`/dictionary resources + the
faithful driver is the continuation. (Confirms again: each hand-driven stage
exposes the next real-time-context dependency.)

## 🎉 UPDATE 5 — FIRST AUDIO. The real engine speaks.

**`zarvox_pump2.wav`: 33,712 samples (1.51s @ 22254 Hz) of the real MacinTalk 3
engine + Zarvox voice saying "Hello world."** — a clean two-word speech envelope,
generated start-to-finish by the engine's own state machine (32 pump rounds,
done-flags set, no crash, no forced state).

Three discoveries unlocked it, in order:

1. **Sel 7 is `TextToPhonemes`, not SpeakText.** Its handle param is a SEPARATE
   scratch buffer the engine writes the phoneme string into (worker `0x111da`
   passes `*handle` as the output). The harness had been passing the text's own
   buffer for both — the engine overwrote the text while reading it. With a real
   scratch handle: "Hello world." → `_hEHl1OW _w1AXrld.%` (18 bytes) — proving the
   letter-to-sound works perfectly.
2. **Sel 1 is `SpeakBuffer(chan, textPtr, len, controlFlags)`** (worker `0x1085e`)
   — the REAL speak call. It resets the flag machine ($6e/$78/$8e/$90/$f0, $a2=1),
   clears TM tasks, calls **vtable+0x34 (`0x107c72`) = engine utterance-start**
   (queues text, opens the gate, runs the whole conversion), stamps Microseconds,
   and emits the first buffer. Standard Speech Manager controlFlags apply
   (kNoSpeechInterrupt=2 skips the stop-current path). Full selector map:
   0=SpeechBusy-ish `0x10a0a`, 1=SpeakBuffer `0x1085e`, 2=Stop `0x10960`,
   3=StopAt/flush `0x1091e` (sets $f0, TriggerSynth gate, spin-waits $f2 — the
   spin relies on interrupts; source of the earlier 999M-insn runaway),
   4=ContinueSpeech `0x109a2` (gated on $f0), 5=SetSpeechInfo `0x10a30` (OSType
   switch), 6=GetSpeechInfo `0x10d0c`, 7=TextToPhonemes `0x111da`,
   8=UseVoice `0x1111e`, 9=`0x11e9c`.
3. **The faithful pump works exactly per the UPDATE-4 spec**: SpeakBuffer → then
   alternate [pop callBackCmd FIFO → userRoutine `0x11a5e`] / [fire deferred task
   cb2 `0x119ec`], never forcing flags, never re-calling selectors. The engine
   streams 2240-frame buffers, phase cycles 1↔2, LoadNextFrame loads real formant
   targets (watched `$5746` change 0x240 → 0xc0 → …), and it self-terminates
   (phase=3, `$569a=1`).

Envelope check: 50ms RMS profile shows silence → two energy humps → decay →
trailing silence. RMS 17.9 (8-bit), samples span 36..219.

**Path A is proven end-to-end.** Remaining engineering (not RE): try other
voices/sentences, factor the pump into a reusable `speak(text, voice) -> PCM`
API, port to wasm, wire into Butler.

### Multi-voice proven
`VOICE=<ttvd.bin> WAV=<out.wav> PUMP2=1 ./harness say "<text>"` — Trinoids,
Cellos, and Fred each rendered "That looks like a peaceful planet." (2.7s,
59,584 samples) through the same pump; outputs differ per voice (md5-distinct),
same duration (same text/rate). The ttvd voice parameters are applied by the
real Set-Voice path. The harness is now a working
`speak(text, voice) → WAV` tool for all 27 voices.

### Effect voices fixed — the `ttvw` wavetable resource
"Cellos sounds like Fred" root cause: **UseVoice was failing with -192
(resNotFound)** for effect voices and silently falling back to default params.
The ttvd param block (`ttvd+*(long*)ttvd`, usually +362; version word at +$3e ≥
0x102) has `$5c` = voice type (0 = plain: Fred/Zarvox/Trinoids/Whisper; 1/2 =
effect) and `$11e` = the id of a **`ttvw` wavetable resource in the voice's own
file** that voice-load fetches via vtable+0x00 (`Get1Resource('ttvw', id)` —
current res file = the voice file, which UseVoice HOpenResFile/UseResFile'd).
Every effect voice carries its instrument: Cellos `ttvw 9 "BowedStr"` (11.9KB),
Pipe Organ `"PipeOrgan"`, Boing `"Boing"`, Deranged `"Insane"`, Bells `"Clock"`,
Hysterical `"Male Laugh"`, Bubbles/Bahh/Albert(Crow)… The engine-side `ttvi`
musician names (Prokofieff etc.) are id-coincidences, not the source.

Harness: `TTVW=<ttvw.bin>` env — the Resource Manager serves it for type 'ttvw'.
With it, UseVoice returns noErr (676K insns of wavetable build) and the voices
diverge properly: Cellos sings (4.4s for the test line vs Fred's 2.7s),
Pipe Organ drones (4.7s), Boing/Deranged distinct. MacinTalk 2 voices
(Boris/RoboVox/Xero/Marvin/Otis/Brenda/Mariel/Mr. Hughes — 20-byte param block,
version word absent) are the MT2 engine's — out of scope for the mtk3 harness.

### All 19 MT3 voices rendered ✓
Full sweep, "That looks like a peaceful planet.", every UseVoice noErr, zero
crashes. Durations show each voice's character applying: Good News 7.5s (jingle),
Bells 6.5s, Hysterical 6.2s (laugh breaks), Bad News 5.0s (dirge), Pipe Organ
4.7s, Cellos 4.4s (sings), Albert/Bahh 3.7s, Boing 3.3s, Deranged/Whisper 2.95s,
Junior/Kathy/Princess/Ralph 2.8s, Fred/Trinoids/Zarvox/Bubbles 2.7s. The 8
remaining files (Boris, RoboVox, Xero, Marvin, Otis, Brenda, Mariel, Mr. Hughes)
are MacinTalk 2 voices (param ver < 0x102) — the MT2 engine is in the corpus but
is a separate harness effort.

### Voice-differentiation audit (Junior vs Kathy)
All 19 voices rendered their name + original VoiceDescription demo phrase
(comment Str255 at ttvd+0x50; name Str63 at +0x10). Deep audit of the two most
similar voices (Junior 227Hz vs Kathy 225Hz, envelope corr 0.94):
- ttvd param block scalars all apply: pitch offsets ($2e→$5b8c, applied at
  synthesis into $5bca=$5b8c+frame pitch — verified via PITCHLOG hook at the
  pitch→period lookup 0x10ed14), duration scalar (long $5712, 16.16 fixed,
  consumed at 0x108c48 per phoneme), rate ($5eae via 0x10842c).
- **Gender machinery mapped and WORKING**: applier 0x10e3ba sets $5698 from
  param+0x8; 0x10e608 selects glottal/contour table pointers — male $5690=*($9e)
  $5694=*($a6), female =*($a2)/*($aa) (engine ttvi tables, genuinely different
  content), consumed at synthesis (0x1097ba indexed read, 0x1099f0/0x109a20
  paired reads). Force-male A/B on Kathy: corr 0.89 → the female path
  contributes, subtly.
- Utterance-start reset (0x10e18c) clears phoneme tables + $5b84/$5b88 phase
  accumulators; per-utterance re-apply happens at 0x108964 (pea $5c3e working
  copy → 0x10e9b2) and voice-change events use the $e6(a4) array of 0x15e-byte
  alternate param blocks (embedded-command voice switching).
- The per-voice contour tables (working copy +0x60/+0xc0 = wa+$5c9e/$5cfe) show
  ZERO reads during synthesis (read-watch READW env) — if real Junior/Kathy
  differ more than ours, the consumer of those tables is the remaining suspect.
Harness gained: READW (read-watch), WATCH (write-watch addr override), PITCHLOG,
TTVW, VOICE/WAV envs; wr8 now feeds the write-watch (BlockMove visibility).

**Ground-truth verified (2026-07-08):** Eric compared against a real Mac —
Junior and Kathy sound very similar on real hardware too. The harness's
rendering is authentic; the audit's "remaining suspect" (unread contour tables)
is a non-issue for fidelity. Voice differentiation: CLOSED, all 19 voices
correct.

## UPDATE 6 — wasm build: bit-exact, fast, API'd

Added the public C API (`mt_boot`/`mt_use_voice`/`mt_speak`/`mt_pcm`/…, see
harness.c) and compiled harness+Musashi with emcc 3.1.69 (`-DMT_NO_MAIN`,
MODULARIZE): **623KB wasm**, boots in 110ms, renders ~3× realtime under node,
and the PCM is **bit-exact identical to the native build**. Voice switching
mid-session works. Build + host contract: `emulator/wasm/README.md`. Native
`./harness api` runs the same API end-to-end as a regression test.
