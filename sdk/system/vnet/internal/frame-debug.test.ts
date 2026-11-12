import { test, expect } from "bun:test";
import { describeFrame } from "./frame-debug.ts";

function frame(head: number[], length: number): Uint8Array {
  const f = new Uint8Array(length);
  f.set(head);
  return f;
}
const DST = [0x09, 0x00, 0x07, 0xff, 0xff, 0xff];
const SRC = [0xb2, 0x11, 0x22, 0x33, 0x44, 0x01];

test("Ethernet II names its ethertype", () => {
  expect(describeFrame(frame([...DST, ...SRC, 0x08, 0x06], 60))).toBe(
    "b2:11:22:33:44:01 → 09:00:07:ff:ff:ff ethertype 0x0806 len 60",
  );
});

test("802.3 + SNAP names the OUI and type", () => {
  const f = frame([...DST, ...SRC, 0, 46, 0xaa, 0xaa, 0x03, 0x08, 0x00, 0x07, 0x80, 0x9b], 60);
  expect(describeFrame(f)).toBe(
    "b2:11:22:33:44:01 → 09:00:07:ff:ff:ff 802.3 snap 080007/0x809b len 60",
  );
});

test("plain 802.2 LLC names the SAPs", () => {
  const f = frame([...DST, ...SRC, 0, 46, 0x42, 0x42, 0x03], 60);
  expect(describeFrame(f)).toBe("b2:11:22:33:44:01 → 09:00:07:ff:ff:ff 802.3 llc 42/42 len 60");
});

test("a runt is named, not read past its end", () => {
  expect(describeFrame(new Uint8Array(10))).toBe("runt len 10");
});
