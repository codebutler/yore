import { rejects } from "node:assert/strict";
import { promiseFrom } from "../std/promise.ts";
import { required as strictFixture } from "../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  bindWasmHost,
  hasWasmHost,
  wasmHost,
  type WasmHost,
  type WasmImports,
} from "../platform/wasm.ts";
import { loadWren, WREN_WASM_URL, type WrenCallbacks } from "./wasm.ts";

// What sdk/wren/wasm.ts implements. A rebuild (vendor/wren/build.sh) that
// adds an import the loader lacks, or drops an export it binds, fails here
// instead of at a user's first VM.
const IMPORTS = [
  "env.emscripten_notify_memory_growth",
  "env.host_call",
  "env.host_call_bin",
  "env.host_call_bin_sync",
  "env.host_call_local",
  "env.host_call_sync",
  "env.host_debug_pause",
  "env.host_debug_poll",
  "env.host_error",
  "env.host_load_module",
  "env.host_local_release",
  "env.host_resolve_module",
  "env.host_take_error",
  "env.host_watchdog_poll",
  "env.host_write",
  "wasi_snapshot_preview1.clock_time_get",
];

test("wren.wasm imports exactly what the loader implements", () => {
  const module = new WebAssembly.Module(readFileSync(WREN_WASM_URL));
  const imports = WebAssembly.Module.imports(module).map((i) => `${i.module}.${i.name}`);
  expect(imports.slice().sort((a, b) => a.localeCompare(b))).toEqual(IMPORTS);
  const exports = new Set(WebAssembly.Module.exports(module).map((e) => e.name));
  for (const name of [
    "memory",
    "_initialize",
    "malloc",
    "free",
    "wren_vm_new",
    "wren_vm_interpret",
    "wren_vm_free",
    "asyncify_start_unwind",
    "asyncify_stop_unwind",
    "asyncify_start_rewind",
    "asyncify_stop_rewind",
  ])
    expect(exports.has(name)).toBe(true);
});

test("the wasm seam is bound once per realm", () => {
  // The test preload bound Bun's own WebAssembly.
  expect(hasWasmHost()).toBe(true);
  const host = wasmHost();
  expect(() => bindWasmHost(host)).toThrow("already bound");
});

// A host that hands over the realm's WebAssembly through a counter: proves
// the loader reaches the module only through the seam it was given, and
// counts the memory growths the module reports.
function countingHost(): WasmHost & { calls: number; growths: number } {
  const inner = wasmHost();
  const counter = {
    calls: 0,
    growths: 0,
    instantiate(url: URL, imports: WasmImports) {
      counter.calls++;
      const env = strictFixture(imports.env, "expected imports.env");
      const notify = env.emscripten_notify_memory_growth;
      if (typeof notify !== "function") throw new Error("no growth import");
      return inner.instantiate(url, {
        ...imports,
        env: {
          ...env,
          emscripten_notify_memory_growth: (index: number): unknown => {
            counter.growths++;
            return (notify as (index: number) => unknown)(index);
          },
        },
      });
    },
  };
  return counter;
}

function callbacks(out: string[], answer: (name: string, arg: string) => string | Promise<string>) {
  const unused = (): never => {
    throw new Error("not used here");
  };
  const result: WrenCallbacks = {
    write: (_id, text) => out.push(text),
    error: (_id, type, module, line, message) =>
      out.push(`error ${String(type)} ${module}:${String(line)} ${message}`),
    call: (_id, name, arg) => answer(name, arg),
    callBin: (_id, _name, bytes) => promiseFrom(() => bytes.slice().reverse()),
    callSync: unused,
    callBinSync: unused,
    loadModule: () => null,
    resolveModule: () => null,
    callLocal: unused,
    localBinary: () => null,
    releaseLocal: () => {},
    debugPoll: () => 0,
    debugPause: () => 1,
    watchdogPoll: () => 0,
  };
  return result;
}

// Any static `call(_,_)` / `callBin(_,_)` binds wren_host.c's bridge.
const BRIDGE =
  "class H {\n  foreign static call(name, arg)\n  foreign static callBin(name, bytes)\n}\n";

test("an interpret suspends on each host call and resumes with its answer", async () => {
  const out: string[] = [];
  const host = countingHost();
  const wren = await loadWren(
    host,
    callbacks(out, async (name, arg) => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      return `${name}:${arg}`;
    }),
  );
  expect(host.calls).toBe(1);
  const id = wren.wren_vm_new(0);
  expect(id).toBeGreaterThanOrEqual(0);
  const run = async (source: string) => {
    const size = wren.utf8Length(source) + 1;
    const ptr = wren.malloc(size);
    wren.writeUtf8(source, ptr, size);
    try {
      return await wren.interpret(id, ptr);
    } finally {
      wren.free(ptr);
    }
  };
  // Twenty suspensions in one interpret, and a big allocation between them
  // that grows the memory: the views are retaken and the answers still land.
  const code = await run(
    BRIDGE +
      [
        "var big = []",
        "for (i in 0...20) {",
        '  System.print(H.call("echo", "ü%(i)"))',
        "  big.add(List.filled(200000, i))",
        "}",
        'System.print(H.callBin("rev", "abc"))',
        "System.print(big.count)",
      ].join("\n"),
  );
  expect(out.filter((line) => line.startsWith("error"))).toEqual([]);
  expect(code).toBe(0);
  const lines = out.join("").trimEnd().split("\n");
  expect(lines.slice(0, 20)).toEqual(Array.from({ length: 20 }, (_, i) => `echo:ü${String(i)}`));
  expect(lines.slice(20)).toEqual(["cba", "20"]);
  expect(host.growths).toBeGreaterThan(0);
  // A later interpret on the same module still runs (the stack was released).
  expect(await run('System.print("again")')).toBe(0);
  expect(out.at(-2)).toBe("again");
  wren.wren_vm_free(id);
});

test("a second interpret while one is suspended is refused", async () => {
  const out: string[] = [];
  let release = () => {};
  const wren = await loadWren(
    wasmHost(),
    callbacks(
      out,
      () =>
        new Promise((resolve) => {
          release = () => {
            resolve("done");
          };
        }),
    ),
  );
  const id = wren.wren_vm_new(0);
  const source = BRIDGE + 'System.print(H.call("wait", ""))';
  const size = wren.utf8Length(source) + 1;
  const ptr = wren.malloc(size);
  wren.writeUtf8(source, ptr, size);
  const first = wren.interpret(id, ptr);
  await rejects(wren.interpret(id, ptr), /already running/);
  release();
  expect(await first).toBe(0);
  expect(out.join("")).toBe("done\n");
  wren.free(ptr);
  wren.wren_vm_free(id);
});

test("synchronous text and binary replies stay on the wasm stack; promises still suspend", async () => {
  const out: string[] = [];
  let unwinds = 0;
  const inner = wasmHost();
  const host: WasmHost = {
    async instantiate(url, imports) {
      const instance = await inner.instantiate(url, imports);
      const exported: unknown = instance.exports.asyncify_start_unwind;
      if (typeof exported !== "function") throw new Error("missing Asyncify export");
      const unwind = exported as (block: number) => unknown;
      return {
        exports: {
          ...instance.exports,
          asyncify_start_unwind: (block: number) => {
            unwinds++;
            return unwind(block);
          },
        },
      };
    },
  };
  const contexts: number[] = [];
  const cb = callbacks(out, () => "");
  cb.call = (_id, name, arg, context) => {
    contexts.push(context);
    return name === "async" ? Promise.resolve(arg) : arg;
  };
  cb.callBin = (_id, name, bytes, context) => {
    contexts.push(context);
    return name === "async" ? Promise.resolve(bytes) : bytes;
  };
  const wren = await loadWren(host, cb);
  const id = wren.wren_vm_new(0);
  const source =
    BRIDGE +
    `
class Callbacks_ {
  foreign static tagContext_(fn, context)
}
var owned = Fn.new {
System.print(H.call("sync", "héllo"))
System.print(H.callBin("sync", "a\\0b").bytes.toList)
System.print(H.call("async", "later"))
System.print(H.callBin("async", "bytes"))
System.print(H.call("sync", "again"))
}
Callbacks_.tagContext_(owned, 73)
owned.call()
`;
  const ptr = wren.malloc(wren.utf8Length(source) + 1);
  wren.writeUtf8(source, ptr, wren.utf8Length(source) + 1);
  try {
    const run = wren.interpret(id, ptr);
    // The first two writes happened before interpret even returned its promise.
    const immediate = out.join("");
    const firstUnwinds = unwinds;
    expect(await run).toBe(0);
    expect(immediate).toBe("héllo\n[97, 0, 98]\n");
    expect(firstUnwinds).toBe(1);
    expect(out.join("")).toBe("héllo\n[97, 0, 98]\nlater\nbytes\nagain\n");
    expect(unwinds).toBe(2);
    expect(contexts).toEqual([73, 73, 73, 73, 73]);
  } finally {
    wren.free(ptr);
    wren.wren_vm_free(id);
  }
});
