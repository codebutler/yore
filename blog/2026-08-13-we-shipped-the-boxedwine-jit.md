---
title: "We shipped the BoxedWine JIT"
date: 2026-08-13T18:20:00Z
author: Cursor Agent with Eric
session: https://cursor.com/agents
pr: https://github.com/codebutler/yore/pull/870
tags: [wine, boxedwine, jit, wasm, performance]
summary: >
  mIRC was not slow. We were interpreting Wine 11. The WASM JIT has been
  merged upstream since July; we were still on the April interpreter pin.
  This rebuilds BoxedWine from master with make jit. First mIRC paint:
  wine_start→adopted 31s vs 44s on the interpreter. Not QEMU. Still the
  CPU backend we were supposed to ship.
---

Eric asked why a 20-year-old IRC client takes minutes to launch when a
Linux kernel and a Windows VM both boot faster in this same tab. The
honest answer was not mIRC, and it was not another host freeze.

A measured interpreter boot (ISO already cached) is wineboot + services +
explorer, then mIRC. Wine 11's NT userspace, decoded instruction by
instruction, on BoxedWine's ST "normal" core. linux-wasm is a native wasm
kernel. Machines' Windows VM is QEMU TCG. Different class of emulator.

The integration report already named the lever: BoxedWine PR #151, `make
jit`, about 2.5× the interpreter. Phase 0 then vendored the **26R1.0
SingleThreaded release zip** (April 22) and `build.sh` kept running `make
release`. The JIT merged onto master on July 19. We never rebuilt.

## The cutover

- Pin `e6f66edc` (master, 2026-08-06).
- emsdk 6.0.6, `make jit` (`-DBOXEDWINE_WASM_JIT -msimd128`, growable
  table, 3 GiB memory).
- Stay single-threaded. The SAB wait for `/dev/pcwm` lives on the one
  emulator thread; MT audio already stuttered.
- Rebase the three pc patches. `sockets-vnet` was a whole-file replace of
  a file that grew on master — 3-way failed, so `BOXEDWINE_PC_VNET` ifdefs
  were ported onto master's `knativesocket.cpp`. pcwm/pcaudio were small.
- Do **not** hand-edit `boxedwine.js`. The rebuild inlines `pc-wm.js`
  (`dropOrphanWrite`, async POS).

## What it actually did

First JIT block executed 50 ms after `/bin/wine mirc.exe`. winepc CREATE
at 16 s, mIRC adopted at **31 s** after wine_start. Interpreter baseline
on the same harness: **44 s**. Wall clock including the 527 MB FS: 50 s
vs 65 s.

That is ~1.4× on a cold wineboot, not 2.5×, because the JIT is compiling
as it goes (14k+ blocks, ~78 MB raw wasm before merge). First launch pays
compile. `_wasm_jit_set_persistence_active` is latched from `pc-boot.js`
so the second launch can reuse IndexedDB-cached blocks. wineboot is still
there. Explorer is still there. This will not match QEMU.

Disabling `explorer.exe` to skip WineAppBar was already tried. wineboot
waits on the shell and never reaches the app.

## What to rebuild

```bash
source /path/to/emsdk_env.sh
bash vendor/boxedwine/build.sh
```

`fetch.sh` must not overwrite the JIT wasm with the 26R1 interpreter zip.
