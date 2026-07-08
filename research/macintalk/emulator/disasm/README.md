# Static disassembly tooling (capstone M68K)

Reverse-engineers the **runtime** MacinTalk 3 engine. The mtk3 component at
`CODE_BASE` is only a loader stub; the real engine (and the voice DSP from the
ttvd) is loaded into the **heap** at runtime, so we dump the live heap and
disassemble that.

1. Build + run the harness with `DUMPRAM=/tmp/heap.bin ./harness say "Hello world."`
   — writes the heap region (base `0x100000`) after Speak.
2. Copy `heap.bin` here. The stub is `res/mt3_ttvi_10.bin` (loaded at `0x10000`).
3. Scripts (run via `uv run --with capstone python <script>` — do NOT name a
   script `dis.py`; it shadows stdlib `dis` and breaks capstone's import):
   - `mtscan.py` / `find_writes.py` — find (d16,An) reads/writes of a workarea
     offset across all instruction alignments (position-independent grep).
   - `mtdis.py 107bc0:40 …` — disassemble N insns at hex addr(s).
   - `mtcallers.py` — find direct jsr/bsr callers (note: most dispatch is
     indirect via the vtable, so this finds few).
   - `voicetab.py` / `vt.py` — dump the vtable / voice-method table.
   - `inspect.py` — dump the phoneme/word/text buffers after Speak.
   - `stubdis.py` — disassemble the `0x10000` loader stub (Sound Mgr callback
     `0x11a5e`, deferred task cb2 `0x119ec`).

See `../../05-emulation-harness.md` UPDATE 3 for the full pipeline map these
produced.
