import { describe, expect, test } from "bun:test";
import { inflateRawSync } from "node:zlib";
import { buildAppZipFromSiblings, buildStoreZip, crc32 } from "./app-zip.ts";

/** Minimal ZIP reader for store entries (tests only). */
function listStoreZip(buf: Uint8Array): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let i = 0;
  while (i + 30 <= buf.length) {
    const sig = view.getUint32(i, true);
    if (sig !== 0x04034b50) break;
    const method = view.getUint16(i + 8, true);
    const comp = view.getUint32(i + 18, true);
    const nameLen = view.getUint16(i + 26, true);
    const extraLen = view.getUint16(i + 28, true);
    const name = new TextDecoder().decode(buf.subarray(i + 30, i + 30 + nameLen));
    const start = i + 30 + nameLen + extraLen;
    const data = buf.subarray(start, start + comp);
    if (method === 0) out.set(name, data.slice());
    else if (method === 8) out.set(name, new Uint8Array(inflateRawSync(data)));
    else throw new Error("unsupported method " + method);
    i = start + comp;
  }
  return out;
}

describe("app-zip", () => {
  test("crc32 known vector", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  test("buildStoreZip round-trips entries", () => {
    const zip = buildStoreZip([
      { path: "a.exe", bytes: new Uint8Array([1, 2, 3]) },
      { path: "sub/b.dll", bytes: new Uint8Array([9, 8]) },
    ]);
    const files = listStoreZip(zip);
    expect(files.get("a.exe")).toEqual(new Uint8Array([1, 2, 3]));
    expect(files.get("sub/b.dll")).toEqual(new Uint8Array([9, 8]));
  });

  test("buildAppZipFromSiblings includes exe + siblings, skips dup", () => {
    const zip = buildAppZipFromSiblings("notepad.exe", new Uint8Array([0x4d, 0x5a]), [
      { relPath: "readme.txt", bytes: new Uint8Array([65]) },
      { relPath: "notepad.exe", bytes: new Uint8Array([0]) }, // dup name
    ]);
    const files = listStoreZip(zip);
    expect(files.get("notepad.exe")).toEqual(new Uint8Array([0x4d, 0x5a]));
    expect(files.get("readme.txt")).toEqual(new Uint8Array([65]));
    expect(files.size).toBe(2);
  });
});
