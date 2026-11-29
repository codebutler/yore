import { requiredValue as checkedInvariant } from "../../../../platform/required-value.ts";
// snac.ts — OSCAR SNAC header helpers. Pure leaf.

export interface Snac {
  family: number;
  subtype: number;
  flags: number;
  reqId: number;
  payload: Uint8Array;
}

export function encodeSnac(
  family: number,
  subtype: number,
  flags: number,
  reqId: number,
  payload: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const out = new Uint8Array(10 + payload.length);
  out[0] = (family >> 8) & 0xff;
  out[1] = family & 0xff;
  out[2] = (subtype >> 8) & 0xff;
  out[3] = subtype & 0xff;
  out[4] = (flags >> 8) & 0xff;
  out[5] = flags & 0xff;
  out[6] = (reqId >> 24) & 0xff;
  out[7] = (reqId >> 16) & 0xff;
  out[8] = (reqId >> 8) & 0xff;
  out[9] = reqId & 0xff;
  out.set(payload, 10);
  return out;
}

export function decodeSnac(buf: Uint8Array): Snac | null {
  if (buf.length < 10) return null;
  return {
    family:
      (checkedInvariant(buf[0], "required buf[0]") << 8) |
      checkedInvariant(buf[1], "required buf[1]"),
    subtype:
      (checkedInvariant(buf[2], "required buf[2]") << 8) |
      checkedInvariant(buf[3], "required buf[3]"),
    flags:
      (checkedInvariant(buf[4], "required buf[4]") << 8) |
      checkedInvariant(buf[5], "required buf[5]"),
    reqId:
      ((checkedInvariant(buf[6], "required buf[6]") << 24) |
        (checkedInvariant(buf[7], "required buf[7]") << 16) |
        (checkedInvariant(buf[8], "required buf[8]") << 8) |
        checkedInvariant(buf[9], "required buf[9]")) >>>
      0,
    payload: buf.subarray(10),
  };
}

// Foodgroup numbers (subset).
export const FG_OSERVICE = 0x0001;
export const FG_LOCATE = 0x0002;
export const FG_BUDDY = 0x0003;
export const FG_ICBM = 0x0004;
export const FG_INVITE = 0x0006;
export const FG_ADMIN = 0x0007;
export const FG_POPUP = 0x0008;
export const FG_PRIVACY = 0x0009;
export const FG_USER_LOOKUP = 0x000a;
export const FG_STATS = 0x000b;
export const FG_TRANSLATE = 0x000c;
export const FG_CHAT_NAV = 0x000d;
export const FG_CHAT = 0x000e;
export const FG_BUCP = 0x0017;
