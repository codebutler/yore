# Diagnosing desktop freezes (the #859 workflow)

How to investigate "the desktop froze" — for BoxedWine/Wine guests, and for any
future stall. Built after #859 got **three** wrong diagnoses in a row, each one
plausible, each one shipped or nearly shipped. Read this before theorising.

## The rule that would have prevented all three

**Never accept an explanation that nothing measured.** #859's last wrong turn
was not a bad theory, it was a comfortable one: residual multi-second stalls
were written off as "the sandbox's software-GL floor — milliseconds on real
GPUs", with no control run establishing what that floor actually was. The fix
shipped, Eric said "still freezing", and the branch was measured to still stall
**29 seconds**. If you catch yourself explaining away a number you can still
measure, stop and measure it.

## The instruments (all in-tree, all flag-gated)

| What | Where | Answers |
|---|---|---|
| Host heartbeat | `js/apps/wine/freeze-watch.ts` | How long was the main thread unavailable? (= the user-visible freeze, on any hardware) |
| Turn-word sampling | same | Was the guest parked waiting on us across the stall? |
| JS self-profiler | same | Was the thread in OUR JavaScript, or in native code with no JS on the stack? |
| Guest pump probe | `scripts/e2e/guest-probe/wineprobe.c` | Is the guest app's message pump hung? (Windows' own "Not Responding" test) |
| Scenario driver | `scripts/e2e/wine-freeze-probe.mjs` | Drives the app through the REAL input path and reports per-step |
| Frame-clock watch | `sdk/platform/frame-clock-debug.ts` | Did the PAGE's animation-frame clock stall, and was our main thread busy during it? (`localStorage["yore.canvas.clockDebug"]="1"` → `yoreFrameClock.dump()`) |

Turn it on in a real session — this is the whole point of it being shipped, not
harness-only:

```js
localStorage["yore.wine.freezeWatch"] = "1";   // then use the app
yoreFreezeWatch.dump();                         // one compact table
```

**Launch strace (BoxedWine):** every boot records a chronolog (`yoreBwStrace`).
The Wine boot panel shows the live tail. After a hang or a slow launch:

```js
localStorage["yore.wine.strace"] = "1";   // also mirror lines to the console
yoreBwStrace.dump();                      // pasteable strace-like log
```

While the first guest window is pending, the trace records a `launch_sample`
every five seconds. Its cumulative counters and per-sample deltas distinguish
the common launch bottlenecks without enabling expensive `WINEDEBUG` channels:

- `sample` is worker timer latency. A value far above five seconds means the
  emulator worker itself did not return to its event loop.
- `jitBlocks` is translated x86 block count and `jitModules` is the smaller
  number of browser WebAssembly modules created by batching those blocks.
  Their deltas versus `cacheHit` / `cacheMiss` separate cold compilation from
  reuse; `cacheEntries`, `persistInstalled`, and `groups` show live cache state.
- `heapMiB` exposes memory growth/pressure, and `lastWine` identifies the last
  guest milestone seen before the sample.
- `activeProc` is BoxedWine's live guest-process set. `lastProc` records the
  latest start/exec/exit, while `lastSlowSyscall` records only syscalls taking
  at least 250 ms. Together they name a long post-JIT/pre-window interval
  without the volume and runtime tax of full syscall or `WINEDEBUG` logging.

Worker records carry their producer timestamp. If the browser delivers several
messages after a main-thread stall, `yoreBwStrace.dump()` retains when they were
observed instead of falsely assigning the whole burst the delivery time.

Default in-Wine channels are **`WINEDEBUG=-all`**. TRACE (`+loaddll,+tid`) is a
real tax on the ST interpreter — do not leave it on to “see what’s happening”
during a speed investigation; use `yoreBwStrace` instead. Opt in with
`localStorage["yore.wine.wineDebug"]="+yore,+loaddll,+tid"`. There is **no**
fatal “no display after Ns” kill — the trace keeps a `wait(first_yorewm)`
heartbeat until yorewm speaks or you close the window.

**Frame-clock watch (any app, hosts on or off):** everything paced by
`requestAnimationFrame` — display-paced worker surfaces included — slows down
together when the page's frame clock stalls. About one headless session in
fifteen showed the whole page at one frame a second with
`visibilityState === "visible"`; it never reproduced on demand. Each recorded
stall carries the longest overlapping main-thread task: `longestTask ≈ gap`
means OUR code blocked the thread; `longestTask = 0` means the browser
throttled the page with nothing running. Do not diagnose a "slow app" before
ruling the second one out.

## Why launch takes minutes (not “mIRC is slow”)

A measured BoxedWine mIRC boot (ISO already cached) looks like this:

| t | What is actually running |
|---|---|
| 0–20s | Fetch/mount **527 MB Wine 11 FS** (`boxedwine-fs`) |
| 20s | `/bin/wine mirc.exe` — but Wine starts **wineboot.exe first** |
| 20–40s | wineboot + `services.exe` + `winedevice.exe` + `plugplay.exe` + `rpcss.exe` |
| 40s | **mirc.exe** finally maps |
| 43s | **explorer.exe** (WineAppBar) unless disabled |
| ~46s | first `/dev/yorewm` CREATE |
| ~68s | first FLUSH — window paints |

mIRC 6.35 is a small PE. **Wine 11’s NT userspace** is not. BoxedWine’s web
build uses the **“normal” CPU core**: decode-x86-then-switch, no block cache,
no WASM JIT (`docs/CPUemulation.md`: *“currently it is only used for the
WASM/Emscripten build”*). 26R1’s “50% faster” changelog explicitly excludes
Web/WASM. linux-wasm is a **native wasm kernel**. Machines’ Windows VM is
**QEMU TCG** (translates and caches blocks). Those are a different class of
emulator; they will boot an OS many times faster than this path runs wineboot.

A WASM JIT **is what we ship** (BoxedWine PR #151, pin `e6f66edc`, `make jit`).
Rebuild: `source emsdk_env.sh && bash vendor/boxedwine/build.sh`. First launch
still runs wineboot; second launch can reuse compiled blocks once IndexedDB
persistence is latched (`_wasm_jit_set_persistence_active` from `pc-boot.js`).

## The 2×2 that assigns blame

A guest SAB round is a blocking `Atomics.wait` on the emulator's only thread, so
the turn word says at any instant whether the guest is parked on us. Cross that
with whether round counters advanced:

| Host stalled | Guest progressing | Verdict |
|---|---|---|
| yes | yes | `host-busy-servicing` — we were doing guest work; look at dispatch cost |
| yes | no | `host-not-servicing` — the guest waited on US; go attribute the thread |
| no | no | `guest-stuck` — stuck inside the VM (guest code or emulator scheduling) |

Then the profiler splits `host-not-servicing` in two, which is the split that
matters: **`js` samples vs `native` samples**. A long stall with `js≈0` means no
amount of reading our own source will explain it.

## What #859 turned out to be (measured, twice, then A/B-proven)

- 27.9 s and 29.3 s main-thread freezes at first guest-window materialize, with
  a **40-byte** `/dev/yorewm` round left unserviced for 25 s.
- Attribution: **`js=1` sample vs `native=2856`** — 28.6 s of a 29.3 s stall
  inside browser-native code with no JavaScript on the stack.
- Causal A/B (`yore.wine.skipBlitUpload=1`, which drops ONLY the GPU-touching
  `putImageData` and keeps window mount + canvas alloc + pixel conversion):
  **29 s → 0.6 s, boot stall gone entirely.**

So the cost is the GPU work `putImageData` queues, not the JS that queues it.
**That is why deferring and coalescing the upload could not fix it** — it
changes how often we pay, never who pays.

## The fix (landed)

Guest painting left the main thread, per `.claude/rules/workers.md`:

- `js/apps/wine/rootless-paint-worker.ts` — one shared module worker per
  rootless host; owns each hwnd's `OffscreenCanvas` + `ImageData`
- `rootless-host.ts` calls `transferControlToOffscreen` at bind time and posts
  transferred BGRA copies; main never `getContext`/`putImageData`s guest pixels
- Conversion (`yorewm-blit.ts`) + coalesced upload run in the worker

**Verify** (SwiftShader sandbox, same harness that measured 29 s):

```bash
node scripts/e2e/wine-freeze-probe.mjs http://127.0.0.1:8000 --no-probe --seconds=180
```

Accept when worst boot `host-not-servicing` collapses to the skip-upload class
(sub-second / low-hundreds ms) **and** guest windows still paint. Measured on
the fix branch under SwiftShader: **worst 801 ms `host-busy-servicing`**,
zero ≥1 s freezes, no 25 s+ `round PENDING` at materialize.

`yore.wine.skipBlitUpload=1` still drops only the worker's `putImageData` for
A/B (windows stay blank by design).

**Caveat:** magnitude was proven under SwiftShader. On a real GPU, confirm with
`localStorage["yore.wine.freezeWatch"]="1"` → `yoreFreezeWatch.dump()` — same
`host-not-servicing` + `js≈0` class means the same bug class.

## Traps that cost real time here

- **BoxedWine's console emits guest stdout ONE CHARACTER AT A TIME**, each
  wrapped in cursor escapes, so `text.includes("PROBE|")` matches nothing. A
  fully working 17-minute probe run reported "0 probe lines". Decode with
  `scripts/e2e/lib/deansi.mjs`.
- **Host-side timestamps cannot time a guest during a host stall.** Console
  delivery crosses the page's main thread, so every guest line queues and lands
  in one burst afterwards. The guest must stamp its own clock (the probe does).
- **A verdict from an empty run is the vacuous-truth trap.** "No item-level MSAA
  roles found" reads identically whether the API lacks them or the harness saw
  zero lines. Say which — the harness now refuses to conclude on no data.
- **`pgrep -f "<script>.mjs"` in a wait-loop matches the wait-loop itself** and
  never exits. Use the bracket trick or don't self-match.
- **A probe that gives up too early looks exactly like a broken feature.** The
  first guest paint can take minutes under software GL; the probe waits 300 s,
  announces progress every 10 s, and reports the target's exit code.

## Accessibility under Wine — measured, don't assume

If you're tempted to drive a guest app through MSAA/UIA: **Wine 11's `oleacc` is
nearly empty**. Against real mIRC, `OBJID_MENU` returns `E_NOTIMPL`, the client
tree is 6 nodes with no rects, and `GetMenu` returns nothing — while the plain
`EnumChildWindows` tree enumerates every real control with correct rects. The
app is not at fault (mIRC is screen-reader friendly on Windows); Wine's
standard-control proxies are the gap. Target via the HWND tree.

The one accessibility-adjacent API that IS worth having:
`SendMessageTimeout(hwnd, WM_NULL, …, SMTO_ABORTIFHUNG, …)` — literally how
Windows defines "Not Responding" — works under Wine and measures the guest
app's pump directly (mIRC: 1369 ms right after boot, ~20 ms once settled).

## Discipline

- **Always run a control.** `--control` exists so no conclusion is drawn without
  a floor to compare against.
- **Record the environment** (`renderer`, cores, dpr) with every number. A
  SwiftShader measurement is not a real-GPU measurement, and saying so is part
  of the result.
- **Prefer an A/B over an argument.** When reading the code can't settle which
  of two things costs the time, build the toggle that removes exactly one of
  them.
