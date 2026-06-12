// Re-export surface for js/apps/butler/tts.js. `sam-js` is a vanilla-JS
// port of SAM (Software Automatic Mouth), the 1982 Commodore C64 TTS —
// it turns text into a Float32 PCM buffer @ 22050 Hz that Butler routes
// through Web Audio (source → analyser → gain) so the robot's mouth can
// draw the real waveform while it speaks.
//
// We only need the renderer (`new SamJs(opts).buf32(text)`); SAM's own
// AudioContext playback path (`speak`/`download`) is intentionally not
// used. Built into vendor/sam/sam.mjs by vendor/build.sh.
//
// LICENSE NOTE (durable — SOURCE.md/LICENSE are regenerated on
// re-vendor, this comment is not): sam-js ships no formal license. It's
// a reverse-engineered port of 1982 commercial software (rights holder
// SoftVoice, Inc.) that the upstream author treats as abandonware —
// "use it at your own risk." See vendor/sam/LICENSE.

export { default as SamJs } from "sam-js";
