---
title: "One speech pipeline, two audio hosts"
date: 2026-10-05T19:43:04Z
tags: [native, audio, speech, workers]
summary: "Yore's offline voices now share synthesis and cancellation across browser and native, with small Web Audio and SDL output adapters."
---

A voice can be stopped before it has made a sound. That sounds obvious until
synthesis runs asynchronously: the user presses Stop, the engine finishes a
moment later, and the abandoned sentence starts speaking anyway.

Bringing Yore's existing offline voices to the native desktop exposed that
problem in the shared service. The native work was also an opportunity to fix
browser speech, rather than grow a second speech service with its own policy.

## The engines were already here

Yore has 28 voice presets across SAM, eSpeak, DECtalk, Pico, Flite and MacinTalk.
The engines and their assets already live in the checkout. There was no reason
to substitute a system voice or add an online synthesis provider.

SAM and eSpeak rendered in Bun immediately. Flite's WASI program and the
MacinTalk emulator worked too. Two loaders needed attention. DECtalk reached a
browserified filesystem shim without a real `readFileSync`, while its wrapper
waited for an initialization callback that would never arrive. Supplying the
local WASM bytes and awaiting the factory promise fixed loading. Rendering then
exposed an optional phoneme callback that assumed `window` existed.

Pico had a different version of the same boundary problem. Its existing vendor
patch deliberately replaced Node's `createRequire` with a stub for browser
bundling. Bun detected the Node branch and reached that stub. The fix preserves
the actual native builtin import, while browsers continue down their existing
branch. Both changes are readable-source patches reproduced by the vendor build;
none of the vendor code was moved.

## Give every voice one owner

Previously most engines synthesized on the main thread. MacinTalk had its own
worker client, but no voice-owned termination path. Now every voice lazily owns
one shared synthesis worker. That worker loads the chosen engine, applies its
configuration, synthesizes the samples and builds the energy curve used for
text reveal. It transfers the result back to the caller.

That also isolates configuration. Two callers can use different presets from
the same engine family without overwriting a shared module's options.

Stopping during synthesis retires the exact worker and settles the utterance as
cancelled. Stopping during playback closes the exact source. A late callback
cannot affect a replacement utterance. Disposing a voice is terminal, and the
shared desktop runtime awaits its voices before retiring the audio host.

The old service also had a duration-based fallback that returned success even
when playback never completed. That timer is gone. A blocked browser context
reports a failure; a stalled native queue remains pending until stopped or
until the device consumes it.

## Different outputs, shared behavior

Browser speech now connects its per-voice graph to the existing master gain.
The desktop volume and mute controls finally apply to it. Disposing a voice
releases its graph without closing the shared AudioContext.

Native speech feeds bounded PCM chunks through the existing SDL audio host and
desktop pump. There is no additional synthesis thread or repeating timer on the
main thread. Progress follows input consumption. SDL's drained input queue is
not an exact speaker presentation timestamp, so the adapter allows a final
100 ms device-buffer margin before closing the stream. The test evidence makes
that distinction explicit.

Here is SAM speaking a short sentence, exported directly from the shared worker.
This is engine PCM, not a recording of physical speaker output:

[SAM: one desktop, two audio hosts](assets/2026-10-05-one-speech-pipeline/sam.wav)

<audio controls src="assets/2026-10-05-one-speech-pipeline/sam.wav"></audio>

## Test the boundaries as well as the sound

All 28 presets rendered in both Bun and browser workers. Native tests exercised
real SDL consumption, cancellation and repeated desktop shutdown, checking that
both audio and Skia owners reached zero and the process exited naturally.

An additional queued-input test initially missed the Settings button. The trace
showed why: the query found the visible button, then overwrote it with the hidden
button on another settings page. Filtering for visible geometry fixed the test
fixture. It was a useful reminder that a semantic name alone does not establish
which control an input event actually reached.

The most reusable lesson is ownership. Once synthesis, playback and the desktop
session each have an explicit owner, cancellation stops being a collection of
hopeful callbacks. Browser and native can share that policy even though the last
few inches to the audio device are different.
