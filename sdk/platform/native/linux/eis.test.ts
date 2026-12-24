import { expect, test } from "bun:test";
import { eisEvents, eisSetup, type EisEvent } from "./eis.ts";

test("what the desktop says of the devices is what eis.c reads", () => {
  const bytes = eisSetup({
    allowed: 3,
    on: true,
    screens: [{ x: 800, y: 0, width: 400, height: 300 }],
    keymap: "xkb ä",
    layout: 1,
  });
  const head = new Uint32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + 36));
  expect([...head]).toEqual([3, 1, 1, 1, 6, 800, 0, 400, 300]);
  expect(new TextDecoder().decode(bytes.subarray(36))).toBe("xkb ä");
});

test("what a program does comes out whole, however it was cut", () => {
  const said = (kind: number, number: number, x: number, y: number) => {
    const view = new DataView(new ArrayBuffer(24));
    view.setUint32(0, kind, true);
    view.setUint32(4, number, true);
    view.setFloat64(8, x, true);
    view.setFloat64(16, y, true);
    return new Uint8Array(view.buffer);
  };
  const all = Buffer.concat([
    said(1, 0, 1.5, -2),
    said(3, 0x110, 1, 0),
    said(6, 30, 0, 0),
    said(99, 0, 0, 0),
    said(7, 7, 3, 4),
    said(8, 7, 0, 0),
    said(9, 0, 0, 0),
  ]);
  for (const cut of [1, 24, 31, all.length]) {
    const events: EisEvent[] = [];
    const hear = eisEvents((event) => events.push(event));
    for (let at = 0; at < all.length; at += cut) hear(new Uint8Array(all.subarray(at, at + cut)));
    expect(events).toEqual([
      { type: "move", x: 1.5, y: -2 },
      { type: "button", number: 0x110, down: true },
      { type: "key", number: 30, down: false },
      { type: "finger", number: 7, at: { x: 3, y: 4 } },
      { type: "finger", number: 7, at: null },
      { type: "letGo" },
    ]);
  }
});
