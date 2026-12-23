import { expect, test } from "bun:test";
import { Wasm4Framebuffer, Wasm4Runtime, WASM4_WIDTH } from "./wasm4-runtime.ts";

// Compiled from a tiny WASM-4 C cartridge importing env.memory and env.rect:
// update() writes DRAW_COLORS=0x1203 then draws rect(12,16,32,24).
const CART = Uint8Array.from(
  Buffer.from(
    "AGFzbQEAAAABCwJgBH9/f38AYAAAAhsCA2VudgZtZW1vcnkCAQEBA2VudgRyZWN0AAADAgEBBAUBcAEBAQcKAQZ1cGRhdGUAAQobARkAQRRBgyQ7AQBBDEEQQSBBGBCAgICAAA8LACwEbmFtZQAREHdhc200LXNtb2tlLndhc20BEgIAB3c0X3JlY3QBBnVwZGF0ZQBACXByb2R1Y2VycwEMcHJvY2Vzc2VkLWJ5AQtBcHBsZSBjbGFuZxoyMS4wLjAgKGNsYW5nLTIxMDAuMy4zNC4yKQCUAQ90YXJnZXRfZmVhdHVyZXMIKwtidWxrLW1lbW9yeSsPYnVsay1tZW1vcnktb3B0KxZjYWxsLWluZGlyZWN0LW92ZXJsb25nKwptdWx0aXZhbHVlKw9tdXRhYmxlLWdsb2JhbHMrE25vbnRyYXBwaW5nLWZwdG9pbnQrD3JlZmVyZW5jZS10eXBlcysIc2lnbi1leHQ=",
    "base64",
  ),
);

test("a real WASM-4 cartridge renders through the shared pixel framebuffer", async () => {
  const runtime = new Wasm4Runtime("test", {
    readDisk: () => null,
    writeDisk: () => {},
    tone: () => {},
    trace: () => {},
  });
  await runtime.load(CART);
  const frame = runtime.update();
  const pixel = (x: number, y: number) => [
    ...frame.subarray((y * WASM4_WIDTH + x) * 4, (y * WASM4_WIDTH + x) * 4 + 4),
  ];
  expect(pixel(0, 0)).toEqual([224, 248, 207, 255]);
  expect(pixel(12, 16)).toEqual([48, 104, 80, 255]);
  expect(pixel(43, 39)).toEqual([48, 104, 80, 255]);
  expect(pixel(44, 39)).toEqual([224, 248, 207, 255]);
  expect(runtime.update().length).toBe(160 * 160 * 4);
});

test("one-bit and two-bit sprite blits respect draw colors, clipping and transparency", () => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1 });
  const framebuffer = new Wasm4Framebuffer(memory);
  const data = new DataView(memory.buffer);
  new Uint32Array(memory.buffer, 4, 4).set([0xe0f8cf, 0x86c06c, 0x306850, 0x071821]);
  data.setUint16(20, 0x0030, true); // one-bit zero is transparent; one is palette color 3
  framebuffer.blit(Uint8Array.of(0b10000000), 0, 0, 2, 1, 0, 0, 2, 0);
  let frame = framebuffer.rgba(memory);
  expect([...frame.subarray(0, 4)]).toEqual([48, 104, 80, 255]);
  expect([...frame.subarray(4, 8)]).toEqual([224, 248, 207, 255]);

  data.setUint16(20, 0x4321, true);
  framebuffer.blit(Uint8Array.of(0b00011011), 4, 0, 4, 1, 0, 0, 4, 1);
  frame = framebuffer.rgba(memory);
  expect([...frame.subarray(16, 20)]).toEqual([224, 248, 207, 255]);
  expect([...frame.subarray(20, 24)]).toEqual([134, 192, 108, 255]);
  expect([...frame.subarray(24, 28)]).toEqual([48, 104, 80, 255]);
  expect([...frame.subarray(28, 32)]).toEqual([7, 24, 33, 255]);
});

test("line pixels match the vendored player's half-pixel tie behavior", () => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1 });
  const framebuffer = new Wasm4Framebuffer(memory);
  const data = new DataView(memory.buffer);
  new Uint32Array(memory.buffer, 4, 4).set([0xe0f8cf, 0x86c06c, 0x306850, 0x071821]);
  data.setUint16(20, 0x0003, true);
  framebuffer.line(0, 0, 1, 2);
  framebuffer.line(6, 0, 8, 1);
  framebuffer.line(12, 2, 13, 0);
  const pixels = framebuffer.rgba(memory);
  const drawn = (x: number, y: number) => pixels[(y * WASM4_WIDTH + x) * 4] === 48;
  expect([drawn(0, 0), drawn(0, 1), drawn(1, 1), drawn(1, 2)]).toEqual([true, true, false, true]);
  expect([drawn(6, 0), drawn(7, 0), drawn(7, 1), drawn(8, 1)]).toEqual([true, true, false, true]);
  expect([drawn(12, 2), drawn(12, 1), drawn(13, 1), drawn(13, 0)]).toEqual([
    true,
    false,
    true,
    true,
  ]);
});

test("oval pixels and zero-width rectangles match the vendored framebuffer", () => {
  const picture = (method: "oval" | "rect", args: [number, number, number, number]) => {
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 1 });
    const framebuffer = new Wasm4Framebuffer(memory);
    new DataView(memory.buffer).setUint16(20, 0x23, true);
    framebuffer[method](...args);
    const bytes = new Uint8Array(memory.buffer, 160, 6400);
    return Array.from({ length: 9 }, (_, row) =>
      Array.from({ length: 13 }, (_, column) => {
        const index = (row + 9) * WASM4_WIDTH + column + 8;
        return (bytes[index >>> 2] >>> ((index & 3) << 1)) & 3;
      }).join(""),
    );
  };
  expect(picture("oval", [10, 10, 9, 7])).toEqual([
    "0000000000000",
    "0000111110000",
    "0001222221000",
    "0012222222100",
    "0012222222100",
    "0012222222100",
    "0001222221000",
    "0000111110000",
    "0000000000000",
  ]);
  expect(picture("rect", [10, 10, 0, 5])).toEqual([
    "0000000000000",
    "0110000000000",
    "0110000000000",
    "0110000000000",
    "0110000000000",
    "0110000000000",
    "0000000000000",
    "0000000000000",
    "0000000000000",
  ]);
});

// Tiny WASM module with one private mutable i32 global initialized to 3.
// update() increments it. Save/restore must capture it even though the cart
// did not export the global itself.
const GLOBAL_CART = Uint8Array.from([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0, 3, 2, 1, 0, 6, 6, 1, 0x7f, 1, 0x41, 3, 0x0b, 7,
  10, 1, 6, 117, 112, 100, 97, 116, 101, 0, 0, 10, 11, 1, 9, 0, 0x23, 0, 0x41, 1, 0x6a, 0x24, 0,
  0x0b,
]);

test("save state includes private WASM globals; restart resets their initial values", async () => {
  expect(WebAssembly.validate(GLOBAL_CART)).toBe(true);
  const runtime = new Wasm4Runtime("state", {
    readDisk: () => null,
    writeDisk: () => {},
    tone: () => {},
    trace: () => {},
  });
  await runtime.load(GLOBAL_CART);
  runtime.update();
  const saved = runtime.saveState();
  expect(Object.values(saved.globals)).toContain("4");
  runtime.update();
  expect(Object.values(runtime.saveState().globals)).toContain("5");
  runtime.restoreState(saved);
  expect(Object.values(runtime.saveState().globals)).toContain("4");
  await runtime.restart();
  expect(Object.values(runtime.saveState().globals)).toContain("3");
});

// update() saves one byte of its memory: diskw(4, 1).
const SAVING_CART = Uint8Array.from(
  [
    [0, 97, 115, 109, 1, 0, 0, 0, 1, 10, 2, 0x60, 2, 0x7f, 0x7f, 1, 0x7f, 0x60, 0, 0],
    [2, 13, 1, 3, 101, 110, 118, 5, 100, 105, 115, 107, 119, 0, 0, 3, 2, 1, 1],
    [7, 10, 1, 6, 117, 112, 100, 97, 116, 101, 0, 1],
    [10, 11, 1, 9, 0, 0x41, 4, 0x41, 1, 0x10, 0, 0x1a, 0x0b],
  ].flat(),
);

test("somebody else's game leaves the user's saved disk as it is", async () => {
  const writes: number[][] = [];
  const runtime = new Wasm4Runtime("own", {
    readDisk: () => Uint8Array.of(9, 9),
    writeDisk: (_, bytes) => writes.push([...bytes]),
    tone: () => {},
    trace: () => {},
  });
  await runtime.load(SAVING_CART);
  const own = runtime.saveState();
  const theirs = { ...own, disk: Uint8Array.of(1, 2, 3) };
  runtime.restoreState(theirs, true);
  expect([runtime.visiting, [...runtime.disk()]]).toEqual([true, [1, 2, 3]]);
  runtime.update();
  expect([...runtime.disk()]).toEqual([0xcf]);
  // Once more, as after a new connection.
  runtime.restoreState(theirs, true);
  expect(writes).toEqual([]);
  // Started anew, the cartridge has the user's own disk again, and saves it.
  await runtime.restart();
  expect([runtime.visiting, [...runtime.disk()]]).toEqual([false, [9, 9]]);
  runtime.update();
  expect(writes).toEqual([[0xcf]]);
  // So it does with a state of the user's own.
  runtime.restoreState(theirs, true);
  runtime.restoreState(own);
  expect(runtime.visiting).toBe(false);
  expect(writes).toEqual([[0xcf], [9, 9]]);
});

test("a disk put in during somebody else's game is the user's, and that game never saves to it", async () => {
  for (const bytes of [[5, 5], []]) {
    const writes: number[][] = [];
    const runtime = new Wasm4Runtime("own", {
      readDisk: () => Uint8Array.of(9, 9),
      writeDisk: (_, saved) => writes.push([...saved]),
      tone: () => {},
      trace: () => {},
    });
    await runtime.load(SAVING_CART);
    runtime.restoreState({ ...runtime.saveState(), disk: Uint8Array.of(1, 2, 3) }, true);
    expect([...runtime.ownDisk()]).toEqual([9, 9]);
    runtime.replaceDisk(Uint8Array.from(bytes));
    expect([runtime.visiting, [...runtime.disk()]]).toEqual([true, [1, 2, 3]]);
    runtime.update();
    expect(writes).toEqual([bytes]);
    expect([...runtime.ownDisk()]).toEqual(bytes);
    await runtime.restart();
    expect([runtime.visiting, [...runtime.disk()]]).toEqual([false, bytes]);
  }
});

test("imported disk bytes survive restart and export is an isolated copy", async () => {
  const writes: Uint8Array[] = [];
  const runtime = new Wasm4Runtime("disk", {
    readDisk: () => Uint8Array.of(9),
    writeDisk: (_, bytes) => writes.push(bytes),
    tone: () => {},
    trace: () => {},
  });
  await runtime.load(CART);
  runtime.replaceDisk(Uint8Array.of(1, 2, 3));
  expect([...writes[0]]).toEqual([1, 2, 3]);
  const exported = runtime.disk();
  exported[0] = 99;
  expect([...runtime.disk()]).toEqual([1, 2, 3]);
  await runtime.restart();
  expect([...runtime.disk()]).toEqual([1, 2, 3]);
  expect(() => {
    runtime.replaceDisk(new Uint8Array(1025));
  }).toThrow("WASM-4 disk exceeds 1024 bytes");
});
