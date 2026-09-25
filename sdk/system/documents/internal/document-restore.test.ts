import { describe, expect, test } from "bun:test";
import { openEach } from "./document-restore.ts";

describe("openEach", () => {
  test("waits for every open before counting", async () => {
    const done: string[] = [];
    const count = await openEach(["a", "b"], async (p) => {
      await new Promise((r) => setTimeout(r, p === "a" ? 10 : 1));
      done.push(p);
    });
    expect(count).toBe(2);
    expect(done.sort()).toEqual(["a", "b"]);
  });

  test("an open that resolves false or rejects did not open a window", async () => {
    const count = await openEach(["ok", "refused", "threw", "sync"], (p) => {
      if (p === "refused") return Promise.resolve(false);
      if (p === "threw") return Promise.reject(new Error("boom"));
      if (p === "sync") return undefined;
      return Promise.resolve(true);
    });
    expect(count).toBe(2);
  });

  test("a synchronous throw is a failed open, not a failed batch", async () => {
    const count = await openEach(["x", "y"], (p) => {
      if (p === "x") throw new Error("sync boom");
    });
    expect(count).toBe(1);
  });

  test("no paths opens nothing", async () => {
    expect(await openEach([], () => true)).toBe(0);
  });
});
