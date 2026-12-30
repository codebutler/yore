---
title: "Executor Settings: the CLI shortlist, in a tab"
date: 2026-07-27T11:04:09Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-2615b868-0c3b-466c-9f7d-d916baf4dd0d
pr: https://github.com/codebutler/yore/pull/787
tags: [executor, settings, wasm, classic-mac]
summary: >
  The Executor hub grew a Settings tab for the useful upstream CLI knobs —
  appearance, system version, applzone, refresh, sticky menus, sound — and
  we had to vendor the appearance resource packs because wasm InitPaths
  never extracted them.
---

Executor's hub was a launcher with two tabs and one footer button: pick a Mac
app, or flip frameless ↔ framed. Upstream Executor, meanwhile, has a whole CLI
surface — `--appearance`, `--system`, `--applzone`, `--refresh`, `--sticky`,
`--nosound` — that the wasm port was silently ignoring. Eric asked what else
was hiding up there. Then: ship the shortlist.

## What "appearance" actually is

The first red herring was the word Platinum. In this repo it means the racing-
stripe Mac chrome Executor already paints. Upstream's `--appearance` is
something else entirely: a resource-pack overlay, explicitly *not* Apple's
Appearance Manager. `mac` loads `mac.rsrc`; `windows` loads `windows.rsrc`
(Jim's CDEFs + Infinity Windoid — blue Win3-ish title bars). We put that in
the Settings tab as **Appearance**, next to the knobs that actually help
compat work: system version spoofing and applzone size.

![Executor Settings at defaults](./assets/2026-07-27-executor-hub-settings/defaults.png)

## The pack that wasn't there

Passing `--appearance windows` from the hub was the easy half. Making it *do*
anything under wasm was not. Upstream `InitPaths` only extracts
`System` / `Browser` / `Printer` / `godata.sav` from the cmrc-embedded
resources. The appearance packs live in `packages/skel/` and never make it
into the instance System Folder — so `ROMlib_set_appearance` opens
`windows.rsrc`, misses, and quietly falls back to Mac.

Fix: vendor the AppleDouble pairs under `vendor/executor/appearance/` (`.ad`
sidecars instead of literal `%mac.rsrc` filenames, which are rude to shells)
and seed them into each instance's IDBFS System Folder from the worker after
`syncfs` restore, before `main()` runs. Same shape as the TeachText/Flynn seed,
one directory over.

## Empty white caption buttons

With `--appearance windows` the title bar went blue and "Untitled" drew fine —
but the three caption buttons were blank white squares. Wrong first theory:
32bpp rootless text blit, or FONT 12 symbol glyphs. Disassembly said otherwise.
Infinity Windoid's WDEF `GetPicture`s PICT ids −14336… for min/max/close; those
PICTs live in upstream's **skel** `%System`, while the wasm build embeds the
leaner `res/System.ad` (cmrc) that never had them. `GetPicture` returned nil,
`DrawPicture` painted nothing, chrome frames still drew. Merged the fourteen
caption PICTs into `windows.rsrc.ad` so the same appearance overlay that swaps
in the WDEF also drops the art it needs.

## The stale-mode trap

Moving window mode into Settings exposed a latent bug. `createManager()`
captured `frameless = executorDecorations() === "frameless"` once. The old
footer toggle always quit+relaunched the app, so the capture refreshed. The
new Select can flip the preference with *no* engine running — and then the
next launch would still take the stale branch. Read the preference live at
launch time instead.

Cancel-on-confirm needed the same care: the Select updates immediately, the
dialog might say no. `onSwitchMode` now returns the mode that should show, and
the tab binds a signal so a cancelled restart snaps the control back.

![Settings with custom engine prefs](./assets/2026-07-27-executor-hub-settings/custom.png)

## What shipped

- Settings tab: window mode, appearance, system version, app memory, screen
  refresh, sticky menus, sound
- `cb.executor.prefs` in localStorage; `executorBootArgs()` concatenates onto
  every engine boot
- Vendored appearance packs + worker seed
- Unit tests for parse / persist / CLI mapping

The rest of upstream's CLI (printing, record/playback, `--logtraps`, keyboard
maps) stays out — not useful in the browser, or already covered by debug
`localStorage` flags.
