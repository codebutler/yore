# Native audio output

Child #1408 of native desktop epic #1264. Native system tones and PCM playback use
SDL 3.4.16 from the same verified external installation as the desktop renderer.
No vendor, binary, Skia ABI or native build changes are required.

`sdk/system/audio.ts` continues to own persisted volume/mute and notifications.
`sdk/platform/audio.ts` dispatches plain tone and PCM operations to the selected
`AudioHost`; browser Web Audio remains its default. The native composition owns
the exact binding and `createSdlAudio` output. Preferences are restored after
selecting each session's storage, even when modules survive into another session.
The volume flyout uses the renderer-neutral viewport service.

Each PCM player owns one lazy SDL stream/logical output device. SDL converts the
input format to the selected default playback device, mixes logical devices and
consumes on its audio thread. No JS callback is registered on that thread. Stream
gain is applied at consumption, so changing volume/mute affects already queued
samples. Destroying the stream closes its device. An explicit player close is
terminal and idempotent; late writes fail. Executor now closes its PCM player
when its instance retires and ignores late audio messages.

Native limits are explicit: 64 player owners, integer input rates 8–192 kHz,
1–8 equally sized planar Float32 channels, at most two seconds per write and two
seconds of queued input per player. Non-finite samples/formats are rejected;
finite samples are clamped to [-1, 1] while interleaving the exact typed-array
spans. A format change requires draining queued input. Capacity/backpressure and
device failures throw rather than reporting successful playback.

System tones are produced in chunks of at most 2,048 samples at 48 kHz. The
existing desktop pump feeds them with bounded lookahead; no new JS timers or
workers are created. SDL owns conversion/mixing/output. Tones accept delay,
frequency glide, the four basic waveforms and a brief attack/exponential decay.
They are limited to thirty seconds including delay. Completed tones flush their
resampler tail, wait for queued data to drain and allow a 100 ms final device
quantum before closing. Disposal cancels pending sound and releases every stream
before releasing the audio subsystem and FFI library; session cleanup awaits that
synchronous native teardown. This is cancellation on shutdown, not a promise to
play the rest of a queued song before logout.

Logon/logoff now use the same tone API instead of independent Tone.js graphs.
Their C-major ascent and G5/C5 descent keep the existing pitch order and note
spacing, with explicitly authored shared decay envelopes and quieter gains. The
old Tone.js envelope/timbre is not claimed sample-identical. Chime failures are
logged and do not reject boot; explicit PCM/tone calls preserve device failures.
Native basic waveforms are direct oscillators, not a band-limited synthesizer.

## Evidence and commands

```sh
bun run lint
bun run format:check
bun run typecheck
bun run test
bun test sdk/platform/audio-host.test.ts sdk/platform/native/audio/output.test.ts

YORE_SKIA_FFI_LIBRARY=/absolute/verified/libyore-skia.dylib \
YORE_SKIA_GPU_TESTS=1 \
  bun test scripts/native/audio.test.ts scripts/native/desktop.test.ts
```

The native journey starts the actual shared desktop with SQLite, queues mono
48 kHz and 44.1 kHz PCM, verifies output consumption and reads real SDL gain
values through mute/unmute. SDL-queued clicks open the volume flyout and select
Unmute from its context menu. It also verifies tone drainage, terminal/stale
players, persisted gain/mute across two sessions, zero tracked audio/GPU owners,
and natural process exit. The independent SDL conversion test reads actual
samples after changing gain *after queueing*: half amplitude, exact silence and
restored amplitude. No dummy audio device is used for the desktop journey.

Browser comparison uses repository-pinned `bunx agent-browser` against merged
#1407 head `de2875e24`, disposable profiles and `saver=0&welcome=0`. Full screenshots
show unchanged flyout geometry and desktop content. Pointer dragging changes the
actual Web Audio master gain; clicking the shadow-rendered Mute row sets it to
zero. No browser runtime errors were reported. The menu is omitted from the
CLI's interactive snapshot, so its inspected shadow DOM geometry was used for
that pointer action.

## Boundaries

Device consumption and sample tests are not a listening test of speakers. Audible
quality, physical input/capture, output-device unplug/replug and system sleep/wake
remain acceptance work. There is no claim of measured native audio latency.
The 48 kHz tone clock is a host scheduling clock, not a measured hardware clock.
The SDL API returns queued input bytes, not end-to-end output latency.

AudioWorklets, Web Audio graphs, analysers, MIDI/soundfonts, codecs, speech,
recording and full emulator audio are not implemented by this adapter. Existing
browser-only APIs are not emulated by a fake AudioContext. Native PCM streams
route through master gain; the existing browser `createPcmStream` keeps its
independent-context semantics. Text editing and vendor CSS remain separate work.

SDL contracts used: [device-stream ownership](https://wiki.libsdl.org/SDL3/SDL_OpenAudioDeviceStream),
[consumption-time gain](https://wiki.libsdl.org/SDL3/SDL_SetAudioStreamGain), and
[queued input bytes](https://wiki.libsdl.org/SDL3/SDL_GetAudioStreamQueued).

Local results: lint, formatting and configured typecheck pass. Renderer controls
pass 23 tests / 259 assertions; inventory remains 94 apps / 2,327 records; all
16 Calculator scenarios pass. Real SDL/Metal audio plus desktop controls pass
12 tests / 99 parent assertions, with additional child assertions. The selected
SDL driver was confirmed as `coreaudio`.

An earlier configured full suite passed 6,526 tests / 31 skips. After adding the
cleanup-failure regression, separate final parallel runs had one Wrench reference
index timing failure (59.7 ms against 50 ms) and one Wren semantic-token timing
failure (59.1 ms warm against 28.5 ms cold). Both files passed alone (reference
index 5.4 ms; semantic tokens 17.1 ms warm against 47.2 ms cold). The complete
single-worker run passed 6,526 / skipped 31 with one Wren import-all startup
failure, 128.6 ms against 100 ms. The merged #1407 baseline also failed that exact
startup gate at 107.1 ms; the audio branch passed the file alone at 23.8 ms.
These are qualified local results, not a claim that the final aggregate is fully
green. No budgets, timeouts or CI flags were altered.
