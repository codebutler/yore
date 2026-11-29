import { expect, test } from "bun:test";
import { admitTinyEmuModule } from "./tinyemu-worker-host.ts";

test("TinyEMU admission preserves module receivers and observes replacement memory", () => {
  const writes: string[] = [];
  const fixture = {
    HEAPU8: new Uint8Array(8),
    FS: {
      writes,
      mkdir(path: string) {
        this.writes.push(path);
      },
      writeFile(path: string, _bytes: Uint8Array) {
        this.writes.push(path);
      },
    },
    ccall() {
      return this.HEAPU8.byteLength;
    },
  };
  const module = admitTinyEmuModule(fixture);
  expect(module).toBe(fixture);
  module.FS.mkdir("/pack");
  module.FS.writeFile("/pack/bios.bin", new Uint8Array());
  expect(writes).toEqual(["/pack", "/pack/bios.bin"]);
  expect(module.ccall("malloc", "number", ["number"], [4])).toBe(8);
  const grown = new Uint8Array(32);
  fixture.HEAPU8 = grown;
  expect(module.HEAPU8).toBe(grown);
  expect(module.ccall("malloc", "number", ["number"], [4])).toBe(32);
});

test("TinyEMU rejects incomplete module entry points before boot", () => {
  const valid = { HEAPU8: new Uint8Array(), ccall() {}, FS: { mkdir() {}, writeFile() {} } };
  for (const invalid of [
    null,
    undefined,
    {},
    { ...valid, HEAPU8: [] },
    { ...valid, ccall: 0 },
    { ...valid, FS: null },
    { ...valid, FS: { mkdir() {} } },
  ]) {
    expect(() => admitTinyEmuModule(invalid)).toThrow("pinned worker ABI");
  }
});
