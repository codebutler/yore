import { expect, test } from "bun:test";
import {
  executorIdbfs,
  executorModule,
  executorRuntime,
  type ExecutorFs,
} from "./executor-module.ts";

function runtimeFixture() {
  const fs: ExecutorFs = {
    createNode: (parent, name, mode) => ({ parent, name, mode }),
    isDir: (mode) => (mode & 0o170000) === 0o040000,
    isFile: (mode) => (mode & 0o170000) === 0o100000,
    ErrnoError: Error,
    mkdir() {
      return this;
    },
    mkdirTree() {
      return this;
    },
    writeFile() {},
    mount() {
      return this;
    },
    syncfs(_populate, done) {
      done();
    },
    filesystems: { IDBFS: {} },
  };
  let heap = new Uint8Array(new SharedArrayBuffer(16));
  const runtime = {
    FS: fs,
    ENV: {},
    get HEAPU8() {
      return heap;
    },
    addRunDependency() {},
    removeRunDependency() {},
  };
  return {
    runtime,
    grow() {
      heap = new Uint8Array(new SharedArrayBuffer(32));
    },
  };
}

test("Executor admits preRun state before final exports without copying the module or heap", () => {
  const fixture = runtimeFixture();
  const admitted = executorRuntime(fixture.runtime);
  expect(admitted).toBe(fixture.runtime);
  expect(admitted.FS).toBe(fixture.runtime.FS);
  expect(admitted.FS.mkdir("/test")).toBe(fixture.runtime.FS);
  expect(admitted.HEAPU8.byteLength).toBe(16);
  fixture.grow();
  expect(admitted.HEAPU8.byteLength).toBe(32);
  expect(() => executorModule(fixture.runtime)).toThrow(TypeError);
  const ready = Object.assign(fixture.runtime, {
    _yore_rootless_table: () => 12,
    _yore_rootless_ring: () => 24,
  });
  expect(executorModule(ready)).toBe(ready);
  expect(executorModule(ready)._yore_rootless_table()).toBe(12);
});

test("Executor rejects missing runtime capabilities and preserves original FS errors", () => {
  expect(() => executorRuntime(null)).toThrow(TypeError);
  expect(() => executorRuntime({ FS: {}, ENV: {} })).toThrow(TypeError);
  const { runtime } = runtimeFixture();
  expect(() => executorRuntime({ ...runtime, HEAPU8: new Uint8Array(16) })).toThrow(TypeError);
  const failure = new Error("original syncfs failure");
  runtime.FS.syncfs = () => {
    throw failure;
  };
  let received: unknown;
  try {
    executorRuntime(runtime).FS.syncfs(false, () => {});
  } catch (error) {
    received = error;
  }
  expect(received).toBe(failure);
});

test("Executor accepts top-level Module.IDBFS without FS.filesystems", () => {
  const { runtime } = runtimeFixture();
  const idbfs = { mount() {} };
  delete runtime.FS.filesystems;
  const em7 = Object.assign(runtime, { IDBFS: idbfs });
  const admitted = executorRuntime(em7);
  expect(executorIdbfs(admitted)).toBe(idbfs);
});
