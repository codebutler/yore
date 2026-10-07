# Native audio output

Child #1408 of native desktop epic #1264. Native system tones and PCM playback use
SDL 3.4.16 from the same verified external installation as the desktop renderer.
No vendor, binary, Skia ABI or native build changes are required.

`sdk/system/audio.ts` continues to own persisted volume/mute and notifications.
`sdk/platform/audio.ts` renders tones and dispatches PCM to the selected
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
1–8 equally sized planar Float32 channels, at most two seconds per streaming write and two
seconds of queued input per streaming player. Complete finite effects have a
separate thirty-second limit, including scheduled silence. Non-finite samples/formats are rejected;
finite samples are clamped to [-1, 1] while interleaving the exact typed-array
spans. A format change requires draining queued input. Capacity/backpressure and
device failures throw rather than reporting successful playback.

## Shared tone and noise synthesis (#1499)

`sdk/platform/tone-renderer.ts` is the sole tone/noise renderer. It imports no
browser or native runtime. `renderTone` collects the entire finite effect before
output is scheduled, using the same renderer exercised by chunk-determinism
tests. Its random source is an explicit input. Both hosts receive complete PCM;
`AudioHost` no longer accepts tone descriptions. The card-effects bus only authors
envelope values.

The renderer handles sine, square, sawtooth, triangle, white/pink noise,
exponential pitch/filter glides, low/high/band-pass biquads, decay envelopes,
and absolute `at` scheduling (`at` wins over `delay`; past times start now).
Native consumes at 48 kHz; browser synthesis follows its context's sample rate.
Native queues the entire clip, including any silence needed before its requested
start. The pump only retires the owner after drainage and a 100 ms final device
quantum. Browser playback schedules one AudioBufferSourceNode with the full
AudioBuffer at the requested `at` time, including while suspended. There are no
refill timers or state-change callbacks feeding either output: once scheduled,
a main-thread stall cannot starve a finite effect. Native disposal still cancels
streams before releasing SDL. Thirty seconds including delay is the maximum;
ordinary streaming PCM retains its two-second queue bound.

The system's 4 ms exponential attack and 20 ms tail are preserved. Card tones
retain their 5 ms linear attack, exponential decay, band-pass Q=1.2, and sweep
length; their bus gain is applied **after** the envelope. Master gain/mute still
apply at device consumption. Effect-local gain is captured when the complete
clip is submitted. Resonant samples are clipped to [-1, 1] after that effect gain
and before dispatch, so both hosts apply master volume to identical samples.
Native analysis retains the full finite clip plus its observation window.

Intentional synthesis differences:

- Cards now use the system's existing Paul Kellet economy pink-noise coefficients
  and normalization. The old card copy had different coefficients and gain.
  Noise receives a fresh one-second random buffer per voice instead of sharing
  one buffer across all system voices; seeded renders remain reproducible.
- Native square/saw discontinuities now receive polynomial band limiting, and
  triangle corners receive its integrated correction. Phases and normalization
  follow the browser waveform conventions. This fixes the native aliasing and
  phase mismatch. The browser uses this same approximation instead of its own
  oscillator tables: pitch and envelopes are retained, but high-frequency
  harmonics and levels are not sample-identical, especially near Nyquist.
- Native noise and filters now work; `at` is honored. One-shot device failures
  follow the browser's best-effort behavior instead of escaping before its try.
  Explicit PCM writes continue to report device failures.

Browser verification used repository-pinned agent-browser, one worktree session,
and an owned production-path dev server. OfflineAudioContext reference graphs
were compared with the shared PCM. At 440 Hz / 48 kHz, waveform correlation was
at least 0.99927 and RMS level differences were below 0.51%; sine relative sample
error was 0.000006. At 4 kHz the polynomial approximation differs more: square
RMS level is about 4.7% lower and saw about 6.7% lower. Gliding sine tones with
the old system envelope and low/high/band-pass filters had relative sample errors
of 0.00014 / 0.00449 / 0.00058. Biquad Q follows Web Audio's dB convention for
low/high-pass and linear convention for band-pass
([Web Audio specification](https://www.w3.org/TR/webaudio/)).

A headless browser-output test asserts one complete buffer per effect, exact
requested start time, and zero refill timers, including a suspended context.
Native driver tests assert complete five-second submission, preserved streaming
bounds, early analysis data, gain/mute, failure cleanup and final drainage.
Browser and native tests also assert identical normalization of a resonant
full-scale sine (Q=10) before master gain. This is PCM verification, not a speaker
listening test. A live 44.1 kHz browser check scheduled a 700 ms tone plus card
tone/noise/sweep, then deliberately blocked the main thread for 1.5 seconds.
The audio clock advanced 1.503 seconds; all four sources completed, with exactly
four buffers scheduled and the future tone's exact requested start preserved.

### Complete-render measurements

`scripts/measure-tone-renderer.ts` measures the actual beep, login/logout chords,
card cues and Cyber FX definitions. At 48 kHz on the shared macOS 27 ARM64 host
(Bun 1.4.2, three fresh processes per cue), maxima after removing repeated
per-sample decay exponentiation were:

| Cue | Frames (all notes) | Cold maximum |
| --- | ---: | ---: |
| Beep | 5,760 | 3.33 ms |
| Login (four notes) | 112,608 | 36.20 ms |
| Logout (two notes) | 52,704 | 15.10 ms |
| Card deal | 7,681 | 6.52 ms |
| Card flip | 4,081 | 9.95 ms |
| Card place | 8,161 | 4.28 ms |
| Card invalid | 8,640 | 8.72 ms |
| Card win (four notes) | 39,360 | 20.46 ms |

Headless Chrome 154 on the same host (10 reported cores) measured login at
8.11 ms, logout at 2.82 ms, and card cues at 0.79–2.64 ms. The beep was 1.95 ms;
Cyber FX cues were at most 0.63 ms. These are measurements, not machine-dependent
CI timing thresholds. Each shipped effect stays below the main-thread budget;
no dependency on the pending worker host was introduced. Arbitrary long
user-authored tones can still exceed the synthesis budget before playback (an
earlier 30-second filtered stress case took about 128 ms); moving those renders
off-thread can follow the worker-host merge. Complete playback itself needs no
JS refills, whatever the rendering duration.

Reproduce a cold measurement with `bun scripts/measure-tone-renderer.ts login`.
In an agent-browser page, import that module and call `measureToneEffects()`.
The earlier iterative prototype exceeded 50 ms for cold login synthesis; the
current result includes the complete chord, not just its longest note.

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
