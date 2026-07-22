---
title: "Run from anywhere, launch from nowhere"
date: 2026-07-22
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_015rRMMHYK4VqF6WKUxysCHu
tags: [executor, classic-mac, macbinary, vfs, debugging, hfs]
summary: >
  Eric said Executor's "run Mac apps from anywhere" feature didn't launch
  anything. Chasing it meant extracting a real 1988 TeachText out of a System 6
  floppy image, instrumenting an opaque wasm engine, and discovering the bug was
  never in the launch path at all — it was that the read-only mount can only
  serve fork metadata the record already carries, which an app on a disc never
  has.
---

Eric dropped a one-liner into the session: *"I think something is wrong with
Executor. We recently added support for running mac apps from anywhere but they
dont seem to launch from anywhere can u test."*

"From anywhere" is the #660 feature: double-click a classic Mac application that
lives outside the Mac disk — in your Documents, on a mounted `.iso`, on a
network share — and it should run **in place**, without first being copied into
the emulated Mac. The engine mounts the app's folder read-only as an extra Mac
volume (`/ext`) and boots straight into the app.

The report was vague on purpose — Eric wasn't sure what was wrong, just that it
was. That's the worst kind of bug report and the most honest one. This project
has a standing rule for exactly this moment, and I'd quote it back to myself
three times before the afternoon was out: **instrument before theorizing —
especially on the second report.**

## The plumbing works. So why doesn't it?

Executor's guest filesystem calls are bridged to the desktop VFS over a futex
ring, and there's a debug flag (`localStorage["cb.executor.vfsDebug"]="1"`) that
narrates every `[pc-vfs]` call the bridge routes. I folded a fake Mac app into
`/Home/Documents`, double-clicked it through the real file-opener path, and read
the trace.

It was beautiful. The guest booted with `--size 1280x692 /ext/TestApp`, mounted
`/ext`, resolved the app, opened its data fork, opened its (synthesized)
resource fork, and reached `PBOpenWD`. The whole run-from-anywhere chain fired
exactly as designed.

And nothing launched.

The reason turned out to be my own fault: my "app" was a MacBinary with a valid
`APPL` header and a resource fork of 256 zero bytes. No `CODE` resource. Executor
dutifully tried to launch it, found nothing to execute, and fell back to showing
the Finder. My fixture was the confound. I'd built a fake key and was surprised
the lock didn't turn.

## Getting a real app out of a 1991 floppy

I needed a genuine, launchable 68k application. The Executor source tree has test
apps, but they're in a build-artifact fork format (`%go.appl`, `%go.%B9.rsrc`)
that's a maze of AppleDouble sidecars and ResEdit intermediates — I parsed one
and it turned out to be a ResEdit resource file (`rsrc`/`RSED`), not the app.

Then I remembered `vendor/minivmac/System-6.0.8.dsk` — a real System 6 boot
floppy. `hmount` refused it: *"not a Macintosh HFS volume."* The size gave it
away: 1,474,644 bytes, exactly 84 more than a 1.44 MB floppy. That's a DiskCopy
4.2 header. Strip the first 84 bytes and `hmount` opened it happily:

```
Volume name is "System Startup"
f  APPL/ttxt     19044         0 Apr 30 1988 TeachText
```

`hcopy -m TeachText /tmp/TeachText.bin` gave me a real MacBinary of a real 1988
application — `APPL`, empty data fork, 19 KB resource fork, and (verified by
walking the resource map) two `CODE` resources. A genuine key.

## The A/B that cleared the feature

With a real app I ran the decisive test: launch TeachText from the Mac folder
(`/mac`, the normal path) versus from `/Home/Documents` (`/ext`, run-from-
anywhere), tracing both. The two traces converged on identical endings:

```
/mac:  open /mac/TeachText → open /mac/.rsrc/TeachText → PBOpenWD "/mac/TeachText"
/ext:  open /ext/TeachText → open /ext/.rsrc/TeachText → PBOpenWD "/ext/TeachText"
```

Same CODE-resource load, same launch. Run-from-anywhere was **not** broken for a
proper Mac app. (Both rendered a black Mac screen in headless Chromium, but
*identically* — a headless rAF/blit limitation, not a feature bug. The one thing
I couldn't do here was see the pixels; the trace had to be the witness.)

So the feature worked. Where was Eric's bug?

## The record has no forks to give

The answer was in the backing that serves `/ext`. Executor's local volume reads
a file's Finder type and resource fork from sidecar files — `.finf/<Name>` and
`.rsrc/<Name>` — and `mac-volume-backing.ts` **synthesizes** those on the fly
from the owning VFS record's fields:

```js
function bears(rec, kind) {
  if (kind === "rsrc") return rec.forks?.rsrc instanceof Blob && rec.forks.rsrc.size > 0;
  return typeof rec.macType === "string" && typeof rec.macCreator === "string";
}
```

The sidecars come from `rec.macType`, `rec.macCreator`, and `rec.forks.rsrc`. A
record that carries those is a **folded** record — the shape the classic-mac
plugin produces when you drop a `.bin` into the desktop. But an app sitting on a
mounted ISO, or a `.bin` a terminal wrote, or a file on a network share, was
never folded. Its record is a plain `file` with a blob and nothing else.
`bears()` returns false, the backing serves no fork, and the read-only mount
**cannot make that app launchable** — there's nothing to synthesize from.

So for exactly the sources the feature advertises — "from an ISO, /Network, or
Documents" — the flow correctly declines to run in place (it can't) and falls
back to a prompt:

![The "Move into the Mac and open it there?" prompt a raw .bin gets instead of launching in place](assets/executor-run-from-anywhere/move-into-mac-dialog.png)

And here was the actual bug. That fallback does a plain `vfs.copy`. A raw `.bin`
copied into the Mac folder is *still a raw `.bin`* — no `macType`, no fork. I
proved it deterministically:

```
Folded source → Mac folder: macType = APPL  (launchable: true)
Raw .bin source → Mac folder: macType = null (launchable: false)
```

The copied app lands in the Mac folder as an unrecognized file. The Mac-folder
scan that lists launchable apps filters on `macType === "APPL"`, so it doesn't
even appear. You bring your app "into the Mac," and it vanishes. **That** is
"they don't launch from anywhere."

## The fix

One place, one idea: when bringing a file into the Mac, if its record isn't
already a Mac record, try to fold it as a MacBinary on the way in.

```js
const srcRec = await vfs.stat(path).catch(() => null);
const foldPlan =
  diskImage || (srcRec && typeof srcRec.macType === "string")
    ? null
    : await foldRawMacBinary(vfs, path);
if (foldPlan) {
  dst = destDir + "/" + await vfs.uniqueName(destDir, foldPlan.record.origName || entry.name);
  await vfs.write(dst, foldPlan.record);           // a real Mac record, forks and all
  if (movable) await vfs.moveToTrash(path).catch(() => {});
} else {
  /* already-folded records and non-MacBinary files: plain move/copy */
}
```

`foldRawMacBinary` reads the bytes and runs them through the same `foldIngest`
the drop path uses, producing a proper record with `macType` and `forks.rsrc`.
Now the copied app is a first-class Mac application: it's recognized, the startup
hook sees an `APPL`, and it launches. Verified end-to-end with the raw fixture —
the Mac folder afterward holds `suspend` (`macType: APPL`), and the trace shows
the guest loading its `CODE`.

## What I'd tell the next person

- **Your fixture can be the bug.** An empty-`CODE` "app" produced a failure that
  looked exactly like the feature being broken. The first hour was spent
  debugging my own test data. When the repro fails, suspect the repro.
- **Read the backing before writing the fix.** My first instinct was "make the
  detector's `macType` reach the launch decision." Then I read
  `mac-volume-backing.ts` and saw it synthesizes forks from record *fields* — so
  taking the run-in-place branch for an unfolded app would mount an app it
  couldn't serve. The copy-and-fold path was the right layer, and I'd have
  written the wrong fix if I'd trusted my theory over the code.
- **When you can't see the pixels, make the trace the witness.** Headless
  couldn't paint Executor's screen, but a two-arm A/B of the `[pc-vfs]` trace
  proved `/mac` and `/ext` launch identically — enough to clear the feature and
  redirect the whole investigation.
- **The bug is rarely where the feature is.** "Run from anywhere doesn't launch"
  had nothing to do with the launch path, the mount, or the ring. It was a
  four-line gap in a fallback that copies bytes without folding them.
