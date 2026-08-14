import { describe, expect, test } from "bun:test";
import "./pc-jit-cache.js";

const cache = globalThis.BoxedWineJitCache;

describe("BoxedWine JIT cache", () => {
  test("indexes a persisted block for synchronous JIT lookup", () => {
    const module = {};
    cache.prepare(module);
    expect(cache.addBlock(module, "v5-0012abcd-deadbeef", new Uint8Array([0, 97, 115, 109]))).toBe(
      true,
    );
    expect(module.wasmJitCache.get("v5-0012abcd-deadbeef")).toEqual(
      new Uint8Array([0, 97, 115, 109]),
    );
    expect(module.wasmJitCacheEips.has("0012abcd")).toBe(true);
    expect(module.wasmJitCacheEipHashes.get("0012abcd")).toEqual(["deadbeef"]);
  });

  test("rejects foreign cache schemas and malformed keys", () => {
    const module = {};
    cache.prepare(module);
    expect(cache.addBlock(module, "v4-0012abcd-deadbeef", new Uint8Array())).toBe(false);
    expect(cache.addBlock(module, "v5-broken", new Uint8Array())).toBe(false);
    expect(module.wasmJitCache.size).toBe(0);
  });

  test("degrades cleanly when IndexedDB is unavailable", async () => {
    const module = {};
    await expect(cache.open(module, { name: "test" })).resolves.toEqual({
      available: false,
      blocks: 0,
    });
    expect(module.wasmJitCache.size).toBe(0);
  });
});
