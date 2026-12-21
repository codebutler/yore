# The whole Yore desktop on the iOS Simulator (Bun `--aot`)

Date: 2026-12-18. Base: `origin/main` at `1a0df492ca` (#2868). Scratch, logs
and screenshots: `/Users/eric/Code/standalone-check/perf/id-*`.

Follows [phase 2](2026-12-18-bun-ios-phase2.md), which ran Calc alone on the
Simulator through the `ios-app` platform root. This runs the full YoreOS
desktop session there: the desktop, taskbar, Start menu, window manager and
the apps. It is one Bun `--aot` executable drawing with Skia on the `ios-app`
root's surface. There are no web views.

Environment for every number below: Simulator "id-iPad" (iPad, 834×1210 pt at
2×, UDID `580C7716-…`), iOS Simulator runtime on an Apple-silicon Mac,
compiler `codebutler/bun` `bun-ios` (1.5.0-canary.1+414877b2d) built at
`perf/bi-bun/build/release-macos/bun`, template
`perf/ih-natives-sim/template`. Simulator numbers are not device numbers.

## Result

| Step | Result |
|---|---|
| Package the desktop | **Yes.** `bun scripts/native/scriptc/standalone/build-ios-desktop.ts --ios-sim <template> --out <dir>` builds `Yore.app`. It reuses the `ios-app` root (`presentIosSurface`) and the YoreOS desktop root (`createDesktopSession`) with one host adapter, `scripts/native/desktop-ios.ts`. There is no second iOS desktop. |
| Boot to the desktop | **Yes.** Wallpaper, taskbar (quick launch, tray, clock) and desktop icons. First frame 4.4–9.7 s on the first launch after an install, 0.2–0.6 s after that. |
| Start menu by tap | **Yes.** It opens in-surface; tapping Accessories drills into the submenu. |
| Calc | **Yes.** Opened from quick launch; 7 + 8 = 15 by taps. |
| Glyphs | **Yes**, from Start ▸ Accessories, once app programs run on the desktop thread (see "App workers"). |
| Move a window | **Yes.** Dragging Calc's titlebar moves it. |
| Filer | **Yes.** Tapping the Trash icon opens Filer; a tile opens on a single tap, as touch should. |
| Clock (Wren VM worker + painter worker) | **Works.** |
| Amp (audio graph worker) | **Works.** FluidSynth (runtime wasm, interpreted) takes about 20 s to load, then plays in real time (0:29 → 0:49 over 20 s of wall clock) and the visualizer draws. Eric heard it: **human-verified audible playback**. Every later run was muted (`yore-muted=1`, the tray shows the mute icon). |
| Atlas (module workers) | **Works.** The US map renders, a drag pans, + zooms. |
| Executor / Wallops | **Fails, desktop survives.** See "Emulators". |
| Wine / Hover! | **Fails, desktop survives.** See "Emulators". |
| Terminal | **Works.** BusyBox `ash` (WASI wasm, interpreted) prompts; the iOS keyboard comes up and typed keys and Return reach the shell. The keyboard autocapitalizes and autocorrects (`ls` arrived as `Lses`), so the text input does not yet turn those off. |
| Popups | **Generic, no per-app case.** Menus, popovers, dialogs and the Setup wizard draw inside the one Skia surface, as in phase 2. |
| Seams iOS lacks | **Loud, desktop survives.** Cam shows `NO CAMERA API`. YoreNet shows the toast "YoreNet is not supported by this host yet." with Retry, and logs `native-webrtc-unavailable`. Opening codebutler.com starts Surf's Gecko engine, whose Setup wizard asks to download 61 MB; Cancel shows `Error: Install cancelled: gecko` in the tab. The Gecko engine itself was not installed. |

Screenshots (all in `perf/id-run/`, each with a 900 px `-s.png`). From the
build of this branch's head (`id-build8`): `r15-boot`, `r15-start`,
`r15-acc`, `r15-glyphs`, `r15-drag-calc`, `r15-calc15`, `r15-ext`,
`r15-gecko`, `r15-gecko-cancel`, `r15-term-ls`, `r15-media`, `r15-cam`,
`r15-clock`. From earlier builds of the same changes: `calc-dragged`,
`r8-media`, `r3-clock`, `r8-amp-45s`, `r9-atlas-pan`, `r10-exec`,
`r13-hover-6`.

## What changed

- **Touch presses are touch.** The Skia renderer reported every
  press as `pointerType: "mouse"`, so the toolkit's touch rules (open a tile on
  one tap, drill into a Start menu folder on tap) never applied. A press now
  carries the pointer kind that made it. This was the reason Filer tiles and
  Start menu folders did nothing on the Simulator.
- **Two taps are a double-tap.** Each touch gesture is a pointer
  of its own, and the click counter only continued a sequence for the same
  pointer id, so a double-tap never counted. Two touch presses now continue
  one sequence; a mouse press still starts a new one.
- **Native modules.** The macOS host's service storage, identity,
  asset checkout and service-worker catalog move out of `desktop.ts` into
  modules of their own, so the iOS adapter uses them without `desktop.ts`.
- **`presentIosSurface`.** The `ios-app` root presents any
  session, not only one app package. It also leases pixel worker surfaces (an
  emulator's worker draws its own canvas), and skips a frame while two are in
  flight rather than throwing "presentation backpressure" out of the frame
  loop, which had crashed the desktop as soon as Wine drew.
- **App worker entries compiled in.** Every app's `worker` entry is
  bundled into the desktop's app worker, so worker apps run in their own
  workers on iOS as on the other hosts (below). (This first shipped as an
  `appWorkers: false` switch that ran them on the desktop thread; that
  workaround is gone.)
- **The iOS desktop package**: `desktop-ios.ts`,
  `bun-ios-desktop.ts`, `build-ios-desktop.ts`, the desktop's Wren worker
  entry, the module-worker prelude for programs started from object URLs, and
  the bundle manifest. `shell/platforms/seams.ts` lists `desktop-ios.ts` as an
  adapter for the 31 seams it binds; the gate passes (71 seams, 14 excluded).
  Seams iOS lacks keep the `ios-app` root's named "unavailable … on the iOS
  app" errors.

## Unknowns, settled

### Workers under AOT

- **Compiled-in module workers work.** A `new Worker(new URL("./x.ts",
  import.meta.url), { type: "module" })` whose program is compiled into the
  executable starts and answers (probe 2: 15–19 ms round trip on iOS, 12 ms
  on macOS JIT). The desktop's painter programs (16), the Wren VM worker, the
  audio task and 60 module workers are all compiled in. Clock, Amp and Atlas
  run on them.
- **A Blob worker works but its code is interpreted**: 134–141 ms on iOS for
  the same fib(32) a compiled worker does in about 15 ms.
- **Anything a worker or the page imports from disk at run time fails.** An
  AOT executable refuses it: `Cannot load …: it isn't in this executable … or
  build with --aot-allow-code-from-disk` (probe 3, on macOS AOT as well as
  iOS). JIT Bun loads the same files.

### App workers

Since #1973 an app whose manifest names a `worker` entry runs its program in
`sdk/system/apps/internal/worker/app-worker.ts`, which does
`import(message.entry)` of `…/Yore.app/app/apps/<id>/index.ts`. That is
code from disk, so it fails as above, and Glyphs (and every other worker app)
never opened. The first fix ran every app program on the desktop thread
(`DesktopHostPlatform.appWorkers: false`). It was replaced: the iOS build
(`build-ios-desktop.ts`) reads every manifest's `worker` entry, and the Wren
bindings bootstrap a `workerWren` app (Scribe, Slide, Wrench) starts with,
from the desktop's own module graph (`app-worker-entries.ts`) and compiles them into
the app worker's bundle, keyed by repository path. Inside the worker,
`servePackagedAppEntries` (`bun-app-worker.ts`) binds the app worker's entry
loader (`app-entry-loader.ts`) to that table, so `import(message.entry)` is
a lookup, not a disk load. A `worker` entry the build cannot read fails the
build, naming the manifest line; an entry that is somehow not carried
rejects the launch with "The app entry … is not compiled into this app".
The macOS standalone keeps `allowAppWorkers: false` on purpose: a packaged
app already runs alone in its own process.

**Finding (pre-existing, every host):** that failure was silent. The import
rejected, the worker tore down and posted its error, and the Start menu's
`ownAction` (`shell/taskbar/start-menu-instance.ts`) handed the promise to
`environment.retirement.own`, which collects the rejection without showing
it. A launch that fails from the Start menu shows nothing. Not fixed here.

### Wasm and generated code without JIT

Probe 2, fib(32), the same code in each executable, two interleaved runs each:

| Work | iOS Sim AOT | macOS AOT | macOS JIT |
|---|---|---|---|
| Compiled-in JS | 6.0–6.3 ms | 6.0 ms | 12.3–14.7 ms |
| Runtime wasm | 309–314 ms | 321–326 ms | 5.6–5.9 ms |
| `new Function` loop | 35–38 ms | 34–36 ms | 6.2–6.3 ms |
| Blob worker | 134–141 ms | 127–128 ms | 11.4 ms |

Compiled JS is as fast as (here faster than) the JIT on a run this short. Wasm
loaded at run time is interpreted: about **54× slower** than the macOS JIT.
Code built at run time (`new Function`, a Blob worker) is about 6× and 12×
slower. FluidSynth and the Wren VM are runtime wasm and are usable
interpreted; an emulator core is the worst case.

### Size and footprint

- Executable 618.5 MB (`__BUN` 465 MB, `__TEXT` 149 MB). Resources about
  784 MB. `Yore.app` about 1.3 GB. (macOS packaged desktop: about 937 MB.)
- Build: about 43 s wall, of which the AOT compile is 19–20 s.
- `phys_footprint` from `footprint -p` on the Simulator, single samples from
  two launches: idle on the desktop 91 MB and 112 MB (`phys_footprint_peak`
  187 and 200 MB during boot); Calc open 113 MB; Glyphs, Calc, Surf, Terminal
  and Cam open 349 MB; those plus Clock 407 MB.
- RSS (`ps`), a different metric, single samples: 454 MB idle, 665 MB with
  Atlas, 1.18 GB with Amp playing (CPU about 140%). Footprint was not taken
  for Amp or Atlas.
- Simulator accounting is not a device's, and is not comparable with the
  macOS 565–631 MB footprint in
  [the standalone measurements](2026-12-15-bun-standalone-measurements.md).

## Blockers

### Emulators

- **Executor / Wallops.** With the default build: `[executor] boot failed:
  Cannot load …/vendor/executor/executor.mjs: it isn't in this executable`. The
  emscripten glue is imported by URL at run time. Built with
  `aotAllowCodeFromDisk` (scratch only, `id-build6-disk`, 618.7 MB):
  `executor: worker never became ready`, CPU about 3%, so it is idle, most
  likely waiting on emscripten pthread workers it also loads from disk.
  Evidence: `r10-exec`, `r9-executor`.
- **Wine / Hover!** First: `This renderer cannot give a worker a canvas surface
  (no worker host)`, fixed by the `ios-app` root leasing pixel worker
  surfaces. Then the desktop crashed with "presentation backpressure", fixed
  in the frame loop. Now: a dialog, `Couldn't start HOVER.EXE. Cannot find
  module '/$bunfs/root/guest-main.ts' imported from
  /$bunfs/root/worker~apps~berrrywine~worker~guest-worker.mjs` (`r13-hover-6`).
  `guest-worker` is a classic worker that imports `guest-main.ts` by a
  computed URL and loads the engine runtime with `importScripts` at run time.

Both fail loudly and the desktop stays up.

### Other gaps

- Filer and Atlas open wider than the 834 pt screen. There is no fit-to-screen
  rule for a small surface on this host.
- A desktop icon opens on one tap under touch, so a double-tap opens it
  twice (two Surf tabs in `r15-ext`).
- Not run on a device: no device step was taken and no signing identity used.

## Estimates

| Work | Estimate |
|---|---|
| App programs in workers again: compile each app's `worker` entry into the executable as a module-worker entry and resolve it by name instead of `import(url)` | 2–4 days |
| Show a launch that fails (Start menu, quick launch) instead of collecting it silently | 0.5–1 day |
| Fit windows to a small surface on launch | about 1 day |
| Executor starting: compile the emscripten glue and its pthread worker in as entries | 3–5 days |
| Wine starting: guest worker as a compiled module worker, engine runtime compiled in instead of `importScripts` | 3–5 days |
| Emulators at a usable speed: compile their wasm ahead of time into the executable. Wasm runs today, interpreted, about 54× slower than the macOS JIT. An ahead-of-time wasm path in the fork was not investigated; the figure is an estimate | **multi-week**, the real blocker for emulators on iOS |
| Terminal keyboard: turn off autocapitalization and autocorrection for terminal and code input on iOS | about 1 day |

## Verification

- iOS Simulator screenshots read for every row above. The `r15-*` set is a
  fresh build of this branch's head, installed and run muted.
- macOS standalone Glyphs, control (`origin/main`) against this branch,
  interleaved ctl, new, ctl, new: each run 18 screenshots, 17 damage-verify
  segments, all 0 mismatches and 0 shifted mismatches; shotdiff 18 × 0 px for
  ctl1/new1, ctl2/new2 and ctl1/ctl2.
- macOS native desktop (`launch-macos-native-desktop.mjs --desktop`) launched
  for about two minutes: no error lines, its profile stores created, clean
  shutdown. (No screenshot: the session lacks screen-recording permission.)
- Browser `?renderer=skia`: the desktop boots, Start opens on a mouse click,
  and a mouse double-click on Trash opens Filer.
- Targeted tests: seams, unavailable seams, host seams, desktop, module
  workers, build-app, bundle, Skia window drag and pointer (121 pass), and the
  renderer press/click/pointer suites (114 pass). `bun run lint`,
  `bun run format:check` and `bun run typecheck` exit 0.
