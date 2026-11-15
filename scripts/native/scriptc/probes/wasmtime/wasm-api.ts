// The WebAssembly JavaScript API for scriptc builds, over Wasmtime.
//
// scriptc's own WebAssembly translates modules ahead of time and refuses bytes
// it did not see at build time. This implementation compiles at run time with
// Wasmtime (yore-native's `yw_*` exports, bound in wasm-ffi.ts), so downloaded
// and generated modules work.
//
// Values cross through a per-thread scratch buffer of 8-byte slots viewed in
// place. Modules and shared memories are process-wide: posted to another
// worker they arrive as plain `{ __yw, id }` records, and `reviveWasm` turns
// them back into objects there. Everything else belongs to its thread.

import { createRequire } from "node:module";
import * as yw from "./wasm-ffi.ts";

interface NodeFfi {
  toArrayBuffer(pointer: bigint, length: number, copy: boolean): ArrayBuffer;
}
const ffi = createRequire(import.meta.url)("node:ffi") as NodeFfi;

const T_I32 = 0;
const T_I64 = 1;
const T_F32 = 2;
const T_F64 = 3;
const T_FUNCREF = 5;
const T_EXTERNREF = 6;
const K_FUNC = 0;
const K_MEMORY = 1;
const K_TABLE = 2;
const K_GLOBAL = 3;
const K_TAG = 4;
const NO_MEMORY = -2147483648;

/** An exported wasm function, or a host function an import supplies. Its
 *  arguments and result are WasmValues; the signature does not say so, because
 *  scriptc's compiler loops on a type that refers back to itself. Written as a
 *  method type so it is compared bivariantly: a host function with precise
 *  parameters (`(fd: number) => number`) is an import. */
export type WasmFunction = { bivarianceHack(...args: unknown[]): unknown }["bivarianceHack"];
/** A value a wasm function takes or returns. `null` is a null reference. */
export type WasmValue = number | bigint | WasmFunction | null;
/** A wasm export handed to another module as an import, as itself. scriptc's
 *  typed view of a function is a new function, and only the export itself
 *  links wasm to wasm; this carries the export through typed code untouched. */
export class ExportRef {
  readonly value: unknown;
  constructor(value: unknown) {
    this.value = value;
  }
}
/** A host function given as an import. `Function` as well as WasmFunction:
 *  scriptc compiles a record of typed functions (`(id: number) => void`) only
 *  into `Function` slots, and a typed caller's import record is one. */
// oxlint-disable-next-line typescript/no-unsafe-function-type -- pinned scriptc lowers typed import records only into Function slots
export type HostFunction = WasmFunction | Function;
export type ImportValue =
  | HostFunction
  | Memory
  | Table
  | Global
  | Tag
  | ExportRef
  | number
  | bigint;
export type ImportObject = Record<string, Record<string, ImportValue>>;
export type ValueTypeName = "i32" | "i64" | "f32" | "f64" | "anyfunc" | "funcref" | "externref";
// The type names of the browser's WebAssembly namespace, so a module written
// against lib.dom can `import * as WebAssembly` from here unchanged.
export type ModuleImports = Record<string, ImportValue>;
export type Imports = Record<string, ModuleImports>;
/** An export: a WasmFunction, Memory, Table, Global or Tag. `unknown` because
 *  scriptc cannot represent a union of a function and classes. */
export type ExportValue = unknown;
export type Exports = Record<string, ExportValue>;
export type AddressValue = number | bigint;

// 65536 slots of 8 bytes: yore-native's SCRATCH_SLOTS.
const scratch = new DataView(ffi.toArrayBuffer(yw.scratch(), 8 * 65536, false));
const decoder = new TextDecoder();

function lastError(): string {
  const out = new Uint8Array(yw.errorLen());
  yw.errorCopy(out);
  return decoder.decode(out);
}

export class CompileError extends Error {}
export class LinkError extends Error {}
export class RuntimeError extends Error {}

/** A wasm exception that reached JavaScript. Guest exceptions currently trap
 *  instead (a RuntimeError), so none is ever made; the class exists for
 *  `instanceof` checks written against the browser's API. */
export class Exception extends Error {
  is(_tag: Tag): boolean {
    return false;
  }
  getArg(_tag: Tag, _index: number): unknown {
    return undefined;
  }
}

// Exported functions: one wrapper per function id on this thread.
const wrappers = new Map<number, WasmFunction>();
const idsOfWrappers = new Map<unknown, number>();

function funcIdOf(value: unknown): number {
  if (value === null || value === undefined) return -1;
  const id = typeof value === "function" ? idsOfWrappers.get(value) : undefined;
  if (id === undefined)
    throw new TypeError("a reference slot only takes exported wasm functions or null");
  return id;
}

function numberOf(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return 0;
}

function writeValue(slot: number, code: number, value: unknown): void {
  const at = slot * 8;
  if (code === T_I32) {
    scratch.setInt32(at, numberOf(value) | 0, true);
    scratch.setInt32(at + 4, 0, true);
  } else if (code === T_I64) {
    scratch.setBigInt64(
      at,
      typeof value === "bigint" ? value : BigInt(Math.trunc(numberOf(value))),
      true,
    );
  } else if (code === T_F32) {
    scratch.setFloat32(at, numberOf(value), true);
    scratch.setInt32(at + 4, 0, true);
  } else if (code === T_F64) {
    scratch.setFloat64(at, numberOf(value), true);
  } else if (code === T_FUNCREF) {
    scratch.setBigInt64(at, BigInt(funcIdOf(value)), true);
  } else {
    scratch.setBigInt64(at, -1n, true);
  }
}

function readValue(slot: number, code: number): WasmValue {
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
interface HostEntry {
  // Function: what both kinds of HostFunction are, so `apply` takes either.
  // oxlint-disable-next-line typescript/no-unsafe-function-type -- exact Wasmtime host ABI slot accepts either typed scriptc functions or WasmFunction
  fn: Function;
  /** The call with its arguments read from scratch, made once per import at
   *  link time with the arity's typed view: a typed call, where `apply` on a
   *  `Function` runs in scriptc's dynamic tier (an argument array walked by an
   *  iterator, its keys formatted with snprintf: 23% of a suspending Wren host
   *  call's time). NO_INVOKE past MAX_TYPED_ARITY, which keeps `apply`. */
  invoke: () => unknown;
  params: number[];
  results: number[];
  name: string;
  calls: number;
  ms: number;
}
const hostFunctions: HostEntry[] = [];
let pendingError: unknown = null;
let handlerInstalled = false;

// YW_CALLSTATS=1 counts and times host calls per import, prints the costliest
// every 5,000 calls on this thread (YW_CALLSTATS_EVERY), and times each compile.
const CALL_STATS = typeof process !== "undefined" && Boolean(process.env.YW_CALLSTATS);
let callTotal = 0;
const REPORT_EVERY = CALL_STATS ? Number(process.env.YW_CALLSTATS_EVERY || 5000) : 0;

let hostMs = 0;

function reportCalls(): void {
  // Plain loops: scriptc refuses the generic array methods over HostEntry
  // in some programs (SC1090 in the Linux runtime's build).
  const used: HostEntry[] = [];
  for (const h of hostFunctions) if (h.calls > 0) used.push(h);
  used.sort((a, b) => b.ms - a.ms);
  const rows: string[] = [];
  for (let i = 0; i < used.length && i < 8; i++) {
    const h = used[i];
    if (!h) throw new Error("Missing used host entry");
    rows.push(`${h.name}=${String(h.calls)}/${String(Math.round(h.ms))}ms`);
  }
  console.error(
    `[yw-calls] ${String(callTotal)} calls, ${String(Math.round(hostMs))} ms in host: ${rows.join(" ")}`,
  );
}

function hostHandler(hostId: number): number {
  if (!CALL_STATS) return hostCall(hostId);
  const host = hostFunctions[hostId];
  if (host === undefined) return hostCall(hostId);
  const t = performance.now();
  const status = hostCall(hostId);
  const ms = performance.now() - t;
  host.calls++;
  host.ms += ms;
  hostMs += ms;
  if (++callTotal % REPORT_EVERY === 0) reportCalls();
  return status;
}

function hostCall(hostId: number): number {
  const host = hostFunctions[hostId];
  try {
    if (host === undefined) throw new RuntimeError(`unknown host function ${String(hostId)}`);
    let result: unknown;
    const invoke = host.invoke;
    if (invoke !== NO_INVOKE) result = invoke();
    else {
      const params = host.params;
      const args: WasmValue[] = [];
      for (let i = 0; i < params.length; i++) args.push(readValue(i, signatureCode(params, i)));
      result = host.fn.apply(undefined, args);
    }
    const results = host.results;
    if (results.length === 1) writeValue(0, signatureCode(results, 0), result);
    else if (results.length > 1) {
      const list = result as unknown[];
      for (let i = 0; i < results.length; i++) writeValue(i, signatureCode(results, i), list[i]);
    }
    return 1;
  } catch (error) {
    pendingError = error;
    return 2;
  }
}

// The typed views of a host function, one per arity. A dynamic value becomes
// a typed function in scriptc only by assignment from `any` to a fixed-arity
// type, so each view is made once here, never on the call path.
type V = WasmValue;
const MAX_TYPED_ARITY = 9;
/** Past MAX_TYPED_ARITY: hostCall keeps `apply`. */
const NO_INVOKE = (): unknown => undefined;
// scriptc lowers these fixed-arity calls only through assignment from any.
// The pinned Wasmtime import signature supplies each arity; changing this
// compiler bridge needs native validation rather than a new TypeScript view.
/* oxlint-disable typescript/no-unsafe-assignment */
function typedInvoke(fn: unknown, params: number[]): () => unknown {
  // oxlint-disable-next-line typescript/no-explicit-any -- the one route scriptc compiles from a dynamic function to a typed one
  const dynamic: any = fn;
  const p = params;
  const a = (i: number): V => readValue(i, signatureCode(p, i));
  switch (p.length) {
    case 0: {
      const f: () => unknown = dynamic;
      return () => f();
    }
    case 1: {
      const f: (a0: V) => unknown = dynamic;
      return () => f(a(0));
    }
    case 2: {
      const f: (a0: V, a1: V) => unknown = dynamic;
      return () => f(a(0), a(1));
    }
    case 3: {
      const f: (a0: V, a1: V, a2: V) => unknown = dynamic;
      return () => f(a(0), a(1), a(2));
    }
    case 4: {
      const f: (a0: V, a1: V, a2: V, a3: V) => unknown = dynamic;
      return () => f(a(0), a(1), a(2), a(3));
    }
    case 5: {
      const f: (a0: V, a1: V, a2: V, a3: V, a4: V) => unknown = dynamic;
      return () => f(a(0), a(1), a(2), a(3), a(4));
    }
    case 6: {
      const f: (a0: V, a1: V, a2: V, a3: V, a4: V, a5: V) => unknown = dynamic;
      return () => f(a(0), a(1), a(2), a(3), a(4), a(5));
    }
    case 7: {
      const f: (a0: V, a1: V, a2: V, a3: V, a4: V, a5: V, a6: V) => unknown = dynamic;
      return () => f(a(0), a(1), a(2), a(3), a(4), a(5), a(6));
    }
    case 8: {
      const f: (a0: V, a1: V, a2: V, a3: V, a4: V, a5: V, a6: V, a7: V) => unknown = dynamic;
      return () => f(a(0), a(1), a(2), a(3), a(4), a(5), a(6), a(7));
    }
    case MAX_TYPED_ARITY: {
      const f: (a0: V, a1: V, a2: V, a3: V, a4: V, a5: V, a6: V, a7: V, a8: V) => unknown = dynamic;
      return () => f(a(0), a(1), a(2), a(3), a(4), a(5), a(6), a(7), a(8));
    }
    default:
      return NO_INVOKE;
  }
}

/* oxlint-enable typescript/no-unsafe-assignment */

function hostFunction(fn: HostFunction, params: number[], results: number[], name: string): number {
  if (!handlerInstalled) {
    yw.setHostHandler(hostHandler);
    handlerInstalled = true;
  }
  hostFunctions.push({
    fn,
    invoke: typedInvoke(fn, params),
    params,
    results,
    name,
    calls: 0,
    ms: 0,
  });
  for (let i = 0; i < params.length; i++)
    scratch.setBigInt64(i * 8, BigInt(signatureCode(params, i)), true);
  for (let i = 0; i < results.length; i++)
    scratch.setBigInt64((params.length + i) * 8, BigInt(signatureCode(results, i)), true);
  return yw.funcNewHost(hostFunctions.length - 1, params.length, results.length);
}

function takeError(fallback: Error): unknown {
  const error = pendingError;
  pendingError = null;
  return error !== null ? error : fallback;
}

function exportedFunction(id: number): WasmFunction {
  const known = wrappers.get(id);
  if (known) return known;
  const shape = yw.funcSignature(id);
  const nparams = shape & 0xffff;
  const nresults = shape >>> 16;
  const params: number[] = [];
  const results: number[] = [];
  for (let i = 0; i < nparams; i++) params.push(Number(scratch.getBigInt64(i * 8, true)));
  for (let i = 0; i < nresults; i++)
    results.push(Number(scratch.getBigInt64((nparams + i) * 8, true)));
  const wrapper: WasmFunction = (...args: unknown[]): unknown => {
    for (let i = 0; i < params.length; i++)
      writeValue(i, signatureCode(params, i), i < args.length ? args[i] : 0);
    if (yw.funcCall(id) !== 0) throw takeError(new RuntimeError(lastError()));
    if (results.length === 0) return undefined;
    if (results.length === 1) return readValue(0, signatureCode(results, 0));
    const list: WasmValue[] = [];
    for (let i = 0; i < results.length; i++) list.push(readValue(i, signatureCode(results, i)));
    return list;
  };
  wrappers.set(id, wrapper);
  idsOfWrappers.set(wrapper, id);
  return wrapper;
}

// ── Module ──────────────────────────────────────────────────────────────────
interface ExternType {
  kind: string;
  params?: number[];
  results?: number[];
  value?: number;
}
interface ModuleImport {
  module: string;
  name: string;
  type: ExternType;
}
interface ModuleExport {
  name: string;
  type: ExternType;
}
interface ModuleShape {
  imports: ModuleImport[];
  exports: ModuleExport[];
}

const shapes = new Map<number, ModuleShape>();
function shapeOf(id: number): ModuleShape {
  let shape = shapes.get(id);
  if (!shape) {
    yw.moduleDescribe(id);
    shape = JSON.parse(lastError()) as ModuleShape;
    shapes.set(id, shape);
  }
  return shape;
}

/** Module bytes: a Uint8Array or an ArrayBuffer. Typed `unknown` and checked
 *  here, because scriptc cannot compile a union of the two. */
export type BufferSource = unknown;

function bytesOf(source: BufferSource): Uint8Array {
  if (source instanceof Uint8Array) return source;
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  throw new TypeError("module bytes must be a Uint8Array or an ArrayBuffer");
}

/** The record a Module, Memory, Table, Global or Tag crosses threads as. */
export interface WasmRecord {
  __yw: "module" | "memory" | "table" | "global" | "tag";
  id: number;
  code?: number;
}

// Descriptors come from JavaScript callers in many shapes (extra fields such
// as memory64's `address`, sizes as numbers or bigints), so constructors take
// them as `unknown` and read each field through these checked helpers.
function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;
}
function sizeField(value: unknown, name: string, fallback: number): number {
  const v = field(value, name);
  if (typeof v === "number") return v;
  if (typeof v === "bigint") return Number(v);
  return fallback;
}
function idOf(record: unknown): number {
  return sizeField(record, "id", -1);
}

function isRecord(value: unknown, kind: WasmRecord["__yw"]): value is WasmRecord {
  if (typeof value !== "object" || value === null) return false;
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) return false;
  return Reflect.get(value, "__yw") === kind;
}

export class Module {
  readonly __yw = "module";
  readonly id: number;
  constructor(source: BufferSource) {
    if (isRecord(source, "module")) {
      this.id = idOf(source);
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
  static imports(module: unknown): { module: string; name: string; kind: string }[] {
    if (!(module instanceof Module))
      throw new TypeError("WebAssembly.Module.imports(): argument 0 must be a WebAssembly.Module");
    return shapeOf(module.id).imports.map((i) => ({
      module: i.module,
      name: i.name,
      kind: i.type.kind,
    }));
  }
  static exports(module: unknown): { name: string; kind: string }[] {
    if (!(module instanceof Module))
      throw new TypeError("WebAssembly.Module.exports(): argument 0 must be a WebAssembly.Module");
    return shapeOf(module.id).exports.map((e) => ({ name: e.name, kind: e.type.kind }));
  }
  static customSections(): ArrayBuffer[] {
    return [];
  }
}

// ── Memory ──────────────────────────────────────────────────────────────────
export interface MemoryDescriptor {
  initial: number;
  maximum?: number;
  shared?: boolean;
}

export class Memory {
  readonly __yw = "memory";
  readonly id: number;
  // Private, so a Memory posted to another thread carries only its id.
  #view: ArrayBuffer | null = null;
  #size = -1n;
  constructor(descriptor: unknown) {
    if (isRecord(descriptor, "memory")) {
      this.id = idOf(descriptor);
      return;
    }
    const id = yw.memoryNew(
      sizeField(descriptor, "initial", 0),
      sizeField(descriptor, "maximum", -1),
      field(descriptor, "shared") ? 1 : 0,
    );
    if (id === NO_MEMORY) throw new RangeError(lastError());
    this.id = id;
  }
  /** A borrowed view of the memory; a new one after the memory grows. */
  get buffer(): ArrayBuffer {
    const size = yw.memorySize(this.id);
    if (this.#view === null || size !== this.#size) {
      this.#size = size;
      this.#view = ffi.toArrayBuffer(yw.memoryData(this.id), Number(size), false);
    }
    return this.#view;
  }
  grow(delta: number): number {
    const previous = yw.memoryGrow(this.id, delta);
    if (previous < 0n) throw new RangeError(lastError());
    this.#view = null;
    return Number(previous);
  }
  /** Atomics.notify on a shared memory, through Wasmtime's wait queue. */
  notify(byteOffset: number, count = 1): number {
    return yw.memoryNotify(this.id, BigInt(byteOffset), count);
  }
  /** Atomics.wait on a shared memory, through Wasmtime's wait queue. */
  wait32(
    byteOffset: number,
    expected: number,
    timeoutMs = Infinity,
  ): "ok" | "not-equal" | "timed-out" {
    const ns = timeoutMs === Infinity ? -1n : BigInt(Math.round(timeoutMs * 1e6));
    const r = yw.memoryWait32(this.id, BigInt(byteOffset), expected | 0, ns);
    if (r < 0) throw new RangeError(lastError());
    return r === 0 ? "ok" : r === 1 ? "not-equal" : "timed-out";
  }
}

// ── Table ───────────────────────────────────────────────────────────────────
export interface TableDescriptor {
  element: "anyfunc" | "funcref" | "externref";
  initial: number;
  maximum?: number;
}

export class Table {
  readonly __yw = "table";
  readonly id: number;
  constructor(descriptor: unknown) {
    if (isRecord(descriptor, "table")) {
      this.id = idOf(descriptor);
      return;
    }
    const element = field(descriptor, "element") === "externref" ? T_EXTERNREF : T_FUNCREF;
    const id = yw.tableNew(
      element,
      sizeField(descriptor, "initial", 0),
      sizeField(descriptor, "maximum", -1),
    );
    if (id < 0) throw new RangeError(lastError());
    this.id = id;
  }
  get length(): number {
    return Number(yw.tableSize(this.id));
  }
  get(index: number): WasmFunction | null {
    const id = yw.tableGet(this.id, BigInt(index));
    if (id === -2n) throw new RangeError("table index out of bounds");
    return id < 0n ? null : exportedFunction(Number(id));
  }
  set(index: number, value: unknown = null): void {
    if (yw.tableSet(this.id, BigInt(index), BigInt(funcIdOf(value))) !== 0)
      throw new RangeError(lastError());
  }
  grow(delta: number, init: WasmFunction | null = null): number {
    const previous = yw.tableGrow(this.id, BigInt(delta), BigInt(funcIdOf(init)));
    if (previous < 0n) throw new RangeError(lastError());
    return Number(previous);
  }
}

// ── Global ──────────────────────────────────────────────────────────────────
function valueCode(name: string): number {
  switch (name) {
    case "i32":
      return T_I32;
    case "i64":
      return T_I64;
    case "f32":
      return T_F32;
    case "f64":
      return T_F64;
    case "anyfunc":
    case "funcref":
      return T_FUNCREF;
    case "externref":
      return T_EXTERNREF;
  }
  return -1;
}
const VALUE_NAMES: ValueTypeName[] = ["i32", "i64", "f32", "f64"];

export interface GlobalDescriptor {
  value: ValueTypeName;
  mutable?: boolean;
}

/** A numeric global. Not generic (scriptc compiles no generic class values),
 *  and numeric only: a reference-typed global is refused at construction. */
export class Global {
  readonly __yw = "global";
  readonly id: number;
  readonly code: number;
  constructor(descriptor: unknown, value?: unknown) {
    if (isRecord(descriptor, "global")) {
      this.id = idOf(descriptor);
      this.code = sizeField(descriptor, "code", T_I32);
      return;
    }
    const type = field(descriptor, "value");
    const code = valueCode(typeof type === "string" ? type : "");
    if (code < 0 || code === T_FUNCREF || code === T_EXTERNREF)
      throw new TypeError(`unsupported global type ${String(type)}`);
    const initial = value !== undefined ? value : code === T_I64 ? 0n : 0;
    writeValue(0, code, initial);
    const id = yw.globalNew(code, field(descriptor, "mutable") ? 1 : 0);
    if (id < 0) throw new TypeError(lastError());
    this.id = id;
    this.code = code;
  }
  get value(): number | bigint {
    yw.globalGet(this.id);
    const value = readValue(0, this.code);
    if (typeof value !== "number" && typeof value !== "bigint")
      throw new TypeError("reference-typed globals are not supported");
    return value;
  }
  set value(v: number | bigint) {
    writeValue(0, this.code, v);
    if (yw.globalSet(this.id) !== 0) throw new TypeError(lastError());
  }
  valueOf(): number | bigint {
    return this.value;
  }
}

// ── Tag ─────────────────────────────────────────────────────────────────────
export interface TagDescriptor {
  parameters: ValueTypeName[];
}

export class Tag {
  readonly __yw = "tag";
  readonly id: number;
  constructor(descriptor: unknown) {
    if (isRecord(descriptor, "tag")) {
      this.id = idOf(descriptor);
      return;
    }
    const list = field(descriptor, "parameters");
    const parameters: string[] = Array.isArray(list) ? list.map((p) => String(p)) : [];
    for (let i = 0; i < parameters.length; i++) {
      const parameter = parameters[i];
      if (parameter === undefined) throw new TypeError("Wasm tag parameter is missing");
      scratch.setBigInt64(i * 8, BigInt(valueCode(parameter)), true);
    }
    const id = yw.tagNew(parameters.length);
    if (id < 0) throw new TypeError(lastError());
    this.id = id;
  }
}

// ── Instance ────────────────────────────────────────────────────────────────
/** An import given as an ExportRef: the export itself, wasm to wasm. */
function exportRefPair(imp: ModuleImport, value: unknown): [number, number] {
  const where = `import ${imp.module}.${imp.name}`;
  if (imp.type.kind === "function") {
    const wasmId = idsOfWrappers.get(value);
    if (wasmId === undefined)
      throw new LinkError(`${where}: an ExportRef must hold a wasm function`);
    return [K_FUNC, wasmId];
  }
  if (value instanceof Memory) return [K_MEMORY, value.id];
  if (value instanceof Table) return [K_TABLE, value.id];
  if (value instanceof Global) return [K_GLOBAL, value.id];
  if (value instanceof Tag) return [K_TAG, value.id];
  throw new LinkError(`${where}: an ExportRef must hold a wasm export`);
}

function isWasmFunction(value: unknown): value is WasmFunction {
  return typeof value === "function";
}

function importPair(imp: ModuleImport, value: unknown): [number, number] {
  const object = typeof value === "object" && value !== null ? value : null;
  if (object instanceof ExportRef) return exportRefPair(imp, object.value);
  const type = imp.type;
  const where = `import ${imp.module}.${imp.name}`;
  if (type.kind === "function") {
    if (!isWasmFunction(value)) throw new LinkError(`${where} must be a function`);
    const wasmId = idsOfWrappers.get(value);
    return [
      K_FUNC,
      wasmId !== undefined
        ? wasmId
        : hostFunction(value, type.params ?? [], type.results ?? [], imp.name),
    ];
  }
  if (type.kind === "global" && (typeof value === "number" || typeof value === "bigint")) {
    const g = new Global({ value: VALUE_NAMES[type.value ?? 0] ?? "i32", mutable: false }, value);
    return [K_GLOBAL, g.id];
  }
  if (type.kind === "memory") {
    if (!(object instanceof Memory)) throw new LinkError(`${where} must be a WebAssembly.Memory`);
    return [K_MEMORY, object.id];
  }
  if (type.kind === "table") {
    if (!(object instanceof Table)) throw new LinkError(`${where} must be a WebAssembly.Table`);
    return [K_TABLE, object.id];
  }
  if (type.kind === "global") {
    if (!(object instanceof Global))
      throw new LinkError(`${where} must be a number or a WebAssembly.Global`);
    return [K_GLOBAL, object.id];
  }
  if (type.kind === "tag") {
    if (!(object instanceof Tag)) throw new LinkError(`${where} must be a WebAssembly.Tag`);
    return [K_TAG, object.id];
  }
  throw new LinkError(`unsupported import kind ${type.kind}`);
}

export class Instance {
  // Each value is a WasmFunction, Memory, Table, Global or Tag. Typed `unknown`
  // because scriptc cannot represent a union of a function and classes.
  readonly exports: Record<string, unknown>;
  // `module` is checked here rather than typed: JavaScript callers hand in
  // values their own JSDoc types as the browser's WebAssembly.Module.
  // `importObject` is read namespace by namespace with Reflect.get, so any
  // object will do: a typed caller's record of `Function`s (sdk/platform/
  // wasm.ts's WasmImports) converts to no union here.
  constructor(module: unknown, importObject: object = {}) {
    if (!(module instanceof Module))
      throw new TypeError("WebAssembly.Instance(): argument 0 must be a WebAssembly.Module");
    const shape = shapeOf(module.id);
    // Each namespace is read once, into a Map. A keyed read of a typed record
    // the caller passed as `unknown` converts the whole record (every host
    // function in it wrapped) per read, so a key at a time made instantiating
    // a module with n imports cost n conversions of n entries.
    const namespaces = new Map<string, Map<string, unknown>>();
    const lookup = (module: string, name: string): unknown => {
      let namespace = namespaces.get(module);
      if (namespace === undefined) {
        const value: unknown = Reflect.get(importObject, module);
        namespace = new Map(
          typeof value === "object" && value !== null ? Object.entries(value) : [],
        );
        namespaces.set(module, namespace);
      }
      return namespace.get(name);
    };
    const pairs = shape.imports.map((imp) =>
      importPair(imp, lookup(imp.module, imp.name) as ImportValue | undefined),
    );
    for (let i = 0; i < pairs.length; i++) {
      const pair = pairs[i];
      if (!pair) throw new TypeError("Wasm import pair is missing");
      scratch.setBigInt64(i * 16, BigInt(pair[0]), true);
      scratch.setBigInt64(i * 16 + 8, BigInt(pair[1]), true);
    }
    const instance = yw.instantiate(module.id);
    if (instance < 0) throw takeError(new LinkError(lastError()));
    // Read every export out of the scratch slots before making any of them:
    // making a Global or a function wrapper reuses the slots.
    const kinds: number[] = [];
    const ids: number[] = [];
    for (let i = 0; i < shape.exports.length; i++) {
      kinds.push(Number(scratch.getBigInt64(i * 16, true)));
      ids.push(Number(scratch.getBigInt64(i * 16 + 8, true)));
    }
    // Written name by name into a typed record. Object.fromEntries would make
    // a dynamic object, and scriptc reads a dynamic object held as a typed
    // record through a live view that converts every entry on each read
    // (vmlinux exports 11,927; binding its exports took ~50 ms per worker).
    const exports: Record<string, unknown> = {};
    for (let i = 0; i < shape.exports.length; i++) {
      const e = shape.exports[i];
      if (!e) throw new TypeError("Wasm export shape is missing");
      const kind = kinds[i];
      const id = ids[i];
      if (id === undefined) throw new TypeError("Wasm export id is missing");
      if (kind === K_FUNC) exports[e.name] = exportedFunction(id);
      else if (kind === K_MEMORY) exports[e.name] = new Memory({ __yw: "memory", id });
      else if (kind === K_TABLE) exports[e.name] = new Table({ __yw: "table", id });
      else if (kind === K_GLOBAL)
        exports[e.name] = new Global({ __yw: "global", id, code: e.type.value });
      else if (kind === K_TAG) exports[e.name] = new Tag({ __yw: "tag", id });
    }
    this.exports = exports;
  }
}

// ── module functions ────────────────────────────────────────────────────────
export function validate(source: BufferSource): boolean {
  return yw.validate(bytesOf(source)) === 1;
}

// Preserve the historical async construction rejection contract.
// oxlint-disable-next-line typescript/require-await
export async function compile(source: BufferSource): Promise<Module> {
  return new Module(source);
}

export function instantiate(source: Module, importObject?: ImportObject): Promise<Instance>;
export function instantiate(
  source: BufferSource,
  importObject?: ImportObject,
): Promise<{ module: Module; instance: Instance }>;
// Preserve the historical async instantiation rejection contract.
// oxlint-disable-next-line typescript/require-await
export async function instantiate(
  source: BufferSource,
  importObject?: ImportObject,
): Promise<Instance | { module: Module; instance: Instance }> {
  if (source instanceof Module) return new Instance(source, importObject);
  const module = new Module(source);
  return { module, instance: new Instance(module, importObject) };
}

/** Turns `{ __yw, id }` records that crossed a thread back into objects. */
export function reviveWasm(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (isRecord(value, "module")) return new Module(value);
  if (isRecord(value, "memory")) {
    if (idOf(value) >= 0) throw new TypeError("only a shared WebAssembly.Memory can cross threads");
    return new Memory(value);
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
  // ran 6.5x slower in any program that imported a module doing it).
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
  Exception,
  validate,
  compile,
  instantiate,
};

/** Signature codes are a dense table produced by the Wasmtime ABI. */
function signatureCode(values: readonly number[], index: number): number {
  const value = values[index];
  if (value === undefined) throw new TypeError("Wasm signature code is missing");
  return value;
}
