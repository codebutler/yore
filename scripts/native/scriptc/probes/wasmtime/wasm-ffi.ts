// Typed FFI bindings for wasm-api.mjs (scriptc binds `declare function`s to yore-native).

declare function ywErrorLen(): number;
declare function ywErrorCopy(out: Uint8Array): void;
declare function ywScratch(): bigint;
declare function ywSetHostHandler(handler: (hostId: number) => number): void;
declare function ywClearHostHandler(handler: (hostId: number) => number): void;
declare function ywModuleCompile(bytes: Uint8Array): number;
declare function ywValidate(bytes: Uint8Array): number;
declare function ywModuleDescribe(id: number): number;
declare function ywFuncNewHost(hostId: number, nparams: number, nresults: number): number;
declare function ywFuncCall(id: number): number;
declare function ywFuncSignature(id: number): number;
declare function ywMemoryNew(initial: number, maximum: number, shared: number): number;
declare function ywMemoryData(id: number): bigint;
declare function ywMemorySize(id: number): bigint;
declare function ywMemoryGrow(id: number, delta: number): bigint;
declare function ywMemoryNotify(id: number, address: bigint, count: number): number;
declare function ywMemoryWait32(
  id: number,
  address: bigint,
  expected: number,
  timeoutNs: bigint,
): number;
declare function ywTableNew(element: number, initial: number, maximum: number): number;
declare function ywTableSize(id: number): bigint;
declare function ywTableGet(id: number, index: bigint): bigint;
declare function ywTableSet(id: number, index: bigint, func: bigint): number;
declare function ywTableGrow(id: number, delta: bigint, init: bigint): bigint;
declare function ywGlobalNew(code: number, mutable: number): number;
declare function ywGlobalGet(id: number): number;
declare function ywGlobalSet(id: number): number;
declare function ywInstantiate(moduleId: number): number;
declare function ywTagNew(nparams: number): number;

export function errorLen(): number {
  return ywErrorLen();
}
export function errorCopy(out: Uint8Array): void {
  return ywErrorCopy(out);
}
export function scratch(): bigint {
  return ywScratch();
}
export function moduleCompile(bytes: Uint8Array): number {
  return ywModuleCompile(bytes);
}
export function validate(bytes: Uint8Array): number {
  return ywValidate(bytes);
}
export function moduleDescribe(id: number): number {
  return ywModuleDescribe(id);
}
export function funcNewHost(hostId: number, nparams: number, nresults: number): number {
  return ywFuncNewHost(hostId, nparams, nresults);
}
export function funcCall(id: number): number {
  return ywFuncCall(id);
}
export function funcSignature(id: number): number {
  return ywFuncSignature(id);
}
export function memoryNew(initial: number, maximum: number, shared: number): number {
  return ywMemoryNew(initial, maximum, shared);
}
export function memoryData(id: number): bigint {
  return ywMemoryData(id);
}
export function memorySize(id: number): bigint {
  return ywMemorySize(id);
}
export function memoryGrow(id: number, delta: number): bigint {
  return ywMemoryGrow(id, delta);
}
export function memoryNotify(id: number, address: bigint, count: number): number {
  return ywMemoryNotify(id, address, count);
}
export function memoryWait32(
  id: number,
  address: bigint,
  expected: number,
  timeoutNs: bigint,
): number {
  return ywMemoryWait32(id, address, expected, timeoutNs);
}
export function tableNew(element: number, initial: number, maximum: number): number {
  return ywTableNew(element, initial, maximum);
}
export function tableSize(id: number): bigint {
  return ywTableSize(id);
}
export function tableGet(id: number, index: bigint): bigint {
  return ywTableGet(id, index);
}
export function tableSet(id: number, index: bigint, func: bigint): number {
  return ywTableSet(id, index, func);
}
export function tableGrow(id: number, delta: bigint, init: bigint): bigint {
  return ywTableGrow(id, delta, init);
}
export function globalNew(code: number, mutable: number): number {
  return ywGlobalNew(code, mutable);
}
export function globalGet(id: number): number {
  return ywGlobalGet(id);
}
export function globalSet(id: number): number {
  return ywGlobalSet(id);
}
export function instantiate(moduleId: number): number {
  return ywInstantiate(moduleId);
}
export function setHostHandler(handler: (hostId: number) => number): void {
  ywSetHostHandler(handler);
}
export function clearHostHandler(handler: (hostId: number) => number): void {
  ywClearHostHandler(handler);
}
export function tagNew(nparams: number): number {
  return ywTagNew(nparams);
}
