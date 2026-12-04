// guest-audio.js — the Linux guest's speaker (nix-wasm#145). Bridges the
// virtio-snd device model's PCM sink (vendor/linux-wasm/runtime/virtio/
// snd-device.js, handed over via the `snd.onReady(device)` boot hook in
// kernel-service.js) into an AudioWorklet fed through the shared
// sdk/platform/audio.ts context — so guest ALSA sound (libcanberra game
// events, aplay, anything /dev/snd) plays through the desktop's master gain (volume + mute apply).
//
// The device model paces buffer completions against a real-time playback
// clock and hands PCM here as it arrives (s16le interleaved, 48kHz, 1-2
// channels — the one config the device advertises); the worklet
// (pcm-worklet.ts) queues, resamples to the context rate, and renders.
// Everything is lazy: the audio graph + worklet module load on the first PCM
// chunk (the guest may never make a sound), and chunks that arrive while the
// worklet is still initializing are buffered and flushed in order.
import { createPcmWorkletSink } from "../../../platform/audio-worklet-sink.ts";

const WORKLET_URL = new URL("./pcm-worklet.ts", import.meta.url).href;

/**
 * @returns {{
 *   sink: {
 *     onPcm: (streamId: number, bytes: Uint8Array, params: { channels: number; rate?: number }) => void,
 *     onStop: (streamId: number) => void,
 *   },
 *   stop: () => void,
 * }} the SndSink to hand to SndVirtioDevice.setSink() + a teardown.
 */
export function createGuestAudioSink(): {
  sink: {
    onPcm: (
      streamId: number,
      bytes: Uint8Array,
      params: { channels: number; rate?: number },
    ) => void;
    onStop: (streamId: number) => void;
  };
  stop: () => void;
} {
  const sink = createPcmWorkletSink({
    workletUrl: WORKLET_URL,
    processorName: "yore-guest-pcm",
    onError: (error) => {
      console.error("[linux] guest audio init failed", error);
    },
  });

  return {
    sink: {
      onPcm(_streamId, bytes, params) {
        const channels = params.channels === 1 ? 1 : 2;
        sink.push(bytes, channels, params.rate);
      },
      onStop(_streamId) {
        // Let the worklet queue play out. The device delivers PCM up to one
        // ALSA buffer (~170ms) ahead of its paced completions, so at a
        // drain-then-STOP the tail of the sound is still queued here —
        // flushing would clip the end of every event sound.
      },
    },
    stop() {
      sink.stop();
    },
  };
}
