# Shared Amp MIDI on the Bun native desktop

Part of [#1264](https://github.com/codebutler/pc/issues/1264), tracked in
[#1422](https://github.com/codebutler/pc/issues/1422).

Amp's existing FluidSynth, Hybrid/Cat Mode and Soundfont backend classes run
on both hosts. Browser uses its built-in Web Audio graph. Native executes those
same classes in a dedicated Bun worker, with a vendored JavaScript graph and
the existing, unchanged FluidSynth WASM/worklet assets. The desktop thread
owns SDL output through `bun:ffi`. No Node API, Node FFI or native addon is added.

## Try it

From this checkout (after the [native setup](native-desktop-manual.md)):

```sh
bun run native:desktop
```

Open Amp from the desktop or Start menu. Double-click a bundled MIDI in its
playlist. Try Play/Pause, seek, Stop, volume/mute, Cat Mode and the SQ sequencer.
Right-click Cat Mode to choose an existing synthesis backend. Close Amp and
reopen it to check that a fresh playback owner is created.

GeneralUser and Meowsic SF3 banks are repository assets and work offline.
The existing Soundfont backend downloads instruments from its existing sample
bank; it is not made offline by this change. Failed instrument loads reject
visibly rather than substituting silence. No hardware MIDI-device support is
implied. Native Viz and the tray equalizer now consume shared analysis readers;
see [audio analysis](native-audio-analysis.md) for evidence and limitations.
This is not full Amp/media parity.

## Ownership and timing

- `audio-task.ts` selects an optional host task factory. Amp chooses its own
  task module; generic native platform code contains no application names.
- `native/audio/graph-worker.ts` owns one graph, task and its worklet channels.
  It renders 128-frame quanta into 2,048-frame stereo chunks at 48 kHz. Existing
  sample decoding uses the Bun FFI AudioToolbox decoder in the worker, with a
  two-minute per-sample limit. Large encoded songs use the separate streaming
  audio-file path, not this sample decoder.
- `native/audio/tasks.ts` queues at most one render request, asks for more below
  4,800 queued frames, and invalidates stale render receipts on pause/stop.
  Pause immediately closes that task's SDL stream. Snapshots subtract queued
  audio from the displayed position; graph time advances only when rendered.
- Desktop master gain/mute is applied by the existing output host. Worker graph
  master gain is unity to avoid double attenuation.
- Shutdown aborts owned asset reads, awaits task disposal and the close reply,
  closes exact graph MessageChannels, then terminates the exact worker. Host
  shutdown independently attempts all remaining tasks before SDL retirement.
  No forced process exit or sweeping timer cleanup is used.
- Shared Amp serializes backend replacements and guards asynchronous source,
  transport and quit transitions. Hybrid initialization retains and cleans up
  either successful half if its partner fails.

The worklet environment is a compatibility realization for trusted repository
code, not an isolation boundary for untrusted programs. Full AudioContext,
AudioWorklet timing/conformance, arbitrary worklet modules and other apps are
outside this bounded acceptance.

## Sequencer

A full-song Canvas could request a 22,222-pixel Metal surface for a bundled song
and abort while rendering a window effect. The shared sequencer now keeps the
full scroll extent but paints only its visible horizontal slice. Labels, note
positions, mute controls and playhead policy remain shared. DOM size observation
also repaints a sequencer reopened while paused.

## Verification

```sh
bun test sdk/platform/native/audio/tasks.test.ts \
  sdk/platform/native/audio/core-boundary.test.ts apps/amp/backend-worker.test.ts
bun scripts/check-audio-core.mjs
# macOS, network access: existing Soundfont bank + native sample decoder
YORE_MIDI_SAMPLE_TESTS=1 bun test apps/amp/backend-worker.test.ts
# real macOS GUI, verified Skia FFI path from your setup
YORE_SKIA_FFI_LIBRARY=/absolute/path/libyore-skia.dylib \
YORE_SKIA_GPU_TESTS=1 bun test scripts/native/midi.test.ts
```

The real synth test renders an original C4 MIDI note, checks finite/nonzero PCM,
checks explicit Hybrid routing and frozen paused position, and awaits retirement.
Soundfont is optional because it requires network and macOS sample decoding.
Worker lifetime tests cover bounded buffering, gain, pause/resume, initialization
failure, disposal during initialization and command failure. The architecture
gate runs within configured typecheck and rejects external graph imports,
Node globals/addons and unexpected native-host imports.

The native test uses normal desktop boot and bundled `hanging-by-a-moment.mid`
and `numb.mid`, SDL-queued controls, muted actual SDL output, quit/reopen and
natural child exit with zero tracked Skia/audio resources. This is synthetic
OS-queue evidence, not listening, physical HID or underrun/latency acceptance.
Native tests without the required environment skip explicitly.

Browser controls and screenshots were compared against main `0037cb233` with
the repository-pinned agent-browser. Both render the sequencer's labels, notes,
playhead, playlist and transport; the changed viewport also survives hide/show
while paused. Live viz, scrolling title, random initial playlist order and clock
make these interaction comparisons rather than pixel-identical screenshots.

Vendor provenance, included licenses and exact regeneration are in
[`vendor/web-audio-core/SOURCE.md`](../vendor/web-audio-core/SOURCE.md).
