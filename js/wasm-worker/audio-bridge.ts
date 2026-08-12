// audio-bridge.js — plays the emulator's streamed PCM on the main thread.
//
// The worker's workerApi.didOpenAudio/enqueueAudio post messages to a port this
// bridge holds. Mini vMac emits 8-bit UNSIGNED mono (~22255 Hz); Basilisk II
// emits signed 16-bit LE mono at 22050 Hz (didOpenAudio(freq, format, channels)).
// Each enqueueAudio chunk is a Uint8Array slice of the wasm heap. We convert to
// float, then schedule each chunk as a short AudioBufferSourceNode on a running
// cursor so playback is gapless. Connected to the shared master gain, so system
// volume + mute apply.
//
// Why not an AudioWorklet ring buffer? For classic-Mac audio (short blips, ~16ms
// blocks at 22kHz) source-node scheduling is simpler and adequate; a worklet is
// the upgrade path if we ever need tighter latency or higher rates.
import { ensureAudio, getAudioCtx, getMasterGain } from "../../sdk/platform/audio.ts";

/**
 * @returns {{ port: MessagePort, stop: () => void }}
 *   `port` is handed to the worker as its audioPort (transfer it); `stop` tears
 *   the bridge down.
 */
export function createAudioBridge(): { port: MessagePort; stop: () => void } {
  const channel = new MessageChannel();
  let sampleRate = 22255;
  /** Bits per sample: 8 (unsigned) or 16 (signed LE). */
  let sampleBits = 8;
  let channels = 1;
  // The next time (in AudioContext time) a chunk should start. Kept slightly
  // ahead of currentTime so scheduling jitter doesn't cause underruns.
  let nextTime = 0;
  let closed = false;

  channel.port2.onmessage = async (e) => {
    if (closed) return;
    const m = e.data;
    if (m.type === "open") {
      if (m.freq) sampleRate = m.freq;
      if (m.format === 16 || m.format === 8) sampleBits = m.format;
      if (m.channels >= 1) channels = m.channels | 0;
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
    let frames: number;
    const buf: AudioBuffer =
      sampleBits === 16
        ? (() => {
            const bytesPerFrame = 2 * channels;
            frames = Math.floor(u8.length / bytesPerFrame);
            const b = ctx.createBuffer(channels, frames, sampleRate);
            const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
            for (let ch = 0; ch < channels; ch++) {
              const data = b.getChannelData(ch);
              for (let i = 0; i < frames; i++) {
                data[i] = view.getInt16((i * channels + ch) * 2, true) / 32768;
              }
            }
            return b;
          })()
        : (() => {
            frames = u8.length;
            const b = ctx.createBuffer(1, frames, sampleRate);
            const ch = b.getChannelData(0);
            for (let i = 0; i < frames; i++) ch[i] = (u8[i] - 128) / 128;
            return b;
          })();
    if (!frames) return;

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
