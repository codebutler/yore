import { describe, expect, test } from "bun:test";
import { promiseLru } from "./promise-lru.ts";

describe("promiseLru", () => {
  test("bounds by count, most recently used last", async () => {
    const c = promiseLru<number, number>({ count: 2, bytes: Infinity, sizeOf: () => 1 });
    let made = 0;
    const get = (k: number) => c.get(k, () => Promise.resolve(++made));
    await get(1);
    await get(2);
    await get(1); // 1 is now newest
    await get(3); // evicts 2
    expect(made).toBe(3);
    await get(1);
    expect(made).toBe(3);
    await get(2);
    expect(made).toBe(4);
    expect(c.stats.entries).toBe(2);
  });

  test("bounds by resolved bytes, keeping the newest even when it alone is over", async () => {
    const c = promiseLru<string, number>({ count: 100, bytes: 10, sizeOf: (v) => v });
    await c.get("a", () => Promise.resolve(4));
    await c.get("b", () => Promise.resolve(4));
    expect(c.stats).toEqual({ entries: 2, bytes: 8 });
    await c.get("c", () => Promise.resolve(4)); // 12 > 10: a goes
    expect(c.stats).toEqual({ entries: 2, bytes: 8 });
    await c.get("big", () => Promise.resolve(50));
    expect(c.stats.entries).toBe(1);
    expect(c.stats.bytes).toBe(50);
  });

  test("a rejected read is forgotten", async () => {
    const c = promiseLru<string, number>({ count: 4, bytes: Infinity, sizeOf: () => 0 });
    let err: unknown = null;
    try {
      await c.get("x", () => Promise.reject(new Error("boom")));
    } catch (e) {
      err = e;
    }
    expect((err as Error).message).toBe("boom");
    expect(await c.get("x", () => Promise.resolve(7))).toBe(7);
  });
});
