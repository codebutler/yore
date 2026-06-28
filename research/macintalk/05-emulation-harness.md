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
