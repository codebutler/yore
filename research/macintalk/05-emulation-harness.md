# 05 — Emulation harness: the real MacinTalk 3 engine runs (Path A proven)

**Status (2026-06-27):** A from-scratch Musashi-based 68k harness loads the
**real MacinTalk 3 SoftVoice component** and executes it. `Version` returns
cleanly; **`Open` now completes cleanly** (`finished=1, result=noErr`): it loads all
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

## Current frontier (the one remaining bug)

`Open` executes ~740K instructions of real init (e.g. a peak-amplitude
normalization pass over the waveform tables) and then **returns through a
corrupted frame**: at the top-level epilogue `rtd #8` (offset 0x234), `a6` has
become `0xfffffff0`, so the return jumps to ~0. `a6` is fine mid-init
(`0xeeff10` at i=300000) and corrupt by the end; the corruption propagates up
through nested frames. **All harness trap handlers are stack-balanced** (verified
`GetResource` et al. against real call sites), so the bad value originates from
the engine acting on something the harness stubs incorrectly — prime suspects:
the **`_ComponentDispatch` selectors 14 / 24** (currently return 0; if one is
e.g. `GetComponentInstanceA5` or a count/size used in pointer math, 0 produces
`0x...fff0`-style addresses), or a structure the engine guards with the magic
`0x12345678` (seen in two validation checks) that the harness hasn't initialized.

### Next actions
1. Pin the exact meaning of `_ComponentDispatch` selectors 14, 16, 17, 21, 24
   against Apple's `Components.h` selector constants; return correct values.
2. Re-run `Open` to completion (clean return, `result == noErr`).
3. Implement the **Time Manager pump** + **Sound Manager bufferCmd capture**.
4. Drive **Speak** (selector 7) with a text buffer + a voice's `ttvd`; pump;
   write a WAV; validate against the voice's embedded demo phrase.
5. Port the proven native harness to **wasm** (emcc is available) and wrap as a
   Butler voice engine (`render(text) → {pcm, sampleRate}`).

## Build / run (native, on the dev box)

See `emulator/README.md`. Summary: fetch Musashi (curl), generate opcode tables
with `m68kmake`, extract the engine's resources to `res/` (via `resfork.py`),
`gcc harness.c musashi/*.c -lm`, run. The harness logs every trap, the dispatch
flow, and diagnostics for the frontier bug.
