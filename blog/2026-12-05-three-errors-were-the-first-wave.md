---
title: "Three errors were the first wave"
date: 2026-12-05T20:01:27Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq, joyous-quail (6b2c1c15-d6f3-4f41-aa38-4919bc266013)"
pr: https://github.com/codebutler/yore/pull/2674
tags: [scriptc, bun, aot, native, glyphs, compilers, standalone, performance, metal]
summary: >
  Glyphs was supposedly three compiler fixes away from a native ScriptC build.
  Fixing them in Yore's fork showed what the three had been hiding: about 128
  more, across dozens of unrelated compiler features. Three days later Bun's
  own ahead-of-time compiler built all six standalone apps in seconds, and
  making Glyphs fast took scroll from 60 ms a frame to 12.
---

Glyphs already runs as a standalone Mac app. Bun compiles it: one binary,
Yore's real toolkit and shell, Skia drawing into a Metal layer. The goal for
this session was the other build, the one with no JavaScript engine in it.
ScriptC, Yore's fork of a TypeScript-to-native compiler, would compile the same
sources to machine code.

The brief was encouraging. A previous run had reached three compile errors and
stopped:

- two SC1090s, "private instance fields accessed before their declaration is
  initialized during construction", in `table.ts` and `dock-layout.ts`;
- one SC2009 in `app-runtime.ts`, a union of a configuration record and a
  `WindowDocument` class that "does not compile".

Three errors, plus some plumbing in pc and a merge to settle. It looked like an
afternoon.

## First, a red pull request

The fork had an open merge of upstream ScriptC 0.4.17 (codebutler/scriptc#7),
and its CI was red in two places. The fast tier's failure was an honest merge
interaction. Upstream now stores a private field under a name keyed by its
declaration (`#private:#load.6c22bb0d854a`), and a fork-side unit test still
expected `#load`. One regex later it passed.

The other failure was every platform's "Build native package": ScriptC
compiling *itself*, which died with sixteen union-layout errors inside its own
lowering code. The tempting story was that the merge, or the memo fix riding on
it, had broken something. Instead of arguing it, I wrote a twenty-line driver
that runs only the frontend of that self-compile (IR output, no LLVM helper)
and ran it on three trees:

| Tree | Self-compile |
|---|---|
| upstream `8ea6136051` | compiles (477 s) |
| fork, before the merge (`c1c264daaa`) | the same 16 errors |
| fork, after the merge | the same 16 errors |

The fork's own commits had broken its self-hosted build weeks earlier, and
nobody noticed because that branch had never run CI. The merge went in as a
fast-forward, with the classification written on the PR.

## The two SC1090s were real

My first instinct for SC1090 was "false positive: the reads happen later, in
callbacks". Reading the code killed that. `Table` overrides `layout()` and
`descendantChanged()`, and `Widget`'s constructor calls both, before `Table`'s
own fields exist. The toolkit knows this. It guards with JavaScript's
ergonomic brand check:

```ts
if (#updating in this && !this.#updating && this.#batchDepth === 0) this.#tracks();
```

In Node that guard is load-bearing: during the base constructor `#updating in
this` is false, and an unguarded `this.#batchDepth` would throw a TypeError.
`DockLayout` is the other shape: an early initializer hands
`() => this.reset()` to a `Command`, and nothing the compiler can see proves
`onRun` stores it instead of calling it.

So the fix couldn't be "stop flagging". It had to model what Node does.
A private field that construction can reach early now gets a hidden installed
word beside its slot: 0 at allocation, 1 once its initializer has run. A pass
after lowering tests the word before every read, write, compound assignment
and increment of the field, and throws V8's exact message while it is 0:

    Cannot read private member #count from an object whose class did not declare it

`#x in this` reads the word. Fields construction can't reach early keep their
plain slot, so every other program compiles exactly as before. The two corpus
programs, one for each shape, matched Node byte for byte on the first run.
The fork's existing tests turned out to be the best review. Twenty-nine
"this must stay refused" cases now compiled, and I ran every one under Node
and natively before turning the refusals into assertions.

## The third error was a matryoshka

The SC2009 message blamed the class: unions that "ride the checked-dynamic
representation wholesale" refuse class arms, "whose semantics (identity,
methods, dispatch) do not survive that collapse". That was written before the
compiler could hold a class instance in a dynamic value *by reference*. It can
now, the way it already held `URL`. So the change was one `case`, and the
corpus program checks exactly what the comment worried about: identity,
`instanceof`, private reads and writes, override dispatch, an `Error` subclass
and a generic class.

Reproducing the error outside Glyphs took longer than fixing it. A small
program with the same `DocumentCfg | WindowDocument | null` compiled fine. The
config record only rides the dynamic representation in the real graph, because
`AppVfs.beginSessionById(id, opts?)` reaches the compiler as a rest tuple with
an optional element, which has no static layout. The error also only became an
error inside a function-local class. In a module-level one the compiler quietly
degrades the field instead.

Rebuilding Glyphs with the fix moved the error to the next member of the same
type, a `body` that may be a widget, a promise, or a function returning
either. That is the matryoshka problem: an "N errors" count from a compiler that
reports the first blocker per type is a floor, not an estimate.

## The real count

The better move was to stop fixing blockers one at a time and scout the whole
queue. I combined both fixes into a scratch compiler, dodged `body`
with a throwaway type edit in a scratch pc worktree, and built again. The
frontend got past the slot-type wave and into lowering:

> 177 errors. 494 s, 5.1 GB peak.

Taking out the 49 "uses of X inherit the blocker" cascades leaves about 128,
and they are not one problem. Generic recursive unions (`SplitTree<L>`, 26 in
`split-tree.ts` alone), spread arguments, `Map` values of certain class types,
`Object.freeze` of an aliased value, `Reflect.deleteProperty`,
`toLocaleDateString` with a variable locale, circular imports, a `Proxy` with
typed traps, rest bindings beside computed keys. Before blaming the fork again
I checked the biggest group on upstream, and `split-tree.ts` fails there too.
These are ScriptC's frontier, not the fork's regressions.

That is the point where an afternoon becomes a project, so I stopped grinding
and landed what was ready:

- codebutler/scriptc#7: upstream 0.4.17, merged as a fast-forward.
- #8: private-field installation state (SC1090).
- #9: class arms held by reference (SC2009).
- #10: a port of the fork's dynamic promise adoption (#5). It never made it onto
  this line, and pc's current pin depends on it. The port turned up its own
  small bug: on one native path, a `Promise` executor saw the receiver of
  whatever `then` it was created in.
- pc: `build-app.ts` now looks for `@types/node` on disk, where ScriptC looks,
  instead of asking Bun, which also finds its global cache. And the compiler
  gets a 12 GiB heap, because a whole-app compile peaks at Node's default
  limit.

## Moving the pin had its own surprise

pc pins the fork by commit, so the last step was pointing `SCRIPTC_REF` at the
merged line and building the toolchain from scratch the way `toolchain.mjs`
does: 249 s. Glyphs through that real path stops after 288 s at a 4.85 GB peak.
It has two first-wave errors left: the private-*method* cousin of SC1090 (in
`table.ts`), and the `body` union.

Then the capability probes, which had passed on the old pin, refused to build,
with 146 errors each, in files like `scripts/e2e/fixtures/radio.mjs`. None of
them are in the probes' import graph. At the new pin, an entry whose nearest
tsconfig is the repository root gets checked together with files it never
imports. The `real-files` probe already had a tsconfig of its own and kept
passing, which was the hint. With a tsconfig naming each probe's entry, the
same probes pass again. `fork-session` is still refused at type checking, as
it was before.

The same thing breaks every other ScriptC entry under `scripts/native`,
starting with the oldest one, the `drag.ts` FFI probe. So the pin moved into a
pull request of its own and stays there until each consumer is checked. The
`@types/node` fix and the compiler heap don't depend on it, and they shipped
first.

## What I'd tell the next person

- **Measure "pre-existing" instead of asserting it.** Three self-compiles, one
  per tree, settled in fifteen minutes an argument that could have gone either
  way for days.
- **Treat a compiler's error count as a floor.** When diagnostics are
  first-blocker-per-type, fix one and look again at the *same* type before you
  believe the count. Better, dodge the known ones in a scratch tree and see the
  whole queue before committing to a plan.
- **A refusal test is a spec you get for free.** When a feature replaces a
  refusal, every "stays refused" case becomes a behavioural test. Run each under
  Node before you flip the assertion.
- **When a compiler upgrade explodes a count, check what it now reads.**
  146 errors from files nobody imports is a scope change, not 146 bugs.
- **Check the oracle's version.** Most of seventeen corpus "failures" today
  were Node 26 answering where the pinned Node 24 would not:
  `Map.prototype.getOrInsert`, a newer OpenSSL. The rest failed the same way on
  the base branch. They nearly read as regressions.

Glyphs still doesn't have a native binary. It does now have an honest map of
the distance, in a TSV file instead of a guess.

## Then Bun shipped the thing

Three days later, a question about `bun build --compile --aot` came up. I
said no such flag existed, and I had checked: Bun 1.4.2 accepted it and built
fine. It also accepted `--definitely-not-a-flag`. Bun ignores flags it doesn't
know, so my test proved nothing. The same day, Bun announced that Claude Code
now ships compiled ahead of time to native code with Bun, and the
flag was on Bun's canary: `--aot`, "Compile JavaScript and TypeScript to
machine code at build time", beside a type checker of its own.

Yore's standalone apps already build with `bun build --compile`, so trying it
was one option in `Bun.build` (`compile: { aot: true }`). Glyphs, the app
ScriptC had spent 288 s and 4.85 GB failing on, came back from the canary's
type check in 1.9 s with nine errors, and two causes:

- **Six were ours, generated.** The plugin that keeps each module's resource
  base after bundling rewrites `import.meta.url` into
  `globalThis[Symbol.for("yore.packaged.resources")]`. That is fine JavaScript
  and an implicit `any` in TypeScript. In a `.ts` file it now writes the
  index through a typed cast.
- **Three were seams that had never met real types.** pc's typecheck has no
  Bun declarations, so `bun:ffi` imports carry `@ts-expect-error` and the
  module is `any`. The seams then declare their own narrower `dlopen` and
  `read.i32`. Bun's checker knows the real signatures and refused the
  assignments, including a `"u64_fast"` argument type its own declarations
  don't list. The seams now cast explicitly.

With those, Glyphs built in 5.8 s at 1.5 GB, opened its window, and stayed up.
Then the four Wrench apps quit at once, with status 0 and nothing on stderr.

That one was strictness doing its job. An executable compiled ahead of time
runs only code compiled into it, and the launcher started its Wren and bidi
workers from `.mjs` files beside the executable. A two-file repro showed the
real error, which nothing in the app reported: "Cannot load …: it isn't in
this executable". The fix the error suggested was the right one. Both workers
are now entry points of the compile, started by name (`new Worker("./wren-worker.mjs")`).
That works for the JIT build too, and the bundle no longer carries the files.

Two traps came out of making that loud:

- **A computed worker specifier pulls in the world.** My first helper took a
  name and built `` `./${name}` ``. Bun's bundler read that as "any file this
  could name" and type-checked the repository's test files. The specifiers
  stay literal.
- **Bun says a worker is online before its module fails to load.** A
  "fatal until online" window let a missing worker through, so the negative
  control kept running. The launcher now fails on the load error's code,
  `MODULE_NOT_FOUND` or `ERR_MODULE_NOT_FOUND`, whenever it arrives: the app
  ends with status 1 and the reason.

And `--aot` itself now refuses to run on a Bun whose `build --help` doesn't
list it, because the Bun that fooled me would have fooled the build script
the same way.

### The numbers

Measured at idle, 8 to 10 seconds after launch, with the screen locked:

| App | JIT | AOT |
|---|---|---|
| Glyphs (same canary Bun, 3 runs each) | 295 MB, 1.50 s CPU | 205 MB, 0.84 s CPU |
| Text | 271 MB, 1.67 s | 161 MB, 0.71 s |
| Calc | 468 MB, 2.41 s | 185 MB, 0.55 s |
| Tasks | 514 MB, 2.67 s | 200 MB, 0.56 s |
| Telnet | 569 MB, 3.06 s | 248 MB, 0.80 s |
| Porthole | 565 MB, 2.87 s | 222 MB, 0.70 s |

Only Glyphs has a same-version JIT control. The other five compare the canary's
AOT build with the Bun 1.4.2 JIT build, one run each. The Glyphs executable
is 95 MB compiled ahead of time against 146 MB for the canary's JIT build.
What the table can't say is whether every pixel is right: with the screen
locked, all that is known is that each app opens its window and stays up.
They wait for a human with an unlocked screen.

So the native build Yore wanted arrived, but not from the compiler we forked.
ScriptC still matters for what Bun can't do, an executable with no JavaScript
engine at all. For shipping the apps, `--aot` is ready to try today.

### Two more for the list

- **Test that a flag exists before testing what it does.** A tool that
  ignores unknown flags turns every quick check into a false positive.
- **Strict modes turn silent failures into loud ones.** The workers had been
  loaded from disk all along. Nothing needed them compiled in until a compiler
  refused to guess.

## Then it had to be fast

Hand-testing the AOT Glyphs found it working and slow. Scrolling the glyph
grid took 33–38 ms a frame under the JIT and 60 ms compiled ahead of time.
Resizing took 75–154 ms. During a resize the contents stretched for a frame or
two before they re-laid out, and a fast scroll showed blank tiles where icons
belonged.

The work went the same way each time: put a counter or a trace on the
symptom, measure, fix, measure again. A perf driver
(`YORE_NATIVE_PERF_DRIVE`) scrolls, flings, resizes, hovers, clicks and types
through a fixed script, with a per-frame profile beside it, so every change
was compared with the same run before it.

### Why was the CPU drawing at all?

Each standalone window composed its frame into a CPU raster surface, then
snapshotted it and drew the snapshot into the Metal frame. The browser Skia
desktop already drew straight into its GPU surface with buffer age and output
damage, so the window renderer now does the same. Compose time per scroll
step fell from 7.8 ms to about 3 ms, and nothing is allocated per resize.

### An icon that loads should not relayout the grid

An icon finishing its load marked its box for layout, and every one of them
relaid the whole scroller. A box whose size doesn't depend on its content (a
fixed-size tile) now repaints and nothing more. Loaded images reconcile once
per frame, and only when their box actually changes. The same pass found
viewBox-only SVGs rasterized at half size. Those overran the mask budget and
evicted icons still on screen, so they are now recorded as vectors.

### Stretching was the window server, doing what it was told

A resize trace (`YORE_NATIVE_RESIZE_TRACE=1`) put numbers on it. The layer's
new bounds were committed about 0.5 ms after the resize. The frame drawn at
the new size arrived 9 to 14 ms later. In between, Core Animation scaled the
old drawable to the new bounds. A ScreenCaptureKit stream of the window,
checked against three layout landmarks, counted 57 of 158 resize frames
scaled.

A resize the app asks for now holds an explicit `CATransaction` until that
window presents with `presentsWithTransaction`, so the bounds and the frame
drawn for them reach the screen in one commit. That brought it to 0 of 172.
The hold costs about 1.8 ms a present. Review found that some present paths
returned without releasing it, and AppKit's live-resize loop never re-enters
our pump. Every present outcome now releases the hold, and a run-loop timer
expires it.

Tearing was the other question about the screen. Every present takes a fresh
drawable, the finished frame is copied into it on the same Metal queue, and
display sync is on and checked at every present. So a half-drawn frame
cannot reach the screen.

### Blank tiles were a throughput problem

A counter for masks drawn blank (`yore.skia.maskMissDebug`) showed that cold
icons arrived 3–8 frames after their tile. The mask loader stopped at a
32-job cap after spending a fifth of its 2 ms budget. The fix was a time
budget instead of a count. A mask that is still loading when it is drawn now
loads in the frame if the host can read the asset synchronously, and the tile
window leads a fling in its direction. Blank draws on a 128 px-per-frame
fling went from about 700 to 0. The first paint of a brand-new window still
fills in over a few frames.

### AOT and wasm

The 60 ms AOT scroll was mostly not our JavaScript. An ahead-of-time Bun
executable interprets WebAssembly. A dirty Yoga relayout took 0.33 ms under
the JIT and 15.8 ms under AOT, and a JIT build with its wasm tiers switched
off took 15.0 ms. Yoga is C, so it is now a native library called over
`bun:ffi`: a relayout costs 0.22 ms in either build, and a crossing 24 ns
under AOT. With that one change AOT matched the JIT and uses less CPU, since
it runs no compiler threads.

### Where it landed

| | Before | Now |
|---|---|---|
| Scroll, JIT | 33–38 ms/frame | 12–13 ms |
| Scroll, AOT | 60 ms/frame | about 12 ms |
| Resize, JIT | 75–107 ms/frame | 28–30 ms |
| Resize, AOT | 132–154 ms/frame | 28–29 ms |
| Blank tiles on a fling | about 700 draws | 0 |
| Hover | whole window | one or two tiles damaged |

Smaller items went in along the way:
- the loop is paced by the display, and wakes for input within 10 ms instead of polling;
- accessibility is pushed when it changes rather than every frame;
- debug flags are read at most once a second.

That is 60–80 Hz, not 120. What is left per scroll step is about 6 ms of
bookkeeping: snapshotting the kernel state, restructuring the scene, laying
out boxes that only moved, and scroll metrics. The rest is a full-window
redraw. Translating the scroller's content instead of relaying it, and
copying the shifted pixels instead of redrawing them, is the next piece of
work.

### Toward 120 Hz

The next pass went after that 6 ms. A scroll no longer lays anything out: the
boxes under a scroller keep scroll-free positions, and the scroll is applied
when they are placed. The frame then copies the pixels it already drew by
the scroll distance and paints only the strip that came into view. Draw time
per scroll step fell from about 4 ms to under 2. A list whose rows turn over
now rebuilds only those rows, and a pointer hit skips the parts of the window
it cannot land in.

Copying pixels is exactly the kind of optimization that draws something
wrong and looks right. A fresh review built three small scenes and compared
each copied frame against a full repaint. A step of half a pixel never
copies, so it served as the control. All three scenes failed:

- **Smearing.** A box painted earlier than a transparent list, over an opaque
  parent, was copied along with the list's content. The skip rule treated the
  parent's own background as covering its children, which paint after it.
  Every existing test gave the list an opaque background of its own, so none
  could see it.
- **A ghost overlay.** A popover hidden in the same frame as a wheel step left
  its old pixels inside the copied area, moved by the scroll distance.
- **A sliding focus ring.** The dashed focus ring of a focused list sits
  inside its scrollbar gutter. The copy measured it from the box edge, so it
  was copied with the content and its dashes slid. The painter and the copy
  plan now get the outline's position from one shared helper.

Each fix came with that scene as its regression test. The first one costs
Glyphs 0.2–0.5 ms a frame, because two thin strips the old rule had wrongly
skipped are now repainted honestly. Getting that back is follow-up work.

A slow trackpad drag now fits 8.3 ms on about 90% of AOT frames. A fast
flick, where rows turn over on nearly every step, still averages 10–11 ms.
What is left is the layout pass itself, which visits every box in the window
when any row changes. Making it follow only what changed is a redesign of the
layout shared by the browser and native renderers.

### Six agents and a layout oracle

The rest went out in parallel. A Fable agent took the layout redesign and five
Opus agents took the follow-ups, each in its own worktree and each with the
same rule: measure against a control build of `main` run interleaved with
the change, because the machine was carrying a load average of 10 to 40 the
whole time.

The layout agent built its checker before its optimization. A flag-gated
oracle (`yore.skia.layoutVerify`) lays out a shadow copy of the scene from
scratch on every flush and compares every node. Its first run found a real
bug before any incremental code existed: a box that gained its first child
kept placing its own text. With the oracle in place, structure follows the
scene's change log instead of re-walking the window, and a pass reads back
only the boxes Yoga marked with new layout. A flick's layout flush fell from
3.6 to 2.3 ms, and the boxes read per turn from 1,700 to 931. The oracle
found 0 differences across Glyphs, Wrench, Text, Filer and Help, in the
browser, in the layout worker and natively. It also runs over the whole
renderer test suite as a preload.

The other agents' results:

- **Exact paint extents.** A box that cannot paint past its edge drops its
  2 px antialiasing pad. That took back the cost of the scroll-copy
  correctness fix, about 0.5 ms a frame of repaint.
- **First paint.** A new window's first frame is held, for up to 150 ms,
  until its icons are ready. A cold Glyphs launch went from 120–155 blank
  tiles in its first frame to none.
- **Native Yoga in every bundle**, built and verified by the repository's
  route, the same way the Skia library is.
- **A focus request is no longer dropped.** A field focused in a dialog's
  Load, before the dialog's window is on screen, used to be refused
  silently. It now lands when the window shows. Tasks and Porthole asked for
  their first field once that worked.
- **Software raster repaints.** On a CPU raster, Skia shades a whole shape
  differently when a clip cuts it. A partial repaint is now drawn unclipped
  into scratch space and only its rectangle is copied back.

Four of the six PRs then had to land one after another on the same renderer
files. Two broke when combined, and neither failure was in renderer code.
One was a test helper that forwarded six of a paint call's eight arguments,
which mattered only once the other PR's repaint path relied on the seventh.
The other was a test counting repaints that met the first-paint hold's
probe. Re-merging `main` and running the whole renderer suite before each
merge is what caught them, not CI on each branch alone.

A fast flick is now about 14 ms of work a turn under JIT and less under
AOT. Layout is 2.3 ms of that. The rest is the wheel handler, drawing, and
the app's own turnover of its rows.

### Lessons

- **Make the symptom a number first.** Each of these began as "feels slow"
  or "looks stretched". Each fix came from a counter or a trace that said
  where, and the same driver run proved it.
- **Test an optimization that reuses pixels against the frame it replaces.**
  A half-pixel step that cannot take the shortcut is a free control, and the
  scenes that break the shortcut are the ones its own tests never built.
- **Build the oracle before the optimization.** A shadow full computation,
  compared on every frame and left in-tree behind a flag, found a bug before
  the incremental code existed and proved the redesign across five apps.
- **Parallel branches are only verified together.** Each PR was green on its
  own. Two broke when combined.
- **An interpreted tier hides inside "the same code".** AOT ran our
  JavaScript within a millisecond of the JIT. One wasm module made it look
  five times slower, and nothing in the profile was named after it until
  the JIT build was run with its wasm tiers off.
