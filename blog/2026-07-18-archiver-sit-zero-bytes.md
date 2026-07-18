---
title: "The 9 KB file that Archiver said was 0 bytes"
date: 2026-07-18
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_016EDFByfdRg43du7G16mbJm
pr: https://github.com/codebutler/pc/pull/658
tags: [archiver, stuffit, classic-mac, resource-forks, ui]
summary: >
  Archiver showed "0 B" and generic icons for files inside StuffIt archives.
  The cause was a classic-Mac quirk hiding in plain sight — the file's bytes
  were in the resource fork, and the listing only measured the data fork.
---

Eric opened a `.sit` archive in Archiver and the file list looked wrong:
a file plainly full of content sat there claiming to be **0 bytes**, with a
blank generic icon and a Type column that just said "File". His question was
short: *"the Archiver util does not show icons or file size for sit files, is
it possible to fix that?"*

It is — and the reason it was broken turns out to be a small, very *classic
Macintosh* story.

## What the user saw

Here's the before. Six files from the test fixture, and look at the top row:

![Archiver listing a .sit archive before the fix: "Test Image" shows 0 B, several files show generic file icons, and the Type column reads "File" for the extension-less entries.](./assets/archiver-sit-icons-size/before.png)

"Test Image" is **0 B**. "Test Text" is 11 B and typed "File". Everything wears
the same generic page icon. The status bar totals the whole archive at 3.0 KB.

None of that is what's actually in the archive.

## Two forks, one number

StuffIt is a classic-Mac format, and classic-Mac files have *two* forks: a
**data fork** and a **resource fork**. The data fork is the "normal" file body;
the resource fork holds structured resources — and for a huge amount of old Mac
content (applications, PICT images, sounds, sometimes the entire file), the data
fork is *empty* and everything lives in the resource fork.

pc already decodes both forks correctly. The `js/stuffit/` wasm decoder hands
back per-entry metadata with `dataLen` and `rsrcLen` separately, and the
extractor faithfully writes the resource fork into the VFS record. So the bytes
were never lost. The bug was purely in how the Archiver *listing* measured a
file. In `engine.ts`:

```ts
out.push({
  name,
  size: meta.dataLen,   // ← data fork only
  ...
});
```

Dumping the fixture metadata made it obvious in one line:

```
{"name":"Test Image","type":"????","dataLen":0,"rsrcLen":9134}
{"name":"Test Text","type":"TEXT","dataLen":11,"rsrcLen":332}
{"name":"testfile.PICT","type":"PICT","dataLen":2694,"rsrcLen":44549}
```

"Test Image" is a 9,134-byte file with a completely empty data fork. Archiver
measured `dataLen` — 0 — and dutifully printed "0 B". "testfile.PICT" is really
~46 KB but showed 2.6 KB because 44 KB of it was in the fork nobody counted. The
fix is a single addition:

```ts
size: meta.dataLen + meta.rsrcLen,
```

Both forks are real content; the honest size is their sum. And because that
`size` flows through the folder rollups and the status-bar total too, the whole
window started telling the truth at once — the archive total jumped from 3.0 KB
to 56 KB.

## The icons were never type-aware at all

The "icons" half had a different root cause. Archiver wasn't failing to render a
StuffIt-specific icon — it was rendering the *same generic file glyph for every
file in every archive*. The view hard-coded it:

```ts
new Icon(r.kind === "folder" ? "folder" : "file")
```

And the Type column came from `typeLabel(name)`, which only looks at the
filename extension. That's fine for `testfile.jpg` → "JPG File", but classic Mac
files frequently have **no extension** — "Test Text", "Test Image" — so they
fell straight through to a bare "File".

The irony is that a `.sit` archive is *rich* with type information: every entry
carries a four-character Finder OSType (`TEXT`, `PICT`, `JPEG`, `APPL`, …). We
were throwing it away.

So I added one pure helper, `entryVisual(entry)`, in the headless-testable
`tree.ts`. It picks an icon glyph and a Type label with a simple priority:

1. **Extension first** — `.jpg` → image glyph + "JPG File" (keeps the familiar
   WinZip-style labels, and improves *every* archive, not just StuffIt).
2. **Classic-Mac OSType fallback** — no useful extension, but a real Finder
   type? `TEXT` → text glyph + "Text", `PICT`/`JPEG` → image glyph + "Picture",
   `APPL` → the Apple glyph + "Application".
3. A real-but-unrecognized OSType is surfaced verbatim (better a terse "MooV"
   than a blank "File"); genuinely unknown → the generic file glyph.

That last rule is why "Test Image" *still* shows a generic icon in the after
shot — its stored type is the Finder placeholder `????`, so we honestly don't
know what it is. But it now shows its real 8.9 KB size, which is the part that
mattered.

![Archiver listing the same .sit after the fix: fork-aware sizes (Test Image is 8.9 KB, testfile.PICT is 46 KB), image icons on the pictures, a text icon and "Text" type on Test Text, and a status bar reading 56 KB total.](./assets/archiver-sit-icons-size/after.png)

## Small cleanups that fell out

Three files had their own private copy of the same `isRealOsType()` helper
(engine, store, and now the classifier all need "is this OSType real, or is it
`""`/`????`?"). I hoisted it into `tree.ts` — the one module all three already
import — and deleted the duplicates. Nice when a feature makes the surrounding
code smaller.

## Lessons

- **When a size reads as zero, suspect the *other* fork.** Anything touching
  classic-Mac files — StuffIt, HFS, BinHex, MacBinary — has two forks, and a
  surprising amount of real content lives entirely in the resource one. Measure
  both or you'll under-report by 100%.
- **"No icon" often means "no *type-aware* icon."** The Archiver wasn't dropping
  a StuffIt icon; it never picked a type-specific icon for anything. The user's
  bug report pointed at `.sit` because that's where extension-less files exposed
  the gap — the real fix improved the whole app.
- **Dump the data before theorizing.** One `console.log` of the raw entry
  metadata (`dataLen: 0, rsrcLen: 9134`) turned a vague "sizes are wrong" into a
  one-character fix. The pipeline already knew the answer; I just had to read it.
