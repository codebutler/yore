#!/usr/bin/env python3
"""Applies the scriptc + Wasmtime shims to a copy of nix-wasm's typed runtime.
Run from runtime/: apply-shims.py <wasm-api.ts> <js-variant runtime/>. The second
is the tree linux/prepare.sh builds; its host shims (worker-self, web-shims,
host-fetch, yore-baseline, ffi-api.json) are reused as they are."""
import os, re, shutil, sys

WASM_API = sys.argv[1]
OLD = sys.argv[2]


def edit(path, pairs):
    s = open(path).read()
    for a, b in pairs:
        if s.count(a) != 1:
            sys.exit(f"{path}: expected one match for {a[:70]!r}, found {s.count(a)}")
        s = s.replace(a, b)
    open(path, "w").write(s)


IMPORT = f'import * as WebAssembly from "{WASM_API}";\n'
for f in ["asyncify.ts", "boot.ts", "dylink.ts", "ffi-codegen.ts", "kernel-host.ts", "kernel-worker.ts",
          "virtio/blk-disk.ts", "virtio/echo-device.ts", "virtio/device.ts", "virtio/vring.ts",
          "virtio/shared-queues.ts", "virtio/wl-device.ts"]:
    s = open(f).read()
    if "WebAssembly." in s.replace("WebAssembly.Memory", "WebAssembly.Memory"):
        open(f, "w").write(IMPORT + s)

# Wake a vCPU parked in memory.atomic.wait32 through Wasmtime's wait queue.
edit("kernel-host.ts", [
    ("    Atomics.notify(i32, word, 1);", "    memory.notify(word * 4, 1);"),
])
edit("kernel-worker.ts", [
    ("              debugger;\n", ""),
    ('              throw WebAssembly.RuntimeError("abort");', '              throw new WebAssembly.RuntimeError("abort");'),
])

# Workers: a node:worker_threads Worker with a literal entry.
open("make-worker.ts", "w").write(
    'import { WebWorker } from "./demo/node/web-shims.mjs";\n\n'
    'import type { RuntimeWorker } from "./worker-port.ts";\n\n'
    "export function createModuleWorker(url: string | URL): RuntimeWorker {\n"
    "  return new WebWorker(url) as unknown as RuntimeWorker;\n}\n")

for f in ["host-fetch.mjs", "worker-self.mjs"]:
    shutil.copy(os.path.join(OLD, f), f)
for f in ["worker-self.mjs"]:
    s = open(f).read()
    s = re.sub(r'from "/[^"]*wasm-api\.mjs"', f'from "{WASM_API}"', s)
    open(f, "w").write(s)
shutil.copy(os.path.join(OLD, "demo/node/yore-baseline.mjs"), "demo/node/yore-baseline.mjs")
open("demo/node/worker-bootstrap.mjs", "w").write('// scriptc variant: the kernel worker is the only worker module.\nimport "../../kernel-worker.ts";\n')
s = open(os.path.join(OLD, "demo/node/web-shims.mjs")).read()
s = re.sub(r'from "/[^"]*wasm-api\.mjs"', f'from "{WASM_API}"', s)
start = s.index("  globalThis.fetch = async (input, init) => {")
end = s.index("\n  };\n", start)
s = s[:start] + '  Reflect.set(globalThis, "fetch", async (input, init) => {' + s[start + len("  globalThis.fetch = async (input, init) => {"):end] + "\n  });\n" + s[end + len("\n  };\n"):]
open("demo/node/web-shims.mjs", "w").write(s)
# scriptc's process.on knows only signals; a throw already exits non-zero.
s = open("demo/node/yore-baseline.mjs").read()
start = s.index('process.on("uncaughtException"')
end = s.index("\n});\n", start) + len("\n});\n")
open("demo/node/yore-baseline.mjs", "w").write(s[:start] + s[end:])
shutil.copy(os.path.join(OLD, "ffi-api.json"), "ffi-api.json")
open("package.json", "w").write('{"name":"linux-scriptc","type":"module"}\n')

for f in ["boot.ts", "boot-nix-system.ts", "nix-cache.ts"]:
    s = open(f).read()
    s = s.replace("await fetch(", "await hostFetch(").replace("= fetch(", "= hostFetch(")
    open(f, "w").write('import { hostFetch } from "./host-fetch.mjs";\n' + s)

# ── scriptc gaps (variant only; see the probe README's ledger) ──────────────
# Generic classes compile to no value: Global is not generic here.
for f in ["kernel-worker.ts", "dylink.ts", "ffi-codegen.ts", "boot.ts", "kernel-host.ts"]:
    s = open(f).read()
    s = re.sub(r"WebAssembly\.Global<[^>]*>", "WebAssembly.Global", s)
    open(f, "w").write(s)
# `process` and `URL` cannot be held as values; read process.env directly.
edit("boot.ts", [("""  const g: typeof globalThis & { process?: { env?: Record<string, string | undefined> } } =
    globalThis;
  const proc = g.process;
  const ninepTrace =
    opts.ninepTrace ||
    (proc && proc.env && proc.env.NINEP_TRACE
      ? (line: string) => console.error(`[9p] ${line}`)
      : undefined);""", """  const ninepTrace =
    opts.ninepTrace ||
    (process.env.NINEP_TRACE ? (line: string) => console.error(`[9p] ${line}`) : undefined);""")])
edit("boot-nix-system.ts", [("""    const createObjectURL = (URL as { createObjectURL?: (blob: Blob) => string }).createObjectURL;
    if (!createObjectURL)
      throw new Error("bootNixSystem: this host cannot boot from bytes (no blob URLs)");
    return createObjectURL(bytesOrBlob instanceof Blob ? bytesOrBlob : new Blob([bytesOrBlob]));""",
                             """    throw new Error("bootNixSystem: this host cannot boot from bytes (no blob URLs)");""")])
edit("kernel-worker.ts", [
    ("  (performance as { timeOrigin?: number }).timeOrigin ?? Date.now() - performance.now();",
     "  Date.now() - performance.now();"),
    # A promise handler must be an inline function literal.
    (".then(user_executable_run).catch(user_executable_error);", ".then(user_executable_run).catch((e) => user_executable_error(e));"),
    (".then(vmlinux_run).catch(wasm_error).then(user_executable_chain);", ".then(vmlinux_run).catch((e) => wasm_error(e)).then(user_executable_chain);"),
])
# A keyed read of a record of differently typed handlers has no lowering:
# dispatch with a switch over the discriminant instead.
s = open("kernel-host.ts").read()
block = s[s.index("  const message_callbacks: WorkerMessageHandlers = {"):]
block = block[:block.index("\n  };\n")]
keys = re.findall(r"^    ([a-z_0-9]+):", block, re.M)
cases = "".join(f'      case "{k}":\n        return message_callbacks.{k}(data, worker);\n' for k in keys)
edit("kernel-host.ts", [("""  const dispatch_message = <M extends WorkerMessageMethod>(
    data: WorkerMessageOf<M>,
    worker: RuntimeWorker,
  ) => {
    message_callbacks[data.method](data, worker);
  };""", f"""  const dispatch_message = (data: WorkerMessage, worker: RuntimeWorker): void => {{
    switch (data.method) {{
{cases}      default:
        throw new Error("unknown worker message");
    }}
  }};""")])
# Error has no captureStackTrace here.
s = open("kernel-worker.ts").read()
s = s.replace("  const V8Error: V8ErrorConstructor = Error;\n", "")
s = s.replace("      V8Error.captureStackTrace && V8Error.captureStackTrace(this, Trap);\n", "")
open("kernel-worker.ts", "w").write(s)
# A type guard does not narrow `unknown` to a function value: cast after it.
s = open("dylink.ts").read()
s = s.replace("this.functionAddress(r.module, imp.name, r.value, false)", "this.functionAddress(r.module, imp.name, r.value as WasmFunction, false)")
s = s.replace("if (isFunctionExport(v)) return this.functionAddress(m, name, v);", "if (isFunctionExport(v)) return this.functionAddress(m, name, v as WasmFunction);")
s = s.replace("        this.functionAddress(m, entry.name, fn);\n", "        this.functionAddress(m, entry.name, fn as WasmFunction);\n")
s = s.replace("          envImports[imp.name] = r.value;\n", "          envImports[imp.name] = r.value as WasmFunction;\n")
open("dylink.ts", "w").write(s)
# A dynamic value becomes a typed function only through `any` (a checked
# cast or a type guard cannot convert it): the export seams return `any`.
edit("kernel-worker.ts", [
    ("function exportedFunction(exports: WebAssembly.Exports, name: string): WasmFunction | undefined {",
     "// eslint-disable-next-line @typescript-eslint/no-explicit-any\nfunction exportedFunction(exports: WebAssembly.Exports, name: string): any {"),
    ("  if (!isFunctionExport(value)) throw new Error(`wasm export ${name} is not a function`);\n  return value;",
     "  if (!isFunctionExport(value)) throw new Error(`wasm export ${name} is not a function`);\n  return value as any;"),
    ("  const syscall_logged = (fn: SyscallFn): SyscallFn => (trace_enabled ? syscall_traced(fn) : fn);",
     "  const syscall_logged = (fn: WebAssembly.ImportValue): WebAssembly.ImportValue => fn;"),
    ("            __wasm_syscall_4: syscall_logged((sp, tp, nr, a0, a1, a2, a3) => {",
     # A host function is (...args) => unknown here; the arguments are checked numbers.
     "            __wasm_syscall_4: syscall_logged((...args: unknown[]): unknown => {\n              const [sp, tp, nr, a0, a1, a2, a3] = args as UlongValue[];"),
    ("  const fn = (name: string) => requiredExport(exportedFunction(exports, name), \"vmlinux\", name);",
     "  const fn = (name: string): any => {\n    const f = exportedFunction(exports, name);\n    if (f === undefined) throw new Error(`vmlinux does not export ${name}`);\n    return f;\n  };"),
])
s = open("dylink.ts").read()
s = s.replace("as WasmFunction", "as any")
s = s.replace("functionAddress(m: DlModule, name: string, fn: WasmFunction,", "functionAddress(m: DlModule, name: string, fn: any,")
s = s.replace("#canonicalThunk(sig: FfiSignature, fn: WasmFunction)", "#canonicalThunk(sig: FfiSignature, fn: any)")
open("dylink.ts", "w").write(s)
# `any` becomes a typed function by assignment, not by an `as` cast.
s = open("kernel-worker.ts").read()
s = re.sub(r'\) as (Vmlinux|User)Exports\["[a-z_0-9]+"\]', ")", s)
s = re.sub(r'(\w+\("[a-z_0-9]+"\)) as (Vmlinux|User)Exports\["[a-z_0-9]+"\]', r"\1", s)
open("kernel-worker.ts", "w").write(s)
# The syscall exports stay raw (`unknown`) end to end: a typed view of a wasm
# export is a new function, so passing it on as the user module's import would
# turn every syscall into a host round trip. Host code calls 4 and 6 through
# fixed-arity views, and syscall tracing is not available here.
s = open("kernel-worker.ts").read()
for n in range(7):
    s = s.replace(f"  wasm_syscall_{n}: SyscallFn;\n", f"  wasm_syscall_{n}: WebAssembly.ExportRef;\n")
    s = s.replace(f"  __wasm_syscall_{n}: SyscallFn;\n", f"  __wasm_syscall_{n}: WebAssembly.ImportValue;\n")
    s = s.replace(f'    wasm_syscall_{n}: fn("wasm_syscall_{n}"),\n', f'    wasm_syscall_{n}: new WebAssembly.ExportRef(exports["wasm_syscall_{n}"]),\n')
U = "UlongValue"
s = s.replace("  wasm_syscall_6: WebAssembly.ExportRef;\n", "  wasm_syscall_6: WebAssembly.ExportRef;\n"
    f"  call_syscall_4: (sp: {U}, tp: {U}, nr: {U}, a0: {U}, a1: {U}, a2: {U}, a3: {U}) => {U};\n"
    f"  call_syscall_6: (sp: {U}, tp: {U}, nr: {U}, a0: {U}, a1: {U}, a2: {U}, a3: {U}, a4: {U}, a5: {U}) => {U};\n", 1)
s = s.replace('    wasm_syscall_6: new WebAssembly.ExportRef(exports["wasm_syscall_6"]),\n', '    wasm_syscall_6: new WebAssembly.ExportRef(exports["wasm_syscall_6"]),\n    call_syscall_4: fn("wasm_syscall_4"),\n    call_syscall_6: fn("wasm_syscall_6"),\n')
s = s.replace("return vmlinux().wasm_syscall_6(sp, tp, nr, a0, a1, a2, a3, 0, 0);", "return vmlinux().call_syscall_6(sp, tp, nr, a0, a1, a2, a3, 0, 0);")
s = s.replace("return vmlinux().wasm_syscall_4(sp, tp, nr, a0, a1, a2, a3);", "return vmlinux().call_syscall_4(sp, tp, nr, a0, a1, a2, a3);")
open("kernel-worker.ts", "w").write(s)
edit("ffi-codegen.ts", [("  syscall2: (...args: WasmValue[]) => WasmValue;", "  syscall2: WebAssembly.ImportValue;")])
# scriptc's adapter for the builtin Number viewed as (number | bigint) =>
# number | bigint rejects Number's own result; name the conversions.
edit("kernel-worker.ts", [("      Ulong = arch_bits == 32 ? Number : BigInt;",
     "      Ulong = arch_bits == 32 ? (value: UlongValue) => Number(value) : (value: UlongValue) => BigInt(value);")])
edit("kernel-host.ts", [("  const Ulong = arch_bits == 32 ? Number : BigInt;",
     "  const Ulong = arch_bits == 32 ? (value: number | bigint) => Number(value) : (value: number | bigint) => BigInt(value);")])
# A program's own `declare const process` hides scriptc's process global.
edit("kernel-worker.ts", [("declare const process: { env?: Record<string, string | undefined> } | undefined;\n", "")])
# YW_CALLSTATS=1 also times the exec hash and the softmmu pass.
edit("kernel-worker.ts", [
    ("          const key = exec_hash(bytes);\n",
     "          const t_hash = performance.now();\n          const key = exec_hash(bytes);\n"
     "          if (process.env.YW_CALLSTATS) console.error(`[yw-exec] hash ${bytes.length} bytes in ${Math.round(performance.now() - t_hash)} ms`);\n"),
    ("""              bytes = softmmuInstrument(bytes, {
                checked: true,
                exportControls: true,
              });""", """              const t_pass = performance.now();
              bytes = softmmuInstrument(bytes, {
                checked: true,
                exportControls: true,
              });
              if (process.env.YW_CALLSTATS) console.error(`[yw-exec] softmmu pass ${bytes.length} bytes in ${Math.round(performance.now() - t_pass)} ms`);"""),
])
# instanceof needs a class declared at module scope.
s = open("kernel-worker.ts").read()
start = s.index("  /// Why a Trap was thrown")
end = s.index("\n  }\n", s.index("  class Trap extends Error {")) + len("\n  }\n")
trap = s[start:end]
s = s[:start] + s[end:]
hoisted = "\n".join(line[2:] if line.startswith("  ") else line for line in trap.split("\n"))
at = s.index("/// A function the module exports, or undefined when it has none.")
s = s[:at] + hoisted + "\n" + s[at:]
open("kernel-worker.ts", "w").write(s)
print("shims applied")
