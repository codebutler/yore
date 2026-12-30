---
title: "Apps in their own workers on the iOS desktop"
date: 2026-12-21T03:21:53Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq, joyous-quail (Claude Code session 7793b172)"
pr: https://github.com/codebutler/yore/pull/2895
tags: [ios, bun, aot, workers, standalone]
summary: >
  An AOT executable runs no code from disk, so every app that runs its program
  in a worker failed on the iOS desktop. The fix compiles every app's worker
  entry (and the Wren bootstrap three of them need) into the app worker's own
  bundle, found from the manifests, and deletes the host switch that ran those
  apps on the desktop's thread.
---

The iOS desktop from #2870 had a quiet asterisk. Glyphs opened, Atlas drew
its map, and Calc added numbers, but Glyphs and Atlas were not running the
way they run anywhere else. Since #1973 an app whose manifest names a
`worker` entry runs its whole program (`create()`, its views, its handlers)
in a module worker of its own, while the desktop's thread keeps the window,
the layout and the paint. On iOS every such app ran on the desktop's thread
instead, because of one host option:

```ts
appWorkers: false,
```

That option was an honest workaround. This post is about removing it.

## Why the worker could not start the app

The app worker (`sdk/system/apps/internal/worker/app-worker.ts`) is told
which app it is for in its `init` message, and does the obvious thing:

```ts
const module = (await import(message.entry)) as AppModule;
```

`message.entry` is the manifest's `worker` field,
`new URL("./index.ts", import.meta.url).href`. In the browser the service
worker transpiles that file on request. On the JIT desktop Bun reads it from
the checkout. A Bun `--aot` executable reads nothing: it runs only the code
compiled into it, and refuses anything else with `Cannot load …: it isn't in
this executable`. The app worker itself was compiled in (#2839 had taught the
build to find every `new Worker(new URL(...))` start), but the app it was
supposed to load was a file on disk. So the worker started, rejected, and
tore down.

## Not one entry per app

The first idea is the one #2839 already used for module workers: compile
each app's `index.ts` as an entry of its own and rewrite the manifest's URL
to point at it. It would load, and then fail in a confusing way. A
separately bundled entry carries its own copy of the toolkit, the window
system and every `bind*` seam. The app worker binds the file system, the
app runtime, storage and the bus in *its* copies of those modules, then
imports an app whose copies were never bound. The app would find every host
service "unavailable".

The app's program and the app worker have to be one bundle. The audio graph
worker had already solved the same shape for audio tasks
(`audioGraphWorkerEntry` + `servePackagedAudioGraph`): its packaged entry
holds a table of `() => import(...)` thunks keyed by repo-relative path, and
the worker resolves a task's URL against the packaged resource root and
looks it up. Bun inlines each literal dynamic import into the one output
file, so the tasks share the worker's modules.

So the app worker got the same treatment:

- **A loader seam.** `app-entry-loader.ts` sits in front of the two dynamic
  imports in the app worker. Its default is still `import(url)`, so the
  browser and the JIT desktop do exactly what they did.
- **The packaged loader.** `bun-app-worker.ts` binds a loader over a table of
  compiled entries. A URL under the resource root maps to its repo-relative
  path. Anything not in the table rejects by name:
  `The app entry … is not compiled into this app`.
- **Discovery from the manifests.** `app-worker-entries.ts` reads the
  desktop's import graph for object literals with both `module` (every
  manifest has one) and `worker`, and takes the entry from the literal
  `new URL("./index.ts", import.meta.url)` form (or a `const` of it). A
  manifest whose entry it cannot read fails the build with `file:line`, the
  same contract as module workers and audio tasks. On today's tree it finds
  all 25 worker apps, from Atlas to Wrench.
- **One bundle.** `appWorkerEntry(entries)` writes the app worker's packaged
  entry: the app worker, then every app entry as a thunk, all in one
  `Bun.build` output.

With that in place, the `appWorkers: false` option on the iOS host, and the
`DesktopHostPlatform.appWorkers` field behind it, are deleted. The macOS
standalone root keeps its own `allowAppWorkers: false`: a packaged macOS app
already runs one app in an OS process of its own, and that reason still
holds.

## Proving it without the toolchain

Partway through, the iOS toolchain (the fork Bun that targets iOS, its
WebKit, the Skia caches) was gone from disk, and the Simulator could not be
the first proof. Stock Bun can still bundle, so the test builds the real
thing: `appWorkerEntry([fixture])` with the resource-path plugin, into one
file, then spawns it through the real `spawnAppWorker`. One app is in the
table and answers `hello from carried`. The other is a fixture that is
sitting right there on disk but is not in the table, and it must be refused
with the "not compiled into this app" message. That second case is what
proves the packaged loader never falls back to the disk.

The first version of that assertion compared the error message exactly and
failed: the worker's error crosses to the page as its *stack*, so the
message the page sees is the stack text, starting `Error: The app entry …`.
The test now matches the leading line.

## The second URL the worker loads

The first iOS build found 25 entries and Glyphs, Atlas and Text came up in
their workers. A review of the change then asked about the other dynamic
import in the app worker: a `workerWren` app (Scribe, Slide, Wrench) starts
by loading the Wren bindings bootstrap, whose URL the desktop puts in the
worker's environment (`wrenBootstrapUrl`, in `shell/boot-services-full.ts`).
The new loader sits in front of that import too, and the packaged table held
only app entries, so those three apps would have been refused with "not
compiled into this app" the moment they launched. None of the apps tried
on the Simulator so far was one of them.

The build now reads that field as well: any `wrenBootstrapUrl` property
whose value constructs a `new URL(…)` is a definition and is carried; one
that only forwards a value (`options.wrenBootstrapUrl ?? …`) is left alone.
That made 26 entries. Wrench then opened on the Simulator from its app
worker (`imported …/apps/wrench/index.ts`), with no "not compiled" line in
the log. Nothing logs the bootstrap load itself, so that part rests on the
test that the iOS graph carries it.

## On the Simulator

The task listed Glyphs, Calc, Clock, Amp and Atlas. The log is the evidence,
from `yore.apps.workerDebug`, which the app worker writes from inside itself:

```
[apps-worker] imported …/Yore.app/app/apps/glyphs/index.ts 1.9ms
[apps-worker] glyphs ← worker created
[apps-worker] imported …/Yore.app/app/apps/atlas/index.ts 41.0ms
```

Clock's Wren VM, with `yore.wren.bridgeDebug` on, logs its interprets from
its own worker (`[wren-bridge] interpret #4 {"calls":{"gui/toolkit.Window.new":1,…`).

Two things turned up that this change does not fix:

- **On origin/main, opening Atlas crashes the iOS desktop** with "Native
  painter workers require a command-stream drawing target" (#2894; a sibling
  agent hit it too). On this branch Atlas runs in its app worker, the same
  error is caught there and logged as `[painter-worker] …`, and the map
  still draws. The painter-worker gap is still open.
- **Clock, Viewer and Disk Usage fail to launch once Amp is open**, with
  nothing on screen and nothing in the log. On this branch, with only Amp
  open, all three fail (Viewer's app worker starts, but no window appears);
  on origin/main Clock fails after Amp. Clock opens when it is the first app.
  Amp draws its visualizer in a painter worker, so it looks like the same
  painter-worker gap, but that is unproven. The first footprint runs missed it, because the tap
  script read a missing Clock as "opened". Reading every step's screenshot
  caught it, and the measured set changed to apps that open together on
  both builds.

## What it costs

Six apps (Amp, Glyphs, Calc, Sheet, Calendar, Text) were opened from the
Start menu on a fresh install of each build, interleaved, with
`phys_footprint` read after each step. On this branch Glyphs, Sheet,
Calendar and Text each run in their own app worker. On origin/main all
four run on the desktop's thread:

| Build | Idle | Six apps open, settled |
|---|---|---|
| origin/main (run 1) | 106 MB | 331 MB |
| this branch (run 1) | 107 MB | 419 MB |
| origin/main (run 2) | 105 MB | 330 MB |
| this branch (run 2) | 107 MB | 407 MB |

So about 80 MB more for four app workers, roughly 20 MB each: every worker
is its own JavaScript heap with its own copy of the toolkit. That is the
price of keeping an app's program off the desktop's thread. The executable
grows by 70 MB (619 MB to 690 MB) because the app worker's bundle now holds
every worker app.

## The other hosts

Everywhere else the loader's default is still `import(url)`. On the macOS
native desktop (Metal), Glyphs still logs `imported apps/glyphs/index.ts`
from its worker. Its output-damage verification, run alternately against an
origin/main worktree with the same freshly linked Skia library, found 0
mismatches in all four runs (about 250 frames and 11 damage checks each, on
both builds). A packaged macOS Glyphs, which keeps `allowAppWorkers: false`,
draws its full window. In the browser, Glyphs and Atlas each have an app
worker.

## What runs where

It is worth being exact, because the task listed five apps:

| App | Where its program runs |
|---|---|
| Glyphs, Atlas (and every app with a `worker` entry) | The app worker, now on iOS too |
| Calc, Clock | Their `.wap` program's Wren VM, one worker per VM (`thread: "worker"`) — unchanged |
| Amp | The desktop's thread: its manifest names no `worker`. Its audio graph and visualizer run in their own workers |

## Lessons

- **A packaged worker and the code it loads must share a bundle** whenever
  the worker binds seams the code reads. Compiling the loaded code as a
  separate entry gives it its own unbound copies.
- **When the build has to find code, read it where it is declared and fail
  by name.** The manifests already say which entry is a worker entry; a
  build that reads them can refuse a computed URL instead of shipping an app
  that dies at launch.
- **A default that imports and a packaged loader that never does** keep every
  other host unchanged and make a missing entry loud.
- **When you put a seam in front of a call, check every call it now
  covers.** The loader was written for app entries and also took over the
  Wren bootstrap import. Only a review question found that.
- **A tap script that doesn't check the screen measures the wrong thing.**
  Two footprint runs silently had five apps, not six.
