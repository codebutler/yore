// qemu-audio-bridge.ts — host half of the Machines QEMU audio path (#727).
//
// The qemu-wasm engine's `-audiodev wasm` backend (audio/wasm.c) writes the
// guest's mixed PCM into a lock-free ring in wasm memory; qemu-worker's
// pumpAudio drains it and posts fixed-format s16 interleaved frames here. This
// bridge plays them on pc's shared AudioContext (sdk/platform/audio.ts — master
// gain, so desktop volume/mute apply), scheduling each chunk on a gapless
// running cursor of AudioBufferSourceNodes (the v86-audio-bridge / wasm-worker
// audio-bridge pattern).
//
// The backend paces its ring writes to real time (audio_rate_get_bytes), so
// chunks arrive at ~playback rate and the cursor stays a small, bounded lead
// ahead of the context clock. A late chunk (main-thread jank) just starts at
// currentTime again — a brief gap, never a desync.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. The actual Web Audio node graph (AudioContext/
// GainNode/AudioBufferSourceNode — lib.dom.d.ts-only types) lives behind
// `sdk/platform/audio.ts`'s `createMixBus()` seam; this file only ever sees
// plain numbers and typed arrays.

import { createMixBus, type AudioMixBus } from "../../../../sdk/platform/audio.ts";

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
  const bus: AudioMixBus = createMixBus();

  return {
    deliver(pcm, freq, channels) {
      if (destroyed || !pcm.length || channels < 1) return;
      const frames = Math.floor(pcm.length / channels);
      if (!frames) return;
      const chans: Float32Array<ArrayBuffer>[] = [];
      for (let ch = 0; ch < channels; ch++) {
        const cd = new Float32Array(frames);
        for (let i = 0; i < frames; i++) cd[i] = pcm[i * channels + ch]! / 32768;
        chans.push(cd);
      }
      const now = bus.now();
      const at = Math.max(cursor, (now ?? 0) + START_PAD_S);
      const dur = bus.scheduleMultiChannel(chans, freq, at);
      if (dur) cursor = at + dur;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      bus.destroy();
    },
  };
}
