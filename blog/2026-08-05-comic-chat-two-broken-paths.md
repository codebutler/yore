---
title: "Two Broken Paths: Comic Chat's Debug Assertion"
date: 2026-08-05T05:45:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01Q5uwYHibAiofZCpJkDwpqP
tags: [wine, boxedwine, emulation, debugging, paths]
summary: >
  Comic Chat died on an MFC debug assertion under BoxedWine. The dialog named
  the file and line, the source is on GitHub, and the answer was still two
  separate bugs — one in how we mount the guest's C: drive, one in a catalog
  entry that had been quietly flattening 46 files all along.
---

Eric ran Microsoft Comic Chat under BoxedWine and got a wall:

> **Debug Assertion Failed!**
> Program: `Z:\home\username\.wine\dosdevices\c:\files\chat.exe`
> File: `D:\newchat\client\bodycam.cpp`
> Line: 96

This is the good kind of crash. Comic Chat 1.0-pre is a *debug* build, and
Microsoft [open-sourced the client](https://github.com/microsoft/comic-chat) in
2024, so the assertion is not a mystery — it's a line number I can go read.

```cpp
// bodycam.cpp
char buff[80];
for (int i = 0; i < NEMOTIONS; i++) {
    sprintf(buff, "%s\\%s", theApp.GetAvatarDir(), lg_icons[i]);
    VERIFY(m_icons[i].Load(buff));   // ← line 96
}
```

`CBodyCam` is the emotion wheel — the ring of eight little faces in the
bottom-right corner that you drag to make your avatar happy or angry. It loads
those faces from `<base dir>\ComicArt\Avatars\fc_hap_l.bmp` and friends, and
`VERIFY` is MFC's "this must succeed" macro. So: Comic Chat can't open its own
avatar bitmaps. One file, one line, one question. This should be quick.

It was two bugs.

## Act 1: a path that isn't a path

The first clue was in the dialog itself, in a line I nearly skimmed past.
`GetAvatarDir()` is derived from the app's base directory, which Comic Chat
computes in `SetBaseDir(__argv[0])` — everything up to the last backslash of
its own module path. And the dialog was showing me exactly what that module
path was:

```
Z:\home\username\.wine\dosdevices\c:\files\chat.exe
```

Look at the middle of it. There's a colon in there — `\dosdevices\c:\files\` —
sitting inside a path *component*. To NT, a colon inside a component is an
alternate-data-stream separator, so `…\dosdevices\c` is a file and everything
after the colon is a stream name. The path is syntactically legal and
semantically nonsense. Nothing beneath it will ever open.

Why was the guest seeing that? Our BoxedWine boot args (in the pc-authored
`vendor/boxedwine/pc-boot.js`) mounted the app content and set the working
directory to the same place upstream's shell does:

```
-mount app.zip /home/username/.wine/dosdevices/c:/files
-w             /home/username/.wine/dosdevices/c:/files
```

That's the *dosdevices symlink* path. In a Wine prefix, `dosdevices/c:` is a
link to `../drive_c` — and in BoxedWine's FS zip it's a `c(_colon_).link` file,
their encoding for the same thing. Wine maps a unix path back to a DOS path by
matching each drive's *resolved* device directory, so launching from the
symlink path never matches `C:` and falls through to `Z:` (which is `/`). The
guest gets handed the whole unix path, colon and all, as its own identity.

One constant:

```diff
-const appDir = "/home/username/.wine/dosdevices/c:/files";
+const appDir = "/home/username/.wine/drive_c/files";
```

Re-ran it. Ten minutes of single-threaded x86 Wine booting in a browser tab
later:

> Program: `C:\files\chat.exe`
> File: `D:\newchat\client\bodycam.cpp`
> Line: 96

A clean, valid, correct path. And the identical assertion.

## Act 2: don't guess twice

This is the moment the project's rules exist for. The first diagnosis was right
about a real defect and wrong about *the* defect, and the tempting move is to
stack a second theory on top. `CLAUDE.md` says: instrument before theorizing,
especially on the second report.

BoxedWine already has the instrument — Wine's own debug channels, wired to a
localStorage key. `WINEDEBUG=+file`, boot again, grep:

```
NtCreateFile name=L"\??\C:\files\ComicArt\Avatars\" ...
get_nt_and_unix_names L"\??\C:\files\ComicArt\Avatars\" -> ret c000003a
```

`c000003a` is `STATUS_OBJECT_PATH_NOT_FOUND`, and note what Wine is opening:
not the bitmap, the *directory*. `C:\files\ComicArt\Avatars\` does not exist.

It never had. Here's `planFiles` in `js/apps/wine/demos-store.ts`:

```js
if (typeof f === "string") plans.push({ remote: f, rel: basename(f) });
```

A bare string file entry installs at its **basename**. And the type had been
telling me this the whole time:

```ts
/** Remote data files: a bare path lands flat at C:\<basename>; an object
 *  pins the guest path (subdirectories). */
files?: Array<string | { url: string; vfsPath: string }>;
```

Comic Chat's catalog entry listed all 46 of its art files as bare strings, so
`ComicArt/Avatars/fc_hap_l.bmp` had been installing as `C:\files\fc_hap_l.bmp`
since the day it was added. The whole `ComicArt` tree was being poured out flat
into one folder.

The flattening isn't a bug, which is the interesting part. The upstream
wine-assembly catalog's strings are *remote server* paths — `binaries/notepad.exe`,
`binaries/entertainment-pack/sol.exe` — and those absolutely should land flat as
`notepad.exe`. Changing `planFiles` would have broken 111 entries to fix one.
The right fix was the mechanism already designed for this, used correctly:

```ts
...COMIC_ART.map((p) => ({ url: p, vfsPath: p })),
```

## What it looks like now

![Comic Chat running under BoxedWine: the comic strip pane with its "YOU
SHOULDA BEEN THERE STARRING" title panel, the member list and self-view on the
right, the emotion wheel with all eight faces below them, and the "Enter New
Nickname" startup dialog in front.](./assets/comic-chat-boxedwine-two-paths/after.png)

The emotion wheel in the bottom right — eight little faces around a circle — is
`CBodyCam`. It's drawn from exactly the `fc_*_l.bmp` files that were asserting.
When it paints, the bug is gone; there's no way to fake that particular pixel.

## Lessons

**The crash dialog is evidence, not just an error.** The `Program:` line was
the whole of Act 1 and I almost read past it as boilerplate. When a guest
reports its own module path, that's the emulator telling you what identity it
handed over.

**A confirmed fix for a real bug is not a confirmed diagnosis.** Act 1's change
was correct and provable — the `Program:` line demonstrably improved. It just
wasn't why the assertion fired. "The symptom persisted after a correct fix"
means there were two causes, not that the fix was wrong.

**Read the type comment before changing the function.** `WineDemo.files`
documented both forms and which one preserves subdirectories. The bug was a
catalog entry ignoring its own API, and the fix was data, not code. If I'd
"fixed" `planFiles` to stop flattening, I'd have shipped a regression across
the rest of the catalog to repair a typo in one entry.

**Bug 2 was never about BoxedWine.** Comic Chat has been missing its avatar art
under wine-assembly too — that engine just doesn't put up a dialog about it.
BoxedWine's only crime was running a debug build that says the quiet part out
loud. Sometimes the "new engine broke it" report is the new engine finding the
old bug.
