# berrry-wine — the fork, and NO app-specific hacks

`vendor/berrry-wine/` is an x86 + Win32 interpreter written in WAT (the
project was called wine-assembly until upstream renamed it). pc runs
real Win32 PE executables on it (`apps/berrrywine/`). Two rules dominate everything
else in this area, and both were learned the expensive way (PR #802):

1. **The `codebutler/berrry-wine` fork is the source of record. Generic fixes
   go UP to the fork.**
2. **No app-specific hacks in the emulator. Ever.** An emulator implements
   Win32; it must never know which program is running.

## The fork

- **Source of record: https://github.com/codebutler/berrry-wine** (Eric's
  fork). `vendor/berrry-wine/fetch.sh` clones it.
- **NEVER contact the original upstream repo or author, in any way.** Not the
  repo, not issues, not PRs, not comments. Don't "report it upstream" — fix it
  in the fork.
- **Exception: the program catalog reads from berrry.wine.** The Wine app's
  catalog is every program the berrry.wine site runs, so its tooling and the
  app may read that site as a plain asset host: `scripts/build-wine-catalog.mjs`
  fetches the big demos' file manifests and checks each exe is served, the
  icon extractor downloads exes, and installs download program files through
  the preview Worker's `/wine-assembly/` proxy (`wine-assembly.berrry.app`,
  the same files). Read-only GETs of published files only — never post,
  log in, report, or otherwise interact with the site or its author.
- **The catalog's programs are served on purpose.** Win98 accessories,
  Entertainment Pack and Plus! games, screen savers and the game demos are
  historic artifacts; redistributing them is Eric's call and has been made.
  Do not drop a program over its licence. The one exception is a program the
  asset host itself does not serve (the GTA2 demo): the generator leaves it
  out because there is nothing to download.
- **Push generic fixes directly to the fork's `main`. Do NOT open PRs on the
  fork.** Commit, verify (below), push.
- **Nothing in the fork may mention pc or Yore** — not code, comments, tests,
  docs, commit messages or file names. The fork's work is meant to go back to
  upstream berrry-wine, so it must read as a standalone emulator. Say "a
  host" or "an embedder" where pc is the one meant. Before every push to the
  fork, grep the diff and the new commit messages:
  `git log --format=%B <old>..HEAD; git diff <old> | grep -i -E "\byore|\bpc's|\bin pc\b|codebutler/(pc|yore)"`.
- **The fork is where emulator fixes belong — never a pc-local Wine patch
  stack.** The fork owns the whole `ws2_32` surface and carries connections
  as vln/1 frames on a virtual LAN wire; its optional uplink
  (`ctx.netUplink` + `ctx.vlanWire`) is where pc plugs in, and
  `apps/berrrywine/worker/uplink.ts` relays those streams to Yore's vnet/Wisp
  seam. Keep
  `vendor/berrry-wine/patches/` absent. If standalone behavior must change,
  change the fork first.
- **Order matters: fork-first.** Land the fix upstream in the fork, then
  re-vendor. Re-vendoring first and re-porting fixes as pc patches is backwards
  (it strands generic work in pc and invites regressions).
- Local dev loop for the fork: `bash tools/build.sh` (the WATX build of
  `src/main.watx`, plus its layout/census gates), `node test/run.js --exe=<exe> [--png=out.png]`, `npm run test:smoke`.
  Rich tracing already exists — `--trace-api`, `--trace-gdi`, `--trace-dc`,
  `--trace-host=`, `--count=`, `--break-api=` — **use it before adding any
  `console.log`**.
- **In the browser, `localStorage["yore.berrrywine.userTrace"]="1"`** (or a
  category mask: 1 = non-client presses, system commands and window icons
  set, 2 = menus, 4 = every window-icon lookup, 8 = a canary on the class-slot
  table right after the paint scratch ring) turns
  on the same two traces as the runner's `--trace-input` + `--trace-user`:
  `[wine-input]` lines for the renderer's routing of each press and
  `[user-trace]` lines for USER's handling of it. They log from the guest
  worker, so read them in DevTools with the worker's context selected (or
  attach over CDP with auto-attach to workers; agent-browser's `console`
  only shows the page). Reach for it on "I clicked it and nothing happened".

## NO app-specific hacks — the hard rule

The emulator's job is to implement x86 + Win32 semantics correctly. It must
behave identically no matter which program is loaded. **Banned outright**, in
both `vendor/berrry-wine/` and pc's `apps/berrrywine/`:

- Matching on a window title, class name, or module/exe name to change behavior
  (`/Comic Chat/i.test(win.title)`, `if (exe === "putty.exe")`, …).
- Driving an app's UI for it: synthesizing clicks on its buttons, pressing its
  menu items, seeding rows into its list controls, filling its dialogs.
- Repositioning or resizing an app's own child windows/panes on a timer to
  "fix" its layout.
- Injecting synthetic protocol traffic so an app appears to work (fake IRC
  JOIN/353, fake responses).
- Per-app parks/soft-holds/retry loops keyed to one program's control flow.
- Patching an app's bytes (PE patches) to dodge an emulator bug.

**Naming vs detecting.** It is fine — encouraged — to *name the app that exposed
a gap* in a comment: "PuTTY's terminal paints with `ETO_OPAQUE`, which we
ignored". That's provenance. It is never fine for code to *detect* that app at
runtime and branch. Comments may say "PuTTY"; `if` statements may not.

**What to do instead:** find the Win32 behavior we get wrong and implement it
generically (`ExtTextOut` must honor `ETO_OPAQUE`; `SetWindowLong` positive
indices must not alias `GWL_USERDATA`; a `ListView` must store items). If you
can't, **leave the app broken and say so plainly.** A half-working app with
honest gaps beats a demo propped up by puppeteering — the puppeteering rots,
hides the real bug, and fights the guest's own correct behavior.

**Worked example (the one that motivated this file).** Comic Chat was made to
"work" by ~161 lines inside `host.js`: pressing its "Go To" button, seeding
`ComicGuest` into its member list, repositioning its panes on repaint timers,
injecting cooked SAY lines, and a soft-hold that hand-drove its message pump.
One of those "fixes" reserved a hard-coded 40px header above the member list —
reserving space for a sibling window that did not exist, and force-fitting the
list into the wrong parent, i.e. actively fighting the guest's correct MFC
layout. It was all deleted. If a feature can only be demoed this way, it isn't
done.

## Where the boundary is

- **Emulator (`vendor/berrry-wine/`, the fork):** x86 execution, Win32/GDI/
  comctl32 semantics, the WAT-native controls, the renderer's window model.
  Knows nothing about pc.
- **pc's app layer (`apps/berrrywine/`):** the pc window, canvas transfer/
  compositing, input, lifecycle, VFS/registry/clipboard/socket bridges.
  Knows nothing about which guest program is running.

## Verification — LOOK at the app, against a reference

Type-clean and "a window painted" prove nothing. A partial render is the trap:
pc's PuTTY looked plausible (labels, edits, a listbox) while missing its tree,
every radio and every button.

1. **Get a reference render from a known-good rev** before judging a change —
   `git worktree add /tmp/pc-ref origin/main`, serve it on a second port
   (`python3 dev-server.py 8001`), render the same app, and compare
   side-by-side. "Looks reasonable" is not a baseline.
2. **The fork's own runner is the fastest oracle for "engine or pc?"**
   `node test/run.js --exe=test/binaries/<app>.exe --png=out.png` (needs
   `npm i pngjs --no-save`). **If the fork renders the app correctly and pc does
   not, the bug is pc-side integration — stop editing the emulator.** That one
   command replaced hours of wrong patch archaeology.
3. **Read the PNG.** Enumerate what the app *should* show and check each item.
4. `--trace-api=CreateWindowExA` tells you whether a missing control was never
   created vs created-but-not-painted. Those have completely different causes.

## Known pc-side seam: child surfaces must be composited

The renderer gives **Button (incl. radios and group-box frames), TreeView and
ListView** their *own* per-control canvases (`_usesOwnWindowSurface` in
`lib/renderer.js`) so a parent repaint can't erase them, then blits them from
`_repaintOnce` via `_compositeChildSurfaces(parent, transform)`.

pc **replaces `_repaintOnce` wholesale** with its managed compositor (`compose()`
in `apps/berrrywine/worker/guest-main.ts`), because pc fans each guest top-level out
to its own pc window canvas. The renderer draws through `r.surface` (a
`CanvasSurface` over `r.ctx`) in guest-screen coordinates, so `compose()` points
both at each view, translated to the window's crop, and must run every
per-window step `_repaintOnce` runs — `_compositeChildSurfaces` included. It
once didn't, and exactly those control classes vanished from every dialog while
`STATIC`/`EDIT`/`LISTBOX` rendered fine.

**If a whole class of control goes missing after a re-vendor, check this seam
first.** More generally: when pc replaces a vendored entry point, re-check what
that entry point did on the *new* version — the contract can grow.

## Re-vendoring

`bash vendor/berrry-wine/fetch.sh` fetches the exact fork commit pinned in the
script, builds the engine with the fork's `tools/build-compile-wat.js` (the WATX
sources cannot be compiled in the browser any more, so the wasm is vendored
prebuilt), and copies `host.js`, the `lib/` scripts the worker loads, the
region map, `src/api_table.json` and the fonts. It does not apply local
patches. Afterwards:

- Bump the provenance block in `SOURCE.md` (version + date + what moved).
- Run the wine e2e (`scripts/e2e/wine-ws2-surface.mjs`) **and** eyeball PuTTY
  against a reference render. `wine-ws2` is the only CI-gated wine test, so a
  green CI does not mean the UI still renders.
- Confirm `vendor/berrry-wine/patches/` remains absent; any emulator change
  belongs in the fork before the pinned commit is advanced.

**Do not triage patches by grepping the new tree for marker strings.** That
method reported "already upstream" twice while being wrong — it missed ~18
`ws2_32` APIs, then a batch of Win32 fixes — and each miss cost a debugging
cycle. Grep the *behaviour*, or just run the app.
