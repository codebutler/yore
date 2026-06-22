import { test, expect } from "bun:test";
import { hashBlob } from "./media.js";

test("hashBlob is a stable sha-256 hex of the bytes", async () => {
  const a = new Blob([new Uint8Array([1, 2, 3, 4])]);
  const b = new Blob([new Uint8Array([1, 2, 3, 4])]);
  const c = new Blob([new Uint8Array([1, 2, 3, 5])]);
  const ha = await hashBlob(a);
  expect(ha).toMatch(/^[0-9a-f]{64}$/);
  expect(await hashBlob(b)).toBe(ha); // same bytes → same hash
  expect(await hashBlob(c)).not.toBe(ha); // different bytes → different hash
});
