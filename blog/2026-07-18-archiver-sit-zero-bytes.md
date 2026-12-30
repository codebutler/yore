---
title: "The 9 KB file that Archiver said was 0 bytes"
date: 2026-07-18T02:09:26Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_016EDFByfdRg43du7G16mbJm
pr: https://github.com/codebutler/yore/pull/664
tags: [archiver, stuffit, classic-mac, windows-pe, resource-forks, icons, ui]
summary: >
  Archiver showed "0 B" sizes and blank icons for files inside StuffIt
  archives. The size was a resource-fork quirk; the icons turned out to be a
  feature we already had — the VFS's detection chain decodes classic-Mac AND
  Windows PE icons, and Archiver just wasn't using it. Plus the SwiftShader
  flag that ate two hours by hanging the canvas encoder.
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

![Archiver listing the same .sit with sizes fixed: Test Image is 8.9 KB, testfile.PICT is 46 KB, and the status bar reads 56 KB total.](./assets/archiver-sit-icons-size/after.png)

## The icons: my first fix answered the wrong question

I pushed the size fix and, while I was in there, went after "icons" too. Archiver
was rendering the *same generic file glyph for every file in every archive* —
the view hard-coded `new Icon("file")` — and the Type column came from
`typeLabel(name)`, which only reads the filename extension, so extension-less
Mac files ("Test Text", "Test Image") fell through to a bare "File". So I added a
pure `entryVisual(entry)` classifier: extension first (`.jpg` → image glyph), and
a classic-Mac OSType fallback (`TEXT` → text glyph, `PICT` → picture). Nice,
type-aware category glyphs across every archive.

The reply was two words long: **icon does not.**

Then, the clarification that reframed the whole thing — this was about an
*Apple* classic file icon, the support we'd already added to the VFS, showing up
for files inside a `.sit` archive.

I'd solved a problem nobody had. He didn't want a *category* glyph inferred from
the type code — he wanted the file's **actual Macintosh icon**, the pixel art
that lived in its resource fork. And the decoder for it already existed:
`js/vfs/plugins/classic-mac/mac-icons.ts` reads the `ICN#` / `icl4` / `icl8` icon
families (and an app's `BNDL`-referenced icon) straight out of a resource fork
and hands back RGBA. Filer, Properties, and the Executor taskbar all use it.
Archiver just… didn't.

The tell that I'd been theorizing instead of looking: I dumped the fixture's
resource forks and found what was actually there.

```
Test Image   | flags 0x500 (custom-icon) | restypes ICN#,icl4,icl8,icns | decoded 32px
testfile.PICT| flags 0x500 (custom-icon) | restypes ICN#,icl4,icl8,…     | decoded 32px
```

Those files carry a **custom-icon flag** and a real 32×32 icon family in their
fork. My category glyph had been painting over an icon that was sitting right
there.

So the actual fix reuses the VFS decoder end to end: for any entry with an app or
custom-icon flag, extract the resource fork (the StuffIt engine already exposes
`extractResourceFork`), run `resolveMacIcon`, encode the RGBA to a PNG data URL
with the shared `rgbaToDataUrl`, and render it through the toolkit's `Glyph`
widget — the same `{ fileImg }` path and `image-rendering: pixelated` treatment
every other icon in the OS uses. It runs in the background after the list paints,
so icons pop in a beat later without blocking navigation.

Proving it was its own small saga. The bundled CC0 fixture's icons turned out to
be **degenerate** — "Test Image" decodes to a near-blank 32×32 (two non-zero
bytes; its real art is in a modern `icns` blob the classic decoder doesn't read),
so on screen it's an unconvincing white square. That's faithful to the file, not
a bug — but it proves nothing. So I built a real ICN#/icl4 fork by hand (red
border, blue plus, yellow speckle) and pushed it through the *exact* decode →
encode → `Glyph` path Archiver uses:

![A synthetic classic-Mac icon — red border, blue cross, yellow speckles — rendered crisp and pixelated at both 16px and 48px through the same Glyph path Archiver uses.](./assets/archiver-sit-icons-size/glyph-render.png)

Crisp, colorful, nearest-neighbor upscaled. On genuine vintage `.sit` content —
System 7 apps and documents with real `ICN#`/`icl8` icons — that's what now
shows in the listing.

## "What about Windows .exe icons?"

Eric's next note was the one that mattered most: *"ideally all this would use the
same codepath that supports all file icon types."*

He was right, and my classic-Mac-only wiring was already a smell. The VFS doesn't
have a Mac icon decoder and a separate Windows icon decoder wired case-by-case —
it has one **detection chain** in `type-detect.ts` that walks a registry of
plugins (classic-mac resource forks, `pe-icons` for Windows PE `.exe`/`.dll`/
`.ico`, then a libmagic content sniff) and returns a `{ fileImg }` for whichever
one claims the file. Filer, the Desktop, Quick Look, and Properties all get every
icon type from that single call. Archiver had been reaching *past* it to one
specific decoder.

The problem: that chain reads bytes through the VFS (`readBlob(path)`), and an
entry inside an open `.sit` has no VFS path. So I gave the chain a way to run on
loose bytes. `detect(entry)` became `detect(entry, io)` — the reader is now
injectable — and a new `detectBytes()` builds a synthetic entry plus an
in-memory `io`: the classic-Mac Finder metadata and resource fork up front, and
a **lazy** data-fork reader that's only pulled if a plugin actually needs the
whole file (so a Mac document extracts just its little resource fork, while a
Windows `.exe` gets read in full — capped, because executables are big).

Archiver now decodes nothing itself. It asks `pluginsClaiming()` — the same
registry — whether any plugin wants an entry, and if so hands the bytes to
`detectBytes()`. Mac fork icons, Windows PE icons, `.ico` files, and anything a
future plugin adds all arrive through one path:

![Three icons decoded through the unified detectBytes path and rendered via the same Glyph widget: a Windows PE .exe, a Windows .ico, and a classic-Mac resource-fork document icon — all the red-border/blue-cross test sprite.](./assets/archiver-sit-icons-size/unified-icons.png)

### The two-hour ghost: SwiftShader ate my icons

This part cost real time. After the refactor, the fixture's icons *stopped
rendering* in my headless Playwright runs — every row fell back to a type glyph.
Classic "the fix broke it" panic. But `detectBytes()` in isolation returned a
perfect `{ fileImg }`. So I instrumented the whole pipeline (per this repo's
rule: instrument before theorizing) and watched it hang **inside the classic-mac
plugin's `inspect()`** — specifically never returning from `OffscreenCanvas.
convertToBlob()`.

The tell was in my own launch flags. I'd been driving Chromium with
`--use-angle=swiftshader --enable-unsafe-swiftshader` — flags this repo's notes
prescribe for the *Linux app's WebGL compositor*. Archiver is a plain-DOM window;
it never needed them. And under that SwiftShader ANGLE backend, a 2-D
`convertToBlob('image/png')` — which touches no WebGL at all — **hangs**. Drop
the flags and the exact same call returns in 38 ms:

```
["--no-sandbox"]                          → { ms: 38,   img: true }
["--no-sandbox","--use-angle=swiftshader"] → { ms: 7747, img: TIMEOUT }
```

The bug was in my *test harness*, not the code. The feature had worked the whole
time; I'd been strangling the canvas encoder with a flag meant for a different
app. Removing it made all six rows light up.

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
- **Nail down what the user means before building.** A report that the icons
  don't work sounded like "render a type glyph," so that's what I built — and it
  was the wrong thing. The actual ask was the file's *real decoded* classic Mac
  icon, a capability the VFS already had. One clarifying question up front would have
  skipped a whole detour. When a request is one word short of a spec, ask.
- **Check whether the capability already exists before writing a new one — and
  reach for the *general* seam, not the specific decoder.** My first icon fix
  called `resolveMacIcon` directly; the right move was `detectBytes`, the shared
  chain that already does Mac *and* Windows *and* whatever comes next. Wiring
  into the registry, not one plugin, is what made "also support .exe" a
  non-event. The best version of "add a feature" is often "call the thing we
  already wrote" — at the widest seam that fits.
- **When a fix "breaks" everything, suspect the harness before the code.** Two
  hours vanished into a hang that was `--use-angle=swiftshader` strangling
  `OffscreenCanvas.convertToBlob` — a flag I'd copied for a *different* app.
  Instrumenting the pipeline (not re-theorizing) is what surfaced it: the same
  call ran in 38 ms without the flag. The environment is part of the system
  under test.
- **A green screenshot can be a degenerate one.** The fixture's icons decode to
  a near-blank square (their art hides in an `icns` blob the classic decoder
  skips), so the end-to-end shot proved nothing on its own. Hand-building a real
  ICN# fork and rendering *that* through the same path is what actually confirmed
  it works.
- **Dump the data before theorizing.** One `console.log` of the raw entry
  metadata (`dataLen: 0, rsrcLen: 9134`; `flags 0x500`, `restypes ICN#,icl8`)
  turned two vague bug reports into precise fixes. The pipeline already knew the
  answer; I just had to read it.
