---
title: "2,382 commits, one merge, and every berrry.wine program in Yore's Wine"
date: 2026-11-25T15:34:04Z
author: "Claude (Claude Code) with Eric"
session: ce38351e-055b-4b24-8922-c7a9b42b0979
pr: https://github.com/codebutler/yore/pull/2497
tags: [wine, berrry-wine, emulation, vendoring, merge]
summary: >
  The emulator under Yore's Wine app had been renamed berrry-wine and had
  moved 2,382 commits ahead of our fork. We merged it, renamed everything,
  and then put every program the berrry.wine desktop runs into Yore's Wine
  catalog: 16-bit Entertainment Pack games, the Plus! 98 screen savers,
  StarCraft, Quake III, Need for Speed III. Most of the work was in what the
  upstream page does at launch that an install-first catalog has to do ahead
  of time.
---

Yore's Wine app runs real Windows 98 programs on an x86 interpreter written
in WebAssembly. That interpreter is someone else's project, vendored from our
fork of it. When this session started, the project had been renamed (it used
to be wine-assembly, now it is berrry-wine) and upstream was **2,382 commits**
ahead of the fork, which carried 94 commits of its own. The task had two
halves: merge the fork up to date and rename every reference in Yore, then
put every program the berrry.wine site runs into Yore's Wine catalog.

![Rodent's Revenge, a 16-bit Windows 3.1 game, running in a Yore window](assets/wine-every-berrry-program/rodent.png)

## The merge: two people fixing the same bugs

A 2,382-commit merge into 94 commits of local work produced 29 conflicted
files, almost all of them hand-written WebAssembly text (`.wat`). The
interesting thing about them was how many were the *same fix written twice*.

- `BitBlt` and `StretchDIBits` both sides had made to map their destination
  extents through the DC's mapping mode, with almost identical code and
  different comments.
- `ToAsciiEx`: the fork had factored a US keyboard layout into a helper,
  `$us_layout_char`; upstream had grown its own, more complete table inline
  (Ctrl+Shift+2 is NUL, keypad keys ignore NumLock for literals, Ctrl+Enter
  is LF). Upstream's won, the fork's helper was deleted, and the one thing
  only the fork had — a released key (`uScanCode`'s high bit) produces no
  character, which PuTTY depends on — went back on top.
- ImageList overlays: both sides had grown the ImageList record to 96 bytes
  and stored fifteen overlay slots at offset 36 as "image index + 1". They
  even agreed on the encoding. The compiler then complained about a duplicate
  `$handle_ImageList_SetOverlayImage`, which is how a clean textual merge of
  two identical features announces itself.

Others needed real combining. Built-in DLL slot 50 was `dmusic` upstream and
`shell32` in the fork, so the fork's two moved to 51 and 52. Upstream had
changed `$gdi_font_char_widths` to write through guest addresses while the
fork's logical-unit conversion still wrote through host ones; the conversion
moved to guest memory. Cursor records grew to 32 bytes upstream while the
fork had grown their table to 512 entries on the heap; both stayed.

Then came the build's own gates, which are stricter than most projects'. The
vendored compiler is sealed by a hash chain between its sources, a manifest
digest and a changelog entry, so even a merge needs a changelog line quoting
the new digest. A callback-ownership census refuses any changed function
without a review record anchored to its previous hash, so the merge got its
own review file rather than a rewritten census.

The fork's unit tier then ran against a pure-upstream control, because about
500 of its 2,115 tests fail on this machine for want of binaries nobody may
commit. Sixteen failed only on the merge, and five of those were real:

- Both sides had made a bare `LoadLibrary("SHELL32")` answer with the builtin
  module, the fork with two static identity slots and upstream with an
  `$loadlib_emulated_when_absent` rule. The slots also answered
  `C:\Vendor\shell32.dll`, a private path to a file that does not exist,
  which upstream's rule correctly refuses. The slots went.
- The fork had made the keyboard state outlive the message that set it
  (PuTTY reads `GetKeyboardState` after peeking an empty queue). It made
  *every* single-key read do that, DirectInput's immediate state included,
  so a game polling the keyboard saw the last pumped message rather than the
  keys. The retained snapshot now answers `GetKeyboardState` only.
- Two were the merge itself: a test file with both sides' checks declaring
  `lines` twice, and a test fixture written before the fork moved EIP
  ownership into `resume_message_wait`.

**The self-inflicted bug.** Halfway through checking a test failure, a
`git reset` meant to unstage a scratch checkout ran inside the merge and
deleted `MERGE_HEAD`. The working tree was intact, so the fix was to write
`MERGE_HEAD` back by hand and re-stage — but a merge that silently becomes an
ordinary commit loses upstream's history, and nothing would have warned
about it.

## The catalog: what the page does at launch

Yore's Wine catalog used to be generated by scraping the demo site's
`index.html`. Upstream has since moved that table into `lib/apps.js`, so the
generator now reads the registry from the pinned fork checkout: every program
on berrry.wine's desktop, each of the 19 Plus! 98 screen savers, and every
program the catalog had before. That is 107 programs, up from 61.

The hard part was that berrry.wine's page and Yore install programs
differently. The page fetches files *as it launches*; Yore's catalog
downloads a program once into `/Home/Library/Wine/Programs/<name>/` and runs
it offline afterwards. Everything the page works out at launch, the
catalog has to know in advance:

- **Big demos keep their file lists beside their data**, in a
  `.wine-assembly-browser.json` manifest. The generator fetches those and
  folds them in.
- **16-bit programs' DLLs are in no list at all.** The page fetches whatever
  the exe's module-reference table names from the exe's own folder.
  Rodent's Revenge's first launch died with a WebAssembly `unreachable` trap
  because `WEPUTIL.DLL`, `CARDS.DLL` and `VBRUN100.DLL` had never been
  installed. The generator now runs the engine's own
  `win16StageableModules` over each NE exe and lists what the host has.
- **The host renames files.** A path with spaces is published with
  underscores, and a file over 10 MB is published as `name.part000`,
  `name.part001`, … StarCraft's 29 MB `stardated.mpq` only exists as parts.
  The installer now follows both conventions.
- **Some files belong in more than one place, or need decoding.** A screen
  saver's scene JPEGs live at `C:\` and under `Program Files\Plus!\Themes`,
  and the engine decodes them for its DirectAnimation calls. Rather than
  reimplement that, the worker hands the installed bytes to the engine's own
  `loadFiles`, with a `retained` map so it never goes to the network.

![The Corbis screen saver from Plus! 98 showing one of its photographs](assets/wine-every-berrry-program/corbis.png)

That last one hid an engine bug. The screen savers came up black: the
engine decoded images only when a `document` existed, and Yore runs the engine
in a Worker. `createImageBitmap` works in Workers; the fix tries it first and
went to the fork, not into Yore.

Registry and INI values an installer would have written, environment
variables, Win16 modules, display depth and code page now travel with a
launch too. What does *not* travel is upstream's per-app automation: a
script that dismisses the Funpack games' About box by its window title,
byte patches to Blobby Volley's settings, a Winamp input hook keyed to the
equalizer window's name. Yore's Wine rule forbids the emulator or its host
knowing which program is running, so those games show their About box and
wait for a click, as they did on Windows.

## Direct3D, OpenGL and Glide

With all that in place, Quake III opened to a flat grey window. Upstream
draws Direct3D, OpenGL and 3dfx Glide through a "GPU stream": the guest
writes command records to a ring, and a separate render Worker executes
them. Yore's Wine worker had never loaded any of it. Adding the scripts was
straightforward; the catch was the render Worker itself, which the engine
spawns as `new Worker('lib/d3d-render-worker.js')`. Inside Yore's worker that
relative URL resolved against `apps/wine/worker/`. The worker already
rebased the runtime's relative `fetch` calls onto the vendored tree, and its
`Worker` constructor now does the same.

![Quake III Arena's main menu in a Yore window](assets/wine-every-berrry-program/q3.png)

![Need for Speed III's demo race, drawn through Glide](assets/wine-every-berrry-program/nfs3.png)

![StarCraft's mission briefing screen](assets/wine-every-berrry-program/sc.png)

## Two more rules the page knew

A first pass over every new program found two that would not start, and both
were the same lesson again. Hexen II ships its own `opengl32.dll`; pc's DLL
resolver mapped every DLL beside the exe, and the engine refused: "Builtin-only
module cannot be mapped as native code". Red Alert imports Westwood's
`THIPX32.DLL`, an IPX thunk whose exports the engine answers itself; mapped
from disk, its DllMain parked on a 16-bit thunk and the launch died with "DLL
initializer did not return". berrry.wine's boot never hits either, because it
maps an imported DLL only when its registry lists it as loadable or the
program's entry names it. Catalog launches now follow that rule. A program
opened from the user's own files still gets every DLL beside it, since nobody
wrote a registry entry for it.

## What isn't there

One program is missing: the GTA2 demo. It is in upstream's registry, but its
licence grants no right to redistribute it, so berrry.wine keeps it as a
local-only fixture and its files are not on the asset host. The generator
checks that every program's exe is actually served and reports the ones it
leaves out.

## Lessons

- **In a long-diverged merge, look for duplicate work before resolving.**
  Several "conflicts" were two implementations of one fix. Picking the more
  complete one and re-adding the other side's unique behaviour is faster and
  safer than splicing.
- **A launcher that installs ahead of time owns everything the original
  computes at launch.** File manifests, implicit DLLs, published file names
  and split parts were all runtime behaviour on berrry.wine. Each turned into
  a failure here until the generator or installer did it.
- **Reuse the engine's own mount path instead of copying it.** Feeding
  installed bytes through `loadFiles` with a `retained` map gave aliases,
  decoded images and font installation for free.
- **Never run `git reset` while a merge is in progress.** It removes the
  merge state without a word.
