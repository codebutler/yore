import { expect, test } from "bun:test";
import { createSynchronousBlobReader } from "./browser-sync-blob-reader.ts";

test("synchronous readers retain their native receiver and propagate bytes and failures", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "FileReaderSync");
  const bytes = new Uint8Array([0, 255, 7]);
  const first = new Blob([bytes]);
  const rejected = new Blob();
  const failure = new Error("read failed");
  let constructed = 0;
  const receivers: number[] = [];
  class Reader {
    readonly id = ++constructed;
    readAsArrayBuffer(blob: Blob): ArrayBuffer {
      receivers.push(this.id);
      if (blob === rejected) throw failure;
      expect(blob).toBe(first);
      return bytes.buffer;
    }
  }
  Object.defineProperty(globalThis, "FileReaderSync", { configurable: true, value: Reader });
  try {
    const read = createSynchronousBlobReader();
    expect(constructed).toBe(1);
    expect(read(first).buffer).toBe(bytes.buffer);
    expect(read(first)).toEqual(bytes);
    expect(() => read(rejected)).toThrow(failure);
    expect(receivers).toEqual([1, 1, 1]);
  } finally {
    if (original) Object.defineProperty(globalThis, "FileReaderSync", original);
    else Reflect.deleteProperty(globalThis, "FileReaderSync");
  }
});
