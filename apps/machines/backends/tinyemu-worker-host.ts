// The pinned TinyEMU build's worker ABI (vendor/tinyemu/src/pcemu.c and
// pclib.js). Keep the actual module and its receivers: memory growth replaces
// HEAPU8, and Emscripten's FS and ccall operate on their original module.
import factory from "../../../vendor/tinyemu/tinyemu-riscv64.mjs";

export interface TinyEmuOptions {
  wasmBinary?: Uint8Array;
  pcCols: number;
  pcRows: number;
  pcOnConsole(bytes: Uint8Array<ArrayBuffer>): void;
  pcOnNetTx(frame: Uint8Array<ArrayBuffer>): void;
  pcOn9pRequest(queue: number, descriptor: number, bytes: Uint8Array<ArrayBuffer>): void;
  pcOnDiskActivity(): void;
  print(text: string): void;
  printErr(text: string): void;
}

export interface TinyEmuModule {
  readonly HEAPU8: Uint8Array;
  readonly FS: {
    mkdir(path: string): unknown;
    writeFile(path: string, bytes: Uint8Array): void;
  };
  ccall(name: "malloc", result: "number", types: ["number"], args: [number]): number;
  ccall(name: "free", result: null, types: ["number"], args: [number]): void;
  ccall(name: "pc_disk_dirty_count", result: "number", types: [], args: []): number;
  ccall(
    name: "pc_disk_apply_dirty" | "pc_disk_export_dirties",
    result: "number",
    types: ["number", "number", "number"],
    args: [number, number, number],
  ): number;
  ccall(
    name: "pc_vm_start" | "pc_vm_reset",
    result: "number",
    types: ["number", "string", "number", "number"],
    args: [number, string, number, number],
  ): number;
  ccall(
    name: "pc_console_queue" | "pc_net_rx",
    result: null,
    types: ["array", "number"],
    args: [Uint8Array, number],
  ): void;
  ccall(
    name: "pc_9p_reply",
    result: null,
    types: ["number", "number", "number", "number"],
    args: [number, number, number, number],
  ): void;
  ccall(
    name: "pc_console_resize" | "pc_vm_pause" | "pc_vm_resume",
    result: null,
    types: [],
    args: [],
  ): void;
}

export async function createTinyEmu(options: TinyEmuOptions): Promise<TinyEmuModule> {
  const create: unknown = factory;
  if (typeof create !== "function") throw new TypeError("TinyEMU factory is unavailable");
  // The default export is the checked-in Emscripten module factory.
  const load = create as (options: TinyEmuOptions) => Promise<unknown>;
  const loaded: unknown = await load(options);
  return admitTinyEmuModule(loaded);
}

/** Admit the pinned module without wrapping receivers or snapshotting its heap. */
export function admitTinyEmuModule(loaded: unknown): TinyEmuModule {
  if (
    typeof loaded !== "object" ||
    loaded === null ||
    !("HEAPU8" in loaded) ||
    !(loaded.HEAPU8 instanceof Uint8Array) ||
    !("ccall" in loaded) ||
    typeof loaded.ccall !== "function" ||
    !("FS" in loaded) ||
    typeof loaded.FS !== "object" ||
    loaded.FS === null ||
    !("mkdir" in loaded.FS) ||
    typeof loaded.FS.mkdir !== "function" ||
    !("writeFile" in loaded.FS) ||
    typeof loaded.FS.writeFile !== "function"
  ) {
    throw new TypeError("TinyEMU module does not provide the pinned worker ABI");
  }
  // Runtime admission verifies the available entry points; their C argument
  // and return ABI is fixed by the checked-in pcemu.c exports above.
  return loaded as TinyEmuModule;
}
