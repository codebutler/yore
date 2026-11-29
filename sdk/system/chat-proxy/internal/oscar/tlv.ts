import { requiredValue as checkedInvariant } from "../../../../platform/required-value.ts";
// tlv.ts — OSCAR TLV encode/decode. Pure leaf.

export interface Tlv {
  type: number;
  value: Uint8Array;
}

export function encodeTlv(type: number, value: Uint8Array | string): Uint8Array {
  const v = typeof value === "string" ? new TextEncoder().encode(value) : value;
  const out = new Uint8Array(4 + v.length);
  out[0] = (type >> 8) & 0xff;
  out[1] = type & 0xff;
  out[2] = (v.length >> 8) & 0xff;
  out[3] = v.length & 0xff;
  out.set(v, 4);
  return out;
}

export function encodeTlvs(tlvs: Tlv[]): Uint8Array {
  let len = 0;
  const parts = tlvs.map((t) => {
    const p = encodeTlv(t.type, t.value);
    len += p.length;
    return p;
  });
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function decodeTlvs(buf: Uint8Array): Tlv[] {
  const out: Tlv[] = [];
  let o = 0;
  while (o + 4 <= buf.length) {
    const type =
      (checkedInvariant(buf[o], "required buf[o]") << 8) |
      checkedInvariant(buf[o + 1], "required buf[o + 1]");
    const len =
      (checkedInvariant(buf[o + 2], "required buf[o + 2]") << 8) |
      checkedInvariant(buf[o + 3], "required buf[o + 3]");
    o += 4;
    if (o + len > buf.length) break;
    out.push({ type, value: buf.subarray(o, o + len) });
    o += len;
  }
  return out;
}

export function tlvString(t: Tlv): string {
  return new TextDecoder().decode(t.value);
}

export function findTlv(tlvs: Tlv[], type: number): Tlv | undefined {
  return tlvs.find((t) => t.type === type);
}

export function u16be(n: number): Uint8Array {
  return Uint8Array.of((n >> 8) & 0xff, n & 0xff);
}

export function u32be(n: number): Uint8Array {
  return Uint8Array.of((n >> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff);
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
