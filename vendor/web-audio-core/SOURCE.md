# Web Audio graph core

Source: [`web-audio-api` 1.5.6](https://github.com/audiojs/web-audio-api),
MIT, from the exact npm archive and transitive resolutions in `bun.lock`.
`manifest.json` records the packages actually included and the generated SHA-256.
`LICENSE` combines their notices. This is a graph extraction, not installation
of the package's default AudioContext/device implementation.

## Reproduce

From the checkout, using Bun (qualified with 1.4.2):

```sh
bun install --frozen-lockfile --ignore-scripts --cwd vendor/web-audio-core
bun vendor/web-audio-core/build.ts
bun scripts/check-audio-core.mjs
```

The dedicated browser-target Bun build starts at `entry.mjs`, replaces the
upstream Node file/worklet loader and encoded-audio decoder with explicit host
hooks, and excludes the device AudioContext, `@audio/speaker`, and `@audio/decode`.
The build dependency lock contains their upstream package declarations, but
install scripts are disabled and these modules never enter the generated graph
or the application. No Node API, Node FFI, native addon, or npm package is loaded
at runtime. Native output and sample decoding use Yore's existing Bun FFI host.
The application imports only the committed, self-contained `web-audio-core.mjs`.
The generic vendor orchestrator skips this directory; use this dedicated recipe.

`patches/web-audio-api@1.5.6.patch` was produced with `bun patch` against readable
source. It adds context hooks for owned MessageChannels and worklet evaluation.
Bun's worker supplies them; unmodified upstream behavior remains the default.
Neither existing FluidSynth WASM nor its worklet scripts are patched here.

The worklet evaluator preserves one worklet global across modules, including
live clock descriptors and the existing Emscripten loader's worklet identity.
It evaluates trusted repository scripts; it is **not a security sandbox**.
Node compatibility globals are hidden so vendor loaders use their web path.

## License collection

The build extracts participating package names from Bun's readable module
boundaries and fails when any included package lacks a recorded notice.
Most notices come directly from their npm archives. Three archive omissions
have explicit source inputs:

- `resample.LICENSE`: upstream `audiojs/resample`, commit
  `6d7cb3ba7ca589567e34cb5cb576724fe91e759a`, `LICENSE`, including its original preamble.
- `periodic-function.LICENSE`: 2.1.2's published README declares MIT,
  copyright Dmitry Ivanov; recorded with the standard MIT terms. The published
  source commit is `a8289539f9d474aba155c2cc3531969e59273f47`.
- `audio-effect.LICENSE`: 1.0.1 declares ISC in its package metadata without
  a separate license/copyright notice. The file preserves that provenance and
  the standard ISC terms without inventing an author. Published source commit:
  `9222860454ec8527a25cb97ac2a9cbb4fe1ad11c`.

## Scope

This is the graph subset needed by Amp's existing synthesizers, not a claim of
complete Web Audio specification conformance or a general replacement for
browser AudioContext. Browser production retains the browser implementation.
See [native MIDI](../../docs/native-midi.md) for worker ownership, acceptance,
and remaining limitations. Do not silently switch to the upstream Node device
adapter or widen the exported API without corresponding host tests.
