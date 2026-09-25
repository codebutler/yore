// audio-servicer.ts — main-thread peer for BoxedWine PCM SAB rounds (yore-audio.js).
// DOM-free leaf except the optional sink factory injected by the driver (so this
// file stays bun-testable / nodom-clean). Guest OSS /dev/dsp → bw_pcm_* → SAB
// → createGuestAudioSink (sdk/lib/linux/internal/guest-audio.ts) → the shared master gain.

import { armTurnPump } from "../../sab-pump.ts";

const PCM_OP = { OPEN: 1, WRITE: 2, CLOSE: 3 } as const;
const I_TURN = 0;
const I_OP = 1;
const I_A = 3; // format (OPEN) / unused
const I_B = 4; // freq
const I_C = 5; // channels
const I_STATUS = 6;
const I_LEN = 7;
const HEADER_SLOTS = 8;
const DATA_OFFSET = HEADER_SLOTS * 4;
const TURN_WORKER = 0;
const TURN_SERVICER = 1;
const ENODEV = 19;
const EINVAL = 22;
const EIO = 5;
const DEFAULT_DATA_BYTES = 256 * 1024;

/** OSS AFMT_* values BoxedWine passes through DevDsp. */
const AFMT_U8 = 0x00000008;
const AFMT_S16_LE = 0x00000010;
const AFMT_S16_BE = 0x00000020;

const TARGET_RATE = 48000;

export function createAudioSab(dataBytes = DEFAULT_DATA_BYTES): SharedArrayBuffer {
  return new SharedArrayBuffer(DATA_OFFSET + dataBytes);
}

export interface PcmSink {
  onPcm(streamId: number, bytes: Uint8Array, params: { channels: number }): void;
  onStop(streamId: number): void;
}

export interface AudioServicer {
  service(): void;
  close(): void;
}

export interface AudioServicerOpts {
  /** Lazily created on first OPEN (AudioContext unlock). */
  getSink: () => PcmSink;
}

/** Convert guest PCM to s16le interleaved at 48 kHz for guest-audio's worklet. */
export function resampleToGuestPcm(
  src: Uint8Array,
  format: number,
  freq: number,
  channels: number,
): { bytes: Uint8Array; channels: number } {
  const ch = channels === 1 ? 1 : 2;
  const rate = freq > 0 ? freq : 22050;
  let samples: Int16Array;
  if (format === AFMT_U8) {
    samples = new Int16Array(src.length);
    for (let i = 0; i < src.length; i++) {
      samples[i] = ((src[i]! - 128) << 8) as number;
    }
  } else if (format === AFMT_S16_BE) {
    const n = src.length >> 1;
    samples = new Int16Array(n);
    for (let i = 0; i < n; i++) {
      samples[i] = (((src[i * 2]! << 8) | src[i * 2 + 1]!) << 16) >> 16;
    }
  } else {
    // AFMT_S16_LE (default) — may be odd length; truncate.
    const n = src.length >> 1;
    samples = new Int16Array(src.buffer, src.byteOffset, n);
    // Copy so a SAB-backed view isn't retained.
    samples = samples.slice();
  }

  const frames = Math.floor(samples.length / ch);
  if (frames <= 0) return { bytes: new Uint8Array(0), channels: ch };
  if (rate === TARGET_RATE) {
    return {
      bytes: new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength),
      channels: ch,
    };
  }

  const outFrames = Math.max(1, Math.round((frames * TARGET_RATE) / rate));
  const out = new Int16Array(outFrames * ch);
  for (let i = 0; i < outFrames; i++) {
    const srcPos = (i * frames) / outFrames;
    const i0 = Math.min(frames - 1, Math.floor(srcPos));
    const i1 = Math.min(frames - 1, i0 + 1);
    const t = srcPos - i0;
    for (let c = 0; c < ch; c++) {
      const a = samples[i0 * ch + c]!;
      const b = samples[i1 * ch + c]!;
      out[i * ch + c] = (a + (b - a) * t) | 0;
    }
  }
  return { bytes: new Uint8Array(out.buffer), channels: ch };
}

export function createAudioServicer(
  sab: SharedArrayBuffer,
  opts: AudioServicerOpts,
  pumpOpts?: {
    /** Arm the SAB-native wake — page driver only (see wm-servicer's note). */
    sabWake?: boolean;
  },
): AudioServicer {
  const ctrl = new Int32Array(sab, 0, HEADER_SLOTS);
  const data = new Uint8Array(sab, DATA_OFFSET);
  const capacity = sab.byteLength - DATA_OFFSET;
  let closed = false;
  let format = AFMT_S16_LE;
  let freq = 22050;
  let channels = 1;
  let sink: PcmSink | null = null;

  function reply(status: number): void {
    ctrl[I_STATUS] = status | 0;
    ctrl[I_LEN] = 0;
    Atomics.store(ctrl, I_TURN, TURN_WORKER);
    Atomics.notify(ctrl, I_TURN, 1);
  }

  const api: AudioServicer = {
    service() {
      if (closed) return;
      if (Atomics.load(ctrl, I_TURN) !== TURN_SERVICER) return;
      const op = ctrl[I_OP] | 0;
      try {
        if (op === PCM_OP.OPEN) {
          format = ctrl[I_A] | 0;
          freq = ctrl[I_B] | 0;
          channels = (ctrl[I_C] | 0) === 2 ? 2 : 1;
          if (!sink) sink = opts.getSink();
          reply(0);
        } else if (op === PCM_OP.WRITE) {
          const len = Math.max(0, Math.min(ctrl[I_LEN] | 0, capacity));
          if (!sink) {
            reply(-ENODEV);
            return;
          }
          const chunk = data.slice(0, len);
          const { bytes, channels: ch } = resampleToGuestPcm(chunk, format, freq, channels);
          if (bytes.length) sink.onPcm(0, bytes, { channels: ch });
          reply(len);
        } else if (op === PCM_OP.CLOSE) {
          sink?.onStop(0);
          reply(0);
        } else {
          reply(-EINVAL);
        }
      } catch (e) {
        console.error("[bw-pcm] service error", e);
        reply(-EIO);
      }
    },
    close() {
      closed = true;
      try {
        sink?.onStop(0);
      } catch {
        /* ignore */
      }
      sink = null;
      // Release the pump's pending waitAsync waiter (it re-checks closed).
      Atomics.notify(ctrl, I_TURN);
    },
  };
  // SAB-native wake (see sab-pump.ts) — the postMessage go stays as fallback.
  if (pumpOpts?.sabWake) {
    armTurnPump(
      ctrl,
      I_TURN,
      TURN_WORKER,
      () => api.service(),
      () => closed,
    );
  }
  return api;
}
