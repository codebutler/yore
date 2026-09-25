import { describe, expect, test } from "bun:test";
import { encodeFlap, createFlapParser, FLAP_CH_SNAC } from "./flap.ts";

describe("flap", () => {
  test("round-trip frame", () => {
    const payload = Uint8Array.of(1, 2, 3, 4);
    const frame = encodeFlap(FLAP_CH_SNAC, 7, payload);
    expect(frame[0]).toBe(0x2a);
    expect(frame[1]).toBe(FLAP_CH_SNAC);
    expect(frame[2]).toBe(0);
    expect(frame[3]).toBe(7);
    expect(frame[4]).toBe(0);
    expect(frame[5]).toBe(4);

    const got: { channel: number; seq: number; payload: Uint8Array }[] = [];
    const p = createFlapParser((f) => got.push(f));
    p.push(frame);
    expect(got.length).toBe(1);
    expect(got[0]!.channel).toBe(FLAP_CH_SNAC);
    expect(got[0]!.seq).toBe(7);
    expect([...got[0]!.payload]).toEqual([1, 2, 3, 4]);
  });
});
