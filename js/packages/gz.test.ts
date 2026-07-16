import { test, expect } from "bun:test";
import { isGzip, gunzipBlob, readMaybeGzText } from "./gz.ts";

const enc = new TextEncoder();

/** Produce gzip-framed bytes via the web CompressionStream (no node deps). */
async function gzip(bytes: BlobPart) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

test("isGzip detects the magic bytes", () => {
  expect(isGzip(new Uint8Array([0x1f, 0x8b, 0x08]))).toBe(true);
  expect(isGzip(enc.encode("{}"))).toBe(false);
  expect(isGzip(enc.encode("[1,2,3]"))).toBe(false);
  expect(isGzip(new Uint8Array([0x1f]))).toBe(false); // too short
  expect(isGzip(new Uint8Array([]))).toBe(false);
});

test("readMaybeGzText inflates gzip-framed JSON", async () => {
  const original = JSON.stringify({ hello: "world", n: [1, 2, 3] });
  const blob = new Blob([await gzip(enc.encode(original))]);
  expect(await readMaybeGzText(blob)).toBe(original);
});

test("readMaybeGzText passes plain text through untouched", async () => {
  const original = JSON.stringify({ plain: true });
  const blob = new Blob([enc.encode(original)]);
  expect(await readMaybeGzText(blob)).toBe(original);
});

test("gunzipBlob round-trips gzip and passes plain bytes through", async () => {
  const payload = enc.encode("the quick brown fox");
  const out = await gunzipBlob(new Blob([await gzip(payload)]));
  expect(new Uint8Array(await out.arrayBuffer())).toEqual(payload);

  const passthrough = await gunzipBlob(new Blob([payload]));
  expect(new Uint8Array(await passthrough.arrayBuffer())).toEqual(payload);
});
