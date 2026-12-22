// The pinned Executor Emscripten module ABI. preRun receives the original
// options object after the factory has installed the runtime capabilities.
import type { createVfsFs } from "../../sdk/lib/emscripten-vfs-fs.ts";

type MountFs = Parameters<typeof createVfsFs>[0];
export interface ExecutorFs extends MountFs {
  mkdir(path: string): unknown;
  mkdirTree(path: string): unknown;
  writeFile(path: string, bytes: Uint8Array): void;
  mount(type: unknown, options: object, path: string): unknown;
  syncfs(populate: boolean, done: (error?: unknown) => void): void;
  filesystems?: { IDBFS?: unknown };
}
export interface ExecutorRuntime {
  FS: ExecutorFs;
  IDBFS?: unknown;
  ENV: Record<string, string>;
  readonly HEAPU8: Uint8Array<SharedArrayBuffer>;
  addRunDependency(name: string): void;
  removeRunDependency(name: string): void;
  _yore_mactcp_ring?: () => number;
}
export interface ExecutorModule extends ExecutorRuntime {
  _yore_rootless_table(): number;
  _yore_rootless_ring(): number;
  SDL2?: { audioContext?: { close(): void | Promise<void> } };
  PThread?: { terminateAllThreads?: () => void };
}
export interface ExecutorOptions {
  canvas: object; // opaque SDL canvas capability installed by the worker host
  arguments: string[];
  preRun: Array<() => void>;
  print(text: string): void;
  printErr(text: string): void;
  pcPutScrap(text: string): void;
  pcGetScrapText(): string;
  onExit(): void;
  /** Told how many run dependencies are left whenever the count changes. */
  monitorRunDependencies?(left: number): void;
}
export type ExecutorFactory = (options: ExecutorOptions) => Promise<unknown>;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}
function requireMethod(value: Record<string, unknown>, key: string): void {
  if (typeof value[key] !== "function") throw new TypeError(`Executor module is missing ${key}`);
}

export function executorIdbfs(runtime: ExecutorRuntime): unknown {
  return runtime.IDBFS ?? runtime.FS.filesystems?.IDBFS;
}

export function executorRuntime(value: unknown): ExecutorRuntime {
  if (!record(value) || !record(value.FS) || !record(value.ENV)) {
    throw new TypeError("Executor runtime is missing FS or ENV");
  }
  for (const key of [
    "createNode",
    "isDir",
    "isFile",
    "ErrnoError",
    "mkdir",
    "mkdirTree",
    "writeFile",
    "mount",
    "syncfs",
  ]) {
    requireMethod(value.FS, key);
  }
  const hasIdbfs =
    (value.IDBFS !== undefined && value.IDBFS !== null) ||
    (record(value.FS.filesystems) &&
      value.FS.filesystems.IDBFS !== undefined &&
      value.FS.filesystems.IDBFS !== null);
  if (!hasIdbfs) {
    throw new TypeError("Executor runtime is missing IDBFS");
  }
  if (
    !(value.HEAPU8 instanceof Uint8Array) ||
    !(value.HEAPU8.buffer instanceof SharedArrayBuffer)
  ) {
    throw new TypeError("Executor runtime requires shared linear memory");
  }
  requireMethod(value, "addRunDependency");
  requireMethod(value, "removeRunDependency");
  // The checks establish the available runtime groups; their argument ABI is
  // fixed by the vendored Emscripten/Executor exports, not caller-supplied data.
  return value as unknown as ExecutorRuntime;
}

export function executorModule(value: unknown): ExecutorModule {
  executorRuntime(value);
  if (!record(value)) throw new TypeError("Executor factory returned no module");
  requireMethod(value, "_yore_rootless_table");
  requireMethod(value, "_yore_rootless_ring");
  return value as unknown as ExecutorModule;
}

export async function loadExecutorFactory(): Promise<ExecutorFactory> {
  // A literal specifier, so a packaged desktop compiles the glue in: an
  // ahead-of-time executable (iOS) runs no code read from disk, and refused
  // the computed URL this used to be.
  const loaded: unknown = await import("../../vendor/executor/executor.mjs");
  if (!record(loaded) || typeof loaded.default !== "function") {
    throw new TypeError("Executor vendor module has no factory");
  }
  return loaded.default as ExecutorFactory;
}
