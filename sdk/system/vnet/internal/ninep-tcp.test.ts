// Unit tests for the 9P/TCP frame splitter (sdk/system/vnet/internal/ninep-tcp.js). The full
// listener + server round-trip is covered in sdk/system/vnet/internal/services.test.js against
// the real tcpip.js stack.
import { test, expect, describe } from "bun:test";
import { createNinePFramer } from "./ninep-tcp.ts";

/** Build a fake 9P frame of `size` total bytes (size header included). */
function frame(size: number, fill = 0xab): Uint8Array {
  const f = new Uint8Array(size);
  new DataView(f.buffer).setUint32(0, size, true);
  f.fill(fill, 4);
  return f;
}

describe("createNinePFramer", () => {
  test("whole frame in one chunk", () => {
    const got: Uint8Array[] = [];
    const feed = createNinePFramer(
      (f) => got.push(f),
      () => {
        throw new Error("unexpected");
      },
    );
    feed(frame(16));
    expect(got.length).toBe(1);
    expect(got[0].length).toBe(16);
  });

  test("frame split across many chunks", () => {
    const got: Uint8Array[] = [];
    const feed = createNinePFramer(
      (f) => got.push(f),
      () => {},
    );
    const f = frame(32, 0x7f);
    for (let i = 0; i < f.length; i += 5) feed(f.slice(i, i + 5));
    expect(got.length).toBe(1);
    expect([...got[0]]).toEqual([...f]);
  });

  test("two frames coalesced in one chunk", () => {
    const got: Uint8Array[] = [];
    const feed = createNinePFramer(
      (f) => got.push(f),
      () => {},
    );
    const a = frame(10, 1);
    const b = frame(9, 2);
    const both = new Uint8Array(19);
    both.set(a, 0);
    both.set(b, 10);
    feed(both);
    expect(got.length).toBe(2);
    expect(got[0][5]).toBe(1);
    expect(got[1][5]).toBe(2);
  });

  test("partial size header waits for more bytes", () => {
    const got: Uint8Array[] = [];
    const feed = createNinePFramer(
      (f) => got.push(f),
      () => {},
    );
    const f = frame(12);
    feed(f.slice(0, 2));
    expect(got.length).toBe(0);
    feed(f.slice(2));
    expect(got.length).toBe(1);
  });

  test("undersized frame is a desync", () => {
    // A size claiming less than the 7-byte 9P header is invalid.
    let err = null;
    const bad = new Uint8Array(8);
    new DataView(bad.buffer).setUint32(0, 3, true);
    const feed = createNinePFramer(
      () => {},
      (r) => {
        err = r;
      },
    );
    feed(bad);
    expect(String(err)).toContain("bad frame size");
  });

  test("oversized frame is a desync and framer goes dead", () => {
    let err = null;
    const got: Uint8Array[] = [];
    const bad = new Uint8Array(8);
    new DataView(bad.buffer).setUint32(0, 64 * 1024 * 1024, true);
    const feed = createNinePFramer(
      (f) => got.push(f),
      (r) => {
        err = r;
      },
    );
    feed(bad);
    expect(String(err)).toContain("bad frame size");
    feed(frame(8)); // dead — must not deliver
    expect(got.length).toBe(0);
  });
});
