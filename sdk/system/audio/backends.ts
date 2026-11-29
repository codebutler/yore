// What a program that runs its own audio engine needs from the desktop: a
// worker task on the shared audio graph, asset bytes from wherever the host
// keeps them (fetch in a browser, the disk under Bun), and the sample-player
// runtime. TypeScript only: Amp's MIDI backends are the callers, and a Wren
// program plays sound through `Audio` (sdk/system/audio.ts) instead.

export {
  createAudioTask,
  type AudioTask,
  type AudioTaskDefinition,
} from "../../platform/audio-task.ts";
export { readAudioAsset } from "../../platform/audio-assets.ts";
export { loadSampleRuntime } from "../../platform/vendors/sample-loader.ts";

// Raw graph access is for local backend realizations, never the portable Audio service.
export { getAudioCtx, getMasterGain } from "../../platform/web-audio.ts";
