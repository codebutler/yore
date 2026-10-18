# Native app catalog (#1264)

What every catalog entry does when it is opened on the native desktop (Skia
over Metal, SDL3 input, Bun). It is evidence for the epic's "full app-catalog
acceptance" item, not that acceptance itself: a window that opens and paints
still has to be used, and nothing here exercises physical input.

## How it was measured

`scripts/native/app-catalog-sweep.ts` boots the native desktop in one process,
then opens each entry of the catalog (every `app`, `wallpaper` and `saver`)
through the app registry, one at a time. For each it waits for a window, a
Skia refusal or an open failure (10 seconds at most), lets apps and wallpapers
settle for 1.5 seconds and savers for 5 seconds, then writes a screenshot of
the whole desktop. It records the windows,
the refusal or error, and the console's warnings and errors, then quits the
app and presses Escape to clear anything it left.

```sh
# The native library must include ANGLE, or every WebGL engine (ClassiCube,
# TIC-80, Tux Racer) fails to get a worker surface. See native-webgl.md.
export YORE_SKIA_FFI_LIBRARY=<.../libyore-skia.dylib built with --angle-cache>
bun scripts/native/app-catalog-sweep.ts <out-dir> [--apps id,id] [--kinds app,wallpaper,saver]
```

It writes `<out-dir>/<id>.png` and `<out-dir>/report.json`, and prints one line
per entry. A contact sheet of the screenshots is the quickest way to read it,
and reading the screenshots is the point: the sweep found Glyphs opening a
window with an empty list and reported it as a plain success.

Caveats:
- One process opens everything in turn. An app that leaves a window behind
  (the disc Setup wizard) stays in later screenshots.
- A dialog-first app (Viewer, Wrench, Linux's Setup) counts as "no window",
  because its first window is a dialog, not the app's.
- The desktop is not presented while the console is locked. Screenshots still
  render, but a capture can meet presentation backpressure; the sweep retries
  and records a capture that never comes.

## Wallpaper and saver visual recheck (2026-10-18)

I reran the sweep on the native SDL/Metal desktop with an ANGLE-enabled native
library, selecting `--kinds wallpaper,saver`. All 18 entries opened and produced
a screenshot. None reported an open failure, Skia refusal or capture failure.
The only warning was a YoreNet relay rate limit while Conway opened; it did not
come from the wallpaper. The [contact sheet](assets/native-visual-catalog-2026-10-18.png)
shows the captured desktop for each entry in catalog order.

The eight wallpapers visibly drew Conway, Crosshair, HUD Grid, Mandelbrot,
Matrix, Snow, Sonar and Turing. The six toy wallpapers showed Arkanoid's launch
prompt, Chomp, Invaders, Mines, Serpent and Walls. All four savers showed their
visuals: Bouncing Logo, Flying Toasters, Pipes and Starfield. This verifies
their initial visual output on this native build. A still image does not verify
animation over time, gameplay, controls, saver wake/teardown, physical input or
display-scale changes. Arkanoid's window-collision interaction is tracked in
#1852; physical input remains part of #1264.

The run used `scripts/native/app-catalog-sweep.ts` at `cb9e4fd14` and wrote its
machine-readable report and individual full-resolution PNGs under
`/private/tmp/yore-wallpaper-saver-acceptance-1264/`. Those local files are
scratch evidence; the contact sheet above is the durable visual record.

## Results (2026-10-17)

91 entries: 60 open a window with no errors; 5 open with errors (Beacon's
store needs IndexedDB, #1829; Flash's remote thumbnails, fixed after the run;
gamepad warnings from ScummVM and TIC-80; a YoreNet relay warning in Retro);
18 desktop visuals run; 3 open a dialog first; and **5 fail to open**:
Archiver, Chirp, Butler and Spin (issues below), and Cam, which PR #1820 fixes.

| Entry | Kind | Result | Notes |
|---|---|---|---|
| `archiver` | app | ✗ fails | Refused: Skia has no MediaPlayer surface (#1831). |
| `usage` | app | ✓ window |  |
| `glyphs` | app | ✓ window | Opens and lists every icon since this branch. |
| `text` | app | ✓ window |  |
| `viewer` | app | ◐ dialog first | Opens its Open dialog (no file given); no window until a file is chosen. |
| `beacon` | app | ✓ window | Opens; its service store needs IndexedDB (#1829). |
| `buzz` | app | ✓ window | Opens; chimes play through the desktop synthesizer since this branch. |
| `chirp` | app | ✗ fails | Fails to open: opens IndexedDB directly (#1829). |
| `mail` | app | ✓ window |  |
| `surf` | app | ✓ window |  |
| `wire` | app | ✓ window |  |
| `classicube` | app | ✓ window | Runs (needs the ANGLE build of the native library). |
| `doom` | app | ✓ window |  |
| `dosbox` | app | ✓ window |  |
| `executor` | app | ✓ window |  |
| `flash` | app | ✓ window | Opens; remote thumbnails load since this branch. |
| `linux` | app | ◐ dialog first | Opens the disc Setup wizard (the guest image is not installed). |
| `machines` | app | ✓ window |  |
| `retro` | app | ✓ window |  |
| `scummvm` | app | ✓ window |  |
| `tic80` | app | ✓ window | Runs (needs the ANGLE build of the native library). |
| `tuxracer` | app | ✓ window | Runs (needs the ANGLE build of the native library). |
| `wasm4` | app | ✓ window |  |
| `wine` | app | ✓ window |  |
| `amp` | app | ✓ window |  |
| `cam` | app | ✗ fails | Refused on main; PR #1820 replaces the camera widget. |
| `groove` | app | ✓ window |  |
| `butler` | app | ✗ fails | Fails to open: importing WebLLM crashes natively (#1830). |
| `calendar` | app | ✓ window |  |
| `cards` | app | ✓ window |  |
| `stickies` | app | ✓ window |  |
| `atlas` | app | ✓ window |  |
| `omnia` | app | ✓ window |  |
| `brush` | app | ✓ window |  |
| `burst` | app | ✓ window |  |
| `spin` | app | ✗ fails | Refused: Skia has no WebView surface (#1832). |
| `wrench` | app | ◐ dialog first | Opens its New Project dialog first; the IDE window follows a choice. |
| `filer` | app | ✓ window |  |
| `help` | app | ✓ window |  |
| `internals` | app | ✓ window |  |
| `scribe` | app | ✓ window |  |
| `terminal` | app | ✓ window |  |
| `tips` | app | ✓ window |  |
| `page` | app | ✓ window |  |
| `sheet` | app | ✓ window |  |
| `slide` | app | ✓ window |  |
| `installer` | app | ✓ window |  |
| `settings-display` | app | ✓ window |  |
| `settings-packages` | app | ✓ window | Opens since this branch (crashed the desktop before). |
| `settings-screensaver` | app | ✓ window |  |
| `settings-security` | app | ✓ window |  |
| `settings-speech` | app | ✓ window |  |
| `settings-sync` | app | ✓ window |  |
| `settings-network` | app | ✓ window |  |
| `settings-yorenet` | app | ✓ window |  |
| `calc` | app | ✓ window |  |
| `clock` | app | ✓ window |  |
| `app-20q` | app | ✓ window |  |
| `arkanoid-app` | app | ✓ window |  |
| `asteroids-app` | app | ✓ window |  |
| `chomp-app` | app | ✓ window |  |
| `hearts-example` | app | ✓ window |  |
| `invaders-app` | app | ✓ window |  |
| `mines-app` | app | ✓ window |  |
| `pinball` | app | ✓ window |  |
| `reversi` | app | ✓ window |  |
| `serpent-app` | app | ✓ window |  |
| `solitaire-example` | app | ✓ window |  |
| `tetris` | app | ✓ window |  |
| `tic-tac-toe` | app | ✓ window |  |
| `walls-app` | app | ✓ window |  |
| `telnet` | app | ✓ window |  |
| `tasks` | app | ✓ window |  |
| `conway` | wallpaper | ✓ runs (desktop visual) |  |
| `crosshair` | wallpaper | ✓ runs (desktop visual) |  |
| `hud-grid` | wallpaper | ✓ runs (desktop visual) |  |
| `mandelbrot` | wallpaper | ✓ runs (desktop visual) | Runs since this branch (frame clock). |
| `matrix` | wallpaper | ✓ runs (desktop visual) |  |
| `snow` | wallpaper | ✓ runs (desktop visual) | Runs since this branch (Matter bundled, frame clock). |
| `sonar` | wallpaper | ✓ runs (desktop visual) |  |
| `turing` | wallpaper | ✓ runs (desktop visual) | Runs since this branch (frame clock). |
| `arkanoid` | wallpaper | ✓ runs (desktop visual) |  |
| `chomp` | wallpaper | ✓ runs (desktop visual) |  |
| `invaders` | wallpaper | ✓ runs (desktop visual) |  |
| `mines` | wallpaper | ✓ runs (desktop visual) |  |
| `serpent` | wallpaper | ✓ runs (desktop visual) |  |
| `walls` | wallpaper | ✓ runs (desktop visual) |  |
| `bouncing-logo` | saver | ✓ runs (desktop visual) |  |
| `flying-toasters` | saver | ✓ runs (desktop visual) |  |
| `pipes` | saver | ✓ runs (desktop visual) |  |
| `starfield` | saver | ✓ runs (desktop visual) |  |

## Wallpaper and saver follow-up

The later native SDL/Metal visual sweep opened all 14 wallpapers and 4 savers
without an application error and inspected each screenshot. Matrix drew its
stroke-built halfwidth Katakana. Flying Toasters' original 1.5-second capture
was black because its sprites start beyond the screen edge; the delayed saver
capture showed toasters and toast in motion.

`scripts/native/arkanoid-obstacle-gpu.test.ts` goes beyond launch: a queued SDL
click on the wallpaper starts Arkanoid, its ball hits a Calculator window, the
one-time Script Permission dialog is accepted, and Calculator collapses and
moves. The Skia desktop hit test now ignores decorative and wallpaper roots
that pass input through. This verifies synthetic input and a real native window
effect; physical HID, saver idle activation/dismissal, scale changes and the
other toy games' interactions still require acceptance.
## What the sweep fixed

- **Glyphs** resolved its icon manifest against the page, which the native
  desktop does not have, and showed an empty list. It now resolves against its
  module. Its tiles then needed two Skia features: visibility events
  (`observeVisibility` never fired, so no tile loaded) and mask images (painting
  one threw and took the desktop down).
- **Add/Remove Programs** crashed the desktop: the "files" packages' store
  reached for the browser's Cache API. The browser binds that store now; a host
  without one shows those packages as not available, with the reason.
- **`requestAnimationFrame`** exists only in a browser. Mandelbrot and Turing
  failed to open, and Atlas, Terminal, Burst, Butler and Brush had dead paths.
  `nextFrame(widget, fn)` (`sdk/gui/environment.ts`), `ToyHost.frame` and the
  desktop visuals' `onStart` frame scheduler use the desktop's own clock.
- **Snow** needed the Matter.js global that `index.html` loads. Matter is a
  bundled ES module now.
- **Buzz's chimes** needed Tone.js and a browser Web Audio graph. They use the
  desktop's `tone()`. Tone.js, then unused, is gone.
- The native asset reader now loads `data:` URLs and remote `http(s)` images
  (Buzz's inline icons, Flash's thumbnails).
- NDK's IndexedDB cache is used only where IndexedDB exists. Before, the Nostr
  service logged "IndexedDB API missing" from whatever app was open.
- The desktop's network services (Neighbors, net-web, the shell server, folder
  sync, Mail's transport) stop when the session ends. Their presence heartbeats
  kept announcing into a released runtime, and their `booted` flags would have
  kept a later session from starting them.

## Gaps recorded by the 2026-10-17 sweep

- #1829 — programs that open IndexedDB directly (Chirp, Beacon, Wire, Machines,
  chat history) need a storage seam both hosts bind.
- #1830 — Butler: importing the WebLLM bundle crashes natively; load the engine
  lazily and say the model is unavailable without WebGPU.
- #1831 — Skia has no `MediaPlayer` surface (Archiver can't open).
- #1832 — Skia has no `WebView` surface (Spin can't open).
- Using each app, physical input and display-scale changes remain the epic's
  separate, hardware-dependent items.

## Follow-up sweep (2026-10-18)

The same command was rerun on native Skia after #1820, #1834, #1839, #1840 and
#1845 merged, with the snapshot fix in #1881 applied. The ANGLE-enabled native
library was used. The report contains **91 entries**: 73 apps, 14 wallpapers
and 4 screensavers. **70 apps showed a window; none had an open error or Skia
refusal.** Viewer, Linux and Wrench began with their normal dialogs instead
of an app window. All 91 screenshots were captured without error.

The formerly failing Archiver, Chirp, Butler and Spin now open. Archiver shows
its empty archive state; Chirp shows its empty home feed; Butler explains that
the host has no WebGPU. Spin opens its editor and begins installing Gecko for
its preview. Beacon loads the development blog through its cross-host store.
Cam opens and paints its permission-denied state on this host. #1881 verifies
live preview, filters, masking and JPEG SNAP with a deterministic fake camera,
but physical camera acceptance remains open in #1803.

Of the 70 app windows, 66 opened without a console warning or error. The
remaining records were Archiver (relay rate limit), ScummVM (gamepad and
translation warnings), TIC-80 (gamepad warning) and Cam (camera permission).
Wrench's initial dialog also logged a relay warning. These are recorded as
warnings, not launch failures.

This rerun establishes **catalog launch and screenshot coverage**. App
journeys, physical input, display-scale changes and real camera capture still
need separate acceptance. The 2026-10-17 table above remains the historical
baseline for what the catalog sweep originally found.
