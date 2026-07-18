// audio-bridge.js — plays the emulator's streamed PCM on the main thread.
//
// The worker's workerApi.didOpenAudio/enqueueAudio post messages to a port this
// bridge holds. The engine emits 8-bit UNSIGNED mono samples (Mac Plus sound:
// didOpenAudio(22255, 8, 1)); each enqueueAudio chunk is a Uint8Array slice of
// the wasm heap. We convert to float, then schedule each chunk as a short
// AudioBufferSourceNode on a running cursor so playback is gapless. Connected to
// the shared master gain, so system volume + mute apply.
//
// Why not an AudioWorklet ring buffer? For classic-Mac audio (short blips, ~16ms
// blocks at 22kHz) source-node scheduling is simpler and adequate; a worklet is
// the upgrade path if we ever need tighter latency or higher rates.
import { ensureAudio, getAudioCtx, getMasterGain } from "../audio.ts";

/**
 * @returns {{ port: MessagePort, stop: () => void }}
 *   `port` is handed to the worker as its audioPort (transfer it); `stop` tears
 *   the bridge down.
 */
export function createAudioBridge(): { port: MessagePort; stop: () => void } {
  const channel = new MessageChannel();
  let sampleRate = 22255;
  // The next time (in AudioContext time) a chunk should start. Kept slightly
  // ahead of currentTime so scheduling jitter doesn't cause underruns.
  let nextTime = 0;
  let closed = false;

  channel.port2.onmessage = async (e) => {
    if (closed) return;
    const m = e.data;
    if (m.type === "open") {
      if (m.freq) sampleRate = m.freq;
      return;
    }
    if (m.type !== "pcm" || !m.bytes || !m.bytes.length) return;

    await ensureAudio();
    if (closed) return;
    // audio.ts's inferred return types are looser than the real nodes — narrow
    // locally (the cast stays valid once that module's conversion lands).
    const ctx = getAudioCtx() as AudioContext | null;
    if (!ctx) return;

    /** @type {Uint8Array} */
    const u8: Uint8Array = m.bytes;
    const buf = ctx.createBuffer(1, u8.length, sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < u8.length; i++) ch[i] = (u8[i] - 128) / 128; // u8 → [-1,1)

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect((getMasterGain() as GainNode | null) ?? ctx.destination);

    const now = ctx.currentTime;
    // If we've fallen behind (gap in the stream), restart the cursor with a
    // small lead rather than scheduling in the past.
    if (nextTime < now + 0.01) nextTime = now + 0.02;
    src.start(nextTime);
    nextTime += buf.duration;
  };

  return {
    port: channel.port1,
    stop() {
      closed = true;
      channel.port1.close();
      channel.port2.close();
    },
  };
}
