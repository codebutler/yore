# MacinTalk 3 emulation harness

A from-scratch **Musashi (68k) harness** that loads the real MacinTalk 3
SoftVoice synthesizer **component** and runs it, implementing the small Mac
Toolbox subset the engine needs (Memory/Resource/Component/Gestalt/SysEnvirons/
Sound/Time managers). See `../05-emulation-harness.md` for the full reverse-
engineering record and current status.

**Binaries are NOT in the repo** (Apple/SoftVoice licensing). You supply them.

## Files

- `harness.c` — the native (Linux) harness: 68k memory, line-A trap dispatch via
  the vector-10 sentinel + instruction hook, the Toolbox subset, and a driver
  that calls the component's selectors and logs everything.
- `resfork.py` — minimal classic-Mac resource-fork reader (AppleDouble `._*` /
  `.rsrc`). Lists/extracts resources by type+id.
- `dump_resources.py` — extract every resource of an engine/voice to `res/` and
  emit `res/manifest_mt3.txt` (the `TYPE\tID\tFILE` table the harness loads).

## Setup

```sh
# 1. Get the engine + voices (forks intact), extract with The Unarchiver:
sudo apt-get install -y unar
unar -o extracted speechvoicesexport   # voices + Speech Manager
unar -o extracted macintalk2           # MacinTalk 2 + MacinTalk 3

# 2. Fetch Musashi and build its opcode tables:
mkdir musashi && cd musashi
for f in m68k.h m68kconf.h m68kcpu.c m68kcpu.h m68kdasm.c m68kmake.c \
         m68k_in.c m68kfpu.c m68kmmu.h; do
  curl -sO "https://raw.githubusercontent.com/kstenerud/Musashi/master/$f"; done
mkdir -p softfloat && cd softfloat
for f in milieu.h softfloat.h softfloat.c softfloat-macros softfloat-specialize; do
  curl -sO "https://raw.githubusercontent.com/kstenerud/Musashi/master/softfloat/$f"; done
cd ..
# Musashi's master pulls MAME's mamesf.h (not in the repo). Provide the int
# typedefs softfloat needs (see 05-emulation-harness.md), matching m68kcpu.h's
# uint64 = unsigned long long, and define LIT64(a) a##ULL.
sed -i 's/M68K_INSTRUCTION_HOOK       M68K_OPT_OFF/M68K_INSTRUCTION_HOOK       M68K_OPT_ON/' m68kconf.h
gcc -O2 -o m68kmake m68kmake.c && ./m68kmake . m68k_in.c   # -> m68kops.c/.h
cd ..

# 3. Extract the engine's resources + manifest:
python3 dump_resources.py "extracted/MacinTalk 3.rsrc" mt3_   # -> res/

# 4. Build + run:
gcc -O1 -w -I musashi -I musashi/softfloat -o harness harness.c \
    musashi/m68kcpu.c musashi/m68kops.c musashi/m68kdasm.c \
    musashi/softfloat/softfloat.c -lm
./harness
```

## Status

`Version` returns cleanly; `Open` runs the full engine init and currently faults
late on a frame-corruption bug traced to a stubbed Component Manager dispatch
selector / uninitialized guarded structure. Next: finish `Open`, add the Time
Manager pump + Sound Manager PCM capture, drive `Speak`, emit a WAV, then port to
wasm. Full detail in `../05-emulation-harness.md`.
