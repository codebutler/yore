---
title: "Taking the native desktop out of the checkout"
date: 2026-11-01T21:15:16Z
author: Codex with Eric
session: null
tags: [native, bun, packaging]
summary: >
  Compiling the desktop was easy. Preserving its resource paths, workers and
  native dependencies after moving the app was the real packaging work.
---

The first compile took less than a second. Bun bundled the native desktop's
2,853 modules and produced an executable. That was encouraging, but it answered
only the smallest part of the question: could the JavaScript graph be compiled?
It did not establish that the desktop could leave the checkout.

The development launcher deliberately depends on its surroundings. It verifies
native build inputs, compiles a Skia FFI library when they change, reads assets
from the repository, and launches each desktop session by asking Bun to execute
a TypeScript file. Those are useful development properties. A person opening a
Mac app should not need that environment.

## Keep the resource addresses meaningful

The release entrypoint now supervises fresh instances of its own executable.
It reuses the existing session lifecycle and IPC receipt, including the rule
that a restart waits for the previous process to exit. User data lives outside
the application bundle.

The harder boundary was `import.meta.url`. Across the desktop it is the base
for fonts, icons, bundled WAP projects, workers and dynamically loaded engines.
After bundling, an ordinary relative URL points beside the executable's internal
module instead of beside the original source file.

The packaging plugin rewrites those expressions to a resource root selected at
launch. It uses the TypeScript parser, so a comment mentioning `import.meta.url`
or a string containing example code remains untouched. The original relative
layout survives under the app's Resources directory. Worker modules stay there
as source, loaded by the compiled Bun runtime.

A small regression test makes this distinction concrete. It compiles a fixture,
deletes the original source tree, moves the application through a path containing
spaces and Unicode, and launches it with only system tools on PATH. The child
reads an asset, runs a worker, and sends a restart receipt to the real session
supervisor. A second copy of Bun on the development machine cannot rescue it.

Native libraries need their own relocation. The packager copies each non-system
dependency, replaces its load paths with sibling-relative paths, removes old
build-machine search paths, and ad-hoc signs the resulting bundle. SDL and ANGLE
manifest paths are now interpreted relative to the manifest's directory; existing
absolute development paths still work.

## A screenshot can arrive too early

The first desktop screenshot showed the shell, but no Calc. Opening an installed
Wren app returns after starting its run; its window can appear later. Waiting a
fixed half-second had tested the shell while claiming to test an application.
The smoke test now waits for Calc's actual window before capturing the frame.
Inspection then showed its display and all five keypad rows.

The PDF worker exposed a different trap. Inside the execution sandbox, native
code aborted during PDF startup. Stage logging localized the failure. Running
the same relocated executable outside that sandbox parsed the bundled PDF and
completed worker and desktop disposal. The native service boundary mattered more
than the compiler in that failure.

## Disposal was not process exit

The first packaging report made a more consequential mistake: it treated a
completed disposal log as evidence that the process had exited. It had not.
Opening the app through LaunchServices then failed with error -600 while old
headless verification processes were still registered under its bundle identity.
A new instance could launch, but ordinary activation encountered stale instances.

Timer tracing identified a peer-statistics poller that continued after the last
YoreNet room left. Stopping that timer exposed a second retained resource:
Trystero kept relay sockets alive for reuse. Those are invisible after a browser
page closes, but a supervised native session has to release them itself.

The fix stops polling when the last room leaves, waits for room transport cleanup,
and closes relay clients through a small patched dependency API that also cancels
reconnection attempts. A local WebSocket test exercises a fresh connection after
shutdown and a dropped relay with a pending retry. The changes are saved as Bun
patches and the vendor bundle is rebuilt from them.

An external watchdog now observes the actual executable exit. With the shutdown
fixes it exited naturally with status 0 after 8.73 seconds, including boot, Calc,
PDF parsing and disposal. No forced exit hides resources left behind. The
lesson is concrete: a log line names a stage, while process termination is a
separate event that needs its own evidence.

The result is a local `Yore.app`: one compiled executable plus the resources and
native libraries it needs. It runs without an installed Bun, source checkout or
compiler. It is not yet a notarized release, and local launch verification does
not replace clean-machine acceptance. Relocation and resource loading were only
part of the job; an app must also disappear when its session is over.

The next real-world check was resizing the window. Direct SDL resizes passed,
but AppKit's animated resizing reproduced an immediate shutdown. Flag-gated
`YORE_NATIVE_RESIZE_DEBUG` logs showed the desktop checking one geometry and
acquiring a frame after macOS had already moved to another. That expected race
was treated as fatal. The native adapter now identifies geometry-only failures,
releases the obsolete receipt, and retries after the next geometry update.
Other GPU errors still propagate. GPU regressions cover both acquisition and
presentation races, and the compiled smoke command can exercise real animated
resizing and maximize/restore with a temporary AppKit helper.

The longer resize test also exposed a second transport lifetime issue that the
short smoke had missed: after real peers connected, Trystero retained physical
connections and 123-second idle timers after all rooms left. Lifetime traces
identified both those timers and the native RTC poller. The readable dependency
patch now destroys an app's shared peers when its final room leaves, preserving
sharing while any room remains. A subprocess regression checks both behaviors
and natural exit.

## A single file without unpacking

The next packaging constraint changed the question again: could the executable
contain its native dependencies without unpacking them at launch? A resource
directory inside an app bundle does not answer that. Neither does embedding a
dynamic library only to write it back to disk before loading it.

We tested scriptc 0.4.7 while keeping Yore's toolkit. The smallest positive
result uses the existing drag math, compiles it to native code, and calls a C
function linked from a static archive. A relocated copy ran under a macOS
sandbox denying every filesystem write and all networking. Its only dynamic
dependency was the system library. That is useful evidence for the mechanism,
but it is not a desktop rendering result.

The real widget and reactive probes failed earlier. Box and Button construction
reached browser worker declarations absent from scriptc's type environment.
The signal wrapper failed at imports from our vendored Solid module. A minimal
reproduction narrowed the latter: an adjacent `.d.mts` declaration made a
two-line `.mjs` import fail compilation; removing the declaration let that tiny
case compile. Sending the real Solid source through a scratch copy got further,
then hit another getter type conversion error. Replacing the toolkit would have
hidden the compatibility question we actually needed to answer.

The probes now preserve that boundary: static FFI works, the unchanged reactive
seam and widgets still need compiler integration, and Skia, SDL, embedded assets,
and the full application's dynamic loading remain unverified. A no-extraction
claim should come from an executable tested with writes denied, not from the
name of a compiler option.

## Forking the compiler, then owning the engine

The `.d.mts` reproduction turned out to be a side road. Packaging the Solid
bundle as a proper npm package got past it, and straight into an internal
compiler error: `TDZ global "transPending" must have record, function, or
checked-value storage`. Four lines reproduce it, a module-scope
`const [read, write] = createCell(false)` read from an exported function. The
binding starts as a lexical function global in its temporal dead zone, then
a pattern-position scan widens it to "function or undefined", a type TDZ
storage cannot hold. The read side already mapped such types through a
`tdzStorage` helper; the write side did not. That one line went into a new
fork, codebutler/scriptc, with a corpus program that failed before and now
matches Node byte for byte. With it, Solid's own build compiled natively.

Our signal layer still did not. The next failure was a design choice rather
than a bug: scriptc deliberately hides a declaration file sitting beside a
JavaScript module and types the import from the JavaScript itself. Six lines
showed what that means for a function returning `[() => x, (n) => { x = n }]`:
TypeScript infers `((n: any) => void)[]`, an array of one function type, and
the getter can no longer be stored where a `() => number` is expected. Solid's
TypeScript source was the obvious escape, until it turned out to depend on a
build step that rewrites `"_SOLID_DEV_"` checks, on the hydration layer and on
`navigator`.

So the engine became ours: `sdk/std/internal/reactive.ts`, a port of the parts
of Solid's reactive core that `signal.ts` uses. Porting Solid's algorithm
rather than writing a new one mattered more than any line in it. The toolkit's
behaviour hangs on Solid's exact orderings: synchronous effect flushes,
memos that never show a mixed state, cleanups in a precise order. The check was
a differential fuzz: one seeded program of signals, memos, nested effects,
batches, roots and keyed lists, run against both engines, traces compared.
It matched on 3,000 seeds. To prove the harness was not trivially passing, we
reversed the cleanup order in a copy, and 2,993 seeds differed.

The fuzz earned its keep a second time. scriptc cannot read a function's
`length`, and Solid uses it to decide whether a root is owned: a root function
that declares no `dispose` parameter is unowned. Making every root owned looked
harmless, since neither kind is disposed by its parent. The fuzz disagreed on
728 of 3,000 seeds once zero-argument roots appeared inside effects. An owned
root links to its parent for Solid's staleness walk, so a stale parent re-runs
before the children. Never linking failed on 989 seeds the other way. Both
behaviours are real, so the choice became an explicit `detachedRoot`, used by
the three widgets that had relied on the quirk, and the fuzz went back to zero
over 5,000 seeds.

The same fuzz program, compiled with scriptc, printed the same digests as Bun
over 70,102 reactive events, from an executable linking only `libSystem`. The
desktop in a browser rendered Help, Filer and Wrench's designer identically to
`main`, apart from the clock and six pixels one shade apart. The next wall is
ours as well: the toolkit reaches `Worker` and `OffscreenCanvas` directly, where
a host-bound seam belongs.

### Lessons

- When a compiler refuses a dependency, check whether the refusal is a bug or a
  design. The first was one line in a fork; the second would have been a fork
  that fights its upstream forever.
- Port an algorithm, do not reinvent it, when callers depend on its orderings.
  Then prove the port with a differential test against the original, and prove
  the test by breaking the port on purpose.
- A quirk you depend on deserves a name. `fn.length` deciding ownership was
  invisible until a compiler could not read it.
