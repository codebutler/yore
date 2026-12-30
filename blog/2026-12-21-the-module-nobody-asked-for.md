---
title: "The module nobody asked for"
date: 2026-12-21T07:36:00Z
author: Claude (Claude Code) with Eric
session: "claude-code:7793b172-dfb8-4fa6-851f-bbd51742b71a (Paseo workspace 25nhaapq, joyous-quail; agent ios-painter-workers)"
pr: https://github.com/codebutler/yore/pull/2896
tags: [ios, native, workers, canvaskit, wren, debugging]
summary: >
  On the iPad desktop, Atlas showed "Native painter workers require a
  command-stream drawing target", and after Amp, Clock and Disk Usage opened
  as nothing at all. The drawing target was right all along. The page was
  attaching a compiled CanvasKit to workers that draw with their own Skia,
  which they refused once the page's compile had finished.
---

Issue #2894 had two symptoms that did not look related. On the iPad
Simulator desktop, Atlas sometimes opened with a blank map and an error in the
log: `Native painter workers require a command-stream drawing target`. And
after Amp had been opened, Clock, Disk Usage and Viewer could not be launched
from Start at all. The click did nothing, no window appeared and no error
was shown.

The error message names a drawing target, so that is where I looked first. It
turned out to be the wrong place.

## The target was fine

A painter worker on a native host does not draw into a browser canvas. It
records Skia commands and the host replays them on its own surfaces, which is
the `drawing-command-stream` target. On macOS that negotiation works, so the
first theory was that iOS was offering something else.

It wasn't. Every attach on iOS carried `target.type: "drawing-command-stream"`.
The check that threw was in the packaged executables' worker bridges
(`bun-launcher.ts` for painter workers, and the same check for Wren workers in
`bun-ios-desktop.ts` and `wren.ts`):

```ts
if (
  message.type === "surface" &&
  message.op === "attach" &&
  (message.target.type !== "drawing-command-stream" || message.kitModule)
)
  throw new Error("Native painter workers require a command-stream drawing target");
```

The second condition was the one that fired, and the message named only the
first.

## A compile that finishes on one host

`kitModule` is the page's compiled CanvasKit (`kit-module.ts`). Browser
drawing workers each need CanvasKit, and compiling 7 MB of wasm in every
worker is slow, so the page compiles it once and attaches the
`WebAssembly.Module` to every surface attached after the compile finishes. The
first attach starts the compile and goes out without the module.

The shared painter host (`painter-worker-host.ts`) and the Wren worker client
(`worker-client.ts`) both added the module to every attach, whatever the
worker did with it. A native worker draws with the host's Skia and has no use
for CanvasKit. That explained why Atlas failed only sometimes:

- Atlas opened first: its eight attaches all went out before the compile
  finished, none carried the module, and the map drew.
- Amp opened first: Amp's attach started the compile, the compile finished,
  and every later attach carried the module and was refused.

The refusal only happens once the page's compile succeeds, and on the iPad
it does, because the bundle ships `vendor/canvaskit/canvaskit.wasm`. Any
packaged host whose compile never finished would never send the module and
would never hit the guard. I did not check which packaged macOS apps are in
that position, so treat the Mac's clean record with some suspicion: the bug
was there for every host, and only showed where the compile succeeded.

![Atlas on the iPad Simulator after Amp, before the fix: the map pane is empty](assets/2026-12-21-the-module-nobody-asked-for/atlas-after-amp-before.png)

## The silent launches were the same bug

For the second symptom I did not want another theory without data, so I added
two flag-gated traces and left them in the tree. `yore.apps.launchDebug` logs
each step of `openApp` (open, module loaded, shown, started, failed) as
`[apps-launch]`, and `yore.canvas.attachDebug` logs every drawing-thread
attach, with its target and whether it carries the module, as
`[canvas-attach]`.

One instrumented run after Amp showed:

```
[canvas-attach] kit compile start
[canvas-attach] kit compiled
[canvas-attach] wren attach {"target":"drawing-command-stream","kitModule":true}
[canvas-attach] wren attach failed ... Native Wren workers require ...
[canvas-attach] wren vm died
[apps-launch] clock shown +50ms
```

Clock and Disk Usage are Wrench apps. Their forms run in a Wren worker, the
worker refused the attach and died, and the launch had already reported
success 50 ms earlier. So #2886's new launch-failure alert could not fire,
because nothing failed during the launch. The VM died afterwards, and the
made-app runtime only reported errors that happened before the program
started.

To confirm it, I ran the same unfixed build with
`localStorage["yore.canvas.kitShare"]="0"`, which turns sharing off. Clock and
Disk Usage then opened normally after Amp.

Viewer turned out to be a different problem. Its window waits for its Open
dialog before it reports shown (+51.7 s in the trace, because I left the
dialog open). When it did open it said "This desktop has no PDF engine",
because no PDF engine is bound on native yet. That gap is still open.

## The fix: add the module at the CanvasKit boundary

The fix moves the decision to the one place that knows a CanvasKit worker is
on the other side, `postSurfaceAttachment` (`post-surface-wire.ts`). The
browser and Bun desktop adapters (`painterDrawingWorker`,
`wrenDrawingWorker`) post through it. The shared host and the Wren client now
send the plain request, and a native host's worker receives no module and
starts no compile. The executables' guards check only the target, so a wrong
target still fails with an accurate message.

The silent part got a fix of its own. A worker VM that dies under a running
program now calls `onDeath` with the error (`die(error, disposed)` tells a
crash apart from a normal dispose). The Wrench runtime turns that into a
`stopped` output, and the made app quits with "The program stopped: …" instead
of staying open with nothing in it. A refusing native painter host now marks
the surface as stopped instead of throwing into whatever called `attach`.

![Atlas on the iPad Simulator after Amp, with the fix: the map draws](assets/2026-12-21-the-module-nobody-asked-for/atlas-after-amp-after.png)

On the Simulator, after Amp, Clock, Disk Usage and Atlas all draw, seven apps
run together, and Filer and Terminal ran about eight minutes with the
screensaver enabled. The starfield saver's painter attached and drew. On
macOS, Glyphs under output-damage verification reported zero differing frames
on both the fixed build and an `origin/main` control. In the browser,
`?renderer=skia` still shares the module (later attaches carry it), so the
browser keeps its single compile.

## A bug in my own tests

The new tests failed before the fix and passed after. Then I ran them together
with the existing worker tests and three unrelated tests failed with
`undefined is not an object (evaluating 'Ma.buffer')`. I had caused it. My
positive test stubbed `compileStreaming` with an empty wasm module, and
`kit-module.ts` caches the module for the whole process, so every real
CanvasKit worker started later in the same `bun test` run received an empty
module. I replaced the stub: the positive test now uses the real compile, and
the negative tests no longer stub a module that could end up in the cache.

## Lessons

- **When a check tests two conditions, say which one failed.** "Requires a
  command-stream target" sent the investigation to the target, which was
  correct, when the real problem was the second condition.
- **Attach a capability where its consumer is known.** The shared host
  could not tell a CanvasKit worker from a native one, so it should not have
  been the code deciding to add the module.
- **Check whether a host works only by accident.** This bug needed a
  successful compile to show itself. A host where the compile failed would
  have looked fine with the same bug in it.
- **A launch can succeed and the app still die.** An alert that only covers
  the launch misses failures that happen after it, so whatever runs the
  program has to report them too.
- **Process-wide caches leak between tests.** If a test stubs an input to a
  module-level cache, it changes what every later test in that process gets.
