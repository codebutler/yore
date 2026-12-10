import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Wasm4Apu, WASM4_AUDIO_RATE } from "./wasm4-apu.ts";
import { WASM4_FONT } from "./wasm4-font.ts";
import { Wasm4Framebuffer, Wasm4Runtime } from "./wasm4-runtime.ts";

function section(id: number, body: number[]): number[] {
  return [id, ...leb(body.length), ...body];
}
function leb(value: number): number[] {
  const out: number[] = [];
  let remaining = value >>> 0;
  do {
    let byte = remaining & 0x7f;
    remaining >>>= 7;
    if (remaining) byte |= 0x80;
    out.push(byte);
  } while (remaining);
  return out;
}
function sleb(value: number): number[] {
  const out: number[] = [];
  let remaining = value | 0;
  for (;;) {
    const byte = remaining & 0x7f;
    remaining >>= 7;
    const done =
      (remaining === 0 && (byte & 0x40) === 0) || (remaining === -1 && (byte & 0x40) !== 0);
    out.push(done ? byte : byte | 0x80);
    if (done) return out;
  }
}
function str(text: string): number[] {
  const bytes = [...new TextEncoder().encode(text)];
  return [...leb(bytes.length), ...bytes];
}

/** Builds a real compiled WASM-4 cartridge that reads NETPLAY (0x20),
 *  GAMEPAD1 (0x16), GAMEPAD2 (0x17), draws two colored rects based on player
 *  inputs, and triggers a tone on button press. */
function multiplayerCart(): Uint8Array {
  // Type 0: () -> ()
  // Type 1: (i32, i32, i32, i32) -> ()   (rect, tone)
  const types = section(1, [2, 0x60, 0, 0, 0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 0]);
  // Imports: env.memory, env.rect (fn 0), env.tone (fn 1)
  const imports = section(2, [
    3,
    ...str("env"),
    ...str("memory"),
    0x02,
    0x00,
    1,
    ...str("env"),
    ...str("rect"),
    0x00,
    1,
    ...str("env"),
    ...str("tone"),
    0x00,
    1,
  ]);
  // Function 2 = update: () -> ()
  const funcs = section(3, [1, 0]);
  // Global 0 (mut i32) = tick counter
  const globals = section(6, [1, 0x7f, 1, 0x41, ...sleb(0), 0x0b]);
  const exports = section(7, [1, ...str("update"), 0x00, 2]);
  // update():
  //   g0 = g0 + 1
  //   rect(10 + GAMEPAD1, 20 + g0, 12, 12)
  //   rect(80 + GAMEPAD2, 20 + g0, 12, 12)
  //   if (GAMEPAD1 & 1) tone(440, 10, 50, 0)
  //   // Store NETPLAY byte at scratch offset 0x2000 so tests can verify it
  //   i32.store8(0x2000, i32.load8_u(0x20))
  const body = [
    0, // 0 locals
    // g0 = g0 + 1
    0x23,
    0,
    0x41,
    ...sleb(1),
    0x6a,
    0x24,
    0,
    // rect(10 + load8_u(22), 20 + g0, 12, 12)
    0x41,
    ...sleb(10),
    0x41,
    ...sleb(22),
    0x2d,
    0,
    0,
    0x6a,
    0x41,
    ...sleb(20),
    0x23,
    0,
    0x6a,
    0x41,
    ...sleb(12),
    0x41,
    ...sleb(12),
    0x10,
    0,
    // rect(80 + load8_u(23), 20 + g0, 12, 12)
    0x41,
    ...sleb(80),
    0x41,
    ...sleb(23),
    0x2d,
    0,
    0,
    0x6a,
    0x41,
    ...sleb(20),
    0x23,
    0,
    0x6a,
    0x41,
    ...sleb(12),
    0x41,
    ...sleb(12),
    0x10,
    0,
    // if (load8_u(22) & 1) tone(440, 10, 50, 0)
    0x41,
    ...sleb(22),
    0x2d,
    0,
    0,
    0x41,
    ...sleb(1),
    0x71,
    0x04,
    0x40,
    0x41,
    ...sleb(440),
    0x41,
    ...sleb(10),
    0x41,
    ...sleb(50),
    0x41,
    ...sleb(0),
    0x10,
    1,
    0x0b,
    // store8(0x2000, load8_u(0x20))
    0x41,
    ...sleb(0x2000),
    0x41,
    ...sleb(0x20),
    0x2d,
    0,
    0,
    0x3a,
    0,
    0,
    0x0b,
  ];
  const code = section(10, [1, ...leb(body.length), ...body]);
  return new Uint8Array([
    0x00,
    0x61,
    0x73,
    0x6d,
    0x01,
    0x00,
    0x00,
    0x00,
    ...types,
    ...imports,
    ...funcs,
    ...globals,
    ...exports,
    ...code,
  ]);
}

/** A cartridge whose update() traps with `unreachable` on the second tick,
 *  used to verify fault-cycle recovery via restart(). */
function trappingCart(): Uint8Array {
  const types = section(1, [1, 0x60, 0, 0]);
  const imports = section(2, [1, ...str("env"), ...str("memory"), 0x02, 0x00, 1]);
  const funcs = section(3, [1, 0]);
  const globals = section(6, [1, 0x7f, 1, 0x41, ...sleb(0), 0x0b]);
  const exports = section(7, [1, ...str("update"), 0x00, 0]);
  const body = [
    0,
    0x23,
    0,
    0x41,
    ...sleb(1),
    0x6a,
    0x24,
    0,
    0x23,
    0,
    0x41,
    ...sleb(2),
    0x46, // i32.eq
    0x04,
    0x40,
    0x00, // unreachable
    0x0b,
    0x0b,
  ];
  const code = section(10, [1, ...leb(body.length), ...body]);
  return new Uint8Array([
    0x00,
    0x61,
    0x73,
    0x6d,
    0x01,
    0x00,
    0x00,
    0x00,
    ...types,
    ...imports,
    ...funcs,
    ...globals,
    ...exports,
    ...code,
  ]);
}

describe("WASM-4 visual, audio, netplay, and fault-recovery parity", () => {
  test("direct framebuffer matches the pinned vendored rasterizer across all primitives", () => {
    const source = readFileSync(new URL("../../../vendor/wasm4/wasm4.js", import.meta.url), "utf8");
    const start = source.indexOf("class qt{");
    const end = source.indexOf("}const Yt=", start) + 1;
    expect(start).toBeGreaterThan(-1);
    // Intentional pinned vendor rasterizer oracle load for automated parity.
    // oxlint-disable-next-line typescript/no-implied-eval
    const factory = new Function("ft", "mt", "xt", `${source.slice(start, end)};return qt`);
    const Reference = Reflect.apply(factory, undefined, [160, 160, WASM4_FONT]) as new (
      buffer: ArrayBuffer,
    ) => {
      clear(): void;
      drawLine(x1: number, y1: number, x2: number, y2: number): void;
      drawRect(x: number, y: number, w: number, h: number): void;
      drawOval(x: number, y: number, w: number, h: number): void;
      drawHLine(x: number, y: number, len: number): void;
      drawVLine(x: number, y: number, len: number): void;
      drawText(bytes: Uint8Array, x: number, y: number): void;
      blit(
        sprite: Uint8Array,
        x: number,
        y: number,
        w: number,
        h: number,
        sx: number,
        sy: number,
        stride: number,
        twoBits: boolean,
        flipX: boolean,
        flipY: boolean,
        rotate: boolean,
      ): void;
    };

    const memory = new WebAssembly.Memory({ initial: 1, maximum: 1 });
    const refMem = new ArrayBuffer(65536);
    const actual = new Wasm4Framebuffer(memory);
    const expected = new Reference(refMem);
    const actualPixels = new Uint8Array(memory.buffer, 160, 6400);
    const expectedPixels = new Uint8Array(refMem, 160, 6400);

    let seed = 424242;
    const rand = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };
    const reset = () => {
      actual.clear();
      expected.clear();
      const colors = rand(0x10000);
      new DataView(memory.buffer).setUint16(20, colors, true);
      new DataView(refMem).setUint16(20, colors, true);
    };

    for (let i = 0; i < 150; i++) {
      reset();
      const x = rand(170) - 5;
      const y = rand(170) - 5;
      const w = rand(70);
      const h = rand(70);
      actual.line(x, y, w, h);
      expected.drawLine(x, y, w, h);
      actual.rect(x, y, w, h);
      expected.drawRect(x, y, w, h);
      actual.oval(x, y, w, h);
      expected.drawOval(x, y, w, h);
      actual.hline(x, y, w);
      expected.drawHLine(x, y, w);
      actual.vline(x, y, h);
      expected.drawVLine(x, y, h);
      expect(actualPixels).toEqual(expectedPixels);
    }

    const sprite = Uint8Array.from({ length: 256 }, () => rand(256));
    for (let flags = 0; flags < 16; flags++) {
      reset();
      actual.blit(sprite, 12, 18, 16, 12, 2, 3, 24, flags);
      expected.blit(
        sprite,
        12,
        18,
        16,
        12,
        2,
        3,
        24,
        !!(flags & 1),
        !!(flags & 2),
        !!(flags & 4),
        !!(flags & 8),
      );
      expect(actualPixels).toEqual(expectedPixels);
    }

    reset();
    const label = new TextEncoder().encode("WASM-4!\nOK\0");
    actual.text(label, 8, 8);
    expected.drawText(label, 8, 8);
    expect(actualPixels).toEqual(expectedPixels);
  });

  test("four-channel APU stereo PCM matches the pinned vendor worklet bit-for-bit", () => {
    const source = readFileSync(new URL("../../../vendor/wasm4/wasm4.js", import.meta.url), "utf8");
    const start = source.indexOf("const Gt=") + 9;
    const end = source.indexOf("';class Kt", start) + 1;
    // Intentional pinned vendor worklet oracle load for automated parity.
    // oxlint-disable-next-line typescript/no-implied-eval
    const decodeWorklet = new Function(`return ${source.slice(start, end)}`);
    const workletCode = Reflect.apply(decodeWorklet, undefined, []) as string;
    type WorkletInstance = {
      tone(f: number, d: number, v: number, flags: number): void;
      tick(): void;
      process(
        i: never[],
        o: [[Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>]],
        p: object,
      ): boolean;
    };
    let factory: (() => WorkletInstance) | null = null;
    // Intentional pinned AudioWorklet registration boundary for parity testing.
    // oxlint-disable-next-line typescript/no-implied-eval
    const registerWorklet = new Function("AudioWorkletProcessor", "registerProcessor", workletCode);
    Reflect.apply(registerWorklet, undefined, [
      class {
        port = null;
      },
      (name: string, ctor: new () => WorkletInstance) => {
        if (name === "wasm4-apu") factory = () => new ctor();
      },
    ]);
    const readFactory = () => factory;
    const createReference = readFactory();
    if (!createReference) throw new Error("Pinned WASM-4 worklet did not register");
    const expected = createReference();
    const actual = new Wasm4Apu();
    const frames = WASM4_AUDIO_RATE / 60;

    let seed = 98765;
    const rand = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };
    for (let tick = 0; tick < 120; tick++) {
      if (tick % 4 === 0) {
        const f = rand(900) + 60;
        const d = rand(6) | (rand(6) << 8) | (rand(4) << 16) | (rand(4) << 24);
        const v = rand(101) | (rand(101) << 8);
        const flags = rand(128);
        expected.tone(f, d, v, flags);
        actual.tone(f, d, v, flags);
      }
      expected.tick();
      actual.tick();
      const refOut: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] = [
        new Float32Array(frames),
        new Float32Array(frames),
      ];
      expected.process([], [refOut], {});
      const actOut = actual.render();
      expect(actOut[0]).toEqual(refOut[0]);
      expect(actOut[1]).toEqual(refOut[1]);
    }
  });

  test("two netplay runtimes sync state, preserve distinct NETPLAY registers, and stay frame-identical", async () => {
    const cart = multiplayerCart();
    const hostApu = new Wasm4Apu();
    const guestApu = new Wasm4Apu();
    const host = new Wasm4Runtime("mp", {
      readDisk: () => null,
      writeDisk: () => {},
      tone: (f, d, v, flags) => {
        hostApu.tone(f, d, v, flags);
      },
      trace: () => {},
    });
    const guest = new Wasm4Runtime("mp", {
      readDisk: () => null,
      writeDisk: () => {},
      tone: (f, d, v, flags) => {
        guestApu.tone(f, d, v, flags);
      },
      trace: () => {},
    });
    await host.load(cart);
    await guest.load(cart);
    host.setNetplay(true, 0);
    guest.setNetplay(true, 1);

    // Advance host 5 frames, then sync state snapshot to guest.
    for (let i = 0; i < 5; i++) {
      host.input([1, 0, 0, 0], 0, 0, 0);
      host.update();
    }
    guest.restoreState(host.saveState());

    // After restore, each peer retains its own local NETPLAY register (0b100 | slot).
    expect(new Uint8Array(host.memory.buffer)[0x20]).toBe(0b100);
    expect(new Uint8Array(guest.memory.buffer)[0x20]).toBe(0b101);

    // Run 10 synchronized frames with both players pressing buttons.
    for (let tick = 0; tick < 10; tick++) {
      const pads = [tick % 2 === 0 ? 1 : 0, tick % 3 === 0 ? 2 : 0, 0, 0];
      host.input(pads, 0, 0, 0);
      guest.input(pads, 0, 0, 0);
      const hostFrame = host.update();
      const guestFrame = guest.update();
      expect(guestFrame).toEqual(hostFrame);
      hostApu.tick();
      guestApu.tick();
      expect(guestApu.render()).toEqual(hostApu.render());
    }

    // Cartridge observed each peer's distinct NETPLAY value.
    expect(new Uint8Array(host.memory.buffer)[0x2000]).toBe(0b100);
    expect(new Uint8Array(guest.memory.buffer)[0x2000]).toBe(0b101);
  });

  test("cartridge trap recovers cleanly on restart()", async () => {
    const runtime = new Wasm4Runtime("trap", {
      readDisk: () => null,
      writeDisk: () => {},
      tone: () => {},
      trace: () => {},
    });
    await runtime.load(trappingCart());
    expect(runtime.update().length).toBe(160 * 160 * 4);
    expect(() => runtime.update()).toThrow();
    await runtime.restart();
    expect(runtime.update().length).toBe(160 * 160 * 4);
  });
});
