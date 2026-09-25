# Diagnosing desktop freezes (the #859 workflow)

How to investigate "the desktop froze" — for any emulator guest or any other
stall. Built after #859 got **three** wrong diagnoses in a row, each one
plausible, each one shipped or nearly shipped. Read this before theorising.

(#859 was a BoxedWine freeze. The BoxedWine engine and its freeze-specific
instruments — `freeze-watch.ts`, the guest pump probe, the scenario driver —
have since been removed from the tree along with the engine; the method below
is what outlived them.)

## The rule that would have prevented all three

**Never accept an explanation that nothing measured.** #859's last wrong turn
was not a bad theory, it was a comfortable one: residual multi-second stalls
were written off as "the sandbox's software-GL floor — milliseconds on real
GPUs", with no control run establishing what that floor actually was. The fix
shipped, the freeze was reported again, and the branch was measured to still
stall **29 seconds**. If you catch yourself explaining away a number you can
still measure, stop and measure it.

## The instrument that ships

| What | Where | Answers |
|---|---|---|
| Frame-clock watch | `sdk/platform/frame-clock-debug.ts` | Did the PAGE's animation-frame clock stall, and was our main thread busy during it? (`localStorage["yore.canvas.clockDebug"]="1"` → `yoreFrameClock.dump()`) |

Everything paced by `requestAnimationFrame` — display-paced worker surfaces
included — slows down together when the page's frame clock stalls. About one
headless session in fifteen showed the whole page at one frame a second with
`visibilityState === "visible"`; it never reproduced on demand. Each recorded
stall carries the longest overlapping main-thread task: `longestTask ≈ gap`
means OUR code blocked the thread; `longestTask = 0` means the browser
throttled the page with nothing running. Do not diagnose a "slow app" before
ruling the second one out.

When a stall needs more than that, build the missing instrument and ship it
flag-gated (`localStorage["yore.<area>.<thing>"]="1"` → a `dump()` global),
per CLAUDE.md's instrument-before-theorizing rule. The three questions #859's
instruments answered are the ones to ask again:

1. **How long was the main thread unavailable?** A host heartbeat — the
   user-visible freeze, on any hardware.
2. **Was the guest parked waiting on us?** For a guest that blocks on a SAB
   round (`Atomics.wait` on the emulator's only thread), the turn word says at
   any instant whether it is parked on the host.
3. **Was the thread in OUR JavaScript or in native code?** A JS self-profiler
   splits samples into `js` vs `native`. A long stall with `js≈0` means no
   amount of reading our own source will explain it.

## The 2×2 that assigns blame

Cross "host stalled" with "guest round counters advanced":

| Host stalled | Guest progressing | Verdict |
|---|---|---|
| yes | yes | `host-busy-servicing` — we were doing guest work; look at dispatch cost |
| yes | no | `host-not-servicing` — the guest waited on US; go attribute the thread |
| no | no | `guest-stuck` — stuck inside the VM (guest code or emulator scheduling) |

Then split `host-not-servicing` by `js` vs `native` samples.

## What #859 turned out to be (measured, twice, then A/B-proven)

- 27.9 s and 29.3 s main-thread freezes at first guest-window materialize, with
  a **40-byte** guest round left unserviced for 25 s.
- Attribution: **`js=1` sample vs `native=2856`** — 28.6 s of a 29.3 s stall
  inside browser-native code with no JavaScript on the stack.
- Causal A/B (a toggle that dropped ONLY the GPU-touching `putImageData` and
  kept window mount + canvas alloc + pixel conversion): **29 s → 0.6 s, boot
  stall gone entirely.**

So the cost was the GPU work `putImageData` queues, not the JS that queues it.
**That is why deferring and coalescing the upload could not fix it** — it
changes how often we pay, never who pays. The fix moved guest painting into a
module worker owning each surface's `OffscreenCanvas` (per
`.claude/rules/workers.md`); main never `getContext`/`putImageData`d guest
pixels again. Worst stall under SwiftShader afterwards: 801 ms
`host-busy-servicing`, zero ≥1 s freezes.

## Traps that cost real time here

- **Host-side timestamps cannot time a guest during a host stall.** Console
  delivery crosses the page's main thread, so every guest line queues and lands
  in one burst afterwards. The guest must stamp its own clock.
- **Guest consoles may not emit whole lines.** #859's guest console emitted
  stdout one character at a time wrapped in cursor escapes, so
  `text.includes("PROBE|")` matched nothing and a fully working 17-minute run
  reported "0 probe lines". Decode the stream before matching on it.
- **A verdict from an empty run is the vacuous-truth trap.** "No matches found"
  reads identically whether the thing is absent or the harness saw zero lines.
  Say which — a harness must refuse to conclude on no data.
- **`pgrep -f "<script>.mjs"` in a wait-loop matches the wait-loop itself** and
  never exits. Use the bracket trick or don't self-match.
- **A probe that gives up too early looks exactly like a broken feature.** A
  first guest paint can take minutes under software GL; wait long, announce
  progress, and report the target's exit code.

## Discipline

- **Always run a control.** No conclusion is drawn without a floor to compare
  against.
- **Record the environment** (`renderer`, cores, dpr) with every number. A
  SwiftShader measurement is not a real-GPU measurement, and saying so is part
  of the result.
- **Prefer an A/B over an argument.** When reading the code can't settle which
  of two things costs the time, build the toggle that removes exactly one of
  them.
