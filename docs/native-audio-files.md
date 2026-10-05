# Shared recorded-audio playback

Issue [#1418](https://github.com/codebutler/pc/issues/1418) is a bounded follow-up to
native desktop epic [#1264](https://github.com/codebutler/pc/issues/1264).

Amp uses its existing shared app, windows, playlist, transport, repeat/shuffle,
volume and tray policy. `sdk/platform/media.ts` owns source generations, stale
play cancellation, event delivery and awaited media retirement on both hosts.
The shared desktop runtime owns outstanding players through shutdown.

## Hosts and ownership

The browser peer retains HTML media-element decoding and routes the element
through the existing master gain. VFS Blob sources support seeking without
requiring an HTTP server to implement byte ranges. Direct HTTP sources retain
browser/server seekability constraints.

The macOS peer fetches the selected VFS URL, then transfers its compressed bytes
to an owned Bun module worker. AudioToolbox decodes into interleaved Float32 at
the file's sample rate; the worker returns bounded planar chunks for the existing
SDL output. Synchronous decoder work never runs on the desktop thread. Native
relative asset URLs use the existing checked checkout reader; arbitrary host-file
URLs are rejected. There are no new codecs,
vendored changes, runtime downloads or per-app bundles.

The decoder borrows the compressed byte array through read/size callbacks.
It disposes the extended audio-file reference before closing its underlying
AudioFileID, then closes callbacks and the FFI library. Worker disposal waits for
that close acknowledgement before termination. Failed opens roll back acquired
owners; unsupported formats surface the AudioToolbox status rather than success.
See Apple's [extended audio-file services](https://developer.apple.com/documentation/audiotoolbox/extended-audio-file-services).

The output retains about 200 ms of queued PCM plus a single pending 4,096-frame
read. Decoder reads are capped at 8,192 frames. The compressed file is loaded in
memory; this is file playback, not streaming radio. Pause closes the exact SDL
stream, and Resume seeks to submitted frames minus queued frames. Completion
waits for EOF, an empty queue, and a 100 ms allowance for the final device quantum.
That is not a sample-accurate physical-output timestamp.

## Verification and limits

Native controls cover WAV (mono 22,050 Hz) and MP3 (stereo 44,100 Hz), decoder seek,
malformed input, cancellation during load, the actual Amp transport through
OS-queued SDL events, seek-bar input, Repeat One, invalid-file recovery, master
mute, EOF drain, complete duration layout, repeated
sessions and natural exit with zero tracked Skia/SDL resources. CoreAudio queue
consumption is evidence of output delivery, not physical listening or HID testing.
AudioToolbox compressed decoding requires macOS codec-service access; a restricted
process sandbox rejected MP3 while the same test outside it passed.

```sh
YORE_SKIA_FFI_LIBRARY=/absolute/path/to/libyore-skia.dylib \
  bun test sdk/platform/native/audio/decoder.test.ts sdk/platform/native/audio/media.test.ts
YORE_SKIA_FFI_LIBRARY=/absolute/path/to/libyore-skia.dylib YORE_SKIA_GPU_TESTS=1 \
  bun test scripts/native/audio-files.test.ts
bun test sdk/platform/media.test.ts apps/amp/amp-model.test.ts
```

The macOS tests skip without their explicit native environment. This does not
establish AAC/FLAC/Ogg compatibility, every channel layout, output hot-plug,
streaming, visualization for recorded audio, or full Amp parity.

**The preloaded MIDI library is still unsupported on native.** An actual seeded
track failed on its relative fetch URL. FluidSynth and Hybrid initialization
require a browser AudioContext/worklet graph; Soundfont initialization requires
`document`. Those synthesizers need a separate native integration. Browser MIDI
remains on its existing backends. Native advancement from an audio file into a
MIDI entry reaches that explicit unsupported path; it is not successful playback.
The independently tracked vendor CSS/DOM work remains untouched.

To try a recorded file, run `bun run native:desktop` from the checkout with the
normal verified native dependencies, import a WAV or MP3 into the desktop VFS,
and open it with Amp. Use Play/Pause, the seek bar, Stop and the shared volume/mute
controls. The bundled MIDI entries are not a native playback test.

Two generic rendering gaps encountered by real Amp are covered in this change:
Skia accepts closed-panel metadata already applied by semantic window policy,
and renders individual dashed/dotted borders through clipped border paths.
A duration-label regression also exposed Yoga's JavaScript measurement memo:
content invalidation now renews the callback wrapper as well as marking the Yoga
node dirty. Unchanged content keeps its cached callback and clean layout.

Final local validation: lint, formatting and configured typecheck pass; the full
configured suite reports 6,560 pass / 35 optional skip / 0 fail. The final focused
native audio run reports 6 pass / 32 assertions; the earlier combined native
window/audio run reports 42 pass / 327 assertions (overlapping coverage, not an
additive total). Renderer-script checks pass 24 tests, Calculator passes all 16
scenarios, and the unchanged inventory gate reports 94 apps / 2,327 evidence
records. Browser reference revision: `afae82c65`.
