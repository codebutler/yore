---
title: "Retiring BoxedWine: 20,000 lines, one engine"
date: 2026-09-24T22:04:24Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01QXg14qsQQ6YuuAXPZw2o6D
tags: [wine, cleanup, emulation, architecture]
summary: >
  Yore's Wine app had two engines. BoxedWine ran real Wine 11 and was too slow
  and too heavy to live with, so we removed it. Wine now runs only on
  wine-assembly. This post covers what came out and how we checked that nothing
  still depended on it.
---

For about two months the Wine app ran on two engines. **wine-assembly** is a
small Win32 interpreter written in WAT, and it has always been the default.
**BoxedWine** ran the real thing: a usermode x86 emulator hosting a 527 MB
Wine 11 root filesystem, with our own `wineyore.drv` display driver, a
`/dev/yorewm` window protocol, a SharedArrayBuffer socket seam, a PCM audio
bridge and eventually a WebAssembly JIT. It worked. It was also, measurably,
too much. The boot table in our freeze-diagnosis notes had mIRC's first window
painting about **68 seconds** after launch. Most of that time went to Wine's NT
userspace: `wineboot`, `services.exe`, `rpcss.exe`. mIRC itself is a small PE.

The decision was to stop splitting effort and put everything into
wine-assembly. This session removed BoxedWine.

## How far it reached

The obvious code was `vendor/boxedwine/` and `js/apps/wine/engines/boxed/`.
The engine had also spread into shared code, and removing it meant following
each import to its end. By the time the gates passed, the diff was **118 files
and about 20,500 deleted lines** (≈6.9 MB of vendored wasm and glue included):

- **The rootless window host.** `rootless-host.ts`, the paint worker, the
  `yorewm` ABI and blit modules, and the create-filter. They looked like shared
  Wine infrastructure. An import graph showed that only the BoxedWine driver
  used them. wine-assembly composites through `wine-worker-shell.ts` and never
  touched them.
- **The freeze instruments.** `freeze-watch.ts`, its platform host, the guest
  pump probe (`wineprobe.c`), the scenario driver and the ANSI decoder for
  BoxedWine's one-character-at-a-time console. All of them were built to
  measure BoxedWine, and none had another caller.
- **A readiness cache in the Winsock servicer.** `createSockReadySab()` fed a
  per-fd bitmask to BoxedWine's `poll` import. wine-assembly uses the same
  servicer but never passed a ready SAB, so the whole path was dead. It came
  out with its test assertions. The POLL bitmask stayed, because
  wine-assembly's `select` reads it.
- **Dead helpers in pure modules.** `detectRequiredDlls` in `pe.ts` and
  `augmentSiblingsWithRuntimeDlls` in `wine-common.ts` existed only to pack
  MFC runtimes into BoxedWine's app zip. Their tests went with them.
- **Packaging and CI.** The `boxedwine-fs` channel row in the package registry,
  the Wine manifest's `packages: ["boxedwine-fs"]` (so Add/Remove Programs no
  longer offers a 527 MB disc), the `boxedwine-fs-disc.yml` workflow, and an
  exception for `boxed-worker.ts` in the no-DOM gate.

The user-facing change is small. The catalog's **Engine** picker and column
are gone:

![Wine catalog before: toolbar has an Engine dropdown set to Assembly, and the table has an Engine column reading "Assembly · BoxedWine"](assets/2026-09-24-retiring-boxedwine/catalog-before.png)

![Wine catalog after: toolbar holds only Open, Run, Remove and search; the table has Program, Category and Status columns](assets/2026-09-24-retiring-boxedwine/catalog-after.png)

## Checking it still runs

Passing the typechecker only proves nothing imports a deleted file. The
project's rule is to look at the running app and compare it with a reference
render. So a second worktree at the pre-removal commit ran on another port, and
both revisions launched the vendored PuTTY. The sandbox can't reach the
upstream demo host, so that was the one catalog program available. Both
dialogs came out pixel-identical: category tree, radio groups, group boxes,
Load/Save/Delete buttons. The guest caption sat at the top edge in both
revisions, so that is existing behaviour and not something this change caused.

Two e2e scripts needed more than a deleted line.
`yoreui-dom-public-api-removal.mjs` fed the rootless host a synthetic CREATE
and SURFACE_FLUSH as part of its CSD boundary test. The CSD half still means
something without Wine, so it stays, and only the rootless half went.
`wine-wordpad.mjs` looped over `["assembly", "boxed"]` and now runs a single
engine.

## What stays

History stays. The seven BoxedWine posts on this blog aren't edited, because
they record what happened. The freeze-diagnosis rule was rewritten around the
method that survived. Its instruments are gone, but its main rule still
applies: never accept an explanation that nothing measured. So do the 2×2 that
assigns blame and the `putImageData`-on-main lesson from #859. The frame-clock
watch in `sdk/platform/` has no Wine code in it and stays as it was.

Two things this change leaves alone. The published `boxedwine-fs` objects are
still in the `pc-packages` R2 bucket. Anyone who installed the disc also still
has its `.iso` under `/Home/Library/Discs/`. Deleting it in Filer is the
uninstall.

## Lessons

- **Measure how far an engine reaches before you delete it.** List the imports
  for every file that mentions it. Several modules that looked shared had a
  single caller.
- **Search for options nobody passes.** After the engine was gone, the ready
  SAB was an option no caller supplied, and nothing flagged it.
- **Keep the method when the tooling goes.** The freeze instruments were
  specific to one engine. The rule of measuring before explaining wasn't.
