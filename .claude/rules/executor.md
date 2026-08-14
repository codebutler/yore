# Executor — the fork, and NO app-specific hacks

`vendor/executor/` is Executor 2000 built as wasm — a 68k Mac Toolbox /
QuickDraw reimplementation (the Wine of classic Mac OS). pc runs classic Mac
apps on it (`js/apps/executor/`). Same two rules as Wine (#802):

1. **The `codebutler/executor` fork is the source of record. Generic fixes
   go UP to the fork.**
2. **No app-specific hacks in the emulator. Ever.** An emulator implements
   the Mac Toolbox; it must never know which program is running.

## The fork

- **Source of record: https://github.com/codebutler/executor** (Eric's fork of
  `autc04/executor`). `vendor/executor/build.sh` clones it.
- **Generic Toolbox / QuickDraw / TextEdit / Window Manager / Dialog Manager /
  Appearance Manager / MacTCP-driver fixes belong in the fork**, not in
  `vendor/executor/patches/`. Open a PR on the fork, merge, then re-vendor
  (bump `EXECUTOR_REF` in `build.sh` and rebuild wasm).
- **Order matters: fork-first.** Land the fix in the fork, then re-vendor.
  Re-vendoring first and re-porting fixes as pc patches is backwards.
- **pc's `vendor/executor/patches/` must stay empty.** Wasm submodule glue
  (`syn68k` / `PowerCore` / `multiversal`) lives in the fork under
  `patches/wasm/` and is applied by `scripts/apply-wasm-patches.sh` after
  submodule init. The only pc-side build steps are orchestration (`build.sh`)
  and the emscripten glue codemod (`patch-glue.mjs`) — neither is an emulator
  behaviour patch. If you're about to add a `.patch` here, stop: it goes in
  the fork (or it is a real pc-only host bridge that a standalone build could
  not want — and today there is none).
- MacTCP (`.IPP` veneer), the rootless `yorebridge`, scrap ↔ clipboard, colour
  dialogs, menubar gap, TextEdit metrics, Platinum AM, wasm submodule patches —
  **already live in the fork**. Do not reintroduce them as pc patches.

## NO app-specific hacks — the hard rule

Banned in both the fork and `js/apps/executor/`:

- Matching on a window title, creator code, or app name to change engine or
  host behaviour (`macCreator === "WLOP"`, `if (name === "Wallops")`, …).
- Per-app framed/rootless carve-outs, bpp overrides keyed to one program
  inside the **engine**, or guest-binary patches that dodge an emulator bug.
- Driving an app's UI for it; injecting synthetic protocol traffic so an app
  appears to work.

**Naming vs detecting.** Fine to name the app that exposed a gap in a
*comment* ("Wallops's dnr.c uses Get1IndResource"). Never fine for code to
*detect* that app at runtime and branch. Comments may say "Wallops"; `if`
statements may not.

**Guest binary seeds** (`vendor/executor/apps/*.bin`) may carry packaging
fixes that are true of the binary on a real Mac (e.g. setting the SIZE
32-bit-clean bit when the app is 32-bit clean). They must **not** patch
around missing Toolbox behaviour — fix the fork instead. If you can't,
leave the app broken and say so plainly.

**Manifest metadata is not detection.** A hub seed entry may declare
`bpp: "1"` for MacPaint as launch metadata the host passes through as
`--bpp`. That is configuration, not `if (creator === "MPNT")` inside the
emulator. Do not grow that into engine branches.

## Where the boundary is

- **Emulator (the fork):** Toolbox, QuickDraw, TextEdit, Window/Control/Menu/
  Dialog/Appearance Managers, MacTCP driver, rootless buffer bridge, wasm
  port. Knows nothing about individual pc apps.
- **pc's app layer (`js/apps/executor/`):** hub, settings, per-instance
  lifecycle, VFS seeding, MacTCP *servicer* (SAB → host sockets), rootless
  window mounting. May pass CLI flags (`--appearance`, `--bpp`) from prefs;
  must not special-case guests beyond honest launch metadata.
