# Bun standalone Calc and the desktop slice, measured against #2266

Date: 2026-12-15. Base: `origin/main` at `64157568b9`. Raw data:
`/Users/eric/Code/standalone-check/perf/cm-work` (paths below are relative to
it). No product code changed.

## The question

#2266's goal is "the Yore desktop, with Calc running on it, on screen from a
scriptc-compiled executable, with input working, and a screenshot that matches
the Bun build". Its gate: "the desktop and Calc are drawn by the scriptc
executable, clicks and keys reach Calc, and the native screenshot compares
cleanly with the Bun build of the same scenario."

The question here is whether the Bun-built executable meets that goal if
"scriptc-compiled" is replaced by "Bun-built". The goal has two parts:

- **The outcome:** Calc drawn, input reaching it, a matching screenshot.
- **The mechanism:** a ScriptC executable and, later, a single file.

This note answers them separately. Neither #2266 nor
`docs/superpowers/plans/2026-11-03-scriptc-single-file-native-desktop.md` sets
a size, launch, memory, frame-time or CPU target. The plan records frame time
and memory without gating on them. Its Phase 9 rule (a regression of more than
10% against Bun blocks the switch) uses Bun as the baseline, so it is not a
target Bun itself can miss. Performance figures below are therefore context,
not pass or fail.

## What was built

| Build | How | Result |
|---|---|---|
| **Stock JIT** (`builds/cm-jit.app`) | `build-app.ts calc --bun` with stock Bun 1.4.2 | Built in 6 s. Its app loop polls (about 8 ms), because stock Bun has no `us_loop_set_idle_wait_v2` hook. |
| **Fork JIT** (`builds/cm-fork.app`) | The same with the codebutler/bun fork (`8de7b3a4`, 1.4.6-canary.1) and `--loop appkit` | Built. Sleeps in AppKit's run loop. Its binary also carries the fork's AOT backend, so its size does not represent a shipping JIT build. |
| **AOT** (`--aot`, canary and fork Bun) | | **Did not build.** The AOT type check rejects `sdk/platform/native/audio/sdl.ts:40` (TS2322: Bun's generic `dlopen` is not assignable to the declared `(path, definitions: object) => { symbols: Sdl; close(): void }`). Fixing it means changing product code, which was out of scope, so AOT is not measured. Logs: `build-aot.log`, `build-forkaot.log`. |
| **Desktop slice** (`builds/cm-desktop/Yore.app`) | `bun run native:package --library … --rtc … --sign -`, launched as `Yore --app calc --profile <dir>` | Packages, but **does not start** (next section). |

The Skia FFI was built with `scripts/native/build-skia-ffi.mjs` (exit 0), and
the RTC library with `scripts/native/build-rtc.mjs` into scratch.

### The packaged desktop does not start

```
error: Changed ANGLE artifact: libEGL.dylib
      at verifyAngleArtifacts (/$bunfs/root/Yore:760966:13)
      at async startNativeDesktop (/$bunfs/root/Yore:787533:50)
```

`package-compiled-desktop.mjs` copies the ANGLE dylibs with `sign: false`,
hashes them into `native/angle/verified-manifest.json`, and then the release
pipeline (#2797) signs them. Signing changes their bytes, and the runtime check
compares against the pre-signing hash. This is confirmed by reproducing the
packager's steps by hand on the cache's `libEGL.dylib`:

- after `install_name_tool`, before signing: `0e5ef3f4…`, the recorded hash;
- after `codesign --force --sign -`: `012e68f4…`, the bundled file's hash.

The same session also logs:

```
[native-rtc] YoreNet is unavailable: …/libyore-rtc.dylib is stale: the library changed after it was built
```

That line, and the "YoreNet is not supported by this host yet" toasts on the
desktop, follow the same pattern: `provenance.json`'s `sha256` is written
before signing. This was inferred, not reproduced byte for byte.

**This is a product bug in packaging, not fixed here.** To measure the desktop
at all, a scratch copy (`builds/cm-desktop/Yore-fixed.app`) had the two ANGLE
hashes in its manifest rewritten to the signed files' hashes and was re-signed
ad hoc. Every desktop figure below comes from that copy. RTC was left as is,
so YoreNet stays off.

## Environment

- **Machine:** Apple M1 Pro, 10 cores, 32 GB, macOS 27.0 (26A428).
- **Display:** built-in Retina, 120 Hz (`maximumFramesPerSecond` 120),
  scale 2.
- **Load:** a shared host with other agents running. The 1-minute load average
  is recorded with every run and ranged from 2.6 to 16.4. Runs were
  interleaved by subject so load affects every subject alike.
- **No sudo,** so there was no `purge`. "First launch" means the first launch
  of a fresh `ditto --nocache` copy with a fresh `HOME`, not a cold-cache boot.
- **Input:** synthesized with `CGEventPostToPid` (`tools/cm-keys.m`):
  - key down, 25 ms, key up;
  - Calculator.app launched with `open -n -F -a Calculator` (it exits when
    spawned directly);
  - window timing taken from `CGWindowListCopyWindowInfo` polled every 1 ms
    (`tools/cm-launch.m`).

## Gate (outcome)

| Check | Stock JIT standalone | Desktop slice (patched copy) |
|---|---|---|
| Calc drawn by the executable | Yes; the window is fully drawn when it appears | Yes, on the Yore desktop (`desk/d5/after.png`) |
| Keys reach Calc | **Yes.** Real OS key events `1 2 x 3 =` give **36** (`runs/cm-gate-keys4/after.png`). After 461 rapid keys (`1 2 x 3 = Esc`, 40 ms apart) the result is still 36, so no key was lost. | **Yes.** Real OS keys `1 2 x 3 =` give **36** (`desk/d5`, `d6`, `d7` `after.png`). |
| Clicks reach Calc | Yes, through the perf drive's host input path: clicks on 1, 2, ×, 3, = give 36 (`runs/cm-gate-clicks/shot-2-end.png`). OS-level clicks posted with `CGEventPostToPid` never registered, so real mouse input is **unverified**. | **Not verified.** Same OS-click limitation, and no drive run on the desktop. |
| Screenshot matches the reference | **Yes** (below) | Not compared; see the note below the parity table |

Two input notes:

- **Shift+8 is unverified.** The synthesized Shift+8 reached Calc as `8`.
  Neither `flagsChanged` nor an explicit Unicode string fixed that. The gate
  uses `x`, Calc's own multiply key; `mapSdlShortcutKey`'s unit tests cover
  Shift+Digit8 → `*`. A real Shift key was not tested.
- **The drive's key segment doubles every key** (it typed `1122`). Its test
  hook is the cause; real OS keys do not double. The gate therefore uses OS
  keys, not the drive.

### Parity with the browser Skia render

| Field | Value |
|---|---|
| Native | The stock JIT's own surface snapshot (`YORE_NATIVE_PERF_SHOTS`), not colour-managed, after OS keys `1 2 x 3 =` (`parity/native.png`) |
| Browser | `?renderer=skia` on `bun run dev`, Chromium with `--force-device-scale-factor=2` and SwiftShader, Calc opened with `agentOpen({app:'calc'})`, keys pressed one by one with agent-browser. Cropped at the window's rect: 202×293 CSS px at (540, 140), so 404×586 device px (`parity/browser-full.png`, `parity/browser-crop.png`). |
| Size | 404×586 on both; best alignment at offset (0, 0) |
| pixelmatch, threshold 0.1 | **0 differing pixels** |
| Exact RGB match | 95.25% of pixels; the other 4.75% differ by 1/255 in one channel (max delta 1, mean 0.048) |

Both PNGs were read: same window chrome, same "36", same keys.

This compares the standalone Calc surface. The desktop slice's Calc was only
captured through `screencapture`, which is colour-managed, so it was checked
by eye only (same Calc, same "36").

## Performance

All values are medians unless marked; n is per subject.

### Launch: spawn to window on screen

| Subject | First launch, ms (min–max), n=6 | Warm, ms (min–max), n=6 | Notes |
|---|---|---|---|
| Stock JIT | **1611** (1565–1627) | **618** (605–634) | The window is held until its first frame is complete, so window-on-screen ≈ first presented frame. The first pump ends at about 590–670 ms warm and 1600–1790 ms first. |
| Fork JIT (AppKit loop) | **2436** (2419–2487) | **579** (566–597) | The larger binary (157 MB) costs more on first launch |
| Stock JIT via `open` | 1538 (1452–1643) | 753 (721–809) | The like-for-like comparison with Calculator |
| Calculator.app via `open` | n/a | **633** (550–680) | |
| ScriptC reference Calc ‡ | 1680 (1656–1807) | 558 (543–569) | |

On the first launch the whole penalty falls before the first pump. It starts at
about 1330 ms (stock) and 2200 ms (fork), against about 360 ms warm.

A decomposition, n=6:

| Launch | Median |
|---|---|
| New binary copy, used `HOME` | 1669 ms |
| Fresh `HOME`, binary already run | 662 ms |

So the penalty follows the first run of a new copy of the binary, not profile
creation. The mechanism (the system's first-exec checks versus paging in) was
not isolated.

**Desktop slice** (patched copy), warm, 3 runs:

| Stage | Time after spawn |
|---|---|
| Window on screen, fully black (all four first captures) | 1.17–1.44 s |
| YoreOS boot screen | from about 2.2 s |
| Bare desktop | about 3.4 s |
| Calc drawn | about 3.9 s (captures are 0.5 s apart) |
| First run with a new profile: Log On panel; after Return, setup ("Preparing your files and settings…") then the desktop with Calc | within 5 s of Return (5 s capture granularity) |

The desktop window, unlike standalone Calc, appears before its first frame.

### Memory: physical footprint (`vmmap --summary` on the app pid)

| Subject | Idle, 5 s after launch, n=12 | Peak | RSS | Before → after 30 s of rapid keys (3 runs) | Peak after keys |
|---|---|---|---|---|---|
| Stock JIT | **203–209 MB** | 313–318 MB | 477 MB | 190–200 → 176–179 MB | 276–297 MB |
| Fork JIT | **160–172 MB** | 365–371 MB | 501 MB | 155–162 → 166–192 MB | 331–368 MB |
| Calculator.app | **45.6 MB** | 46 MB | 83 MB | 46–52 → 48–53 MB | 49–64 MB |
| ScriptC reference ‡ | **94–97 MB** | 100–103 MB | 211 MB | about 95 (keys not registered) | about 100 MB |
| Desktop slice, session process | **565–631 MB** | 731–833 MB | 282–361 MB at exit | n/a | n/a |

- The desktop measurement was taken with Tip of the Day, the welcome sticky,
  the Sign On window and two YoreNet toasts open, as first-boot startup leaves
  them. The supervisor process adds about 66–112 MB RSS.
- The Yore keyed runs had the frame profiler on (`YORE_NATIVE_FRAME_PROFILE=1`)
  for latency.

### Size

| Build | Total | Executable | Other |
|---|---|---|---|
| Stock JIT | **117 MB** (3 dylibs + 2,608 resource files) | **72.3 MB**: Bun runtime about 62 MB (`__TEXT` 60.2 MB) + `__BUN` 10.4 MB of JS modules and workers | `Resources/native` 30.3 MB (`libyore-skia` 27.2, `libSDL3` 2.8, `libyore-yoga` 0.3); `Resources/app` 18 MB in 2,608 files (whole icon set 13.6 MB in 2,471 files, fonts 3.5 MB, vendor 1.4 MB including a 1.1 MB `ghostty-vt.wasm` Calc never loads, sdk 0.16 MB) |
| Fork JIT | 198 MB | 157.0 MB (includes the AOT backend) | Same resources |
| Desktop slice | **937 MB**, 11,429 files | 99.9 MB | `native` 38 MB (adds ANGLE and RTC); `runtime` 800 MB: vendor 505, blog 150, sdk 30, fonts 30, apps 24, data 18, img 15, soundfonts 11 |
| ScriptC reference ‡ | 97.9 MB | One file | No sidecars |
| ScriptC Calc, #2452 | 166.9 MB | One file | 27 system dylibs |
| Calculator.app | 2.2 MB | 3.5 MB (system frameworks) | |

### Frame timing at 120 Hz (stock and fork, n=3 runs each)

**Resize**, with the drive's `resize` segment (no shots); 41 grow turns and
40 shrink turns per run (`runs/cm-resize-*`). Every turn presented and none
was skipped.

| Build | Turn interval p50 / p90 / max (ms) | Present gap p50 / p90 / max (ms) | Presenting pump wall p50 / p90 / max (ms) | Turns over 1.5 × 8.33 ms |
|---|---|---|---|---|
| Stock JIT | 8.3–8.5 / 9.4–9.8 / 10.0–14.0 | 8.2–8.5 / 9.5–10.7 / 10.6–13.1 | grow 6.3–6.7 / 8.0–8.8 / 11.0–12.4; shrink 4.6–4.9 / 5.0–6.6 / 7.4–14.0 | **3 of 243** |
| Fork JIT | 8.3 / 8.4–8.5 / 8.4–21.7 | 8.3–8.6 / 8.6–10.8 / 8.9–13.2 | grow 6.2–6.4 / 7.2–8.1 / 11.6–16.1; shrink 4.4–4.8 / 4.8–5.9 / 5.1–9.4 | **7 of 243** |

**Keys.** Real OS keys 65 ms apart (`use/*`, 384 display-changing keys per
run; `x` excluded because it does not change the display). This departs from
the drive's key segment, which doubles every key and reads back a frame per
key. At this spacing there is no steady frame stream, so "dropped frames" is
not defined; the figures are input latency and pump cost. They are not
glass-to-glass: add about one vsync (8.3 ms) to reach the panel.

| Build | Post → events read p50 / p90 / max (ms) | Post → presenting pump end p50 / p90 / max (ms) | Presenting pump wall p50 / p90 / max (ms) |
|---|---|---|---|
| Stock JIT (polling loop) | 5.7–6.6 / 9.5–10.1 / 39–95 | **16.2–17.3** / 19.9–21.3 / 54–110 | 1.9–2.0 / 2.3–3.5 / 7.5–8.0 |
| Fork JIT (AppKit loop) | 0.8–0.9 / 1.1–2.8 / 42–59 | **7.2–8.1** / 10.9–12.9 / 54–72 | 1.7–1.9 / 2.2–3.2 / 6.8–11.0 |

The stock build's extra ~9 ms is its polling loop. Calculator.app has no
comparable in-process probe, so there is no latency reference.

### CPU

| Subject | Idle, 60 s after a 10 s settle (2 runs) | Process CPU during 30 s of rapid keys (3 runs) |
|---|---|---|
| Stock JIT | **1.9%, 2.5%** of one core | 4.5–4.9 s |
| Fork JIT | **1.3%, 0.9%** | 4.7–5.3 s |
| Calculator.app | **0%, 0%** | 8.2–8.5 s |
| ScriptC reference ‡ | 2.6%, 3.2% | 1.0–1.3 s (keys not registered) |
| Desktop slice (session + supervisor) | **9.2%, 9.1%** (60 s, with the windows above open) | n/a |

‡ **The ScriptC reference is not like for like.** It is
`scriptc-native-evidence/standalone-calc-reference/bin/calc`, built on
Nov 20 from an older revision. That revision draws Calc inside an inner Yore
window, and the synthesized keys did not change its display. Its memory and CPU
numbers are idle-like, and its launch figure times a different UI. They show
the order of magnitude, not a regression baseline. The comparable ScriptC
figures elsewhere: the #2452 Calc executable (166.9 MB, 27 system dylibs); the
skia-frame-static probe (19.6 MB, first frame 0.2–0.3 s); #2259's typed Linux
boot (3.60 s on scriptc against 4.5–5.05 s on Node). #2674 records that Glyphs
does not build with scriptc (177 lowering errors, 4.85 GB compiler peak).

## The plan's structural criteria (the mechanism)

| Criterion | Stock JIT standalone | Desktop slice |
|---|---|---|
| One executable | **Fail:** an `.app` with 3 sidecar dylibs and 2,608 resource files | **Fail:** 11,429 files, 937 MB |
| `otool -L` of the executable lists only `/usr/lib` and system frameworks | **Pass** for the executable (libicucore, libresolv, libc++, libSystem). The sidecars link one another through `@rpath`/`@loader_path`. | Pass for the executable; the same sidecars plus ANGLE and RTC |
| No `/Users/` paths in `strings` | **Pass** for the stock executable (0). The fork executable has 67, from its locally built Bun. | **Fail:** 3 in the executable. `native/angle/verified-manifest.json` and two `runtime/docs/gecko/*.json` files also contain developer-machine paths. |
| Runs from an empty directory under `sandbox-exec` | **Not measured** (copies ran from scratch paths, not under `sandbox-exec`) | Not measured |
| Writes only to the profile | **Not measured** | Not measured |
| Built by ScriptC | No (Bun) | No (Bun) |

## Recommendation

**Outcome: yes for Calc, with gaps on the desktop.**

- The stock-Bun standalone Calc meets #2266's outcome:
  - drawn on its first presented frame;
  - real keyboard input reaches it with no lost keys;
  - its surface matches the browser Skia render to within 1/255 per channel
    (pixelmatch 0).
- The desktop slice also draws Calc on the Yore desktop and takes real keys.
- It misses the gate in three places:
  - **The packaged desktop does not start** until the ANGLE hash bug above is
    fixed. It was measured only through a hand-patched copy.
  - **Clicks are unverified** on the desktop, and real OS mouse clicks are
    unverified on both builds. Synthesized clicks did not register, and the
    drive-path clicks are host input, not OS events.
  - **The desktop screenshot was not pixel-compared;** only the standalone
    surface was.

**Mechanism: no.** The Bun build is not a single file and does not try to be:
three sidecar dylibs plus a resource tree (117 MB for Calc, 937 MB for the
desktop). The plan's single-file criteria fail by construction. The
empty-directory sandbox and profile-only-writes criteria were not measured.

**Performance** has no #2266 or plan target to miss. Against the references:

- **Launch:** comparable warm (618 ms stock against Calculator's 633 ms
  through `open`, where the stock build takes 753 ms). The first launch of a
  new copy costs 1.6 s (stock) to 2.4 s (fork).
- **Memory:** about 4× Calculator (203 MB against 46 MB) and about 2× the older
  ScriptC reference. The desktop slice uses about 0.6 GB.
- **Idle CPU:** 1–2.5% for Calc against Calculator's 0%. The desktop slice
  idles at about 9%.
- **Key latency:** about 16 ms on stock Bun because of its polling loop, and
  about 8 ms on the fork's AppKit loop.
- **Resize:** holds 120 Hz with 1–3% of turns over 1.5 frames.

If #2266 is re-scoped to the Bun executable, three pieces of work remain:

1. Fix the packaging hash order (hash after signing, or verify the signed bytes).
2. Verify mouse input on the desktop with real events.
3. Add a desktop surface-shot comparison.

Single-file distribution would remain an open plan item for whichever
compiler replaces ScriptC.

## Method and reproduction

Scripts are in `cm-work/bin` and `cm-work/tools`; they are scratch, not
committed.

| Tool | What it does |
|---|---|
| `tools/cm-launch.m` | Spawn-to-window timing (CLOCK_UPTIME_RAW) and window capture by id |
| `tools/cm-keys.m` | OS key events to a pid |
| `bin/launch-batch.sh`, `bin/agg.ts` | Launch and memory batches → `launch-main/launches.csv`, `launch-b2/launches.csv` |
| `bin/use.sh` | 30 s of keys, CPU and footprint → `use/*` |
| `bin/idle.sh` | 60 s idle CPU → `idle/*`, `idle.log` |
| `bin/drive-noshots.sh`, `bin/frames.ts` | Resize and key frame statistics from `YORE_NATIVE_FRAME_PROFILE` |
| `bin/desk-run.sh` | Desktop slice runs → `desk/d*` |
| `bin/parity.ts` | Crop, alignment search, pixelmatch → `parity/` |
| `bin/firstpresent.ts` | Maps the first presented pump onto the spawn clock |

Window captures used `screencapture -l<window id>` only.
