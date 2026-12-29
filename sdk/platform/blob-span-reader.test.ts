import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { openAsBlob } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBlobSpanReader } from "./blob-span-reader.ts";

test("a browser's synchronous reader reads the span and propagates its failures", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "FileReaderSync");
  const failure = new Error("read failed");
  const spans: number[] = [];
  class Reader {
    readAsArrayBuffer(blob: Blob): ArrayBuffer {
      if (blob.size === 0) throw failure;
      spans.push(blob.size);
      return new Uint8Array(blob.size).fill(7).buffer;
    }
  }
  Object.defineProperty(globalThis, "FileReaderSync", { configurable: true, value: Reader });
  try {
    const read = await createBlobSpanReader(new Blob([new Uint8Array(10)]));
    expect(read(8, 4)).toEqual(new Uint8Array([7, 7]));
    expect(spans).toEqual([2]);
    expect(() => read(10, 4)).toThrow(failure);
  } finally {
    if (original) Object.defineProperty(globalThis, "FileReaderSync", original);
    else Reflect.deleteProperty(globalThis, "FileReaderSync");
  }
});

test("without one, a file is read from the disk and other bytes from memory", async () => {
  const folder = await mkdtemp(join(tmpdir(), "yore-span-"));
  try {
    const path = join(folder, "disk.img");
    const bytes = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);
    await writeFile(path, bytes);
    for (const blob of [await openAsBlob(path), new Blob([bytes]), new File([bytes], "disk.img")]) {
      const read = await createBlobSpanReader(blob);
      expect(read(500, 3)).toEqual(bytes.slice(500, 503));
      expect(read(998, 9)).toEqual(bytes.slice(998));
    }
    const part = await createBlobSpanReader((await openAsBlob(path)).slice(100, 200));
    expect(part(0, 3)).toEqual(bytes.slice(100, 103));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
