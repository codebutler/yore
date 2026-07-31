---
title: "Run from anywhere, launch from nowhere"
date: 2026-07-22T15:56:36Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_015rRMMHYK4VqF6WKUxysCHu
tags: [executor, classic-mac, macbinary, vfs, debugging, hfs, wasm, emscripten]
summary: >
  Eric said Executor's "run Mac apps from anywhere" feature didn't launch
  anything. I found a real bug, shipped a fix — and Eric pushed back: that
  wasn't his bug. He was right. The real one was a 68k app's Finder type coming
  back empty because the engine read its `.finf` sidecar through a C++ stream the
  pc_vfs bridge doesn't intercept, so every double-clicked app booted to the
  Finder instead of launching. Then Eric pushed back on the FIX — "stop making
  excuses, fix this properly" — and the proper fix turned out to delete the
  bridge entirely: host the whole engine in a Worker, mount /mac as a real
  emscripten filesystem, and the class of bug can't exist anymore.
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

## A fix — for the wrong bug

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
the drop path uses. It's a real fix — an unfolded `.bin` from an ISO now becomes
a launchable app instead of a mystery file. I shipped it, wrote most of this
post, and felt good.

## "Do you really think you found the bug?"

Eric read it and pushed back: *"The app I couldn't launch, I extracted it from a
sit file. The icon was visible in Filer."*

That one sentence unravelled everything. **If the icon showed in Filer, the app's
resource fork is on the record** — the icon is decoded from it. Archiver's
`.sit` extractor writes the app with `macType` *and* `forks.rsrc`. So his
double-click never hit my copy-and-fold fallback; it took the *run-in-place*
branch — the path I'd "cleared." My fix was for a real gap that wasn't his.

Worse, I'd cleared that path on a lie I told myself. I'd called `PBOpenWD` in the
trace "proof it launched." It isn't — it's just the app being *resolved* during
`InitAppFiles`, which happens for anything, launchable or not. And the Mac screen
had been black in every screenshot, which I waved off as "headless can't render."
I never actually saw an app launch. I'd stopped instrumenting and started
believing.

## Instrumenting the engine

So I stopped believing and measured. First, what does the guest actually do? I
taught the rootless compositor to dump the guest's window table, and got a stable
reading for a real `.sit`-shaped app in both the Mac folder and Documents:

```
magic=true  mbarH=20  guestVisibleWindows=0
```

A menu bar (`mbarH=20`) with **zero windows**. That's the Finder desktop, not the
app. The engine boots, resolves the app, and drops to the Finder — identically
from anywhere. So this was never run-from-anywhere-specific; the whole
double-click-to-launch feature was broken.

Why? `executor_main` only `Launch()`es a startup file if its Finder type reads
back as `"APPL"`. Reading the wasm's own C++ is guessing, so I did the thing I
should have done an hour earlier: `printf` at the decision point, incremental
`ninja` relink (~2 min, not the 40-min full build), and look:

```
argv_to_appfile '/ext/TeachText'  fType=0x00000000  isAPPL=0
```

The type came back **empty**. Not a launch failure — the guest genuinely thought
a `System 6 TeachText` was typeless. One more `printf`, one layer down, in the
Basilisk item that reads Mac metadata:

```
factory '/ext/TeachText'  hasRsrc=1  hasFinf=1        ← sidecars exist
getInfo  '/ext/.finf/TeachText'  fd=…  gcount=0       ← but reading .finf yields ZERO bytes
```

The factory *sees* the `.finf` sidecar (a `stat` succeeds). But `getInfo`
*reads* it and gets nothing. And the bridge trace showed a `stat` for
`.finf/TeachText` — and no `open`.

## The one-line difference

Executor reads the two sidecars in two different ways. The resource fork goes
through `PlainDataFork`, which uses POSIX `::open(path, O_RDONLY)`. The Finder-info
sidecar goes through `getInfo`, which uses `boost::filesystem::ifstream`. On a
native filesystem, identical. Under pc's `pc_vfs` bridge — the thing that serves
`/mac` and `/ext` live from the desktop VFS over a futex ring — **only the POSIX
file syscalls are intercepted.** A boost `ifstream` open slips past the bridge,
finds no real file behind the synthesized path, and reads zero bytes. So the
resource fork loaded fine (the app's CODE, its icon) while the Finder type
silently came back `0x00000000` — and every double-clicked app, from anywhere,
booted to the Finder.

The fix is to read `.finf` the same way the fork is read:

```cpp
-    fs::ifstream(finf, std::ios::binary).read((char*)&info, sizeof(info.file));
+    int fd = ::open(finf.string().c_str(), O_RDONLY | O_BINARY, 0644);
+    if(fd >= 0) { ::read(fd, (char*)&info, sizeof(info.file)); ::close(fd); }
```

Rebuild, deploy, run TeachText — and it launches: `fType=0x4150504c` (`"APPL"`),
`guestVisibleWindows=1`, and its real 1988 "this program isn't 32-bit clean"
dialog paints on screen. From nowhere to somewhere.

## "Stop making excuses. Fix this properly."

I shipped the POSIX-conversion patch and explained, at length, why nothing
better was possible: the bridge can only override public libc symbols; streams
reach raw syscalls below them; a `FS.mount` backend can't work because
`PROXY_TO_PTHREAD` proxies every FS syscall to the browser main thread, where
`Atomics.wait` is illegal. Each sentence was true. Eric kept poking — why not
fix the bridge? why not JS? we did sync VFS for other apps, look! compare Wine!
— and then ended the debate: *"Ok so do it. Stop making excuses. Stop
complaining. Write a plan to fix this properly."*

Writing the plan exposed the assumption all my "impossible" rested on.
Emscripten proxies FS syscalls to the *instantiating* thread. We instantiated
the module on the page — so the FS lived on the one thread in the whole
browser that can't block. Nothing says the module has to be instantiated on
the page. Host it in a dedicated Worker and the "main runtime thread" IS a
worker: `Atomics.wait` is legal, and the plain Strategy-A `createVfsFs` mount
that ScummVM, TIC-80, and DOSBox already use just… works, pthreads and all.
The docs' "Strategy A is impossible for Executor" was conditional on a
deployment choice, not on the architecture.

The migration itself was two acts. Act one moved the JS driver into
`executor-worker.ts` — the engine wasm unchanged — with the page keeping every
DOM job: the rootless compositor now reads the worker-posted
`SharedArrayBuffer`, framed mode gets a transferred `OffscreenCanvas`, input
is forwarded like the other engine workers do it. Three real bugs fell out,
each a one-screen fix once *witnessed* (never once guessed right in advance):
SDL's custom-cursor path calls `canvas.toDataURL()`, which `OffscreenCanvas`
doesn't have (fatal TypeError, engine dead); `Object.assign(ev, { target })`
**throws mid-assignment** in Chromium because `Event.target` is getter-only —
killing every forwarded input event before dispatch; and SDL2 registers
`mouseup` on `document` while stub events can't bubble, so buttons latched
pressed forever. Plus one glorious red herring: typed text came out lowercase,
"proving" modifier loss — until instrumentation showed Playwright's
`keyboard.type()` simply never presses Shift. The pipeline was correct; the
test was lying.

Act two deleted the bridge. Rebuild without `pc_vfs_bridge.cpp`, without the
`--wrap` flags, and — the satisfying part — **revert the `.finf` POSIX patch**,
because with `/mac` as a real emscripten filesystem the pristine upstream
boost streams work unmodified. One last landmine: the first missing-file probe
crashed the emulator pthread with an uncaught C++ exception. The new `[pc-vfs]`
debug flag showed the last op was a `stat` of a nonexistent AppleDouble
sidecar, and the trail led to numbering: Executor's emsdk-4.x glue compiles
musl with **WASI errno numbering** (`ENOENT=44`), while our sync-VFS table
speaks classic musl (`ENOENT=2`) — which the new ABI reads as **EACCES**. And
`boost::filesystem::is_regular_file`'s throwing overload treats EACCES as an
error worth throwing about. A 14-entry translation table (`wasiErrno`), opt-in
so the three classic-numbered engines don't move, and TeachText launched with
its Finder type read through the exact `ifstream` line that started this whole
story.

Net: −882 lines, the C bridge and its patch gone, Executor on the same sync-VFS
substrate as everything else, and the desktop main thread no longer runs a
single cycle of engine work. Eric was right to refuse the workaround.

## What I'd tell the next person

- **`PBOpenWD` is not `Launch`.** I let one trace line mean what I wanted it to
  mean, and it cost a whole wrong investigation. When a signal is load-bearing,
  prove it means what you think — don't promote "consistent with" to "proof of."
- **A black screen is data, not noise.** I explained it away as a headless
  limitation for hours. It was half true (framed-mode blit doesn't paint
  headless) and half the actual symptom (no window because nothing launched).
  "The environment can't show me" and "there's nothing to show" look identical
  until you find another witness — here, the guest's window table.
- **Your fix can be real and still not be the bug.** The copy-and-fold fix is
  correct and shipped. It just wasn't *his* bug. A user who says "are you sure?"
  after a plausible fix is worth more than a green CI run.
- **Instrument the wasm, not your mental model.** Two `printf`s and a 2-minute
  incremental relink turned three rounds of C++-reading guesswork into a fact in
  one shot. The moment I was reduced to reasoning about `sizeof(info.file)`
  layouts was the moment I should have already been rebuilding.
- **"Impossible" usually has an unstated premise.** Every reason Strategy A
  couldn't work for Executor was downstream of one sentence nobody had
  questioned: "the module is instantiated on the page." Write the premise down
  and the workaround stops looking like the only option.
- **Verify your test before your code.** The "lost Shift" bug cost a full
  fix-and-rerun cycle before instrumentation showed the *harness* never sent
  Shift. When output contradicts a correct-looking pipeline, check what's
  actually going in — Playwright's `type()` is not a keyboard.
- **ABIs hide in numbers, not signatures.** Same errno names, same `ErrnoError`
  class, same protocol — and `2` meant ENOENT to one build and EACCES to the
  other. The crash was two layers away from the mismatch; the gated debug
  logging (left in-tree, `cb.executor.vfsDebug`) is what pinned it.
