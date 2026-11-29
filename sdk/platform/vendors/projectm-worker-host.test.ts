import { fixturePromise } from "../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import {
  installProjectMWorkerHost,
  type ProjectMModule,
  type ProjectMHostOptions,
} from "./projectm-worker-host.ts";
import type {
  WorkerSurfaceValue,
  WorkerWebGL,
  WorkerWebGLOptions,
} from "../renderer/worker-surface-contract.ts";

/** A WebGL view whose context the test loses and restores. */
function fakeView() {
  const lost: Array<() => void> = [];
  const restored: Array<() => void> = [];
  const state = { lost: false, commits: 0, size: [64, 48] as [number, number], disposed: false };
  const gl = { getError: () => 0 } as unknown as WebGLRenderingContext;
  const view: WorkerWebGL = {
    gl,
    version: 2,
    get width() {
      return state.size[0];
    },
    get height() {
      return state.size[1];
    },
    resize(width, height) {
      state.size = [width, height];
    },
    commit() {
      if (state.lost) return false;
      state.commits++;
      return true;
    },
    isContextLost: () => state.lost,
    onContextLost: (handler) => void lost.push(handler),
    onContextRestored: (handler) => void restored.push(handler),
    dispose() {
      state.disposed = true;
    },
  };
  return {
    view,
    state,
    lose() {
      state.lost = true;
      for (const handler of lost) handler();
    },
    restore() {
      state.lost = false;
      for (const handler of restored) handler();
    },
  };
}

/** The projectM module's surface, recording every call. */
function fakeModule(rejected = new Set<string>()) {
  const calls: string[] = [];
  const files = new Map<string, Uint8Array>();
  let heap = new Uint8Array(1 << 16);
  let next = 8;
  let handles = 0;
  const strings = new Map<number, string>();
  const module: ProjectMModule = {
    GL: {
      registerContext(_gl, attributes) {
        calls.push(
          `register ${String(attributes.majorVersion)}.${String(attributes.minorVersion)}`,
        );
        return ++handles;
      },
      makeContextCurrent(handle) {
        calls.push(`current ${String(handle)}`);
        return true;
      },
      deleteContext(handle) {
        calls.push(`delete ${String(handle)}`);
      },
    },
    get HEAPU8() {
      return heap;
    },
    FS: {
      mkdir(path) {
        calls.push(`mkdir ${path}`);
      },
      writeFile(path, data) {
        files.set(path, data.slice());
      },
    },
    _malloc(size) {
      const at = next;
      next += size;
      if (next > heap.length) {
        const grown = new Uint8Array(next * 2);
        grown.set(heap);
        heap = grown;
      }
      return at;
    },
    _free() {},
    lengthBytesUTF8: (text) => new TextEncoder().encode(text).length,
    stringToUTF8(text, at) {
      strings.set(at, text);
    },
    _pm_create(width, height) {
      calls.push(`create ${String(width)}x${String(height)}`);
      return 0;
    },
    _pm_destroy() {
      calls.push("destroy");
    },
    _pm_resize(width, height) {
      calls.push(`resize ${String(width)}x${String(height)}`);
    },
    _pm_load_preset(at, smooth) {
      const text = strings.get(at) ?? "";
      calls.push(`load ${text} ${String(smooth)}`);
      return rejected.has(text) ? 1 : 0;
    },
    _pm_pcm_u8_mono(at, count) {
      calls.push(`pcm ${String(count)} ${String(heap[at])}`);
    },
    _pm_render() {
      calls.push("render");
    },
    _pm_set_soft_cut(seconds) {
      calls.push(`soft-cut ${String(seconds)}`);
    },
    _pm_set_texture_path(at) {
      calls.push(`textures ${String(strings.get(at))}`);
    },
  };
  return { module, calls, files };
}

async function install(rejected?: Set<string>) {
  const gl = fakeView();
  const pm = fakeModule(rejected);
  const loaded: number[] = [];
  const failed: Array<[number, string]> = [];
  const fatal: string[] = [];
  let frames = 0;
  const opened: WorkerWebGLOptions[] = [];
  const options: ProjectMHostOptions = {
    moduleUrl: "https://example.test/vendor/projectm/projectm.mjs",
    width: 64,
    height: 48,
    onFrame: () => frames++,
    onPresetLoaded: (index) => loaded.push(index),
    onPresetFailed: (index, reason) => failed.push([index, reason]),
    onFatal: (text) => fatal.push(text),
    openWebGL: (_surface, _attributes, webgl) => {
      return fixturePromise(() => {
        opened.push(webgl);
        return gl.view;
      });
    },
    createModule: () => fixturePromise(() => pm.module),
  };
  const surface = { fake: "offscreen" } as unknown as WorkerSurfaceValue;
  const host = await installProjectMWorkerHost(surface, options);
  return { host, gl, pm, loaded, failed, fatal, opened, frames: () => frames };
}

test("the host binds projectM to a WebGL2 context", async () => {
  const { pm, opened } = await install();
  expect(opened).toEqual([{ version: 2 }]);
  // Presets blend over three seconds (Winamp's soft cut).
  expect(pm.calls).toEqual(["register 2.0", "current 1", "create 64x48", "soft-cut 3"]);
});

test("no WebGL2 is a readable refusal", async () => {
  const pm = fakeModule();
  const refused = installProjectMWorkerHost({ fake: true } as unknown as WorkerSurfaceValue, {
    moduleUrl: "x",
    width: 1,
    height: 1,
    onFrame() {},
    onPresetLoaded() {},
    onPresetFailed() {},
    onFatal() {},
    openWebGL: () => fixturePromise(() => null),
    createModule: () => fixturePromise(() => pm.module),
  });
  {
    expect(refused).rejects.toThrow("MilkDrop needs WebGL2");
    await Promise.resolve();
  }
});

test("textures go into the module's file system and its search path", async () => {
  const { host, pm } = await install();
  host.setTextures([{ path: "textures/clouds.jpg", bytes: new Uint8Array([1, 2, 3]) }]);
  expect(pm.files.get("/textures/clouds.jpg")).toEqual(new Uint8Array([1, 2, 3]));
  expect(pm.calls).toContain("textures /textures");
});

test("a frame feeds the samples, renders and commits", async () => {
  const { host, pm, gl, frames } = await install();
  host.addAudio(new Uint8Array([200, 1, 2]));
  expect(host.render()).toBe(true);
  expect(pm.calls.slice(-2)).toEqual(["pcm 3 200", "render"]);
  expect(gl.state.commits).toBe(1);
  expect(frames()).toBe(1);
});

test("a rejected preset reports failure and keeps the current one", async () => {
  const { host, loaded, failed } = await install(new Set(["bad"]));
  host.load(4, "good", true);
  host.load(5, "bad", false);
  expect(loaded).toEqual([4]);
  expect(failed).toEqual([[5, "projectM could not read the preset"]]);
});

test("a lost context stops drawing; a restored one rebuilds projectM and reloads the preset", async () => {
  const { host, gl, pm, loaded, frames } = await install();
  host.setTextures([{ path: "textures/a.jpg", bytes: new Uint8Array([9]) }]);
  host.load(3, "preset three", true);
  gl.lose();
  const before = pm.calls.length;
  expect(host.render()).toBe(false);
  expect(pm.calls.slice(before)).toEqual([]);
  gl.restore();
  expect(pm.calls.slice(before)).toEqual([
    // The old instance goes while the lost context is current (its GL calls
    // are no-ops there), never against the new one.
    "destroy",
    "delete 1",
    "register 2.0",
    "current 2",
    "create 64x48",
    // A restored projectM blends like the first one.
    "soft-cut 3",
    "textures /textures",
    "load preset three 0",
    "render",
  ]);
  expect(loaded).toEqual([3, 3]);
  // The restored picture is drawn at once, so a parked loop starts again.
  expect(frames()).toBe(1);
});

test("a preset chosen while the context is lost is the one a restore loads", async () => {
  const { host, gl, pm, loaded, failed } = await install();
  host.load(3, "preset three", true);
  gl.lose();
  const before = pm.calls.length;
  host.load(5, "preset five", true);
  // Nothing reaches projectM while its context is gone.
  expect(pm.calls.slice(before)).toEqual([]);
  gl.restore();
  expect(pm.calls.slice(before)).toContain("load preset five 0");
  expect(pm.calls.slice(before)).not.toContain("load preset three 0");
  expect(loaded).toEqual([3, 5]);
  expect(failed).toEqual([]);
});

test("resize follows the surface and projectM", async () => {
  const { host, gl, pm } = await install();
  host.resize(300, 120);
  expect(gl.state.size).toEqual([300, 120]);
  expect(pm.calls.at(-1)).toBe("resize 300x120");
});

test("dispose destroys projectM and releases the context", async () => {
  const { host, gl, pm } = await install();
  host.dispose();
  expect(pm.calls.at(-1)).toBe("destroy");
  expect(gl.state.disposed).toBe(true);
  expect(host.render()).toBe(false);
});

test("an engine that fails to load releases the context it opened", async () => {
  const gl = fakeView();
  const failing = installProjectMWorkerHost({ fake: true } as unknown as WorkerSurfaceValue, {
    moduleUrl: "x",
    width: 1,
    height: 1,
    onFrame() {},
    onPresetLoaded() {},
    onPresetFailed() {},
    onFatal() {},
    openWebGL: () => fixturePromise(() => gl.view),
    createModule: () => {
      return fixturePromise(() => {
        throw new Error("MilkDrop's engine did not load (404)");
      });
    },
  });
  {
    expect(failing).rejects.toThrow("did not load (404)");
    await Promise.resolve();
  }
  expect(gl.state.disposed).toBe(true);
});
