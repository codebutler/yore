// Pure marshalling over the stuffit wasm module's C ABI (see
// vendor/stuffit/SOURCE.md for the export list). The caller supplies an
// already-instantiated module's `exports` plus the archive bytes — no fetch,
// Worker, or DOM here — so this same code drives the decode from the worker
// (browser) and from `bun test` (which instantiates the .wasm directly). It
// keeps the ABI logic in one bun-testable place.

// Big-endian OSType u32 → 4-char string; all-NUL means "unset" → "".
function ostype(u) {
  const s = String.fromCharCode((u >>> 24) & 255, (u >>> 16) & 255, (u >>> 8) & 255, u & 255);
  return s === "\0\0\0\0" ? "" : s;
}

/**
 * Open a StuffIt archive from its raw bytes using the wasm exports. Returns a
 * handle with the entry metadata plus lazy fork decompression. Throws if the
 * bytes aren't a supported StuffIt container.
 *
 * @param {any} x - the wasm instance's exports (sit_alloc/sit_open/…)
 * @param {Uint8Array} bytes - the whole archive
 */
export function openWasmArchive(x, bytes) {
  const mem = () => new Uint8Array(x.memory.buffer);
  const readStr = (ptr, len) =>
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
  if (h === 0) throw new Error(err);

  const n = x.sit_count(h);
  const entries = [];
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
    /**
     * Decompress fork `fork` (0 = data, 1 = resource) of entry `index`,
     * returning a fresh copy of the bytes. @returns {Uint8Array<ArrayBuffer>}
     */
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
