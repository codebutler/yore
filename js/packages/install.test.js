import { test, expect } from "bun:test";
import { downloadStream, CancelError } from "./install.js";

function fakeResponse(chunks, { ok = true, status = 200, total } = {}) {
  const stream = new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(ch);
      c.close();
    },
  });
  const headers = new Map();
  if (total != null) headers.set("content-length", String(total));
  return { ok, status, body: stream, headers: { get: (k) => headers.get(k) ?? null } };
}

test("downloadStream concatenates chunks and reports progress", async () => {
  const chunks = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])];
  const progress = [];
  const fetchImpl = async () => fakeResponse(chunks, { total: 5 });
  const out = await downloadStream(fetchImpl, "x", { onProgress: (l, t) => progress.push([l, t]) });
  expect([...out]).toEqual([1, 2, 3, 4, 5]);
  expect(progress).toEqual([[3, 5], [5, 5]]);
});

test("downloadStream throws on a non-ok response", async () => {
  const fetchImpl = async () => fakeResponse([], { ok: false, status: 404 });
  await expect(downloadStream(fetchImpl, "x")).rejects.toThrow("HTTP 404");
});

test("CancelError is an Error subclass", () => {
  expect(new CancelError("sample")).toBeInstanceOf(Error);
});
