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
// (pcm-worklet.js) queues, resamples to the context rate, and renders.
// Everything is lazy: the AudioContext + worklet module load on the first PCM
// chunk (the guest may never make a sound), and chunks that arrive while the
// worklet is still initializing are buffered and flushed in order.
import {
  ensureAudio,
  getAudioCtx,
  getMasterGain,
  loadWorkletModule,
} from "../../sdk/platform/audio.ts";

const WORKLET_URL = new URL("./pcm-worklet.js", import.meta.url).href;

/**
 * @returns {{
 *   sink: {
 *     onPcm: (streamId: number, bytes: Uint8Array, params: { channels: number }) => void,
 *     onStop: (streamId: number) => void,
 *   },
 *   stop: () => void,
 * }} the SndSink to hand to SndVirtioDevice.setSink() + a teardown.
 */
export function createGuestAudioSink(): {
  sink: {
    onPcm: (streamId: number, bytes: Uint8Array, params: { channels: number }) => void;
    onStop: (streamId: number) => void;
  };
  stop: () => void;
} {
  /** @type {AudioWorkletNode | null} */
  let node: AudioWorkletNode | null = null;
  let initStarted = false;
  let closed = false;
  /** @type {{ buf: ArrayBuffer, channels: number }[]} */
  let preInit: { buf: ArrayBuffer; channels: number }[] = [];

  const post = (
    msg: { type: string; buf: ArrayBuffer; channels: number },
    transfer: ArrayBuffer[],
  ) => {
    try {
      node?.port.postMessage(msg, transfer || []);
    } catch (e) {
      console.error("[linux] guest audio post failed", e);
    }
  };

  const init = async () => {
    await ensureAudio();
    // audio.ts's inferred return types are looser than the real nodes — narrow
    // locally (the cast stays valid once that module's conversion lands).
    const ctx = getAudioCtx() as AudioContext | null;
    if (!ctx || closed) return;
    await loadWorkletModule(ctx, WORKLET_URL);
    if (closed) return;
    node = new AudioWorkletNode(ctx, "yore-guest-pcm", {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    node.connect((getMasterGain() as GainNode | null) ?? ctx.destination);
    // Flush anything the guest played while the worklet was loading.
    for (const m of preInit) post({ type: "pcm", buf: m.buf, channels: m.channels }, [m.buf]);
    preInit = [];
  };

  return {
    sink: {
      onPcm(_streamId, bytes, params) {
        if (closed) return;
        const channels = params && params.channels === 1 ? 1 : 2;
        // Copy into a transferable ArrayBuffer sized to the payload (a plain
        // copy also covers a SharedArrayBuffer-backed view, which can't
        // transfer).
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const buf = copy.buffer;
        if (!initStarted) {
          initStarted = true;
          init().catch((e) => console.error("[linux] guest audio init failed", e));
        }
        if (node) post({ type: "pcm", buf, channels }, [buf]);
        else preInit.push({ buf, channels });
      },
      onStop(_streamId) {
        // Let the worklet queue play out. The device delivers PCM up to one
        // ALSA buffer (~170ms) ahead of its paced completions, so at a
        // drain-then-STOP the tail of the sound is still queued here —
        // flushing would clip the end of every event sound.
      },
    },
    stop() {
      closed = true;
      preInit = [];
      try {
        node?.disconnect();
      } catch {
        /* already gone */
      }
      node = null;
    },
  };
}
