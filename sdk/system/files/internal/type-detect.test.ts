import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { AppVfs } from "./vfs-instance.ts";

let sniffed: Uint8Array[] = [];
await mock.module("./magic.ts", () => ({
  sniffMagic(head: Uint8Array) {
    sniffed.push(head);
    return Promise.resolve({ kind: "archive", mime: "application/x-test", description: "Told" });
  },
}));
const { bindFileSystem } = await import("./files-binding.ts");
const { detectEntry } = await import("./type-detect.ts");

let asked: string[] = [];
let far = true;
let head: Uint8Array | null = null;
let unbind = () => {};
let id = 0;
const file = (name: string) => ({ type: "file", id: String(id++), path: `/Far/${name}`, name });

beforeEach(() => {
  asked = [];
  sniffed = [];
  far = true;
  head = new Uint8Array(200_000);
  const whole = (path: string) => {
    asked.push(`whole ${path}`);
    return Promise.resolve(new Blob([new Uint8Array(200_000)]));
  };
  unbind = bindFileSystem({
    readBlob: whole,
    openReadSource: whole,
    // Always a promise, as it is for an app in a worker.
    readHead(path: string, count: number) {
      if (!far) return Promise.resolve(undefined);
      if (count) asked.push(`${path} ${String(count)}`);
      return Promise.resolve(head && head.slice(0, count));
    },
  } as unknown as AppVfs);
});
afterEach(() => {
  unbind();
});

test("a file on another computer is told by its start, never read whole", async () => {
  expect((await detectEntry(file("backup")))?.description).toBe("Told");
  expect(asked).toEqual(["/Far/backup 131072"]);
  expect(sniffed.map((bytes) => bytes.length)).toEqual([131_072]);
});

test("a plugin that wants all of such a file leaves it to its start", async () => {
  for (const name of ["setup.exe", "old.bin", "small.ico"]) {
    asked = [];
    expect((await detectEntry(file(name)))?.description).toBe("Told");
    // One looks at its own header first (MacBinary's).
    const looks = name === "old.bin" ? [`/Far/${name} 128`] : [];
    expect(asked).toEqual([...looks, `/Far/${name} 131072`]);
  }
});

test("where the start cannot be had, nothing is told and nothing else read", async () => {
  head = null;
  expect(await detectEntry(file("unknown"))).toBeNull();
  expect(asked).toEqual(["/Far/unknown 131072"]);
});

test("a file here is read as before", async () => {
  far = false;
  await detectEntry(file("local"));
  // It has no extension: a Mac program's other half may be beside it.
  expect(asked).toEqual(["whole /Far/%local", "whole /Far/._local", "whole /Far/local"]);
  expect(sniffed.map((bytes) => bytes.length)).toEqual([200_000]);
});
