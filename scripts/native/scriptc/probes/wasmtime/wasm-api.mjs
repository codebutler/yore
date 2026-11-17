// The WebAssembly JavaScript API for scriptc builds, over Wasmtime.
//
// scriptc's own WebAssembly translates modules ahead of time and refuses bytes
// it did not see at build time. This implementation compiles at run time with
// Wasmtime (yore-native's `yw_*` exports, bound in wasm-ffi.ts), so downloaded
// and generated modules work. It is JavaScript because the API's values are
// dynamic (numbers, bigints, functions or null); its callers are JavaScript too.
//
// Values cross through a per-thread scratch buffer of 8-byte slots viewed in
// place. Modules and shared memories are process-wide: posted to another
// worker they arrive as plain `{ __yw, id }` records, and `reviveWasm` turns
// them back into objects there. Everything else belongs to its thread.

import { createRequire } from "node:module";
import * as yw from "./wasm-ffi.ts";

/** @typedef {(...args:unknown[])=>unknown} WasmFunction */
/** @typedef {number|bigint|WasmFunction|null} WasmValue */
/** @typedef {{fn:WasmFunction,params:number[],results:number[],name:string,calls:number}} HostEntry */
/** @typedef {{kind:string,params?:number[],results?:number[],value?:number}} ExternType */
/** @typedef {{module:string,name:string,type:ExternType}} ModuleImport */
/** @typedef {{name:string,type:ExternType}} ModuleExport */
/** @typedef {{imports:ModuleImport[],exports:ModuleExport[]}} ModuleShape */
/** @typedef {ArrayBufferLike|ArrayBufferView|null|undefined} BufferSource */
/** @typedef {{__yw:"module",id:number}} ModuleRecord */
/** @typedef {{__yw:"memory",id:number}|{__yw?:undefined,initial:number,maximum?:number,shared?:boolean}} MemoryDescriptor */
/** @typedef {{__yw:"table",id:number}|{__yw?:undefined,initial:number,maximum?:number,element:string}} TableDescriptor */
/** @typedef {{__yw:"global",id:number,code:number}|{__yw?:undefined,value:string,mutable?:boolean}} GlobalDescriptor */
/** @typedef {{__yw:"tag",id:number}|{__yw?:undefined,parameters:string[]}} TagDescriptor */
/** @type {unknown} */
const ffi = createRequire(import.meta.url)("node:ffi");
/** @param {bigint} pointer @param {number} length */
function ffiBuffer(pointer, length) {
  if (
    typeof ffi !== "object" ||
    ffi === null ||
    !("toArrayBuffer" in ffi) ||
    typeof ffi.toArrayBuffer !== "function"
  )
    throw new TypeError("node:ffi has no toArrayBuffer provider");
  /** @type {unknown} */
  const value = Reflect.apply(ffi.toArrayBuffer, ffi, [pointer, length, false]);
  if (!(value instanceof ArrayBuffer) && !(value instanceof SharedArrayBuffer))
    throw new TypeError("node:ffi returned no borrowed buffer");
  return value;
}
/** @param {unknown} value @returns {value is WasmFunction} */
function isFunction(value) {
  return typeof value === "function";
}
/** Normal JavaScript indexed reads box primitive values; only null and
 * undefined cannot be indexed. Every indexed result remains unknown.
 * @param {unknown} value @returns {value is {[index:number]:unknown}} */
function isIndexed(value) {
  return value !== null && value !== undefined;
}

const T_I32 = 0;
const T_I64 = 1;
const T_F32 = 2;
const T_F64 = 3;
const T_FUNCREF = 5;
const K_FUNC = 0;
const K_MEMORY = 1;
const K_TABLE = 2;
const K_GLOBAL = 3;
const K_TAG = 4;
const NO_MEMORY = -2147483648;

// 65536 slots of 8 bytes: yore-native's SCRATCH_SLOTS.
const scratch = new DataView(ffiBuffer(yw.scratch(), 8 * 65536));
const decoder = new TextDecoder();

function lastError() {
  const out = new Uint8Array(yw.errorLen());
  yw.errorCopy(out);
  return decoder.decode(out);
}

export class CompileError extends Error {}
export class LinkError extends Error {}
export class RuntimeError extends Error {}

// Exported functions: one JavaScript wrapper per function id on this thread.
/** @type {Map<number,WasmFunction>} */
const wrappers = new Map();
/** @type {Map<unknown,number>} */
const idsOfWrappers = new Map();

/** @param {unknown} value */
function funcIdOf(value) {
  if (value === null || value === undefined) return -1;
  const id = idsOfWrappers.get(value);
  if (id === undefined)
    throw new TypeError("a reference slot only takes exported wasm functions or null");
  return id;
}

/** @param {number} slot @param {number} code @param {unknown} value */
function writeValue(slot, code, value) {
  const at = slot * 8;
  if (code === T_I32) {
    scratch.setInt32(at, Number(value) | 0, true);
    scratch.setInt32(at + 4, 0, true);
  } else if (code === T_I64) {
    // JavaScript BigInt performs ToPrimitive, including custom Symbol.toPrimitive objects.
    // @ts-expect-error The library signature excludes unknown inputs accepted by the intrinsic runtime coercion.
    scratch.setBigInt64(at, typeof value === "bigint" ? value : BigInt(value), true);
  } else if (code === T_F32) {
    scratch.setFloat32(at, Number(value), true);
    scratch.setInt32(at + 4, 0, true);
  } else if (code === T_F64) {
    scratch.setFloat64(at, Number(value), true);
  } else if (code === T_FUNCREF) {
    scratch.setBigInt64(at, BigInt(funcIdOf(value)), true);
  } else {
    scratch.setBigInt64(at, -1n, true);
  }
}

/** @param {number} slot @param {number} code @returns {WasmValue} */
function readValue(slot, code) {
  const at = slot * 8;
  if (code === T_I32) return scratch.getInt32(at, true);
  if (code === T_I64) return scratch.getBigInt64(at, true);
  if (code === T_F32) return scratch.getFloat32(at, true);
  if (code === T_F64) return scratch.getFloat64(at, true);
  if (code === T_FUNCREF) {
    const id = Number(scratch.getBigInt64(at, true));
    return id < 0 ? null : exportedFunction(id);
  }
  return null;
}

// Host functions: one handler per thread, dispatching by host id. The handler
// answers 1 only when the host function completed; anything else traps the
// guest. A worker that is terminated mid-call never returns from its JS, and
// the callback then answers the runtime's default 0: the guest must not run on
// as if the call had succeeded.
/** @type {HostEntry[]} */
const hostFunctions = [];
/** @type {unknown} */
let pendingError = null;
let handlerInstalled = false;

/** @param {number} hostId */
function hostHandler(hostId) {
  const host = hostFunctions[hostId];
  if (CALL_STATS) {
    host.calls++;
    if (++callTotal % 100000 === 0) reportCalls();
  }
  try {
    const args = [];
    for (let i = 0; i < host.params.length; i++) args.push(readValue(i, host.params[i]));
    const result = host.fn(...args);
    if (host.results.length === 1) writeValue(0, host.results[0], result);
    else if (host.results.length) {
      if (!isIndexed(result)) throw new TypeError("Host multi-result cannot be indexed");
      for (let i = 0; i < host.results.length; i++) writeValue(i, host.results[i], result[i]);
    }
    return 1;
  } catch (error) {
    pendingError = error;
    return 2;
  }
}

// YW_CALLSTATS=1 counts host calls per import and prints the busiest every
// 100,000 calls on this thread.
const CALL_STATS = typeof process !== "undefined" && Boolean(process.env.YW_CALLSTATS);
let callTotal = 0;

function reportCalls() {
  const rows = hostFunctions
    .map(/** @returns {[number,string]} */ (h) => [h.calls, h.name])
    .filter((r) => r[0] > 0)
    .sort((a, b) => b[0] - a[0])
    .slice(0, 8)
    .map((r) => `${r[1]}=${String(r[0])}`);
  console.error(`[yw-calls] ${String(callTotal)} ${rows.join(" ")}`);
}

/** @param {WasmFunction} fn @param {number[]} params @param {number[]} results @param {string} name */
function hostFunction(fn, params, results, name) {
  if (!handlerInstalled) {
    yw.setHostHandler(hostHandler);
    handlerInstalled = true;
  }
  hostFunctions.push({ fn, params, results, name: name || "?", calls: 0 });
  const codes = params.concat(results);
  for (let i = 0; i < codes.length; i++) scratch.setBigInt64(i * 8, BigInt(codes[i]), true);
  return yw.funcNewHost(hostFunctions.length - 1, params.length, results.length);
}

/** @param {Error} fallback @returns {unknown} */
function takeError(fallback) {
  const error = pendingError;
  pendingError = null;
  return error !== null ? error : fallback;
}

/** @param {number} id @returns {WasmFunction} */
function exportedFunction(id) {
  const known = wrappers.get(id);
  if (known) return known;
  const shape = yw.funcSignature(id);
  const nparams = shape & 0xffff;
  const nresults = shape >>> 16;
  /** @type {number[]} */
  const params = [];
  /** @type {number[]} */
  const results = [];
  for (let i = 0; i < nparams; i++) params.push(Number(scratch.getBigInt64(i * 8, true)));
  for (let i = 0; i < nresults; i++)
    results.push(Number(scratch.getBigInt64((nparams + i) * 8, true)));
  /** @param {...unknown} args */
  const wrapper = (...args) => {
    for (let i = 0; i < params.length; i++)
      writeValue(i, params[i], args[i] === undefined ? 0 : args[i]);
    if (yw.funcCall(id) !== 0) throw takeError(new RuntimeError(lastError()));
    if (results.length === 0) return undefined;
    if (results.length === 1) return readValue(0, results[0]);
    const list = [];
    for (let i = 0; i < results.length; i++) list.push(readValue(i, results[i]));
    return list;
  };
  wrappers.set(id, wrapper);
  idsOfWrappers.set(wrapper, id);
  return wrapper;
}

// ── Module ──────────────────────────────────────────────────────────────────
/** @param {unknown} value @returns {value is Record<string,unknown>} */
function isObject(value) {
  return typeof value === "object" && value !== null;
}
/** @param {unknown} value @returns {value is ModuleRecord} */
function isModuleRecord(value) {
  return isObject(value) && value.__yw === "module" && typeof value.id === "number";
}
/** @param {unknown} value @returns {value is number[]} */
function isCodes(value) {
  return Array.isArray(value) && value.every((code) => typeof code === "number");
}
/** @param {unknown} value @returns {value is ExternType} */
function isExternType(value) {
  return (
    isObject(value) &&
    typeof value.kind === "string" &&
    (value.params === undefined || isCodes(value.params)) &&
    (value.results === undefined || isCodes(value.results)) &&
    (value.value === undefined || typeof value.value === "number")
  );
}
/** @param {unknown} value @returns {value is ModuleShape} */
function isModuleShape(value) {
  return (
    isObject(value) &&
    Array.isArray(value.imports) &&
    Array.isArray(value.exports) &&
    value.imports.every(
      (entry) =>
        isObject(entry) &&
        typeof entry.module === "string" &&
        typeof entry.name === "string" &&
        isExternType(entry.type),
    ) &&
    value.exports.every(
      (entry) => isObject(entry) && typeof entry.name === "string" && isExternType(entry.type),
    )
  );
}
/** @type {Map<number,ModuleShape>} */
const shapes = new Map();
/** @param {number} id */
function shapeOf(id) {
  let shape = shapes.get(id);
  if (!shape) {
    yw.moduleDescribe(id);
    /** @type {unknown} */
    const parsed = JSON.parse(lastError());
    if (!isModuleShape(parsed)) throw new RuntimeError("Malformed Wasmtime module description");
    shape = parsed;
    shapes.set(id, shape);
  }
  return shape;
}

/** @param {BufferSource} source */
function bytesOf(source) {
  if (source instanceof Uint8Array) return source;
  if (ArrayBuffer.isView(source))
    return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  if (source == null) return new Uint8Array(0);
  return new Uint8Array(source);
}

export class Module {
  /** @param {BufferSource|ModuleRecord} source */
  constructor(source) {
    /** @type {"module"} */
    this.__yw = "module";
    if (isModuleRecord(source)) {
      this.id = source.id;
      return;
    }
    const bytes = bytesOf(source);
    const t0 = CALL_STATS ? performance.now() : 0;
    const id = yw.moduleCompile(bytes);
    if (CALL_STATS)
      console.error(
        `[yw-compile] ${String(bytes.length)} bytes in ${String(Math.round(performance.now() - t0))} ms`,
      );
    if (id < 0) throw new CompileError(lastError());
    this.id = id;
  }
  /** @param {Module} module */
  static imports(module) {
    return shapeOf(module.id).imports.map((i) => ({
      module: i.module,
      name: i.name,
      kind: i.type.kind,
    }));
  }
  /** @param {Module} module */
  static exports(module) {
    return shapeOf(module.id).exports.map((e) => ({ name: e.name, kind: e.type.kind }));
  }
  static customSections() {
    return [];
  }
}

// ── Memory ──────────────────────────────────────────────────────────────────
export class Memory {
  // Private, so a Memory posted to another thread carries only its id.
  /** @type {ArrayBufferLike|null} */
  #view = null;
  #size = -1n;
  /** @param {MemoryDescriptor} descriptor */
  constructor(descriptor) {
    /** @type {"memory"} */
    this.__yw = "memory";
    if (descriptor.__yw === "memory") {
      this.id = descriptor.id;
      return;
    }
    const maximum = descriptor.maximum === undefined ? -1 : descriptor.maximum;
    const id = yw.memoryNew(descriptor.initial, maximum, descriptor.shared ? 1 : 0);
    if (id === NO_MEMORY) throw new RangeError(lastError());
    this.id = id;
  }
  /** A borrowed view of the memory; a new one after the memory grows. */
  get buffer() {
    const size = yw.memorySize(this.id);
    if (this.#view === null || size !== this.#size) {
      this.#size = size;
      this.#view = ffiBuffer(yw.memoryData(this.id), Number(size));
    }
    return this.#view;
  }
  /** @param {number} delta */
  grow(delta) {
    const previous = yw.memoryGrow(this.id, delta);
    if (previous < 0n) throw new RangeError(lastError());
    this.#view = null;
    return Number(previous);
  }
  /** Atomics.notify on a shared memory, through Wasmtime's wait queue. */
  /** @param {number|bigint} byteOffset @param {number} [count] */
  notify(byteOffset, count = 1) {
    return yw.memoryNotify(this.id, BigInt(byteOffset), count);
  }
  /** Atomics.wait on a shared memory, through Wasmtime's wait queue. */
  /** @param {number|bigint} byteOffset @param {number} expected @param {number} [timeoutMs] */
  wait32(byteOffset, expected, timeoutMs = Infinity) {
    const ns = timeoutMs === Infinity ? -1n : BigInt(Math.round(timeoutMs * 1e6));
    const r = yw.memoryWait32(this.id, BigInt(byteOffset), expected | 0, ns);
    if (r < 0) throw new RangeError(lastError());
    return r === 0 ? "ok" : r === 1 ? "not-equal" : "timed-out";
  }
}

// ── Table ───────────────────────────────────────────────────────────────────
export class Table {
  /** @param {TableDescriptor} descriptor */
  constructor(descriptor) {
    /** @type {"table"} */
    this.__yw = "table";
    if (descriptor.__yw === "table") {
      this.id = descriptor.id;
      return;
    }
    const element = descriptor.element === "externref" ? 6 : T_FUNCREF;
    const maximum = descriptor.maximum === undefined ? -1 : descriptor.maximum;
    const id = yw.tableNew(element, descriptor.initial, maximum);
    if (id < 0) throw new RangeError(lastError());
    this.id = id;
  }
  get length() {
    return Number(yw.tableSize(this.id));
  }
  /** @param {number|bigint} index */
  get(index) {
    const id = yw.tableGet(this.id, BigInt(index));
    if (id === -2n) throw new RangeError("table index out of bounds");
    return id < 0n ? null : exportedFunction(Number(id));
  }
  /** @param {number|bigint} index @param {unknown} [value] */
  set(index, value = null) {
    if (yw.tableSet(this.id, BigInt(index), BigInt(funcIdOf(value))) !== 0)
      throw new RangeError(lastError());
  }
  /** @param {number|bigint} delta @param {unknown} [init] */
  grow(delta, init = null) {
    const previous = yw.tableGrow(this.id, BigInt(delta), BigInt(funcIdOf(init)));
    if (previous < 0n) throw new RangeError(lastError());
    return Number(previous);
  }
}

// ── Global ──────────────────────────────────────────────────────────────────
/** @type {Record<string,number|undefined>} */
const VALUE_CODES = {
  i32: T_I32,
  i64: T_I64,
  f32: T_F32,
  f64: T_F64,
  anyfunc: T_FUNCREF,
  funcref: T_FUNCREF,
};
/** @type {Array<string|undefined>} */
const VALUE_NAMES = ["i32", "i64", "f32", "f64"];

export class Global {
  /** @param {GlobalDescriptor} descriptor @param {unknown} [value] */
  constructor(descriptor, value) {
    /** @type {"global"} */
    this.__yw = "global";
    if (descriptor.__yw === "global") {
      this.id = descriptor.id;
      this._code = descriptor.code;
      return;
    }
    const code = VALUE_CODES[descriptor.value];
    if (code === undefined) throw new TypeError(`unsupported global type ${descriptor.value}`);
    const initial =
      value !== undefined ? value : code === T_I64 ? 0n : code === T_FUNCREF ? null : 0;
    writeValue(0, code, initial);
    const id = yw.globalNew(code, descriptor.mutable ? 1 : 0);
    if (id < 0) throw new TypeError(lastError());
    this.id = id;
    this._code = code;
  }
  get value() {
    yw.globalGet(this.id);
    return readValue(0, this._code);
  }
  /** @param {unknown} v */
  set value(v) {
    writeValue(0, this._code, v);
    if (yw.globalSet(this.id) !== 0) throw new TypeError(lastError());
  }
  valueOf() {
    return this.value;
  }
}

// ── Tag ─────────────────────────────────────────────────────────────────────
// WebAssembly.Tag requires constructor/instance identity for import validation.
// oxlint-disable-next-line typescript/no-extraneous-class
export class Tag {
  /** @param {TagDescriptor} descriptor */
  constructor(descriptor) {
    /** @type {"tag"} */
    this.__yw = "tag";
    if (descriptor.__yw === "tag") {
      this.id = descriptor.id;
      return;
    }
    const codes = descriptor.parameters.map((name) => {
      const code = VALUE_CODES[name];
      if (code === undefined) throw new TypeError(`unsupported tag parameter ${name}`);
      return code;
    });
    for (let i = 0; i < codes.length; i++) scratch.setBigInt64(i * 8, BigInt(codes[i]), true);
    const id = yw.tagNew(codes.length);
    if (id < 0) throw new TypeError(lastError());
    this.id = id;
  }
}

// ── Instance ────────────────────────────────────────────────────────────────
/** @param {ModuleImport} imp @param {unknown} value @returns {[number,number]} */
function importPair(imp, value) {
  const type = imp.type;
  if (type.kind === "function") {
    if (!isFunction(value))
      throw new LinkError(`import ${imp.module}.${imp.name} must be a function`);
    if (!type.params || !type.results) throw new LinkError("Function import lacks signature codes");
    const wasmId = idsOfWrappers.get(value);
    return [
      K_FUNC,
      wasmId !== undefined ? wasmId : hostFunction(value, type.params, type.results, imp.name),
    ];
  }
  if (type.kind === "memory") {
    if (!(value instanceof Memory))
      throw new LinkError(`import ${imp.module}.${imp.name} must be a WebAssembly.Memory`);
    return [K_MEMORY, value.id];
  }
  if (type.kind === "table") {
    if (!(value instanceof Table))
      throw new LinkError(`import ${imp.module}.${imp.name} must be a WebAssembly.Table`);
    return [K_TABLE, value.id];
  }
  if (type.kind === "global") {
    if (value instanceof Global) return [K_GLOBAL, value.id];
    const g = new Global(
      {
        value: (type.value === undefined ? undefined : VALUE_NAMES[type.value]) || "i32",
        mutable: false,
      },
      value,
    );
    return [K_GLOBAL, g.id];
  }
  if (type.kind === "tag") {
    if (!(value instanceof Tag))
      throw new LinkError(`import ${imp.module}.${imp.name} must be a WebAssembly.Tag`);
    return [K_TAG, value.id];
  }
  throw new LinkError(`unsupported import kind ${type.kind}`);
}

// WebAssembly.Instance is a branded constructor API, including instanceof checks.
// oxlint-disable-next-line typescript/no-extraneous-class
export class Instance {
  /** @param {Module} module @param {Record<string,Record<string,unknown>|undefined>} [importObject] */
  constructor(module, importObject = {}) {
    const shape = shapeOf(module.id);
    const pairs = shape.imports.map((imp) => {
      const namespace = importObject[imp.module];
      return importPair(imp, namespace === undefined ? undefined : namespace[imp.name]);
    });
    for (let i = 0; i < pairs.length; i++) {
      scratch.setBigInt64(i * 16, BigInt(pairs[i][0]), true);
      scratch.setBigInt64(i * 16 + 8, BigInt(pairs[i][1]), true);
    }
    const instance = yw.instantiate(module.id);
    if (instance < 0) throw takeError(new LinkError(lastError()));
    /** @type {Record<string,unknown>} */
    const exportsObject = {};
    const exported = [];
    for (let i = 0; i < shape.exports.length; i++) {
      exported.push({
        e: shape.exports[i],
        kind: Number(scratch.getBigInt64(i * 16, true)),
        id: Number(scratch.getBigInt64(i * 16 + 8, true)),
      });
    }
    for (const { e, kind, id } of exported) {
      if (kind === K_FUNC) exportsObject[e.name] = exportedFunction(id);
      else if (kind === K_MEMORY) exportsObject[e.name] = new Memory({ __yw: "memory", id });
      else if (kind === K_TABLE) exportsObject[e.name] = new Table({ __yw: "table", id });
      else if (kind === K_GLOBAL) {
        if (e.type.value === undefined) throw new RuntimeError("Global export lacks value code");
        exportsObject[e.name] = new Global({ __yw: "global", id, code: e.type.value });
      } else if (kind === K_TAG) exportsObject[e.name] = new Tag({ __yw: "tag", id });
    }
    this.exports = Object.freeze(exportsObject);
  }
}

// ── module functions ────────────────────────────────────────────────────────
/** @param {BufferSource} source */
export function validate(source) {
  return yw.validate(bytesOf(source)) === 1;
}

// Preserve async construction rejection timing for this historical compiler probe.
/** @param {BufferSource} source */
// oxlint-disable-next-line typescript/require-await
export async function compile(source) {
  return new Module(source);
}

// Preserve async instantiation rejection timing for this historical compiler probe.
/** @param {BufferSource|Module} source @param {Record<string,Record<string,unknown>|undefined>} [importObject] */
// oxlint-disable-next-line typescript/require-await
export async function instantiate(source, importObject) {
  if (source instanceof Module) return new Instance(source, importObject);
  const module = new Module(source);
  return { module, instance: new Instance(module, importObject) };
}

/** Turns `{ __yw, id }` records that crossed a thread back into objects. A
 *  received message is a fresh clone, so plain objects are revived in place. */
/** @param {unknown} value @returns {unknown} */
export function reviveWasm(value) {
  if (value === null || typeof value !== "object") return value;
  if ("__yw" in value && value.__yw === "module") {
    if (!("id" in value) || typeof value.id !== "number")
      throw new TypeError("Invalid shared module id");
    return new Module({ __yw: "module", id: value.id });
  }
  if ("__yw" in value && value.__yw === "memory") {
    if (!("id" in value) || typeof value.id !== "number")
      throw new TypeError("Invalid shared memory id");
    if (value.id >= 0) throw new TypeError("only a shared WebAssembly.Memory can cross threads");
    return new Memory({ __yw: "memory", id: value.id });
  }
  if (
    ArrayBuffer.isView(value) ||
    value instanceof ArrayBuffer ||
    value instanceof SharedArrayBuffer
  )
    return value;
  // Copies, never writes into the value it was given: a computed-key write on
  // an arbitrary object makes scriptc treat every class instance in the
  // program as a dynamic, key-addressable object (measured: the softmmu pass
  // ran 6.5x slower in any program that imported this module).
  if (Array.isArray(value)) return value.map(reviveWasm);
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, reviveWasm(v)]));
}

export const YoreWebAssembly = {
  Module,
  Instance,
  Memory,
  Table,
  Global,
  Tag,
  CompileError,
  LinkError,
  RuntimeError,
  validate,
  compile,
  instantiate,
};
