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

The result is a local `Yore.app`: one compiled executable plus the resources and
native libraries it needs. It runs without an installed Bun, source checkout or
compiler. It is not yet a notarized release, and the headless smoke test does not
stand in for Finder or clean-machine acceptance. The useful milestone is that
relocation, resource loading and orderly shutdown are now things we exercise,
rather than assumptions hidden behind a successful compile.
