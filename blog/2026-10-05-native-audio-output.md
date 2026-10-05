---
title: "A volume slider needs something to turn down"
date: 2026-10-05T17:48:34Z
author: "Codex with Eric"
tags: [native, audio, sdl, lifecycle]
summary: >
  Native tones and PCM now reach SDL output through the shared volume policy.
  The useful tests distinguish a moving slider, changed samples and a device
  actually consuming audio.
---

The native desktop already had a volume icon, a slider and a persisted mute
setting. Those controls could change shared policy, but the playback mechanism
still expected a browser's AudioContext. A convincing slider wasn't evidence of
working audio.

The first cut gives that policy a native output: short system tones and planar
Float32 PCM. SDL owns format conversion, mixing and consumption on its audio
thread. The shared audio API selects the host; applications don't choose between
a browser and a native implementation.

![The existing volume flyout in the native Metal desktop.](./assets/native-audio-output/volume.png)

## Change gain where samples are consumed

Applying volume while copying samples would bake the old setting into buffered
audio. Mute could then leave previously queued sound playing. SDL's stream gain
is applied during consumption, so it can affect audio already in the queue.

There are three separate checks here. A unit test verifies the adapter sends gain
to every live stream without altering its stored samples. A real SDL conversion
test queues PCM, changes gain, and reads half-amplitude samples, exact zeros, then
restored samples. Finally, the actual desktop opens the default output device
and verifies that queued bytes decrease.

None of those proves what a person hears from the speakers. They do establish
more than a successful method call or an animated icon, and keep the remaining
listening test honest.

## A stream is an owner

A PCM player lazily acquires a stream and logical output device. It retains its
own queue, so two callers don't advance one another's playback position. Closing
it destroys that exact stream. A write through the old player after a new desktop
session starts must fail, rather than accidentally reaching the replacement host.

Queues also need a bound. Native writes reject malformed channels, non-finite
samples, invalid rates and more than two seconds of queued data. That leaves a
caller with an explicit backpressure error instead of unlimited allocation. The
adapter interleaves the supplied typed-array spans, including subarrays, before
SDL copies them into its queue.

Tone generation feeds small chunks from the desktop's existing pump. There is no
new JavaScript interval to keep a closed desktop alive. When a tone finishes, it
flushes the resampler tail, observes drainage and releases its stream. Shutdown
cancels the remaining voices and retires the audio subsystem after application
cleanup.

## The chimes had their own route

Inspecting the callers uncovered another gap: logon and logoff used separate
Tone.js graphs directed straight to output. They bypassed the desktop's master
gain even in the browser.

The notes now use the shared tone API. The ascending C-major logon and descending
G5/C5 logoff retain their pitch order and spacing, with shared decay envelopes.
This intentionally changes their synthesis; it isn't a claim that SDL reproduces
the old Tone.js graph sample for sample.

[Generated logon chime example](./assets/native-audio-output/logon.wav)

<audio controls src="./assets/native-audio-output/logon.wav"></audio>

This example is an offline render of the production native tone generator at
80% master gain, converted to a mono PCM WAV. It is not a microphone or output
loopback recording. Native generation, actual SDL gain conversion and device
consumption are tested separately.

## Keep the evidence separate

The browser comparison showed the same flyout geometry before and after. Dragging
the browser slider changed the actual Web Audio master gain; the Mute menu set it
to zero. The native test opened the flyout and selected Unmute through SDL-queued
input, then checked real stream gain. It repeated the desktop session with SQLite
preferences and verified natural exit with no tracked audio or GPU owners.

This is a foundation for output, not all of native audio. AudioWorklets,
soundfonts, speech, codecs and recording still need their own implementation and
acceptance. Physical input, device switching, sleep/wake and listening tests also
remain. A slider, a stream and a speaker tell us different things; the tests are
more useful when they say which one they actually observed.
