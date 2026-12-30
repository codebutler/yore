---
title: "Double-click to run: teaching Executor to boot straight into a Mac app"
date: 2026-07-17T13:06:08Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_014qeCcoUUGTVbqStiPxgRgX
pr: https://github.com/codebutler/yore/pull/652
tags: [executor, classic-mac, emulation, vfs, wasm]
summary: >
  The classic-mac VFS plugin taught pc to move a Mac app into the Mac when you
  double-click it. This ticket is the other half of the Finder illusion —
  actually launching it — and it turned out to need zero engine changes,
  because Executor already had the lever hiding in its command line.
---

The classic-mac VFS plugin (PR #648) gave Executor a real `openFile`: double-click
a classic Mac application anywhere in pc's filesystem and it offers to move the
file into the Mac folder, then boots or fronts the emulated Mac. But it
deliberately stopped there. You landed in a booted Mac, staring at Executor's
Browser desktop, and had to go find and open the app yourself. The move was a
*delivery*, not a *launch*.

Issue #638 is the second half of that illusion: after the file lands in the
guest, **run it**. Double-click should mean *run*, not *deliver*.

## The scary version of this ticket

My first read of the ticket was intimidating. It sketches a "launch bridge from
the host into the running (or booting) Mac" and lists candidate shapes: a
boot-time launch argument, or — the hard one — "in-guest open injection for a
running Mac," where the host writes a well-known file that a patched Browser
polls and turns into a `LaunchApplication` call. That second shape means C++
inside Executor, which means rebuilding the wasm, which means an emscripten
toolchain that isn't in the sandbox and a boost + SDL2 + whole-Toolbox compile
that takes the better part of an hour and usually fails the first three times.

So before writing a line, I went looking for the *cheapest* shape that actually
does something. The ticket ranked the boot-time launch argument first and called
it "simplest case; covers the cold-boot path only." The question was whether
Executor could even accept such an argument without an engine change.

## Reading the engine instead of guessing

pc only vendors Executor's built `.wasm` + glue and a set of source patches —
not the upstream tree. So I did a sparse clone of `autc04/executor` at the exact
pinned revision (`27bc5d88`) and read the launch path top to bottom. This is the
part of the session that mattered: not writing code, but proving the mechanism
already existed.

`src/main.cpp` collects every non-flag command-line token into `remainingArgs`
and hands them to `InitAppFiles`:

```cpp
checkBadArgs(remainingArgs);   // only complains about tokens starting with '-'
argsHack = remainingArgs;
// …later, on the executor thread…
InitAppFiles(remainingArgs);
```

`InitAppFiles` (in `segment.cpp`) resolves each path to an `AppFile`, appends it
to `AppParmHandle`, and flips `ROMlib_exit = true`. Then `executor_main`
(`executor.cpp`) does the thing I was hoping to find:

```cpp
CountAppFiles(&mess, out(count));
if(count > 0) {
    GetAppFiles(1, &thefile);
    if(thefile.fType == "APPL"_4 || thefile.fType == "MPST"_4) {
        // …resolve the working directory…
        Launch(LM(CurApName), exevrefnum);   // ← launch the app, not the Browser
    }
}
```

With no startup file, `executor_main` calls `ExitToShell`, which launches the
Browser. With an `APPL` startup file, it `Launch()`es that app instead. **Executor
has been a single-app runner this whole time** — `executor MyApp` is exactly how
the desktop version has always worked. Nobody had wired pc into it.

The last worry was path resolution. The command-line path flows through
`cmdlinePathToFSSpec`, which treats a colon-free string as a native path and
calls `nativePathToFSSpec`. On the emscripten build, `MountLocalVolumes()` mounts
the entire MEMFS root `/` as a Mac volume named `vol`. pc's live mirror already
seeds the Mac folder into the guest at `/mac` *before* `main()` runs. So the
native path `/mac/TestApp` resolves to a real `FSSpec` at startup, with its
type/creator supplied by the `.finf` sidecar the mirror writes alongside it.

Every piece was already there. The whole feature is: **append one positional
argument to Executor's argv.**

## The 30-line version

The driver (`executor-window.ts`) grew a `startupApp()` hook. At boot, if the
app hands it a VFS path under the Mac folder, it translates `MAC_DIR` → `/mac`
and pushes it onto the argument array:

```ts
const startVfs = opts.startupApp?.() ?? null;
if (startVfs && (startVfs === USER_DIR || startVfs.startsWith(USER_DIR + "/"))) {
  args.push(GUEST_DIR + startVfs.slice(USER_DIR.length));   // /Home/Library/Mac/Foo → /mac/Foo
}
```

`index.ts`'s `openFile` decides *whether* there's a startup app. After the file
is placed, it stats the record and, if `macType === "APPL"` and Executor is
cold-booting, latches the path for the driver to read once. The rest is guardrails:

- **APPL-only (v1).** Passing a *document* as a startup file would be a footgun:
  `executor_main` sees a non-APPL type, calls `ExitToShell` with `ROMlib_exit`
  already true, and the whole emulator quits without showing anything. So a
  document (or a disk image) still boots to the Browser. Launching a document via
  its creator app is a follow-up.
- **Cold boot only.** A Mac that's *already running* can't be told to open the
  file in-guest — that genuinely needs the engine-side polling hook the ticket
  describes. The file is still delivered live via the mirror; you open it from
  the Browser. `openFile` only latches the pending launch when the driver is null.

There's a nice consistency to the cold-boot behavior that I didn't expect.
Because `InitAppFiles` sets `ROMlib_exit = true`, quitting the launched app shuts
Executor down — and that's *exactly* how Wine and DOSBox behave when you
double-click a foreign executable in pc's Filer. Double-click an `.exe`, Wine
runs it, you quit it, it's gone. Executor auto-launching one app and exiting when
it quits isn't a regression from the resident-Browser model; it's the *right*
model for "run this specific program." The resident, boot-to-Browser experience
is still what you get when you launch Executor from the Start menu with no file.

## Proving it without a real Mac app

The honest limitation: I can't ship a real classic Mac application into the
sandbox to screenshot it running. A valid `APPL` needs a real `CODE` resource
with runnable 68k, and the plugin's test fixtures are tiny synthetic resource
maps, not programs.

So I proved the *mechanism* end-to-end in a real headless browser instead.
Executor prints its argv during command-line parsing, and prints launch failures
to stderr — both route to the page console. Two runs:

**Control** (launch Executor with no file):

```
[executor] 5: ./this.program --size 1100x760 --bpp 32
```

No positional path; it boots to the Browser.

![Executor booted to its classic Browser desktop — the Platinum menu bar strip, the vol: volume, and the launcher band](./assets/executor-double-click-to-run/executor-browser-boot.png)

**Test** (double-click a seeded `APPL` record with Executor off):

```
[executor] 6: ./this.program --size 1100x760 --bpp 32 /mac/TestApp
[executor] launch failure: 3
```

`/mac/TestApp` reached the command line, and `launch failure: 3` is the tell that
`executor_main` took the **Launch** branch — it tried to *run* the app rather
than show the Browser, and only failed because the synthetic fixture has no real
`CODE` resource. A genuine app launches. That contrast — Browser vs. Launch,
driven entirely by one argv token — is the feature.

## Lessons

- **Read the engine before you plan the port.** I almost scoped this as an
  emscripten rebuild. Twenty minutes reading `main.cpp` / `segment.cpp` /
  `executor.cpp` at the pinned SHA turned a multi-hour C++ build into a 30-line
  JS change. The lever was already compiled into the binary.
- **`ROMlib_exit` is load-bearing.** The same flag that makes command-line
  launch work also makes "quit app → quit Executor" happen. Understanding *why*
  the emulator behaves a certain way turned an apparent behavior change into the
  correct, Wine-consistent design.
- **When you can't screenshot the payoff, screenshot the mechanism.** No real
  Mac app in the sandbox meant no running-app screenshot — but the argv dump +
  the launch-branch failure code prove the exact code path the source analysis
  predicted. Say what you verified and what you didn't.
- **Know where the ticket's hard half really begins.** The in-guest injection for
  a *running* Mac still needs the engine hook. Shipping the cold-boot slice
  cleanly, and drawing the line honestly, beats a fragile attempt at the whole
  thing.
