# Shared speech on browser and native

Tracked by #1415, under the native desktop epic #1264.

`sdk/system/speech.ts` remains the single public service. Voice choice, rate,
worker ownership, cancellation, progress, callbacks and session disposal are
shared. Applications do not select a native speech implementation.

Each voice lazily owns one module worker. All 28 registry presets use the same
existing offline engines on both hosts: SAM, eSpeak, DECtalk, Pico, Flite and
MacinTalk. Synthesis and the cumulative-energy scan run in that worker. PCM and
the energy table are transferred back. Each worker has an isolated engine
configuration. Cancelling pending synthesis terminates that exact worker;
completed workers may be reused until the voice is disposed or changes engine.
The desktop runtime awaits its own voices and outstanding worker retirements
before host teardown, including a caller that started disposal without awaiting it.

`speak()` returns true only on output completion; stop/replacement/no rendered
text returns false. Engine, output and callback exceptions reject. Late synthesis
and completion callbacks cannot start or stop a replacement utterance. `dispose()`
is terminal and returns a promise. Speech Settings reports failures visibly;
Butler restores its text/mouth state on failure. Existing Text editing code is
untouched.

The browser adapter owns only its source/filter/analyser nodes. It connects to
the existing shared master gain, so desktop volume and mute apply to speech.
It does not close the shared AudioContext. A blocked context fails explicitly
instead of returning success after an estimated-duration timeout.

The native adapter owns an SDL PCM stream through the existing audio host. The
existing desktop pump feeds at most 2,048 samples per write, with roughly 100 ms
of lookahead. Volume/mute affect the actual stream, including queued data. Rate
changes use SDL input-rate conversion; rates are rounded to integer Hz (e.g.
11,025 Hz at 0.5 becomes 5,513 Hz). The SAM lowpass is a stateful biquad across
chunks. Progress follows consumed input samples rather than wall-clock time.
The native mouth waveform reads source PCM at that cursor; it is not microphone
capture or a measurement of post-device output.

Completion requires SDL's input queue to drain, then a 100 ms allowance for the
final device quantum before stream destruction. This is a consumption-based
completion contract, **not an exact physical speaker presentation timestamp**.
A stalled queue cannot complete from a duration timer. Device write failures
retire the stream and reject the utterance.

## Vendor changes

No vendored code or CSS was relocated. Two readable-source patches are deliberate
speech compatibility fixes, rebuilt with `bash vendor/build.sh dectalk pico`:

- DECtalk's optional phoneme callback uses `globalThis` rather than assuming
  `window` in a worker. Its first-party loader supplies WASM bytes and awaits
  the factory's actual initialization promise.
- Pico's existing no-op `createRequire` patch is replaced with the real
  `node:module` import. Its custom bundle keeps that native-only builtin external;
  the browser branch never executes it. Local WASM/lingware remain checked in.

The vendor recipe preserves separately reviewed `NOTICE` provenance when it
regenerates package licenses. Existing DECtalk and Pico licensing/lingware notes
remain present. No upstream communication or remote runtime downloads are needed.

## Verification

- All 28 voices rendered finite, non-silent PCM in fresh shared Bun workers.
- All 28 voices rendered through the same worker in the normal browser desktop.
- Browser Settings test button and actual source completion exercised; before/
  after screenshots retain the Options, voice selector, test button and rate
  control. The icon-only test button now has the accessible name “Test speech”.
- Actual SDL/Metal native desktop test covers the shared Settings test button,
  queued muted PCM, SAM completion, half-rate DECtalk cancellation, shutdown
  during Flite loading, two sessions, zero remaining audio/Skia resources and
  natural child-process exit. SDL-queued input is not physical HID verification.
- Unit controls cover stalled queues, device failure identity, late synthesis,
  replacement/completion, callback disposal, worker configuration isolation and
  exact session ownership.

Commands:

```sh
bun run lint
bun run format:check
bun run typecheck
bun run test
bun test scripts/renderer/
bun scripts/renderer/check-native-desktop-inventory.mjs
bun scripts/renderer/check-calculator.mjs --out /tmp/speech-calculator
YORE_SKIA_FFI_LIBRARY=/absolute/verified/libyore-skia.dylib \
YORE_SKIA_GPU_TESTS=1 bun test scripts/native/speech.test.ts scripts/native/audio.test.ts
```

The native tests skip without the configured FFI library/GUI environment. No
physical listening, microphone capture, IME, accessibility or whole-Butler/native
Text acceptance is implied by these speech tests.

To try it, run `bun run native:desktop` from your checkout with the native
prerequisites already built, open Settings → Speech, choose a voice and press
its speaker button. Unmute the desktop volume control if necessary. The browser
uses the same panel under `bun run dev`.
