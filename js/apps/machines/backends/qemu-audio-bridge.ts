// qemu-audio-bridge.ts — host half of the Machines QEMU audio path (#727).
//
// The qemu-wasm engine's `-audiodev wasm` backend (audio/wasm.c) writes the
// guest's mixed PCM into a lock-free ring in wasm memory; qemu-worker's
// pumpAudio drains it and posts fixed-format s16 interleaved frames here. This
// bridge plays them on pc's shared AudioContext (js/audio.ts — master gain, so
// desktop volume/mute apply), scheduling each chunk on a gapless running
// cursor of AudioBufferSourceNodes (the v86-audio-bridge / wasm-worker
// audio-bridge pattern).
//
// The backend paces its ring writes to real time (audio_rate_get_bytes), so
// chunks arrive at ~playback rate and the cursor stays a small, bounded lead
// ahead of the context clock. A late chunk (main-thread jank) just starts at
// currentTime again — a brief gap, never a desync.
//
// DOM-typed driver (AudioContext) — registered in tsconfig.drivers.json.

import { ensureAudio, getAudioCtx, getMasterGain } from "../../../audio.ts";

/** Schedule chunks no more than this far ahead; also the first-chunk pad (s). */
const START_PAD_S = 0.02;

export interface QemuAudioBridge {
  /** worker → host: one interleaved s16 PCM chunk (channels frames). */
  deliver(pcm: Int16Array, freq: number, channels: number): void;
  destroy(): void;
}

export function createAudioBridge(): QemuAudioBridge {
  let destroyed = false;
  let cursor = 0; // next chunk start, in AudioContext time
  let out: GainNode | null = null;

  // Lazy node graph — built on the first chunk so a silent guest never touches
  // the AudioContext (ensureAudio's pre-gesture suspend covers autoplay policy;
  // the VM canvas-focus click is the unlock).
  function graph(): { ctx: AudioContext; out: GainNode } | null {
    ensureAudio();
    const ctx = getAudioCtx();
    const master = getMasterGain();
    if (!ctx || !master) return null;
    if (!out) {
      out = ctx.createGain();
      out.connect(master);
    }
    return { ctx, out };
  }

  return {
    deliver(pcm, freq, channels) {
      if (destroyed || !pcm.length || channels < 1) return;
      const g = graph();
      if (!g) return;
      const frames = Math.floor(pcm.length / channels);
      if (!frames) return;
      const buf = g.ctx.createBuffer(channels, frames, freq);
      for (let ch = 0; ch < channels; ch++) {
        const cd = buf.getChannelData(ch);
        for (let i = 0; i < frames; i++) cd[i] = pcm[i * channels + ch] / 32768;
      }
      const src = g.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(g.out);
      const at = Math.max(cursor, g.ctx.currentTime + START_PAD_S);
      src.start(at);
      cursor = at + buf.duration;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      out?.disconnect();
      out = null;
    },
  };
}
