# Vendored js-synthesizer — provenance

js-synthesizer 1.13.0 (jet, BSD-3-Clause) + its bundled libFluidSynth 2.4.6
(LGPL-2.1) — the SoundFont MIDI synth backend (Amp + the shared MIDI engine).
The libfluidsynth Emscripten build has its wasm embedded (no sidecar). Loaded
via `<script>` (main bundle) + `audioWorklet.addModule` (libfluidsynth +
worklet processor).

- `js-synthesizer.js` — main-thread bundle (defines `JSSynth`).
- `js-synthesizer.worklet.js` — the worklet processor (the package's
  `js-synthesizer.worklet.min.js`, renamed).
- `libfluidsynth-2.4.6-with-libsndfile.js` — libFluidSynth (Emscripten; wasm
  embedded), built **with libsndfile + Ogg/Vorbis** so it reads SF3 soundfonts
  (Vorbis-compressed samples) transparently through the same `loadSFont` call.
  This is js-synthesizer's prebuilt `externals/libfluidsynth-2.4.6-with-libsndfile.js`
  — we switched to it from the plain (Vorbis-less) `libfluidsynth-2.4.6.js` so the
  bundled soundfonts could ship as SF3 (issue #292). The embedded wasm grows
  ~330 KB → ~1.6 MB, far outweighed by the ~40 MB soundfont saving.
- `LICENSE` (js-synthesizer BSD-3) + `LICENSE.fluidsynth.txt` (LGPL-2.1).

Vendored (issue #72) so pc is self-contained + offline and COEP-safe. Refresh:
`bun add js-synthesizer@1.13.0`, copy `dist/js-synthesizer.js`,
`dist/js-synthesizer.worklet.min.js` (→ `js-synthesizer.worklet.js`), and
`externals/libfluidsynth-2.4.6-with-libsndfile.js`. (The plain
`externals/libfluidsynth-2.4.6.js` build lacks Vorbis — SF3 instruments load as
silence under it — so don't swap back to it without reverting the soundfonts.)
