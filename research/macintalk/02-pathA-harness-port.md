# Path A harness — porting AmigaNarrator's trick to MacinTalk

Studied from AmigaNarrator's actual source (`narrator.c`, 980 lines, GPLv3).
This is the concrete template for "run the original 68k speech binary under
Musashi-in-wasm and trap the OS calls." Below: how AmigaNarrator does it, and
exactly what changes for MacinTalk.

## How AmigaNarrator works (verified from source)
1. **Load** the Amiga **Hunk-format** binary (`process_hunks()`): parse hunk
   IDs (`0x3f3` header, `0x3e9` code, `0x3ea/0x3eb` data/bss, `0x3ec` reloc32,
   `0x3f2` end), lay segments into a flat `_ram[]`, apply reloc32 fixups.
2. **Emulate** with Musashi (`m68k_*`). A per-instruction hook,
   `instr_hook_callback(pc)`, watches for the Amiga library-call convention:
   opcode **`0x4eae`** = `JSR d16(A6)` where A6 = library base and the
   negative displacement is the LVO (e.g. `0xff3a` = -$C6 = `AllocMem`).
3. **Trap & emulate in C**: on a recognized LVO, read args from D0/D1/A0/A1,
   do the work in C (bump-allocator `AllocMem`, fake `FindTask`, `MakeLibrary`,
   `OpenDevice`, `PutMsg`, …~12 calls), write the result back to D0, return.
   Only a tiny OS subset is faked — "just enough to make the device run."
4. **Output**: narrator.device writes **S8 mono @ 22200 Hz** PCM; the harness
   pulls that buffer out. translator.library does text→phonemes separately
   (`/HEH4LOW WER4LD.`).
5. The engine binary is **not bundled** — the user supplies a real
   narrator.device/translator.library. (Same model we'd use for MacinTalk.)

## What changes for MacinTalk (the port delta)
The CPU core (Musashi) and the trap-and-emulate *shape* are identical. Three
Mac-specific pieces replace the Amiga ones:

### 1. Loader: CODE resources + A5 world (replaces the Hunk loader)
- A Mac app/extension's code is in segmented **`CODE` resources**; `CODE 0`
  is the **jump table** + A5-world sizes. Load segments, build the A5 world
  (below A5 = app globals, above = jump table), set A5. This is well-trodden:
  resource_dasm already parses the `CODE 0` jump table; *Inside Macintosh:
  Memory* + *Segment Loader* document the A5 world. (For PPC MacinTalk Pro it'd
  be CFM/PEF instead — stick to 68k MacinTalk 3.)

### 2. Trap dispatch: A-line traps (replaces JSR d16(A6))
- The Mac doesn't call the OS via `JSR d16(A6)`. It uses **A-line traps** —
  opcodes `0xA000–0xAFFF`, which the 68k takes as an *illegal/line-1010*
  exception (vector at `0x28`). So instead of matching `0x4eae` in the instr
  hook, install a Musashi **illegal-opcode / line-A handler**: when the opcode
  is `0xAxxx`, decode the **trap word** (bits select Toolbox vs OS trap,
  auto-pop, etc.) and dispatch to a C implementation. (68kMLA's "A-Traps in
  Ghidra" notes are the reference for the trap-word encoding.)

### 3. Toolbox subset (replaces exec.library calls)
The C functions to implement are the Toolbox/OS calls MacinTalk actually uses
— discover the exact set by disassembly (Ghidra/resource_dasm: list every
`Axxx` the binary contains), but expect roughly:
- **Memory Manager**: `NewPtr`, `NewHandle`, `DisposePtr`, `DisposeHandle`,
  `HLock`/`HUnlock` → a bump allocator + handle table (like AN's `AllocMem`).
- **Resource Manager**: `GetResource`/`Get1Resource`/`ReleaseResource` →
  serve the voice file's resources from our own rsrcfork-parsed table. **This
  is the key hook** — it's how the engine pulls in the voice tables, and where
  we feed it Zarvox vs Trinoids.
- **Misc OS utility**: `BlockMove`, `Gestalt` (stub), trap-table queries —
  stub minimally.
- **Output**: MacinTalk renders samples into a buffer the Speech Manager
  passes onward. Rather than emulate Sound Manager, **hook the synth's output
  buffer** (find the routine in Phase 3) and capture PCM directly — same as AN
  grabbing narrator's S8 buffer.

## Effort read
Comparable to AmigaNarrator (~1k lines) + a Mac CODE/A5 loader + an A-trap
dispatcher. The unknown is the *size* of the Toolbox subset — but the engine
is small and self-contained (a System 7 extension), so the call set is bounded
and discoverable by grepping the disassembly for `Axxx` opcodes. Musashi → wasm
is routine (emulators-to-wasm is well-documented). Net: a focused but very
much *bounded* port, with a working sibling (AN) as the reference.

## Build order for Path A
1. Get MacinTalk 3 + a voice file off-box (PlainTalk installer → rsrcfork).
2. Disassemble the engine; **enumerate every A-trap it calls** → the exact
   Toolbox subset to implement (turns the one unknown into a checklist).
3. Stand up Musashi + CODE/A5 loader; load the engine; run to first A-trap.
4. Implement traps until it synthesizes; hook the output buffer → PCM.
5. Compile to wasm; wrap as a Butler voice engine (render()→{pcm,sampleRate}).
6. Validate against the Basilisk II oracle.

## Reference projects (all confirmed via research)
- AmigaNarrator (nicodex) — the template. Musashi submodule; GPLv3.
- Musashi (kstenerud) — 68k core, wasm-friendly.
- amitools / vamos (cnvogelg) — the "run library code by trapping OS" pattern,
  more mature; good reference for the trap-dispatch design.
- resource_dasm (fuzziqersoftware) — CODE-resource disassembly + jump-table
  parse + A-trap awareness; the disassembly + census workhorse.
- Inside Macintosh: Memory / Segment Loader / Speech Manager — the specs.

## License note (unchanged, sharpest open question)
Path A ships the user-supplied original MacinTalk binary at runtime (AN dodges
this by not bundling the device — the user provides it). For Butler we'd have
to decide: bundle (legally murky even for abandonware) vs. user-supplies vs.
the recorded-sample easter egg (cleanest). Feasibility is not the blocker;
distribution rights are.
