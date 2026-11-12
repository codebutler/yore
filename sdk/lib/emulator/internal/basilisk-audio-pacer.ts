// basilisk-audio-pacer.ts — how much guest audio is still "in the speaker".
//
// Basilisk II's JS audio port (audio_js.cpp AudioRefresh) asks the host for
// `audioBufferSize()` and raises the next audio interrupt only while it is
// under four blocks. The Mac's Sound Manager therefore advances exactly as
// fast as the host reports its buffer draining: a host that never reports a
// drain stalls every playing sound, and any code waiting on one with it —
// a synchronous SysBeep, which is what an Alert plays before it draws its
// items (System 7.5's "not shut down properly" alert hung blank this way).
//
// The PCM bridge schedules chunks back to back in real time, so the buffer
// drains at the stream's rate. This models that from the wall clock, whether
// or not the page's AudioContext is running yet: before a user gesture
// unlocks audio the samples are dropped, but they still take their real
// duration, so the guest neither stalls nor spins on audio interrupts.
// Pure leaf; bun-tested.

export interface AudioPacer {
  /** The stream format from `didOpenAudio(freq, bits, channels)`. */
  open(freq: number, bits: number, channels: number): void;
  /** `bytes` of PCM were handed to the speaker at `now` (ms). */
  enqueue(bytes: number, now: number): void;
  /** Bytes still queued at `now` (ms). */
  buffered(now: number): number;
}

export function createAudioPacer(): AudioPacer {
  let bytesPerMs = (22050 * 2) / 1000;
  let queued = 0;
  let at = 0;
  const drain = (now: number) => {
    if (now > at) {
      queued = Math.max(0, queued - (now - at) * bytesPerMs);
      at = now;
    }
  };
  return {
    open(freq, bits, channels) {
      const frameBytes = Math.max(1, Math.round(bits / 8)) * Math.max(1, channels);
      if (freq > 0) bytesPerMs = (freq * frameBytes) / 1000;
    },
    enqueue(bytes, now) {
      drain(now);
      queued += Math.max(0, bytes);
    },
    buffered(now) {
      drain(now);
      return Math.ceil(queued);
    },
  };
}
