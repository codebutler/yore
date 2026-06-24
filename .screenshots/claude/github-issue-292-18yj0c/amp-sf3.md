# Amp running on the SF3 soundfonts

**Shows:** The pc desktop with Amp + its playlist open, booted after the
soundfonts were converted to SF3 and libfluidsynth swapped to the
`-with-libsndfile` (Vorbis-enabled) build. Amp launches and wires up the new
`.sf3` banks with no errors.
**Area:** soundfonts/, vendor/js-synthesizer/, js/midi-fluidsynth.js, js/apps/amp/
**Used in:** issue #292 · commit pending
**Captured:** 2026-06-24

![Amp running with SF3 soundfonts](./amp-sf3.png)

Audio was verified separately by rendering notes through the real vendored
libfluidsynth wasm (both the main-thread `Synthesizer` and the AudioWorklet ship
path): both `GeneralUser-GS.sf3` and `Meowsic-Cat.sf3` produce non-silent output
(peak/RMS well above zero), while the same SF3 through the old plain build errors
— confirming SF3 decode requires the new build.
