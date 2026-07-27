// @ts-nocheck
import { test, expect } from "bun:test";
import {
  ETHER_RING_BYTES,
  createEtherRingWriter,
  createEtherRingReader,
} from "./basilisk-ether-ring.ts";

test("push/pop round-trips a frame", () => {
  const sab = new SharedArrayBuffer(ETHER_RING_BYTES);
  const w = createEtherRingWriter(sab);
  const r = createEtherRingReader(sab);
  const frame = new Uint8Array(64);
  frame[0] = 0xff;
  frame[5] = 0xff;
  frame[12] = 0x08;
  frame[13] = 0x00;
  expect(w.push(frame)).toBe(true);
  const dest = new Uint8Array(1514);
  expect(r.pop(dest)).toBe(64);
  expect(dest[0]).toBe(0xff);
  expect(dest[12]).toBe(0x08);
  expect(r.pop(dest)).toBe(0);
});

test("ring drops when full", () => {
  const sab = new SharedArrayBuffer(ETHER_RING_BYTES);
  const w = createEtherRingWriter(sab);
  const frame = new Uint8Array(64);
  frame.fill(1);
  let ok = 0;
  for (let i = 0; i < 32; i++) if (w.push(frame)) ok++;
  // SLOTS-1 frames fit (one slot kept empty to distinguish full/empty)
  expect(ok).toBe(15);
});
