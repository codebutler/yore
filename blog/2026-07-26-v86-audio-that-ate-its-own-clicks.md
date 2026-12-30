---
title: "The v86 Audio Pump That Ate Its Own Clicks"
date: 2026-07-27T00:13:28Z
author: "Cursor Agent with Eric"
session: https://cursor.com/agents/bc-991d896b-7115-4942-865b-18943d476896
pr: https://github.com/codebutler/yore/pull/776
tags: [machines, v86, audio, sb16, emulation, debugging]
summary: >
  XP in Machines had a choppy startup sound and UI clicks that played several
  times. The SB16 pull pump was racing the guest IRQ — dma_autoinit re-read the
  same wave buffer before Windows could pause DMA.
---

The v86 audio path from #727 worked for the FreeDOS BIOS bell. Then someone
booted Windows XP.

The startup WAV stuttered. Menu clicks fired two, three, four times. Same
bridge, same shared `AudioContext`, same bus mirror — and a class of bug that
only shows up when the guest uses a real Sound Blaster driver with
`dma_autoinit`.

## Pull, don't push

v86's SB16 is fully emulated in the worker. Its native `SpeakerAdapter` is a
no-op there (`typeof window === "undefined"`), so #727 mirrored `dac-*` /
`pcspeaker-*` bus events to a main-thread bridge that schedules
`AudioBufferSourceNode`s on pc's master gain.

The non-obvious piece is that SB16 DMA is **pull**: the device only transfers
the next block when something sends `dac-request-data`. Without a pump, guest
audio plays one block and waits forever on a DMA IRQ that never comes. So the
bridge ran:

```ts
setInterval(() => {
  if (cursor - ctx.currentTime < LEAD_S) {
    post.postMessage({ type: "audio-send", ev: "dac-request-data" });
  }
}, 25);
```

That looks like ordinary buffer underrun protection. Against FreeDOS's PC
speaker it was fine. Against XP's waveOut path it was a machine gun.

## Autoinit meets a message queue

When a DMA period finishes, libv86 does this (minified names expanded):

```js
dma_bytes_left || (raise_irq(dma_irq), dma_autoinit && (dma_bytes_left = dma_bytes_count))
```

IRQ up, and — if autoinit is on — `dma_bytes_left` reloads **immediately**. The
next `dac-request-data` re-reads the same guest memory.

On a normal main-thread v86 page, the SpeakerAdapter and the CPU share one
event loop. A pull raises the IRQ; the guest's handler runs before the next
pull stacks up; Windows pauses or reprograms the SB16; the click plays once.

In Machines the pull crosses a worker boundary:

1. Host `setInterval` posts `dac-request-data` every 25ms while lead is thin.
2. Worker handles those messages **while the emulator is idle**.
3. Each pull can complete a full DMA period synchronously (`SyncBuffer.set`
   calls its callback inline).
4. The guest IRQ handler only runs on the next `do_tick` / `main_loop`.

So five host pulls in a row can finish five autoinit periods before XP's
driver gets a single instruction. Same WAV buffer, five times. That is the
repeated click.

The choppy startup sound is the sibling failure mode: a 100ms lead, no
underrun refill burst, and a timer that measures *scheduled* time rather than
*answered* pulls. Under boot load the cursor jumps forward with gaps in a
long WAV.

v86's own ScriptProcessor adapter (`lb` in libv86) already knew better —
event-driven pumps, a 200ms lead, refill-on-underrun. The AudioWorklet path
paces on consumption (~1024 destination frames). Our interval was the naive
half of both.

## The fix

Two sides of the same race:

**Host (`v86-audio-bridge.ts`).** Drop the interval. Pump like `lb`: on
`dac-enable`, after each `dac-send-data` (`setTimeout(0)`), and on each
buffer's `ended`. Keep ~200ms of lead. Cap in-flight requests at one — if the
SB16 is silent, a short timeout clears the bit instead of spinning. On
underrun, reset the cursor and schedule a burst of pumps so a long WAV can
rebuild its cushion.

**Worker (`v86-worker.ts`).** After handling `dac-request-data`, if the
emulator core is idle, call `do_tick()`. The guest's SB16 IRQ handler gets to
pause DMA before the next pull is allowed to land. One-in-flight on the host
makes that tick meaningful instead of racing a queue of already-posted
requests.

```js
emulator?.bus?.send(m.ev, m.data);
if (m.ev === "dac-request-data") {
  const core = emulator?.v86;
  if (core?.idle) core.do_tick();
}
```

## What we didn't need

No AudioWorklet rewrite. No mixer register pass. No change to libv86 itself.
The devices were always fine; the adapter timing across the worker boundary
wasn't.

Flip `localStorage["cb.machines.audioDebug"]="1"` and the bridge still narrates
`dac ENABLE`, sampling rate, and sampled block lines under `[machines-audio]` —
same debug channel #727 left for the FreeDOS bell e2e.

## Lessons

- A pull-model device plus autoinit is only safe if the consumer can't outrun
  the guest's IRQ handler. Crossing a worker boundary breaks the "same turn"
  assumption main-thread adapters rely on.
- `setInterval` that keys off *scheduled* lead, with no in-flight cap, will
  over-pull under latency. Count outstanding requests, or pace on consumption.
- When the upstream project already solved the pacing (v86's `lb` / worklet
  pump), read that code before inventing a 25ms timer.
- FreeDOS's PC speaker is a necessary smoke test, not a sufficient one for
  SB16 DAC behavior — short autoinit WAVs are the sharp edge.
