// Persistent Wren VMs. Host methods and stdlib services stay on the caller's
// thread; only source, output and host-call values cross the worker boundary.
// Main remains the compatibility default. Scribe explicitly chooses worker.
import { hostSource } from "./host-source.ts";
import type { VMOptions, VMHost, WrenVM } from "./types.ts";
export type { VMOptions, WrenVM } from "./types.ts";

export async function createVM(opts: VMOptions = {}): Promise<WrenVM> {
  const vmRef: { vm: WrenVM | null; disposers: Array<() => void> } = {
    vm: null,
    disposers: [],
  };
  // Keep both the wasm and the DOM/VFS graph lazy. Neither is needed merely
  // to import createVM, and the worker never imports stdlib.ts at all.
  const stdlib = opts.stdlib ? await import("./stdlib.ts") : null;
  const methods: NonNullable<VMOptions["methods"]> = {
    ...stdlib?.stdlibMethods({ vmRef }),
    ...opts.methods,
  };
  const binMethods: NonNullable<VMOptions["binMethods"]> = {
    ...stdlib?.stdlibBinMethods(),
    ...opts.binMethods,
  };
  const host: VMHost = {
    write: opts.write ?? (() => {}),
    onError: opts.onError ?? (() => {}),
    async call(name, arg) {
      const result = await methods[name]?.(arg);
      return result == null ? "" : String(result);
    },
    async callBin(name, bytes) {
      const result = await binMethods[name]?.(bytes);
      if (result == null) return new Uint8Array(0);
      if (result instanceof Uint8Array) return result;
      if (result instanceof ArrayBuffer) return new Uint8Array(result);
      return new TextEncoder().encode(String(result));
    },
  };
  const cleanup = () => {
    for (const fn of vmRef.disposers.splice(0)) {
      try {
        fn();
      } catch (error) {
        console.warn("[wren] disposer threw:", error);
      }
    }
  };
  try {
    const bootstrap = stdlib ? await stdlib.loadStdlibSource() : hostSource();
    const engine =
      opts.thread === "worker"
        ? await (await import("./worker-client.ts")).createWorkerVM(host, bootstrap, cleanup)
        : await (await import("./main.ts")).createMainVM(host, bootstrap);
    const vm: WrenVM = {
      id: engine.id,
      interpret: engine.interpret,
      alive: () => engine.alive(),
      dispose() {
        engine.dispose();
        cleanup();
      },
    };
    vmRef.vm = vm;
    return vm;
  } catch (error) {
    cleanup();
    throw error;
  }
}
