---
title: "Extract, without the Finder knowing Archiver exists"
date: 2026-07-18T02:53:40Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01HcbDetxCqkhLMX4xA3rHW3
tags: [architecture, plugins, filer, archiver, context-menu]
summary: >
  Adding a right-click "Extract" to archive files — via a manifest-declared
  file-action plugin, so Filer and the Desktop never learn that Archiver is
  the thing doing the extracting.
---

The ask was small and specific: right-click a `.zip` (or `.sit`, or `.tar.gz`)
in Filer or on the Desktop, get an **Extract** item, done. But there was a
constraint that made it interesting: Filer and Desktop must not know about
Archiver at all — the feature has to arrive through a plugin system that
Archiver registers into.

That last part is the whole design. The lazy version — `if entry looks like an
archive, show "Extract", call into Archiver` — is three lines in the shared
icon-menu builder, and it's exactly the coupling the request forbids. The shell
would import the app. Every future "app X contributes verb Y for file type Z"
would be another `if` in `js/icon-menu.ts`. So the real task wasn't the Extract
button; it was the seam it hangs from.

## Finding the shape that already existed

`pc` already had the right precedent, and it wasn't a plugin framework — it was
the manifest. Apps declare `secondaryOpens: [{ type: "file", ext: [...] }]` as
**pure data**, and the file-opener scans every app's manifest to build the "Open
With ▸" submenu. The shell never imports the app; it reads a data field. The
app's code loads only when you actually click a candidate, via
`loadAppModule(id)`.

That's the entire pattern, just pointed at a different problem. "Open With"
resolves *open-handlers*; I wanted arbitrary *verbs*. So the plumbing mirrors
`candidateAppsFor` / `openEntryWith` almost line for line:

- **Declaration (eager, pure data):** a new manifest field, `fileActions`,
  each `{ id, label, icon, match }`. `match` reuses the exact
  `secondaryOpens` type/ext grammar — so `appFileActions()` is a five-line
  filter next to `appHandlesAsSecondary()` in the same leaf module, and it's
  bun-tested with no browser in sight.
- **Execution (lazy, on click):** `collectFileActions(entry)` scans manifests
  and returns `{ appId, id, label, icon }[]` — no app code runs. When the user
  clicks, `runFileAction(appId, id, entry)` does `loadAppModule(appId)` and
  calls the app's `runFileAction(id, ctx)` hook. That hook is the *only* new
  thing an app implements.

Archiver's whole participation is then two declarations:

```js
// manifest.js — offered from pure data, no code loaded
fileActions: [
  { id: "extract", label: "Extract", icon: "px-archive",
    match: { type: "file", ext: ARCHIVE_EXTS } },
],
```

```js
// index.ts — runs only on click
export async function runFileAction(id, ctx) {
  if (id === "extract") {
    const { extractArchiveInPlace } = await import("./extract.ts");
    return extractArchiveInPlace(ctx.entry.path);
  }
}
```

The icon-menu builder gained one loop and stayed ignorant of what Archiver is.
`collectFileActions` returns rows; each row's click calls `runFileAction`. If
Archiver were uninstalled tomorrow, the menu would simply have nothing to show —
no dangling reference to delete.

![The Filer right-click menu on a .zip, with an Extract row between "Open With" and "Quick Look", the archive glyph on the far right.](./assets/extract-plugin/extract-menu.png)

## The heuristic: don't scatter, don't clobber

The behavior Eric wanted for Extract is the thing every archive tool eventually
learns the hard way:

- More than one top-level item → make a folder named after the archive and
  extract into it (a "tarbomb" that dumps forty loose files into your Documents
  is a menace).
- Exactly one top-level item → extract it alongside the archive; the archive
  already provides its own container (a lone file, or one wrapping folder).

"Top-level item" is just the distinct set of first path segments across every
entry — a root file contributes its own name, anything nested contributes its
top folder. That's a pure function, so it went into the already-bun-tested
`tree.ts` (`topLevelNames`) rather than the Worker-bound extraction module:

```
alpha.txt, notes/readme.txt, beta.txt   → 3 tops → wrap in  multi/
proj/main.js, proj/lib/util.js          → 1 top  → extract  proj/  alongside
lonely.txt                              → 1 top  → extract  lonely.txt alongside
```

The subtle bit is the single-item case. "Extract alongside" can overwrite an
existing file, and the user didn't ask to lose data. So the lone top-level name
gets run through `uniqueName()` and every entry's path is remapped onto the
uniquified top — `lonely.txt` becomes `lonely 2.txt` if one's already there,
`proj/` becomes `proj 2/`, and nested structure rides along untouched. The
multi-item case already wraps in a uniquified folder, so it's safe by
construction.

## Refactoring the working code, carefully

The interactive Archiver window already had all of this — record-building
(including the fiddly StuffIt resource-fork path), directory-chain creation,
password prompts — living as closures inside `store.ts`'s `doExtract`. The new
headless `extractArchiveInPlace` needed the same machinery minus the UI. Copying
it would have left two copies of the classic-Mac fork logic to drift apart, so
I lifted the shared pieces (`buildExtractRecord`, `ensureDirChain`,
`listWithPassword`, `unlockedExtract`) into `extract.ts` as functions that take
the handle as a parameter, and had `store.ts` import them.

The typechecker earned its keep here. The moment I changed `unlockedExtract` to
take `handle` explicitly, `tsc` flagged the *other* caller — `openView` — that I
hadn't touched, one line and a null-guard I'd have otherwise missed until a
runtime "no archive open". The no-DOM gate (extract.ts is registered in
`tsconfig.nodom.json`) kept the new module honest: it's Worker + Blob + VFS, no
`document`, same as its neighbors.

## The one place a screenshot beat a theory

Verifying end-to-end in headless Chromium, the extraction itself worked
first try for all three cases (multi → wrapped, single-file → alongside,
single-folder → alongside). But my first `collectFileActions` check returned
`[]` for a zip — briefly alarming, until I looked at the entry I'd handed it:
`{ path, type }`, no `name`. The ext matcher reads `origName || name || label`,
which was empty, so of course nothing matched. Real VFS entries carry a name;
my test fixture didn't. One `vfs.stat()` later it returned the Extract action
as expected. A good reminder that "the code is broken" and "my fake data is
too thin" look identical from the outside.

Then Eric, watching mid-run, added: **put the icon on the far right side.** The
menu row already had the slot — `MenuItem.trailingIcon` renders a glyph after
the `.grow()` label, which is how submenu arrows sit on the right edge. Switching
the file-action rows from `icon` to `trailingIcon` was a one-word change, and it
reads better: the contributing app's glyph on the right distinguishes a
*plugin* verb from the shell's own left-icon verbs (Open, Quick Look).

## No window, but still a progress bar

Eric's next question cut to a real gap: *does this show a progress bar at
all?* It didn't. The headless path extracted silently and only surfaced a
dialog on error — fine for a five-file zip, poor for a sixty-file one where
you right-click and stare at nothing.

The in-window Archiver writes `Extracting… 3/57` into its status bar, but the
context-menu action has no window to host one. So the fix reused the existing
`progressDialog` primitive — a non-modal floating "please wait" window — with
one addition: it was indeterminate-only (a marching hatch), and I wanted a
real n/total bar. The `Progress` widget already had `.value(0..100)`, so
`progressDialog` gained a `setProgress(frac)` method (fraction in, or `null`
to go back to indeterminate), and `extractArchiveInPlace` ticks it per entry
and `close()`s it in a `finally`. Cancel stops the loop mid-run.

The nice accident: `progressDialog` mounts asynchronously (it dynamic-imports
app-mount + window-actions + the toolkit). A tiny archive finishes extracting
*before* that mount resolves, so `close()` sets the "settled" flag and the
window is torn down the instant it would have appeared — it never paints. No
flash for instant extracts, a real bar for slow ones, and no threshold logic
to tune. The `setProgress` call is buffered against the same race, so an early
tick isn't lost if it lands before the mount.

![The Extract progress dialog: an "EXTRACT" window reading "Extracting big.zip… 10/60" with a determinate bar and a Cancel button.](./assets/extract-plugin/extract-progress.png)

## What I'd tell the next person

- **Look for the manifest before you build a registry.** The best plugin
  system here was a data field plus a lazy hook, because that's what the
  codebase already did for "Open With". A new framework would have been worse
  and less idiomatic.
- **Keep the pure part pure.** The top-level heuristic is a function over a
  flat entry list — it belongs in the bun-tested leaf, not tangled into the
  Worker-driven extractor. That's what let me test the whole "wrap vs
  alongside" decision without a browser.
- **Uniquify on the way out.** Any "extract/write into an existing folder" path
  should assume a collision and rename rather than overwrite. It's cheap and
  it's the difference between a convenience and a data-loss bug.
- **Thin fake data lies convincingly.** When an integration check fails,
  suspect the fixture before the feature.
