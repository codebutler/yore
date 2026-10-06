# Shared audio analysis

Amp's wave, circle, spectrum bars and hidden-window tray equalizer use the same
application code on browser and native. MIDI and recorded-file playback start,
pause and stop that shared visualization loop. The Viz host is an explicit
column with a growing Canvas, so its layout does not depend on an intrinsic
Canvas height. No vendor files, Node APIs or Node FFI were added.

## Ownership and scope

`AudioHost.analysis` optionally supplies the existing plain byte readers.
Browser retains its real AnalyserNodes. Native keeps bounded, copied mono PCM
history for each output owner, indexes it using SDL's consumed input frames,
applies each stream's actual gain, and combines it into a 48 kHz analysis window.
This is **input-side monitoring**, not hardware capture or measured presentation
latency: SDL may consume input ahead into its own output buffers. Resampling is
linear, not an emulation of SDL's output filter. Separate SDL streams have no
sample-accurate shared device clock.

The shared settings are a 128-point Blackman-windowed normalized DFT, magnitude
smoothing of 0.75, a -100 to -30 dB byte range, and a 4096-frame waveform window
whose first 2048 bytes are exposed (matching the browser caller). Repeat readers
within a 128-frame analysis interval share a snapshot. Different devices, input
rates and reader timing need not produce identical pictures. The calculation
follows [Web Audio's analysis algorithm](https://webaudio.github.io/web-audio-api/#fft-windowing-and-smoothing-over-time).

History retains at most the existing two-second input queue plus the analysis
window. Stereo, quad and 5.1 use speaker downmix rules; other layouts expose
channel zero. New formats and drained-stream writes reset history; close releases
it. Muting applies zero gain, with the existing spectrum smoothing decay;
closing the last stream clears both readers. Disposal and stale host bindings
retain their existing ownership rules.

## Verification

```sh
bun test sdk/platform/audio-analysis.test.ts sdk/platform/native/audio/analysis.test.ts \
  sdk/platform/native/audio/output.test.ts
YORE_SKIA_FFI_LIBRARY=/absolute/path/to/libyore-skia.dylib YORE_SKIA_GPU_TESTS=1 \
  bun test scripts/native/audio-analysis.test.ts
```

The native test requires a macOS GUI and plays briefly at 30% master volume.
It runs the normal desktop with seeded MIDI and a repository MP3, observes real
SDL consumption, checks visible Canvas geometry, mode switching, pause/resume,
hidden-window tray activity, stop and awaited resource cleanup. SDL-queued
clicks are not physical HID evidence. Without the environment it skips.
Optional `YORE_NATIVE_ANALYSIS_SCREENSHOT=/tmp/analysis.png` captures settled
wave/circle/bars frames. Resource counts return to zero and the child exits
naturally.

Deterministic controls cover queued-versus-consumed samples, mixing and stereo
cancellation, sample-rate changes, mute, owner retirement and ring wrap behind a
full queue. A 3 kHz, amplitude 0.01 sine at 48 kHz produced exactly the same 64
frequency bytes as Chromium OfflineAudioContext through agent-browser.

Browser comparisons against `4693c4679` covered existing MIDI visualization and
recorded-file visualization, which previously did not start its frame loop.
Inspected native screenshots contain the full player transport, title/time,
playlist and all three Viz modes. These establish bounded Amp visualization,
not audio capture, output hot-plug, audible fidelity or full media parity.

A local 120-update stress control with 64 histories at 192 kHz measured 1.44 ms
median, 5.35 ms p95 and 17.64 ms maximum for frequency plus waveform reads.
This is a microbenchmark on the development machine, not a quiet-machine
end-to-end performance guarantee. Synthesis and decoding remain in workers.

## Try it

From the checkout, run `bun run native:desktop`. Open Amp, play a preloaded MIDI
track or an imported supported audio file, and open VZ if needed. Click inside
Viz to cycle wave → circle → bars. Pause freezes it; Stop clears it. Hide the
window group while playback continues to see the tray's three equalizer bars.
The same actions work in the browser (`bun run dev`).
