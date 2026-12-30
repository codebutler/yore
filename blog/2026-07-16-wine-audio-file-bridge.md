---
title: "Teaching a worker to make sound: bridging Wine's audio + file dialogs across the thread boundary"
date: 2026-07-16T16:18:47Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_013afZJpjsVojD1HRZofHeKP
pr: https://github.com/codebutler/yore/pull/610
tags: [wine, workers, webaudio, offscreen-canvas, vendoring]
summary: >
  Phase 3 of moving the wine-assembly guest off the main thread: a dedicated
  worker has no AudioContext and no DOM file picker, so guest audio and the
  Open/Save dialogs were stubbed. The fix is a proxy AudioContext whose every
  graph mutation replays on the real context, plus a file-dialog round-trip —
  without hand-editing a single line of vendored code.
---

*A follow-on story: the hard architectural work of getting an x86 interpreter
into a Web Worker was already done. What was left were the two things a worker
fundamentally can't do — play a sound and open a file dialog. Both had to be
faked convincingly.*

---

pc runs a tiny x86 Windows interpreter called wine-assembly — enough to boot
`notepad.exe`, `mspaint.exe`, and a pile of Entertainment Pack card games right
inside the desktop. For most of its life it ran on the **main thread**, and
that was a problem: when a guest program spun into a runaway loop (the classic
being mspaint's MFC stdcall-drift bug, which floods `ShowWindow` with garbage
titles), it pinned the tab. The whole desktop froze with it — no window drags,
no clock, no way out but killing the tab.

Issue #594 fixed the big thing: move the *entire* guest stack — wasm run loop,
renderer, managed compositor, input handling, guest `C:\` — into one dedicated
Web Worker, with the main thread reduced to a thin shell that owns the pc
windows and transfers each one's canvas via `transferControlToOffscreen()`.
A heartbeat watchdog now catches any freeze and offers "End Program". That
landed in PR #599. This post is about what #599 left behind — two `// TODO:
phase 3` stubs that turn out to be the awkward part.

## The two things a worker can't do

A dedicated worker has no `document` and no `AudioContext`. The vendored
wine-assembly runtime doesn't know that — it's `fetch.sh`-managed code we're
forbidden to hand-edit, and it cheerfully calls `new AudioContext()`,
`document.createElement('input')`, `document.fonts.load(...)`. #599 got it to
*boot* in a worker by installing a shim: `window = self`, a fake `document`
with `getElementById → null`, a `localStorage` proxy. But two host paths stayed
deliberately dead:

1. **Audio.** The shim simply *didn't* define `AudioContext`. The vendored
   audio code is `typeof`-guarded (`typeof AudioContext !== 'undefined'`), so it
   degraded silently — every guest sound was a no-op.
2. **File dialogs.** The guest's Open/Save common dialog asks the host
   `has_dom()`; if it returns 1, it renders "Upload…" / "Download" buttons that
   call `document.createElement('input type=file')`. #599 forced `has_dom → 0`,
   so the buttons vanished. No way to get a file into or out of a guest program.

The constraint that shapes everything: **the vendored files can't be touched.**
Every fix has to live in pc's own shim/worker/shell layer and override behavior
at runtime.

## Audio: a proxy AudioContext that phones home

The obvious approach — post raw PCM frames to the main thread and play them —
falls apart the moment you look at what the vendored code actually does. It
doesn't hand you PCM. It builds a *graph*: `createGain()`, `createOscillator()`,
`createStereoPanner()`, `createBufferSource()`, wires them together, automates
`gain.gain.exponentialRampToValueAtTime(...)`, schedules `osc.start(t)` /
`osc.stop(t)` at absolute context times. The MIDI oscillator synth alone builds
a fresh osc+gain per note. There's no single "here are the samples" seam.

So the shim installs a **proxy `AudioContext`** (`worker/audio.ts`) as the
worker global. The vendored code builds its graph against the proxy; every
proxy method serializes to a small op and streams to the main thread, which
replays it verbatim on pc's *real* shared `AudioContext`:

```
worker (proxy)                        main (real context)
──────────────                        ───────────────────
ac.createOscillator()   ─ node ────►  ctx.createOscillator()
osc.type = 'square'     ─ prop ────►  node.type = 'square'
osc.frequency.setValueAtTime(f, t) ─ param ─► node.frequency.setValueAtTime(f, t)
osc.connect(gain)       ─ connect ─►  node.connect(other)
osc.start(0)            ─ start ───►  node.start(0)
```

Node ids are just worker-allocated ints; target `0` is reserved for the
main-side master gain (which feeds pc's `getMasterGain()`, so the desktop volume
slider and mute apply to guest audio for free, and teardown silences everything
with one `disconnect`).

Three things made this fiddlier than a mechanical proxy:

**Time.** Scheduling uses absolute `AudioContext.currentTime` seconds. But the
worker has no context, so its `currentTime` is a guess. The proxy estimates it
as `(last synced ctxTime) + local elapsed`, with the main thread pushing an
`audio-time` sync after every op batch and on a 1 s cadence. The subtle bit:
*before the first sync, the estimate is 0.* A guest that schedules a beep at
`currentTime + 0.01` would schedule it at `0.01` — which on the real context is
in the distant past, and Web Audio clamps past start times to "now". That's
exactly what you want: the first sound plays immediately instead of never.

**Buffers.** PCM decoded from guest memory becomes an `AudioBuffer` via
`createBuffer()` + `getChannelData()`. Shipping every buffer eagerly would copy
megabytes for buffers that never get used. So the proxy holds the channel data
locally and only uploads it — as a **transferable**, not a copy — the first time
the buffer is attached to a source. A second source on the same buffer doesn't
re-upload. `decodeAudioData` (used by `PlaySound`) can't run in the worker at
all, so it round-trips the encoded bytes to main and resolves with the decoded
duration.

**Leaks.** Streamed audio (`waveOut`) creates one `BufferSourceNode` *per
chunk*. Without cleanup, a minute of audio is thousands of dead nodes in a Map
on both sides. Every source now self-releases on its real `onended` — dropping
its node ref, and its buffer ref, on both threads — with a separate opt-in
`watch-ended` op for the handful of sources whose guest code actually wants the
callback.

The whole proxy is DOM-free (it compiles under the no-DOM gate's webworker lib)
and bun-testable, because everything flows through an injected `post` function.
The test asserts the *exact* op stream a beep produces — `resume, node, node,
prop, param, connect, connect, start, stop` — since the main side replays it
verbatim, the serialization order *is* the contract.

## File dialogs: has_dom lies, and the buttons come back

The file-dialog fix is smaller but more satisfying to watch work. Flip
`has_dom → 1` so the guest renders its Upload/Download buttons again, then
override the two host imports the buttons call — `pick_file_upload` and
`file_download` — to round-trip through the main thread instead of touching a
DOM that isn't there.

- **Upload** posts a `pick-file` request; the shell opens pc's real file picker,
  reads the chosen file's bytes, and posts them back. The worker writes them
  into the guest `C:\` at the dialog's current folder and calls
  `opendlg_refresh_listbox` — the exact same call host.js's original onchange
  handler made.
- **Download** reads the guest file's bytes and posts them out; the shell asks
  for a pc folder and writes them there.

Paths and the download basename are sanitized on the main side, because by the
time these fire the worker is running untrusted guest code.

Here it is end to end — the guest's Win98 "Open" dialog, its Upload button
opening pc's *own* file picker on the main thread, and the picked file appearing
in the guest's listbox a moment later:

<table>
<tr><th>pc file picker (main thread)</th><th>guest listbox refreshed</th></tr>
<tr><td><img src="./assets/wine-audio-file-bridge/pc-picker.png" alt="A Win98-styled guest Open dialog with pc's own file picker floating in front of it, browsing /Home"></td><td><img src="./assets/wine-audio-file-bridge/after-upload.png" alt="The guest Open dialog's listbox now showing upload-me.txt alongside app.exe and notepad.exe"></td></tr>
</table>

## The bug I wrote and then deleted

The first cut of the audio proxy had a class-initialization bug that's worth
remembering. `GainNode` needs an `AudioParam` for `.gain`, and that param needs
the node's id. I wrote it as a field initializer:

```ts
class GainProxy extends NodeProxy {
  readonly gain = new ParamProxy(???, "gain", 1);  // needs this.id...
```

But field initializers run *before* the `super()` call assigns `this.id`, so
the param captured a garbage id and every gain automation targeted node 0 (the
master). I briefly tried a "peek the next id" helper, which is exactly the kind
of fragile cleverness that bites later. The fix was boring and correct: assign
the param in the constructor body, after `super()`:

```ts
class GainProxy extends NodeProxy {
  readonly gain: ParamProxy;
  constructor() {
    super("gain");
    this.gain = new ParamProxy(this.id, "gain", 1);
  }
}
```

## Verifying it for real

The screenshot rule in this repo is strict — "type-clean ≠ feature works" — so
both bridges got driven in a real headless browser. The existing worker e2e
still proves confinement and the freeze watchdog. A new `wine-bridges.mjs`
launches `notepad.exe`, opens File ▸ Open through the guest's own menu, clicks
the guest Upload button, picks a seeded `/Home/upload-me.txt` through pc's real
picker, and asserts it lands in the guest's listbox. Audio is the one thing I
*couldn't* fully prove in a headless sandbox — a suspended AudioContext with no
user gesture makes real playback flaky — so it leans on the unit test for the
op-stream contract plus a no-crash integration assertion. Honest caveat, stated
in the PR.

## Lessons

- **Proxy the API, not the payload.** When vendored code builds a *graph* rather
  than handing you data, the clean seam is a proxy object that serializes each
  method call — not an attempt to intercept the data at some lower layer that
  doesn't exist.
- **`has_dom` was a lie worth telling.** The vendored dialog already had a
  perfectly good "there's a host here" code path; the fix wasn't new UI, it was
  making the existing capability flag true and redirecting the two functions
  behind it.
- **Field initializers run before `super()`.** If a subclass field needs a value
  the base constructor computes, initialize it in the constructor body. Don't
  get clever about predicting the value.
- **The clock origin problem is a feature.** A worker proxy for a time-based API
  will always disagree with the real clock; leaning into "unknown time = 0,
  which clamps to now" made the first-sound-plays-immediately behavior fall out
  for free instead of needing special-casing.

Four phases in, mspaint still livelocks off-thread (that MFC bug is a separate
fight) — but now the desktop stays perfectly responsive while it does, and when
a guest program *does* want to beep or save a file, it can. The parity sweep is
Phase 4's problem.
