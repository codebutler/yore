// Runs the REAL vendored file.wasm through magic-core's batch runner — the
// exact code path sdk/system/files/internal/magic-worker.js executes in production — plus the pure
// mime→kind mapping. Complements sdk/system/kernel/internal/wasi/file-magic.test.js (which
// exercises the terminal's `file` command wiring); this covers the desktop
// sniffer built on the same binary.
import { test, expect, describe, beforeAll } from "bun:test";
import { loadFile } from "../../kernel/internal/wasi/coreutils.ts";
import { kindForMime, sniffBatchSync } from "./magic-core.ts";

const A = (s: string) => new TextEncoder().encode(s);
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x10, 0x08, 0x06,
]);
// A complete empty zip (bare end-of-central-directory record) — a truncated
// local-header stub is NOT enough for libmagic 5.45, it validates deeper.
const ZIP = new Uint8Array([
  0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
]);

let MODULE: WebAssembly.Module;
beforeAll(async () => {
  MODULE = (await loadFile()).module;
});

describe("kindForMime", () => {
  test("maps mime families to the record-kind vocabulary", () => {
    expect(kindForMime("image/png")).toBe("image");
    expect(kindForMime("audio/mpeg")).toBe("audio");
    expect(kindForMime("video/mp4")).toBe("video");
    expect(kindForMime("text/plain")).toBe("doc");
    expect(kindForMime("application/pdf")).toBe("doc");
    expect(kindForMime("application/zip")).toBe("archive");
    expect(kindForMime("application/x-iso9660-image")).toBe("archive");
    expect(kindForMime("application/octet-stream")).toBe(null);
    expect(kindForMime("")).toBe(null);
  });
});

describe("sniffBatchSync (real libmagic over a batch)", () => {
  test("identifies a mixed batch, results 1:1 with inputs by order", () => {
    const results = sniffBatchSync(MODULE, [
      PNG,
      A("%PDF-1.4\n"),
      A("plain ascii text here\n"),
      ZIP,
      A('{"a": 1}\n'),
    ]);
    expect(results).toHaveLength(5);
    expect(results[0]).toEqual({
      mime: "image/png",
      description: "PNG image data, 16 x 16, 8-bit/color RGBA, non-interlaced",
      kind: "image",
    });
    expect(results[1]?.mime).toBe("application/pdf");
    expect(results[1]?.kind).toBe("doc");
    expect(results[2]?.mime).toBe("text/plain");
    expect(results[2]?.description).toBe("ASCII text");
    expect(results[3]?.mime).toBe("application/zip");
    expect(results[3]?.kind).toBe("archive");
    expect(results[3]?.description).toBe("Zip archive data (empty)");
    expect(results[4]?.mime).toBe("application/json");
    expect(results[4]?.description).toBe("JSON text data");
  });

  test("uninformative content resolves to null (empty file, bare data)", () => {
    const results = sniffBatchSync(MODULE, [
      new Uint8Array(0),
      new Uint8Array([0x01, 0x02, 0x03, 0x04]),
    ]);
    expect(results[0]).toBe(null);
    expect(results[1]).toBe(null);
  });

  test("sniff is authoritative over any extension hint — bytes only", () => {
    // The batch runner never sees filenames, so a "misleading extension"
    // can't exist by construction; PNG bytes are an image, full stop.
    const [r] = sniffBatchSync(MODULE, [PNG]);
    expect(r?.kind).toBe("image");
  });
});
