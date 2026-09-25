// audio-bridge.js — plays the emulator's streamed PCM on the main thread.
//
// The worker's workerApi.didOpenAudio/enqueueAudio post messages to a port this
// bridge holds. Mini vMac emits 8-bit UNSIGNED mono (~22255 Hz); Basilisk II
// emits signed 16-bit LE mono at 22050 Hz (didOpenAudio(freq, format, channels)).
// Each enqueueAudio chunk is a Uint8Array slice of the wasm heap. We convert to
// float, then schedule each chunk as a short source node on a running
// cursor so playback is gapless. Connected to the shared master gain, so system
// volume + mute apply.
//
// Why not an AudioWorklet ring buffer? For classic-Mac audio (short blips, ~16ms
// blocks at 22kHz) source-node scheduling is simpler and adequate; a worklet is
// the upgrade path if we ever need tighter latency or higher rates.
import {
  createStreamedPcmBridge,
  type StreamedPcmBridge,
} from "../../sdk/platform/streamed-pcm-bridge.ts";

/**
 * @returns {{ port: MessagePort, stop: () => void }}
 *   `port` is handed to the worker as its audioPort (transfer it); `stop` tears
 *   the bridge down.
 */
export function createAudioBridge(): StreamedPcmBridge {
  return createStreamedPcmBridge();
}
