// PDFium's WebAssembly module (vendor/pdfium/pdfium.wasm, the prebuilt
// bblanchon/pdfium-binaries build; see its SOURCE.md) and the imports it
// needs, without the emscripten glue that ships beside it. That glue is a
// classic script that installs a `Module` global, an in-memory file system and
// a TTY; PDFium needs none of them here. It reads every document from memory,
// and the fonts it carries are built in, so it probes for files only to find
// none. So each file-system call answers "no such file" (`-ENOENT`/`EBADF` in
// emscripten's errno numbering), and what PDFium writes to stdout or stderr
// goes to the console.
//
// What must match the glue exactly (vendor/pdfium/fetch.sh's release):
// - i64 arguments arrive as two i32 halves (the build is not BigInt-legal);
// - `invoke_*` runs a table function under emscripten's setjmp/longjmp
//   emulation: `_emscripten_throw_longjmp` throws a number, the invoke
//   restores the stack and calls `setThrew`, and anything else rethrows;
// - `__wasm_call_ctors` runs before any other export.
// A release that imports something new fails to instantiate, naming it.
//
// The module is named by a relative URL ending in `.wasm`, so a packaged
// desktop stages it as a resource and an executable compiled ahead of time
// (iOS) compiles it into its image.

import { isWasmFunction, isWasmMemory, type WasmHost, type WasmMemory } from "../wasm.ts";

/** The vendored module. */
export const PDFIUM_WASM_URL = new URL("../../../vendor/pdfium/pdfium.wasm", import.meta.url);

/** Emscripten's errno values (not Linux's). */
const EBADF = 8;
const ENOENT = 44;

/** A function export, called with numbers and answering a number. */
type Call = (...args: number[]) => number;

/** The exports the engine calls. */
const EXPORTS = [
  "malloc",
  "free",
  "FPDF_InitLibrary",
  "FPDF_LoadMemDocument",
  "FPDF_GetLastError",
  "FPDF_CloseDocument",
  "FPDF_GetPageCount",
  "FPDF_GetPageSizeByIndexF",
  "FPDF_LoadPage",
  "FPDF_ClosePage",
  "FPDF_GetPageWidthF",
  "FPDF_GetPageHeightF",
  "FPDF_PageToDevice",
  "FPDF_RenderPageBitmap",
  "FPDFBitmap_CreateEx",
  "FPDFBitmap_FillRect",
  "FPDFBitmap_GetBuffer",
  "FPDFBitmap_GetStride",
  "FPDFBitmap_Destroy",
  "FPDFText_LoadPage",
  "FPDFText_ClosePage",
  "FPDFText_CountChars",
  "FPDFText_GetUnicode",
  "FPDFText_IsGenerated",
  "FPDFText_GetLooseCharBox",
  "FPDFText_GetCharAngle",
  "FPDFBookmark_GetFirstChild",
  "FPDFBookmark_GetNextSibling",
  "FPDFBookmark_GetTitle",
  "FPDFBookmark_GetDest",
  "FPDFBookmark_GetAction",
  "FPDFAction_GetType",
  "FPDFAction_GetDest",
  "FPDFDest_GetDestPageIndex",
] as const;

export type PdfiumExport = (typeof EXPORTS)[number];

/** An instantiated PDFium: its exports by name, and its heap. */
export interface Pdfium {
  readonly fn: Readonly<Record<PdfiumExport, Call>>;
  /** The heap as bytes (a fresh view whenever the memory has grown: never
   *  keep one across a call that may allocate). */
  readonly bytes: () => Uint8Array;
  /** The heap as a DataView, little-endian, likewise fresh. */
  readonly view: () => DataView;
  /** Allocates `size` bytes (throws when PDFium is out of memory). */
  readonly alloc: (size: number) => number;
  /** Copies `data` into a new allocation. */
  readonly allocBytes: (data: Uint8Array) => number;
  /** A NUL-terminated UTF-8 copy of `text` in a new allocation. */
  readonly allocString: (text: string) => number;
}

/** What the module prints, by line (`stream` 1 is stdout, 2 stderr). */
export type PdfiumLog = (stream: 1 | 2, line: string) => void;

export async function loadPdfium(
  host: WasmHost,
  log: PdfiumLog = (stream, line) => {
    console.warn(`[pdfium] ${stream === 2 ? "stderr" : "stdout"}: ${line}`);
  },
  url: URL = PDFIUM_WASM_URL,
): Promise<Pdfium> {
  let memory: WasmMemory | null = null;
  let heap: Uint8Array = new Uint8Array(0);
  let dataView = new DataView(new ArrayBuffer(0));
  const bytes = (): Uint8Array => {
    if (!memory) throw new Error("pdfium.wasm: called before it was instantiated");
    if (heap.buffer !== memory.buffer) heap = new Uint8Array(memory.buffer);
    return heap;
  };
  const view = (): DataView => {
    if (!memory) throw new Error("pdfium.wasm: called before it was instantiated");
    if (dataView.buffer !== memory.buffer) dataView = new DataView(memory.buffer);
    return dataView;
  };
  const decoder = new TextDecoder();
  const cString = (ptr: number): string => {
    const all = bytes();
    let end = ptr;
    while (end < all.length && all[end] !== 0) end++;
    return decoder.decode(all.subarray(ptr, end));
  };

  // The exports the imports call back into (setjmp/longjmp, the heap).
  let table: { get(index: number): unknown } | null = null;
  let stackSave: Call | null = null;
  let stackRestore: Call | null = null;
  let setThrew: Call | null = null;
  let growMemory: ((pages: number) => void) | null = null;

  function invoke(index: number, ...args: number[]): number {
    if (!table || !stackSave || !stackRestore || !setThrew)
      throw new Error("pdfium.wasm: called before it was instantiated");
    const sp = stackSave();
    try {
      const target = table.get(index);
      if (!isWasmFunction(target)) throw new Error(`pdfium.wasm: no function at ${String(index)}`);
      // A table function of wasm values; its result is a number or nothing.
      const result: unknown = (target as Call)(...args);
      return typeof result === "number" ? result : 0;
    } catch (error) {
      stackRestore(sp);
      // A longjmp is the number `_emscripten_throw_longjmp` threw.
      if (typeof error !== "number") throw error;
      setThrew(1, 0);
      return 0;
    }
  }

  // Lines written to stdout/stderr, until their newline.
  const pending: Record<1 | 2, string> = { 1: "", 2: "" };
  function fdWrite(fd: number, iov: number, iovcnt: number, written: number): number {
    if (fd !== 1 && fd !== 2) return EBADF;
    const data = view();
    let total = 0;
    let text = "";
    for (let i = 0; i < iovcnt; i++) {
      const ptr = data.getUint32(iov + i * 8, true);
      const length = data.getUint32(iov + i * 8 + 4, true);
      text += decoder.decode(bytes().subarray(ptr, ptr + length));
      total += length;
    }
    const lines = (pending[fd] + text).split("\n");
    pending[fd] = lines.pop() ?? "";
    for (const line of lines) log(fd, line);
    view().setUint32(written, total, true);
    return 0;
  }

  function writeTm(tm: number, date: Date, utc: boolean): void {
    const data = view();
    const year = utc ? date.getUTCFullYear() : date.getFullYear();
    const start = utc ? Date.UTC(year, 0, 1) : new Date(year, 0, 1).getTime();
    const fields = utc
      ? [
          date.getUTCSeconds(),
          date.getUTCMinutes(),
          date.getUTCHours(),
          date.getUTCDate(),
          date.getUTCMonth(),
          year - 1900,
          date.getUTCDay(),
        ]
      : [
          date.getSeconds(),
          date.getMinutes(),
          date.getHours(),
          date.getDate(),
          date.getMonth(),
          year - 1900,
          date.getDay(),
        ];
    fields.forEach((value, i) => {
      data.setInt32(tm + i * 4, value, true);
    });
    data.setInt32(tm + 28, Math.floor((date.getTime() - start) / 86_400_000), true);
    if (utc) return;
    data.setInt32(tm + 36, -date.getTimezoneOffset() * 60, true);
    const winter = new Date(year, 0, 1).getTimezoneOffset();
    const summer = new Date(year, 6, 1).getTimezoneOffset();
    const dst = summer !== winter && date.getTimezoneOffset() === Math.min(winter, summer);
    data.setInt32(tm + 32, dst ? 1 : 0, true);
  }

  /** An i64 from its two i32 halves, as the glue reads one. */
  const i64 = (low: number, high: number): number => (low >>> 0) + high * 4294967296;
  const fail = (errno: number) => (): number => -errno;

  const env = {
    emscripten_resize_heap(requested: number): number {
      if (!memory || !growMemory) return 0;
      const size = memory.buffer.byteLength;
      const want = requested >>> 0;
      const max = 2147483648;
      if (want > max) return 0;
      for (let cut = 1; cut <= 4; cut *= 2) {
        const over = Math.min(size * (1 + 0.2 / cut), want + 100663296);
        const target = Math.min(max, Math.ceil(Math.max(want, over) / 65536) * 65536);
        try {
          growMemory(Math.ceil((target - size) / 65536));
          return 1;
        } catch {
          // Try a smaller step.
        }
      }
      return 0;
    },
    _emscripten_memcpy_js(dest: number, src: number, count: number): void {
      bytes().copyWithin(dest, src, src + count);
    },
    _abort_js(): void {
      throw new Error("PDFium aborted");
    },
    emscripten_date_now: (): number => Date.now(),
    _tzset_js(timezone: number, daylight: number, stdName: number, dstName: number): void {
      const year = new Date().getFullYear();
      const winter = new Date(year, 0, 1).getTimezoneOffset();
      const summer = new Date(year, 6, 1).getTimezoneOffset();
      const data = view();
      data.setUint32(timezone, Math.max(winter, summer) * 60, true);
      data.setInt32(daylight, winter !== summer ? 1 : 0, true);
      // Zone names PDFium never shows; "UTC" fits the glue's 17 bytes.
      for (const at of [stdName, dstName]) bytes().set([85, 84, 67, 0], at);
    },
    _localtime_js(low: number, high: number, tm: number): void {
      writeTm(tm, new Date(i64(low, high) * 1000), false);
    },
    _gmtime_js(low: number, high: number, tm: number): void {
      writeTm(tm, new Date(i64(low, high) * 1000), true);
    },
    emscripten_err(ptr: number): void {
      log(2, cString(ptr));
    },
    _emscripten_throw_longjmp(): void {
      // The number every invoke_* catches (the glue throws Infinity).
      // oxlint-disable-next-line typescript/only-throw-error -- emscripten's longjmp protocol throws a number
      throw Infinity;
    },
    __syscall_openat: fail(ENOENT),
    __syscall_stat64: fail(ENOENT),
    __syscall_lstat64: fail(ENOENT),
    __syscall_newfstatat: fail(ENOENT),
    __syscall_unlinkat: fail(ENOENT),
    __syscall_rmdir: fail(ENOENT),
    __syscall_fcntl64: fail(EBADF),
    __syscall_ioctl: fail(EBADF),
    __syscall_fstat64: fail(EBADF),
    __syscall_getdents64: fail(EBADF),
    __syscall_ftruncate64: fail(EBADF),
    _mmap_js: fail(EBADF),
    _munmap_js: fail(EBADF),
    invoke_ii: (i: number, a: number) => invoke(i, a),
    invoke_iii: (i: number, a: number, b: number) => invoke(i, a, b),
    invoke_iiii: (i: number, a: number, b: number, c: number) => invoke(i, a, b, c),
    invoke_iiiii: (i: number, a: number, b: number, c: number, d: number) => invoke(i, a, b, c, d),
    invoke_iiiiiii: (i: number, a: number, b: number, c: number, d: number, e: number, f: number) =>
      invoke(i, a, b, c, d, e, f),
    invoke_vi: (i: number, a: number): void => {
      invoke(i, a);
    },
    invoke_vii: (i: number, a: number, b: number): void => {
      invoke(i, a, b);
    },
    invoke_viii: (i: number, a: number, b: number, c: number): void => {
      invoke(i, a, b, c);
    },
  };
  const wasi = {
    environ_sizes_get(count: number, size: number): number {
      view().setUint32(count, 0, true);
      view().setUint32(size, 0, true);
      return 0;
    },
    environ_get: (): number => 0,
    fd_write: fdWrite,
    // WASI calls answer a positive errno.
    fd_read: (): number => EBADF,
    fd_close: (): number => EBADF,
    fd_sync: (): number => EBADF,
    fd_seek: (): number => EBADF,
  };

  const instance = await host.instantiate(url, { env, wasi_snapshot_preview1: wasi });
  const exports = instance.exports;
  const exported = (name: string): Call => {
    const value = exports[name];
    if (!isWasmFunction(value)) throw new Error(`pdfium.wasm exports no function ${name}`);
    // A function of wasm numbers; each caller reads its number result.
    return value as Call;
  };
  const mem = exports["memory"];
  if (!isWasmMemory(mem)) throw new Error("pdfium.wasm exports no memory");
  memory = mem;
  const grow = (mem as { grow?: unknown }).grow;
  if (typeof grow !== "function") throw new Error("pdfium.wasm's memory cannot grow");
  growMemory = (pages) => {
    Reflect.apply(grow, mem, [pages]);
  };
  const indirect = exports["__indirect_function_table"];
  if (
    typeof indirect !== "object" ||
    indirect === null ||
    typeof (indirect as { get?: unknown }).get !== "function"
  )
    throw new Error("pdfium.wasm exports no function table");
  table = indirect as { get(index: number): unknown };
  stackSave = exported("emscripten_stack_get_current");
  stackRestore = exported("_emscripten_stack_restore");
  setThrew = exported("setThrew");

  exported("__wasm_call_ctors")();
  const fn = Object.fromEntries(EXPORTS.map((name) => [name, exported(name)])) as Record<
    PdfiumExport,
    Call
  >;
  fn.FPDF_InitLibrary();

  const alloc = (size: number): number => {
    const ptr = fn.malloc(Math.max(1, size));
    if (!ptr) throw new Error("PDFium is out of memory");
    return ptr;
  };
  const encoder = new TextEncoder();
  return {
    fn,
    bytes,
    view,
    alloc,
    allocBytes: (data) => {
      const ptr = alloc(data.length);
      bytes().set(data, ptr);
      return ptr;
    },
    allocString: (text) => {
      const encoded = encoder.encode(text);
      const ptr = alloc(encoded.length + 1);
      const heapBytes = bytes();
      heapBytes.set(encoded, ptr);
      heapBytes[ptr + encoded.length] = 0;
      return ptr;
    },
  };
}
