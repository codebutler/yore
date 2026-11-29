import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  admitQemuModule,
  QEMU_WORKER_EXPORTS,
  QEMU_AUDIO_EXPORTS,
  QEMU_VSOCK_EXPORTS,
  qemuAudioModule,
  qemuVsockModule,
} from "./qemu-worker-host.ts";

function moduleFixture() {
  const exports: Record<string, unknown> = {};
  for (const name of QEMU_WORKER_EXPORTS) exports[name] = () => 0;
  const paths: string[] = [];
  return {
    ...exports,
    HEAPU8: new Uint8Array(8),
    ccall() {
      return this.HEAPU8.length;
    },
    FS: {
      paths,
      mkdir(path: string) {
        this.paths.push(path);
      },
      writeFile(path: string, _bytes: Uint8Array) {
        this.paths.push(path);
      },
      readFile() {
        return new Uint8Array();
      },
      unlink() {},
      lookupPath() {
        return { node: { stream_ops: {} } };
      },
      createFile() {
        return { stream_ops: {} };
      },
    },
  };
}

test("QEMU admission preserves module/FS receivers and growing heap", () => {
  const fixture = moduleFixture();
  const module = admitQemuModule(fixture);
  expect(module).toBe(fixture);
  module.FS.mkdir("/pack");
  module.FS.writeFile("/pack/bios.bin", new Uint8Array());
  expect(fixture.FS.paths).toEqual(["/pack", "/pack/bios.bin"]);
  expect(module.ccall("qemu_wasm_qcode", "number", ["string"], ["enter"])).toBe(8);
  fixture.HEAPU8 = new Uint8Array(32);
  expect(module.HEAPU8).toBe(fixture.HEAPU8);
  expect(module.ccall("qemu_wasm_qcode", "number", ["string"], ["enter"])).toBe(32);
});

test("QEMU rejects missing worker and FS exports at admission", () => {
  expect(() => admitQemuModule(null)).toThrow("pinned worker ABI");
  expect(() => admitQemuModule({ ...moduleFixture(), _qemu_wasm_input: undefined })).toThrow(
    "_qemu_wasm_input",
  );
  const fixture = moduleFixture();
  expect(() => admitQemuModule({ ...fixture, FS: { ...fixture.FS, readFile: 0 } })).toThrow(
    "readFile",
  );
});

test("every pinned architecture exposes the worker ABI", () => {
  for (const architecture of ["x86_64", "aarch64", "riscv64"]) {
    const source = readFileSync(
      new URL(`../../../vendor/qemu/qemu-system-${architecture}.js`, import.meta.url),
      "utf8",
    );
    for (const name of QEMU_WORKER_EXPORTS) expect(source.includes(`Module["${name}"]`)).toBe(true);
    if (architecture === "x86_64")
      for (const name of [...QEMU_AUDIO_EXPORTS, ...QEMU_VSOCK_EXPORTS])
        expect(source.includes(`Module["${name}"]`)).toBe(true);
  }
});

test("core-only architectures do not need optional audio or vsock exports", () => {
  const fixture = moduleFixture();
  const core = admitQemuModule(fixture);
  expect(core).toBe(fixture);
  expect(() => qemuAudioModule(core)).toThrow("audio");
  expect(() => qemuVsockModule(core)).toThrow("vsock");
  for (const name of [...QEMU_AUDIO_EXPORTS, ...QEMU_VSOCK_EXPORTS])
    Reflect.set(fixture, name, () => 0);
  expect(qemuAudioModule(core)).toBe(fixture);
  expect(qemuVsockModule(core)).toBe(fixture);
});
