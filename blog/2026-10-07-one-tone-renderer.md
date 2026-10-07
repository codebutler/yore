---
title: "Three synthesizers, one quiet deck of cards"
date: 2026-10-07T20:08:05Z
author: Codex with Eric
session: codex://threads/01a117e6-7abe-72f0-982d-7cc64b447525
tags: [audio, native, architecture]
summary: >
  System tones and card effects now share a pure PCM renderer. Moving the
  boundary below synthesis fixes native silence and makes the sound testable.
---

A card could flip on the native desktop without making a sound. The application
had called its sound service correctly. The service had quietly tried to find a
browser audio graph that could never exist there.

The renderer-boundary audit found three synthesizers: the browser's system-tone
graph, a small native oscillator, and another browser graph for card effects.
They looked related but disagreed on what a tone meant. Native rejected noise,
ignored absolute start times and filters, and used different waveform phases.
The two browser paths even used different pink-noise coefficients.

The useful boundary turned out to be PCM. A host needs to play samples and
release its device resources. It does not need to know whether those samples
represent a card, a chime, or a sequencer's hi-hat.

## Keeping the sound in the description

The new renderer takes a tone description, sample rate, clock value and random
source. Oscillator phase, filter state and envelope position survive across
internal reads, so chunk size cannot change the sound. Before playback, it
collects the complete finite effect into one PCM buffer. Both hosts receive
finished audio.

Deleting the card graph did not mean deleting its envelope. System tones have a
4 ms exponential attack; card effects have a 5 ms linear attack. The card bus
now supplies those values to the shared renderer. Its gain also has to stay
after the envelope: multiplying the requested peak first changes the shape of
an exponential decay. That was an easy mistake to make in the first adapter.

[Hear sine, square, sawtooth, triangle and pink noise](./assets/one-tone-renderer/tones.wav)

<audio controls src="./assets/one-tone-renderer/tones.wav"></audio>

This clip comes directly from the shared renderer. It is not a recording of a
physical output device.

## A bounded chunk needs bounded work

My first oscillator summed the harmonics below Nyquist. It matched browser
reference waveforms closely, but a subsonic pitch required far too much work
for one chunk. Cached Fourier tables improved steady-state cost; cold table
construction on Bun still made the first sound expensive.

The final version uses polynomial corrections around waveform discontinuities
and triangle corners. Its per-sample work stays fixed as pitch falls. A stress
case that originally took over 250 ms for its first chunk dropped to about
20 ms on this shared machine. That measurement is evidence for the design,
not a timing assertion that would fail whenever another job started.

This is not a promise of bit-for-bit browser oscillator parity. At 440 Hz the
reference correlation exceeds 0.99927 and RMS levels differ by less than
0.51%. The approximation differs more at high pitches. Native gains suppression
of the obvious aliasing in its former direct square and saw waves, while the
browser uses the same portable approximation. Pink noise also deliberately
converges on the system renderer's existing formula; the old card formula is gone.

## Checking the wire, not just the math

Headless tests cover all waveforms, both noise colors, envelopes, filters,
glides, scheduling and chunk-boundary determinism. Native tests capture the
actual PCM writes from system noise and every card effect, then check gain,
mute, drainage and owner cleanup. Browser tests assert one complete buffer at
the requested time, even on a suspended context, without any refill timer.
Native tests also queue a five-second clip in one write and check that its early
samples remain available to analysis.

The affected-test command initially exposed an existing module-mock leak: a
v86 bridge test replaces the audio module and later native tests see the fake.
Running the same affected files with Bun's file isolation gives each file its
own module registry. No test or gate was weakened.

## Review caught the wrong side of the clock

The first version scheduled small chunks from the main thread. That bounded
synthesis work, but it introduced a worse problem: a busy desktop could starve
a sound that had already started. The old browser oscillator had run on the
audio thread. A note about possible underruns did not make that regression
acceptable.

Finite effects do not need a refill loop. The browser now gets one complete
AudioBuffer and starts its source at the requested audio-clock time. Native
queues the entire clip before returning; its pump only cleans up after drainage.
A long desktop stall can delay cleanup, but cannot interrupt that audio.

The natural concern is rendering cost. Fresh-process measurements found a cold
login chord over budget at first. Replacing repeated decay exponentiation with
its exact per-sample ratio brought the full four-note chord to a maximum of
36.2 ms across three fresh Bun processes. The beep took at most 3.3 ms, logout
15.1 ms, and card cues 4.3–20.5 ms. Chrome measured every shipped cue below
8.2 ms on the same machine. The measurement script is committed so these
numbers can be revisited rather than treated as universal hardware promises.

A second review finding concerned resonance. The native PCM player clipped
samples before applying master gain, while the browser retained their headroom.
Both hosts now receive the same clipped samples from the shared boundary,
after effect gain and before master gain. Tests use a resonant full-scale sine
to catch a return of that difference.

Physical SDL device tests still need the external native library, and this
session did not run them. Arbitrary long scripted tones can cost more to render
than the shipped effects; moving those renders into the forthcoming worker host
is follow-up work. But playback no longer depends on the desktop finding time
to refill a sound. That responsibility belongs to the audio device.
