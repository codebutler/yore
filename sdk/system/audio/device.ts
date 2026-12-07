/**
 * Audio device, analyser, PCM stream, audio bridge, drum synth, and media playback helpers.
 *
 * @wren-hidden
 */

export * from "../../platform/audio.ts";
export { createWineAudioBridge } from "../../platform/audio-bridge.ts";
export { playDrumHit } from "../../platform/drum-synth.ts";
export { createAudioMedia, type AudioMedia } from "../../platform/media.ts";
