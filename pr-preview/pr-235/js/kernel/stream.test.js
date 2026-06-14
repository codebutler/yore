// @ts-nocheck
import { test, expect, describe } from "bun:test";
import { Stream, createStream } from "./stream.js";

const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder().decode(b);

describe("Stream pull mode (read)", () => {
  test("write-then-read returns the chunk", async () => {
    const s = new Stream();
    s.write(enc("hello"));
    expect(dec(await s.read())).toBe("hello");
  });

  test("read-then-write resolves the pending reader", async () => {
    const s = new Stream();
    const p = s.read();
    s.write(enc("world"));
    expect(dec(await p)).toBe("world");
  });

  test("preserves chunk order (FIFO)", async () => {
    const s = new Stream();
    s.write(enc("a"));
    s.write(enc("b"));
    s.write(enc("c"));
    expect(dec(await s.read())).toBe("a");
    expect(dec(await s.read())).toBe("b");
    expect(dec(await s.read())).toBe("c");
  });

  test("multiple pending readers resolve in order", async () => {
    const s = new Stream();
    const r1 = s.read();
    const r2 = s.read();
    s.write(enc("1"));
    s.write(enc("2"));
    expect(dec(await r1)).toBe("1");
    expect(dec(await r2)).toBe("2");
  });
});

describe("Stream EOF", () => {
  test("read after end() returns null", async () => {
    const s = new Stream();
    s.end();
    expect(await s.read()).toBeNull();
  });

  test("buffered data drains before EOF", async () => {
    const s = new Stream();
    s.write(enc("tail"));
    s.end();
    expect(dec(await s.read())).toBe("tail");
    expect(await s.read()).toBeNull();
  });

  test("pending reader is resolved with null on end()", async () => {
    const s = new Stream();
    const p = s.read();
    s.end();
    expect(await p).toBeNull();
  });

  test("closed reflects end()", () => {
    const s = new Stream();
    expect(s.closed).toBe(false);
    s.end();
    expect(s.closed).toBe(true);
  });

  test("write after end() throws", () => {
    const s = new Stream();
    s.end();
    expect(() => s.write(enc("x"))).toThrow();
  });

  test("end() is idempotent", () => {
    const s = new Stream();
    s.end();
    expect(() => s.end()).not.toThrow();
  });

  test("onEnd fires once after buffer drains", async () => {
    const s = new Stream();
    let fired = 0;
    s.write(enc("x"));
    s.onEnd(() => fired++);
    s.end();
    expect(fired).toBe(0); // still one buffered chunk
    await s.read();
    expect(fired).toBe(1);
  });

  test("onEnd fires immediately if already fully ended", () => {
    const s = new Stream();
    s.end();
    let fired = 0;
    s.onEnd(() => fired++);
    expect(fired).toBe(1);
  });
});

describe("Stream async iteration", () => {
  test("for await yields chunks then stops at EOF", async () => {
    const s = new Stream();
    s.write(enc("a"));
    s.write(enc("b"));
    s.end();
    const got = [];
    for await (const chunk of s) got.push(dec(chunk));
    expect(got).toEqual(["a", "b"]);
  });

  test("readAll concatenates everything", async () => {
    const s = new Stream();
    s.write(enc("foo"));
    s.write(enc("bar"));
    s.end();
    expect(dec(await s.readAll())).toBe("foobar");
  });

  test("readAll on empty stream is empty", async () => {
    const s = new Stream();
    s.end();
    expect((await s.readAll()).length).toBe(0);
  });
});

describe("Stream push mode (onData) + fan-out", () => {
  test("onData receives chunks written after subscribe", () => {
    const s = new Stream();
    const got = [];
    s.onData((b) => got.push(dec(b)));
    s.write(enc("a"));
    s.write(enc("b"));
    expect(got).toEqual(["a", "b"]);
  });

  test("late subscriber flushes buffered chunks once", () => {
    const s = new Stream();
    s.write(enc("buffered"));
    const got = [];
    s.onData((b) => got.push(dec(b)));
    expect(got).toEqual(["buffered"]);
  });

  test("fan-out: every listener gets every chunk", () => {
    const s = new Stream();
    const a = [];
    const b = [];
    s.onData((x) => a.push(dec(x)));
    s.onData((x) => b.push(dec(x)));
    s.write(enc("z"));
    expect(a).toEqual(["z"]);
    expect(b).toEqual(["z"]);
  });

  test("unsubscribe stops delivery", () => {
    const s = new Stream();
    const got = [];
    const off = s.onData((x) => got.push(dec(x)));
    s.write(enc("1"));
    off();
    s.write(enc("2"));
    expect(got).toEqual(["1"]);
  });
});

describe("Stream backpressure", () => {
  test("write under the high-water mark resolves immediately", async () => {
    const s = new Stream({ highWaterMark: 10 });
    let resolved = false;
    s.write(enc("123")).then(() => (resolved = true));
    await Promise.resolve();
    expect(resolved).toBe(true);
  });

  test("write at/over HWM awaits a drain via read()", async () => {
    const s = new Stream({ highWaterMark: 4 });
    let resolved = false;
    const p = s.write(enc("12345")).then(() => (resolved = true));
    await Promise.resolve();
    expect(resolved).toBe(false); // buffer over HWM, writer parked
    await s.read(); // drain
    await p;
    expect(resolved).toBe(true);
  });

  test("end() unblocks a parked writer", async () => {
    const s = new Stream({ highWaterMark: 1 });
    const p = s.write(enc("big"));
    s.end();
    await expect(p).resolves.toBeUndefined();
  });
});

describe("Stream misc", () => {
  test("createStream factory works", async () => {
    const s = createStream();
    s.write(enc("hi"));
    expect(dec(await s.read())).toBe("hi");
  });

  test("empty write is a no-op that resolves", async () => {
    const s = new Stream();
    await expect(s.write(new Uint8Array(0))).resolves.toBeUndefined();
  });

  test("non-Uint8Array write throws", () => {
    const s = new Stream();
    expect(() => s.write("nope")).toThrow();
  });
});
