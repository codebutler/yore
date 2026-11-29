// Pure marshalling over the stuffit wasm module's C ABI (see
// vendor/stuffit/SOURCE.md for the export list). The caller supplies an
// already-instantiated module's `exports` plus the archive bytes — no fetch,
// Worker, or DOM here — so this same code drives the decode from the worker
// (browser) and from `bun test` (which instantiates the .wasm directly). It
// keeps the ABI logic in one bun-testable place.

/** The stuffit wasm module's exports: a flat C ABI over handles and pointers. */
export type StuffitExports = {
  memory: WebAssembly.Memory;
  sit_alloc(len: number): number;
  sit_free(ptr: number, len: number): void;
  sit_open(ptr: number, len: number): number;
  sit_close(handle: number): void;
  sit_error_ptr(): number;
  sit_error_len(): number;
  sit_count(handle: number): number;
  sit_name_ptr(handle: number, index: number): number;
  sit_name_len(handle: number, index: number): number;
  sit_is_folder(handle: number, index: number): number;
  sit_type(handle: number, index: number): number;
  sit_creator(handle: number, index: number): number;
  sit_flags(handle: number, index: number): number;
  sit_data_ulen(handle: number, index: number): number;
  sit_rsrc_ulen(handle: number, index: number): number;
  sit_mtime(handle: number, index: number): number;
  sit_fork(handle: number, index: number, fork: number): number;
  sit_out_len(): number;
};

const EXPORTED_FUNCTIONS = [
  "sit_alloc",
  "sit_free",
  "sit_open",
  "sit_close",
  "sit_error_ptr",
  "sit_error_len",
  "sit_count",
  "sit_name_ptr",
  "sit_name_len",
  "sit_is_folder",
  "sit_type",
  "sit_creator",
  "sit_flags",
  "sit_data_ulen",
  "sit_rsrc_ulen",
  "sit_mtime",
  "sit_fork",
  "sit_out_len",
] as const;

function hasStuffitAbi(exports: WebAssembly.Exports): exports is StuffitExports {
  return (
    exports.memory instanceof WebAssembly.Memory &&
    EXPORTED_FUNCTIONS.every((name) => typeof exports[name] === "function")
  );
}

/** Check that an instantiated module's exports are the stuffit ABI. */
export function stuffitExports(exports: WebAssembly.Exports): StuffitExports {
  if (!hasStuffitAbi(exports)) throw new Error("stuffit.wasm is missing its C ABI exports");
  return exports;
}

/** Retain the decoder boundary's detailed refusal before any C export runs. */
function assertArchiveExports(value: WebAssembly.Exports): asserts value is StuffitExports {
  if (!(value.memory instanceof WebAssembly.Memory))
    throw new Error("StuffIt module is missing its memory export");
  // Keep the original decoder's check order and first-missing-export message.
  for (const name of [
    "sit_alloc",
    "sit_free",
    "sit_open",
    "sit_close",
    "sit_count",
    "sit_fork",
    "sit_out_len",
    "sit_error_ptr",
    "sit_error_len",
    "sit_name_ptr",
    "sit_name_len",
    "sit_is_folder",
    "sit_type",
    "sit_creator",
    "sit_flags",
    "sit_data_ulen",
    "sit_rsrc_ulen",
    "sit_mtime",
  ]) {
    if (typeof value[name] !== "function") throw new Error(`StuffIt module is missing ${name}`);
  }
}

/** One archive entry's metadata, as the decoder reports it. */
export interface SitEntryMeta {
  name: string;
  isFolder: boolean;
  macType: string;
  macCreator: string;
  finderFlags: number;
  dataLen: number;
  rsrcLen: number;
  mtimeMac: number;
}

/** An archive open in the wasm module. */
export interface WasmArchive {
  entries: SitEntryMeta[];
  /**
   * Decompress fork `fork` (0 = data, 1 = resource) of entry `index`,
   * returning a fresh copy of the bytes.
   */
  fork(index: number, fork: number): Uint8Array<ArrayBuffer>;
  close(): void;
}

// Big-endian OSType u32 → 4-char string; all-NUL means "unset" → "".
function ostype(u: number): string {
  const s = String.fromCharCode((u >>> 24) & 255, (u >>> 16) & 255, (u >>> 8) & 255, u & 255);
  return s === "\0\0\0\0" ? "" : s;
}

/**
 * Open a StuffIt archive from its raw bytes using the wasm exports. Returns a
 * handle with the entry metadata plus lazy fork decompression. Throws if the
 * bytes aren't a supported StuffIt container.
 *
 * @param x - the wasm instance's exports (sit_alloc/sit_open/…)
 * @param bytes - the whole archive
 */
export function openWasmArchive(x: WebAssembly.Exports, bytes: Uint8Array): WasmArchive {
  assertArchiveExports(x);
  const mem = () => new Uint8Array(x.memory.buffer);
  const readStr = (ptr: number, len: number) =>
    len ? new TextDecoder().decode(mem().subarray(ptr, ptr + len)) : "";
  const lastError = () => {
    const p = x.sit_error_ptr();
    const l = x.sit_error_len();
    return l ? readStr(p, l) : "unrecognized or unsupported StuffIt archive";
  };

  const p = x.sit_alloc(bytes.length);
  mem().set(bytes, p);
  const h = x.sit_open(p, bytes.length);
  // parse() copies what it needs into owned buffers, so the input is free to
  // release immediately whether or not open succeeded.
  const err = h === 0 ? lastError() : null;
  x.sit_free(p, bytes.length);
  if (h === 0) throw new Error(err ?? undefined);

  const n = x.sit_count(h);
  const entries: SitEntryMeta[] = [];
  for (let i = 0; i < n; i++) {
    entries.push({
      name: readStr(x.sit_name_ptr(h, i), x.sit_name_len(h, i)),
      isFolder: !!x.sit_is_folder(h, i),
      macType: ostype(x.sit_type(h, i) >>> 0),
      macCreator: ostype(x.sit_creator(h, i) >>> 0),
      finderFlags: x.sit_flags(h, i) >>> 0,
      dataLen: x.sit_data_ulen(h, i) >>> 0,
      rsrcLen: x.sit_rsrc_ulen(h, i) >>> 0,
      mtimeMac: x.sit_mtime(h, i) >>> 0,
    });
  }

  return {
    entries,
    fork(index, fork) {
      const ptr = x.sit_fork(h, index, fork === 1 ? 1 : 0);
      if (ptr === 0) throw new Error(lastError());
      const len = x.sit_out_len();
      // .slice copies out of wasm memory (the ptr borrows a one-slot cache).
      return mem().slice(ptr, ptr + len);
    },
    close() {
      x.sit_close(h);
    },
  };
}
