import { requiredValue as checkedInvariant } from "../../../../platform/required-value.ts";
// flap.ts — OSCAR FLAP framing. Pure leaf.

export const FLAP_MARKER = 0x2a;
export const FLAP_CH_NEW = 0x01;
export const FLAP_CH_SNAC = 0x02;
export const FLAP_CH_ERROR = 0x03;
export const FLAP_CH_CLOSE = 0x04;
export const FLAP_CH_KEEPALIVE = 0x05;

export interface FlapFrame {
  channel: number;
  seq: number;
  payload: Uint8Array;
}

export function encodeFlap(channel: number, seq: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(6 + payload.length);
  out[0] = FLAP_MARKER;
  out[1] = channel & 0xff;
  out[2] = (seq >> 8) & 0xff;
  out[3] = seq & 0xff;
  out[4] = (payload.length >> 8) & 0xff;
  out[5] = payload.length & 0xff;
  out.set(payload, 6);
  return out;
}

/** Incremental FLAP frame parser. */
export function createFlapParser(onFrame: (f: FlapFrame) => void): {
  push(chunk: Uint8Array): void;
  reset(): void;
} {
  let buf = new Uint8Array(0);
  return {
    push(chunk: Uint8Array) {
      const next = new Uint8Array(buf.length + chunk.length);
      next.set(buf);
      next.set(chunk, buf.length);
      buf = next;
      for (;;) {
        if (buf.length < 6) return;
        if (buf[0] !== FLAP_MARKER) {
          // Resync: drop until marker
          const idx = buf.indexOf(FLAP_MARKER);
          if (idx < 0) {
            buf = new Uint8Array(0);
            return;
          }
          buf = buf.subarray(idx);
          if (buf.length < 6) return;
        }
        const channel = checkedInvariant(buf[1], "required buf[1]");
        const seq =
          (checkedInvariant(buf[2], "required buf[2]") << 8) |
          checkedInvariant(buf[3], "required buf[3]");
        const len =
          (checkedInvariant(buf[4], "required buf[4]") << 8) |
          checkedInvariant(buf[5], "required buf[5]");
        if (buf.length < 6 + len) return;
        const payload = buf.subarray(6, 6 + len);
        buf = buf.subarray(6 + len);
        onFrame({ channel, seq, payload: new Uint8Array(payload) });
      }
    },
    reset() {
      buf = new Uint8Array(0);
    },
  };
}
