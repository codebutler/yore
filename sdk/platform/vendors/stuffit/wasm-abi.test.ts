import { required } from "../../../std/testing/required.ts";
// End-to-end decode test for the vendored StuffIt wasm (vendor/stuffit/) via
// the pure ABI layer. Instantiates the real .wasm (no Worker, no DOM — bun
// runs WebAssembly natively) and decodes two CC0 fixtures, one per container
// format, asserting entry metadata + actual fork bytes.

import { expect, test, beforeAll } from "bun:test";
import { readFileSync } from "node:fs";
import { openWasmArchive } from "./wasm-abi.js";

let wasm: WebAssembly.Exports;

beforeAll(async () => {
  const bytes = readFileSync(new URL("../../../../vendor/stuffit/stuffit.wasm", import.meta.url));
  const { instance } = await WebAssembly.instantiate(bytes, {});
  wasm = instance.exports;
});

function open(name: string) {
  const bytes = new Uint8Array(
    readFileSync(new URL(`../../../../test-fixtures/stuffit/${name}`, import.meta.url)),
  );
  return openWasmArchive(wasm, bytes);
}

function decode(bytes: Uint8Array) {
  return new TextDecoder().decode(bytes);
}

// Both fixtures carry the same six-item payload; assert the shared shape.
function checkSharedPayload(arc: ReturnType<typeof openWasmArchive>) {
  const byName = new Map(arc.entries.map((e) => [e.name, e]));

  // A text file with a data fork AND a resource fork.
  const text = required(byName.get("Test Text"), "Archive fixture must contain Test Text");
  expect(text).toBeTruthy();
  expect(text.macType).toBe("TEXT");
  expect(text.macCreator).toBe("ttxt");
  expect(text.rsrcLen).toBeGreaterThan(0);
  const idx = arc.entries.indexOf(text);
  expect(decode(arc.fork(idx, 0))).toBe("Testing 123");
  const rsrc = arc.fork(idx, 1);
  expect(rsrc.length).toBe(text.rsrcLen);

  // A resource-only file (no data fork).
  const image = required(byName.get("Test Image"), "Archive fixture must contain Test Image");
  expect(image).toBeTruthy();
  expect(image.dataLen).toBe(0);
  expect(image.rsrcLen).toBeGreaterThan(0);

  // A JPEG stored data-fork-only, with a real Finder type.
  const jpg = required(byName.get("testfile.jpg"), "Archive fixture must contain testfile.jpg");
  expect(jpg).toBeTruthy();
  expect(jpg.macType).toBe("JPEG");
  expect(jpg.rsrcLen).toBe(0);
}

test("decodes a classic SIT! archive with resource forks", () => {
  const arc = open("classic.sit");
  expect(arc.entries.length).toBe(6);
  checkSharedPayload(arc);
  arc.close();
});

test("decodes a StuffIt 5.0 archive with resource forks", () => {
  const arc = open("sit5.sit");
  expect(arc.entries.length).toBe(6);
  checkSharedPayload(arc);
  arc.close();
});

test("rejects non-StuffIt bytes with an error", () => {
  const notSit = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8]); // "PK.." (zip)
  expect(() => openWasmArchive(wasm, notSit)).toThrow();
});

test("rejects an incompatible wasm module before invoking archive exports", () => {
  expect(() => openWasmArchive({}, new Uint8Array())).toThrow("memory export");
  expect(() =>
    openWasmArchive({ memory: new WebAssembly.Memory({ initial: 1 }) }, new Uint8Array()),
  ).toThrow("sit_alloc");
});
