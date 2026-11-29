// Pinned QEMU wasm worker ABI: vendor/qemu/wasm-display.patch and the
// generated Emscripten FS. Preserve module/FS receivers and the live heap.
export interface QemuFileContents {
  length: number;
  get?: (index: number) => number | undefined;
}
export interface QemuStream {
  node: QemuFileNode;
}
export type QemuRead = (
  stream: QemuStream,
  buffer: Uint8Array,
  offset: number,
  length: number,
  position: number,
) => number;
export type QemuWrite = (
  stream: QemuStream,
  buffer: Uint8Array,
  offset: number,
  length: number,
  position: number,
  canOwn?: boolean,
) => number;
export interface QemuStreamOps {
  read?: QemuRead;
  write?: QemuWrite;
  [key: string]: unknown;
}
export interface QemuFileNode {
  stream_ops: QemuStreamOps;
  contents?: Uint8Array | QemuFileContents | null;
  _cbDiskAct?: boolean;
}
export interface QemuFs {
  mkdir(path: string): unknown;
  writeFile(path: string, bytes: Uint8Array): void;
  readFile(path: string): Uint8Array<ArrayBuffer>;
  unlink(path: string): void;
  lookupPath(path: string): { node: QemuFileNode };
  createFile(
    parent: string,
    name: string,
    properties: { isDevice: boolean },
    canRead: boolean,
    canWrite: boolean,
  ): QemuFileNode;
}
export interface QemuOptions {
  arguments: string[];
  mainScriptUrlOrBlob: string;
  locateFile(path: string): string | URL;
  print(text: string): void;
  printErr(text: string): void;
  preRun: ((module: { FS: QemuFs }) => void)[];
}
export interface QemuModule {
  readonly HEAPU8: Uint8Array;
  readonly FS: QemuFs;
  _qemu_wasm_clip_owns(): number;
  ccall(name: "qemu_wasm_qcode", result: "number", types: ["string"], args: [string]): number;
  _qemu_wasm_chr_in_buf(arg0: number): number;
  _qemu_wasm_chr_in_head(arg0: number): number;
  _qemu_wasm_chr_in_set_head(arg0: number, arg1: number): void;
  _qemu_wasm_chr_in_tail(arg0: number): number;
  _qemu_wasm_chr_out_buf(arg0: number): number;
  _qemu_wasm_chr_out_head(arg0: number): number;
  _qemu_wasm_chr_out_set_tail(arg0: number, arg1: number): void;
  _qemu_wasm_chr_out_tail(arg0: number): number;
  _qemu_wasm_chr_ring_size(): number;
  _qemu_wasm_clip_in_buf(): number;
  _qemu_wasm_clip_out_buf(): number;
  _qemu_wasm_clip_out_len(): number;
  _qemu_wasm_clip_out_seq(): number;
  _qemu_wasm_display_fb(): number;
  _qemu_wasm_display_height(): number;
  _qemu_wasm_display_seq(): number;
  _qemu_wasm_display_width(): number;
  _qemu_wasm_input(arg0: number, arg1: number, arg2: number): void;
  _qemu_wasm_net_rx_full(): number;
  _qemu_wasm_net_rx_push(arg0: number): void;
  _qemu_wasm_net_rx_slot(): number;
  _qemu_wasm_net_tx_head(): number;
  _qemu_wasm_net_tx_len(arg0: number): number;
  _qemu_wasm_net_tx_set_tail(arg0: number): void;
  _qemu_wasm_net_tx_slot(arg0: number): number;
  _qemu_wasm_save_status(): number;
}

export interface QemuAudioModule extends QemuModule {
  _qemu_wasm_audio_out_buf(): number;
  _qemu_wasm_audio_out_channels(): number;
  _qemu_wasm_audio_out_freq(): number;
  _qemu_wasm_audio_out_head(): number;
  _qemu_wasm_audio_out_set_tail(arg0: number): void;
  _qemu_wasm_audio_out_tail(): number;
  _qemu_wasm_audio_ring_size(): number;
}
export interface QemuVsockModule extends QemuModule {
  _qemu_wasm_vsock_ring_slots(): number;
  _qemu_wasm_vsock_rx_full(): number;
  _qemu_wasm_vsock_rx_push(arg0: number): void;
  _qemu_wasm_vsock_rx_slot(): number;
  _qemu_wasm_vsock_tx_head(): number;
  _qemu_wasm_vsock_tx_len(arg0: number): number;
  _qemu_wasm_vsock_tx_set_tail(arg0: number): void;
  _qemu_wasm_vsock_tx_slot(arg0: number): number;
}

export const QEMU_WORKER_EXPORTS = [
  "_qemu_wasm_clip_owns",
  "_qemu_wasm_chr_in_buf",
  "_qemu_wasm_chr_in_head",
  "_qemu_wasm_chr_in_set_head",
  "_qemu_wasm_chr_in_tail",
  "_qemu_wasm_chr_out_buf",
  "_qemu_wasm_chr_out_head",
  "_qemu_wasm_chr_out_set_tail",
  "_qemu_wasm_chr_out_tail",
  "_qemu_wasm_chr_ring_size",
  "_qemu_wasm_clip_in_buf",
  "_qemu_wasm_clip_out_buf",
  "_qemu_wasm_clip_out_len",
  "_qemu_wasm_clip_out_seq",
  "_qemu_wasm_display_fb",
  "_qemu_wasm_display_height",
  "_qemu_wasm_display_seq",
  "_qemu_wasm_display_width",
  "_qemu_wasm_input",
  "_qemu_wasm_net_rx_full",
  "_qemu_wasm_net_rx_push",
  "_qemu_wasm_net_rx_slot",
  "_qemu_wasm_net_tx_head",
  "_qemu_wasm_net_tx_len",
  "_qemu_wasm_net_tx_set_tail",
  "_qemu_wasm_net_tx_slot",
  "_qemu_wasm_save_status",
] as const;

export async function createQemu(url: string, options: QemuOptions): Promise<QemuModule> {
  const imported: unknown = await import(/* @vite-ignore */ url);
  if (
    typeof imported !== "object" ||
    imported === null ||
    !("default" in imported) ||
    typeof imported.default !== "function"
  ) {
    throw new TypeError("QEMU module factory is unavailable");
  }
  // The checked-in Emscripten factory supplies FS to its preRun callbacks.
  const factory = imported.default as (options: QemuOptions) => Promise<unknown>;
  return admitQemuModule(await factory(options));
}

/** Validate exports without copying the module, FS, or its replaceable heap. */
export function admitQemuModule(module: unknown): QemuModule {
  if (
    typeof module !== "object" ||
    module === null ||
    !("HEAPU8" in module) ||
    !(module.HEAPU8 instanceof Uint8Array) ||
    !("FS" in module) ||
    typeof module.FS !== "object" ||
    module.FS === null ||
    !("ccall" in module) ||
    typeof module.ccall !== "function"
  ) {
    throw new TypeError("QEMU module does not provide the pinned worker ABI");
  }
  for (const name of QEMU_WORKER_EXPORTS) {
    if (!(name in module) || typeof Reflect.get(module, name) !== "function")
      throw new TypeError(`QEMU module is missing ${name}`);
  }
  for (const name of ["mkdir", "writeFile", "readFile", "unlink", "lookupPath", "createFile"]) {
    if (typeof Reflect.get(module.FS, name) !== "function")
      throw new TypeError(`QEMU FS is missing ${name}`);
  }
  // Entry-point admission above plus the C/FS signatures of the pinned build.
  return module as QemuModule;
}

export const QEMU_AUDIO_EXPORTS = [
  "_qemu_wasm_audio_out_buf",
  "_qemu_wasm_audio_out_channels",
  "_qemu_wasm_audio_out_freq",
  "_qemu_wasm_audio_out_head",
  "_qemu_wasm_audio_out_set_tail",
  "_qemu_wasm_audio_out_tail",
  "_qemu_wasm_audio_ring_size",
] as const;
const admittedAUDIO = new WeakSet<QemuModule>();
/** Admit an optional backend at its first use; other architectures need only core. */
export function qemuAudioModule(module: QemuModule): QemuAudioModule {
  if (!admittedAUDIO.has(module)) {
    for (const name of QEMU_AUDIO_EXPORTS) {
      if (typeof Reflect.get(module, name) !== "function")
        throw new TypeError(`QEMU module is missing ${name}`);
    }
    admittedAUDIO.add(module);
  }
  return module as QemuAudioModule;
}

export const QEMU_VSOCK_EXPORTS = [
  "_qemu_wasm_vsock_ring_slots",
  "_qemu_wasm_vsock_rx_full",
  "_qemu_wasm_vsock_rx_push",
  "_qemu_wasm_vsock_rx_slot",
  "_qemu_wasm_vsock_tx_head",
  "_qemu_wasm_vsock_tx_len",
  "_qemu_wasm_vsock_tx_set_tail",
  "_qemu_wasm_vsock_tx_slot",
] as const;
const admittedVSOCK = new WeakSet<QemuModule>();
/** Admit an optional backend at its first use; other architectures need only core. */
export function qemuVsockModule(module: QemuModule): QemuVsockModule {
  if (!admittedVSOCK.has(module)) {
    for (const name of QEMU_VSOCK_EXPORTS) {
      if (typeof Reflect.get(module, name) !== "function")
        throw new TypeError(`QEMU module is missing ${name}`);
    }
    admittedVSOCK.add(module);
  }
  return module as QemuVsockModule;
}
